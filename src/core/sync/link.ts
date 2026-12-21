import { randomUUID } from 'node:crypto';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { type BodyInput, type BodyOf, MAX_TREE_ENTRIES } from '../../protocol.js';
import { isDenied } from '../shares.js';
import { moveToTrash, scanTree } from './fs-ops.js';
import { type HashIndex, treeDigest } from './hashes.js';
import { type Base, type BaseEntry, MOVING, type Stat, type Step, conflictName, isSyncIgnored, planSync } from './plan.js';
import type { SyncEvent, SyncLinkView, SyncPhase } from './sync-store.js';
import { type Remote, type Requester, pullFile, pushFile } from './transfer.js';

export { pushFile, type Requester } from './transfer.js';

/** A friend's folder linked to a folder on this Mac, as it's saved. */
export interface LinkRecord {
  readonly owner: string;
  readonly ownerName: string;
  readonly share: string;
  readonly label: string;
  readonly localRoot: string;
  readonly paused?: boolean;
}

export interface SyncLinkDeps {
  readonly request: Requester;
  /** Your name, for a conflict copy ("notes (Kayra's conflict …).md"). */
  readonly selfName: () => string;
  /** The link's state changed (the view shows it). */
  readonly changed: () => void;
  readonly events: (events: readonly SyncEvent[]) => void;
  readonly saveBase: (base: Base) => void;
  /** Where removed files go (tests use their own). */
  readonly trash?: string;
  /** How long changes here settle before a run (ms). */
  readonly settleMs?: number;
  /** Watch the folder on this Mac (tests run by hand). */
  readonly watchLocal?: boolean;
  /** How often to look again on its own, and while their Mac is away (ms). */
  readonly recheckMs?: number;
  readonly offlineRetryMs?: number;
  /** The content ids of the folder here (BLG-1373). */
  readonly index: HashIndex;
  /** Tell the owner's Mac (no answer): which version of their folder this Mac now has (BLG-1375). */
  readonly send?: (body: BodyInput, opts: { to: string }) => void;
  /** This computer's name, in a conflict copy's name with yours (BLG-1485). */
  readonly computerName?: () => string;
  /**
   * Between your own computers (BLG-1485): every file is told apart by its content id, never by
   * size or time (another computer's clock), hashing as long as it takes.
   */
  readonly needHash?: boolean;
}

/** How long a run may hash the folder here when every content id is needed. */
const HASH_ALL_MS = 10 * 60_000;

/** The other Mac isn't there: wait and try again, nothing is wrong. */
const OFFLINE = /did not respond|not connected|session closed|offline|unreachable/i;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A path a friend's listing may name: inside the folder, no secrets, none of Finder's files. */
export function safeRel(p: string): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || /^[A-Za-z]:/.test(p)) return false;
  const segs = p.split('/');
  return segs.every((s) => s && s !== '.' && s !== '..' && !isSyncIgnored(s)) && !isDenied(p);
}

/**
 * One friend's synced folder kept in step with a folder here (BLG-1313). Each run lists both sides,
 * plans with the base (how both were when they last matched), and carries out the steps one by one,
 * saving the base as it goes, so a run cut short (a Mac went offline) picks up where it stopped.
 */
export class SyncLink {
  private base: Map<string, BaseEntry>;
  private phase: SyncPhase;
  private detail?: string;
  private lastSynced?: number;
  private pending = 0;
  private files?: number;
  private truncated = false;
  private watcher?: FSWatcher;
  private settle?: NodeJS.Timeout;
  private recheck?: NodeJS.Timeout;
  private running?: Promise<void>;
  private again = false;
  private stopped = false;
  /** Their tree as last listed, and its digest: an unchanged one isn't sent again (BLG-1373). */
  private theirs?: { readonly digest: string; readonly tree: ReadonlyMap<string, Stat>; readonly caps: ReadonlySet<string>; readonly truncated: boolean };
  private theirsTruncated = false;
  /** What their Mac can do, as its last tree said. */
  private caps: ReadonlySet<string> = new Set();
  /** Bytes sent and received, and bytes a whole-file sync would have moved, since this link started. */
  private moved = { sent: 0, whole: 0 };

  constructor(
    public record: LinkRecord,
    base: Base,
    private readonly deps: SyncLinkDeps,
  ) {
    this.base = new Map(base);
    this.phase = record.paused ? 'paused' : 'syncing';
  }

  get key(): string {
    return `${this.record.owner}/${this.record.share}`;
  }

  view(): SyncLinkView {
    const r = this.record;
    return {
      owner: r.owner,
      ownerName: r.ownerName,
      share: r.share,
      label: r.label,
      localRoot: r.localRoot,
      phase: this.phase,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.lastSynced ? { lastSynced: this.lastSynced } : {}),
      ...(this.pending ? { pending: this.pending } : {}),
      ...(this.files !== undefined ? { files: this.files } : {}),
      ...(this.truncated ? { truncated: true } : {}),
    };
  }

  start(): void {
    if (this.deps.watchLocal !== false) this.watchLocal();
    this.schedule(0);
  }

  private watchLocal(): void {
    const root = this.record.localRoot;
    const ignored = (abs: string): boolean => {
      const rel = path.relative(root, abs).split(path.sep).join('/');
      return Boolean(rel) && !rel.startsWith('..') && (isSyncIgnored(path.basename(abs)) || isDenied(rel));
    };
    this.watcher = watch(root, { ignoreInitial: true, ignorePermissionErrors: true, ignored, awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 60 } });
    this.watcher.on('error', () => undefined);
    this.watcher.on('all', () => this.schedule());
  }

  /** Run soon (changes come in bursts: one run for all of them). */
  schedule(delay = this.deps.settleMs ?? 700): void {
    if (this.stopped || this.record.paused) return;
    clearTimeout(this.settle);
    this.settle = setTimeout(() => void this.run(), delay);
  }

  setPaused(paused: boolean): void {
    this.record = { ...this.record, paused };
    this.phase = paused ? 'paused' : 'syncing';
    this.detail = undefined;
    this.deps.changed();
    if (paused) clearTimeout(this.settle);
    else this.schedule(0);
  }

  /** One run at a time; asked again meanwhile, it runs once more after. */
  run(): Promise<void> {
    if (this.stopped || this.record.paused) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.once();
      } while (this.again && !this.stopped && !this.record.paused);
    })().finally(() => {
      this.running = undefined;
      this.later();
    });
    return this.running;
  }

  /** Look again on its own after a while (sooner while their Mac is away). */
  private later(): void {
    clearTimeout(this.recheck);
    if (this.stopped || this.record.paused) return;
    const ms = this.phase === 'offline' ? (this.deps.offlineRetryMs ?? 30_000) : (this.deps.recheckMs ?? 120_000);
    this.recheck = setTimeout(() => void this.run(), ms);
    this.recheck.unref?.();
  }

  private set(phase: SyncPhase, detail?: string): void {
    this.phase = phase;
    this.detail = detail;
    this.deps.changed();
  }

  private async once(): Promise<void> {
    const { ownerName, localRoot } = this.record;
    this.set('syncing');
    try {
      await fs.mkdir(localRoot, { recursive: true });
      const remote = await this.listTheirs();
      const scan = await scanTree(localRoot, MAX_TREE_ENTRIES);
      const needHash = this.deps.needHash === true;
      const local = { tree: needHash || this.caps.has('hash') ? await this.deps.index.withIds(scan.tree, needHash ? HASH_ALL_MS : undefined) : scan.tree, truncated: scan.truncated };
      this.truncated = this.theirsTruncated || local.truncated;
      const steps = planSync(this.base, local.tree, remote, { needHash });
      this.pending = steps.filter((s) => MOVING.has(s.kind)).length;
      this.deps.changed();
      const failed: string[] = [];
      for (const step of steps) {
        if (this.stopped || this.record.paused) return;
        try {
          await this.carry(step, local.tree, remote);
        } catch (err) {
          if (OFFLINE.test(errorText(err))) throw err;
          failed.push(`${step.path}: ${errorText(err)}`);
        }
        if (MOVING.has(step.kind)) {
          this.pending = Math.max(0, this.pending - 1);
          this.deps.changed();
        }
      }
      this.deps.saveBase(this.base);
      this.files = [...this.base.values()].filter((b) => !b.dir).length;
      if (failed.length) return this.set('error', `${failed.length === 1 ? 'One file' : `${failed.length} files`} couldn’t sync. ${failed[0]}`);
      this.lastSynced = Date.now();
      this.set('synced');
      await this.sayWhatWeHave();
    } catch (err) {
      this.deps.saveBase(this.base);
      this.pending = 0;
      const text = errorText(err);
      if (OFFLINE.test(text)) this.set('offline', `${ownerName}’s computer is offline. Changes sync when you’re both online.`);
      else this.set('error', text);
    }
  }

  /** Their folder's tree: listed again only when it changed (its digest), with content ids when their Mac has them. */
  private async listTheirs(): Promise<ReadonlyMap<string, Stat>> {
    const { owner, share } = this.record;
    const known = this.theirs?.caps.has('digest') ? this.theirs.digest : undefined;
    const listing = await this.deps.request<BodyOf<'fs_tree_result'>>(owner, { kind: 'fs_tree', reqId: randomUUID(), share, sync: true, hashes: true, ...(known ? { known } : {}) });
    this.caps = new Set(listing.caps ?? []);
    if (listing.same && this.theirs) return this.theirs.tree;
    this.theirsTruncated = Boolean(listing.truncated);
    const tree = new Map<string, Stat>((listing.entries ?? []).filter((e) => safeRel(e.path)).map((e) => [e.path, { dir: e.dir, size: e.size, mtime: e.mtime, ...(e.hash ? { hash: e.hash } : {}) }]));
    this.theirs = listing.digest ? { digest: listing.digest, tree, caps: this.caps, truncated: Boolean(listing.truncated) } : undefined;
    return tree;
  }

  /** After a clean run: the digest of the folder here, which is theirs now (BLG-1375). Their Mac shows you're up to date. */
  private async sayWhatWeHave(): Promise<void> {
    if (!this.caps.has('digest') || !this.deps.send) return;
    const scan = await scanTree(this.record.localRoot, MAX_TREE_ENTRIES).catch(() => undefined);
    if (!scan) return;
    const digest = treeDigest(await this.deps.index.withIds(scan.tree, 60_000));
    this.deps.send({ kind: 'fs_synced', share: this.record.share, digest }, { to: this.record.owner });
  }

  /** Bytes moved since the link started, and what whole files would have taken (BLG-1373). */
  traffic(): { readonly sent: number; readonly whole: number } {
    return { ...this.moved };
  }

  private remote(): Remote {
    return { request: this.deps.request, owner: this.record.owner, share: this.record.share, caps: this.caps };
  }

  private abs(rel: string): string {
    const root = this.realRoot();
    const abs = path.resolve(root, ...rel.split('/'));
    if (!abs.startsWith(root + path.sep)) throw new Error('Path escapes the folder');
    return abs;
  }

  private realRoot(): string {
    try {
      return realpathSync(this.record.localRoot);
    } catch {
      return path.resolve(this.record.localRoot);
    }
  }

  /** Nothing on the way to `abs` is a link out of the folder. */
  private async inside(abs: string): Promise<void> {
    const root = this.realRoot();
    for (let at = path.dirname(abs); at.length >= root.length; at = path.dirname(at)) {
      const real = await fs.realpath(at).catch(() => undefined);
      if (real === undefined) continue;
      if (real !== root && !real.startsWith(root + path.sep)) throw new Error('A link leads out of the folder');
      return;
    }
  }

  private async carry(step: Step, local: ReadonlyMap<string, Stat>, remote: ReadonlyMap<string, Stat>): Promise<void> {
    const p = step.path;
    const l = local.get(p);
    const r = remote.get(p);
    const keep = (entry: BaseEntry): void => void this.base.set(p, entry);
    switch (step.kind) {
      case 'same': {
        if (!l || !r) return;
        const hash = l.hash && r.hash ? (l.hash === r.hash ? l.hash : undefined) : (l.hash ?? r.hash);
        keep({ dir: l.dir, size: l.size, local: l.mtime, remote: r.mtime, ...(hash ? { hash } : {}) });
        return;
      }
      case 'forget':
        this.base.delete(p);
        return;
      case 'wait':
        return;
      case 'mkdir_local': {
        const abs = this.abs(p);
        await this.inside(abs);
        await fs.mkdir(abs, { recursive: true });
        keep({ dir: true, size: 0, local: 0, remote: r?.mtime ?? 0 });
        return this.note('folder', p, 'in');
      }
      case 'mkdir_remote':
        await this.op(p, 'mkdir');
        keep({ dir: true, size: 0, local: l?.mtime ?? 0, remote: 0 });
        return this.note('folder', p, 'out');
      case 'pull': {
        const st = await this.pull(p, r, local);
        keep({ dir: false, size: st.size, local: st.mtime, remote: r?.mtime ?? 0, ...(st.hash ? { hash: st.hash } : {}) });
        return this.note(l ? 'changed' : 'added', p, 'in');
      }
      case 'push': {
        const sent = await this.push(p, l, remote);
        keep({ dir: false, size: sent.size, local: sent.local, remote: sent.remote, ...(sent.hash ? { hash: sent.hash } : {}) });
        return this.note(r ? 'changed' : 'added', p, 'out');
      }
      case 'conflict': {
        // This Mac's copy goes up under a new name; theirs comes down under the old one. Nothing is lost.
        const aside = conflictName(p, this.deps.selfName(), new Date(), this.deps.computerName?.());
        await fs.rename(this.abs(p), this.abs(aside));
        const sent = await this.push(aside, l, remote, false);
        this.base.set(aside, { dir: false, size: sent.size, local: sent.local, remote: sent.remote, ...(sent.hash ? { hash: sent.hash } : {}) });
        const st = await this.pull(p, r, local);
        keep({ dir: false, size: st.size, local: st.mtime, remote: r?.mtime ?? 0, ...(st.hash ? { hash: st.hash } : {}) });
        return this.note('conflict', p, 'in');
      }
      case 'delete_local': {
        const abs = this.abs(p);
        if (await fs.lstat(abs).catch(() => undefined)) await moveToTrash(abs, this.deps.trash);
        this.forgetUnder(p);
        return this.note('removed', p, 'in');
      }
      case 'delete_remote':
        await this.op(p, 'delete');
        this.forgetUnder(p);
        return this.note('removed', p, 'out');
    }
  }

  private forgetUnder(p: string): void {
    for (const k of [...this.base.keys()]) if (k === p || k.startsWith(`${p}/`)) this.base.delete(k);
  }

  private async op(p: string, op: 'mkdir' | 'delete'): Promise<void> {
    await this.deps.request<BodyOf<'fs_op_result'>>(this.record.owner, { kind: 'fs_op', reqId: randomUUID(), share: this.record.share, path: p, op });
  }

  /** Their file into place here, the cheapest way (a copy here, the chunks that changed, or whole). */
  private async pull(p: string, want: Stat | undefined, local: ReadonlyMap<string, Stat>): Promise<{ size: number; mtime: number; hash?: string }> {
    const abs = this.abs(p);
    await this.inside(abs);
    const twin = want?.hash ? sameContent(local, want.hash, p) : undefined;
    const moved = await pullFile(this.remote(), p, abs, { ...(want ? { want } : {}), ...(twin ? { copyFrom: this.abs(twin) } : {}) });
    this.count(moved.sent, moved.size);
    if (moved.hash) this.deps.index.set(p, moved, moved.hash);
    return moved;
  }

  /** This Mac's file up to theirs, the cheapest way: → its size, and its time on each side. */
  private async push(p: string, mine: Stat | undefined, theirs: ReadonlyMap<string, Stat>, replaces = theirs.get(p)?.dir === false): Promise<{ size: number; local: number; remote: number; hash?: string }> {
    const hash = mine?.hash;
    const twin = hash ? sameContent(theirs, hash, p) : undefined;
    const sent = await pushFile(this.deps.request, this.record.owner, this.record.share, p, this.abs(p), { ...(hash ? { hash } : {}), ...(twin ? { copyFrom: twin } : {}), replaces }, this.caps);
    this.count(sent.sent, sent.size);
    return sent;
  }

  private count(sent: number, whole: number): void {
    this.moved = { sent: this.moved.sent + sent, whole: this.moved.whole + whole };
  }

  private note(what: SyncEvent['what'], p: string, dir: 'in' | 'out'): void {
    const who = dir === 'in' ? this.record.ownerName : 'You';
    this.deps.events([{ id: randomUUID(), owner: this.record.owner, share: this.record.share, ts: Date.now(), who, what, path: p, dir }]);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.settle);
    clearTimeout(this.recheck);
    await this.watcher?.close().catch(() => undefined);
    await this.running?.catch(() => undefined);
  }
}

/** Another file in `tree` with content id `hash` (not `except`): a copy of it makes this one. */
function sameContent(tree: ReadonlyMap<string, Stat>, hash: string, except: string): string | undefined {
  for (const [p, st] of tree) if (p !== except && !st.dir && st.hash === hash) return p;
  return undefined;
}
