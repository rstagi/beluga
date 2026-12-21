import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { type BodyInput, type BodyOf, MAX_CHUNKS_PAGE, MAX_TREE_ENTRIES, SYNC_CAPS } from '../../protocol.js';
import { type Chunked, chunkFile } from './chunks.js';
import { type HashIndex, hashFile, treeDigest } from './hashes.js';
import { type ShareConfig, type ShareService, isDenied, resolveInShare } from '../shares.js';
import { moveToTrash, scanTree } from './fs-ops.js';
import { isSyncIgnored } from './plan.js';
import type { BehindPath, SyncAction, SyncEvent } from './sync-store.js';
import type { Stat } from './plan.js';

export interface SyncHostDeps {
  readonly shares: ShareService;
  readonly selfId: () => string;
  readonly send: (body: BodyInput, opts?: { to?: string }) => boolean;
  readonly dispatch: (action: SyncAction) => void;
  readonly nameOf: (peerId: string) => string;
  /** Where removed files go (tests use their own). */
  readonly trash?: string;
  /** How long changes settle before friends are told (ms). */
  readonly settleMs?: number;
  /** The content ids of a folder's files (BLG-1373), kept per folder. */
  readonly index: (root: string) => HashIndex;
  /** Something changed in a synced folder here, settled (your other computers that keep it catch up, BLG-1485). */
  readonly changedHere?: (share: string) => void;
}

/** How long a listing for another computer of yours may hash for: every file gets its content id (BLG-1485). */
export const HASH_ALL_MS = 10 * 60_000;

export type HostRequest = BodyOf<'fs_tree'> | BodyOf<'fs_put'> | BodyOf<'fs_op'> | BodyOf<'fs_chunks'>;
type Request = HostRequest;
type Reply = BodyOf<'fs_tree_result'> | BodyOf<'fs_put_result'> | BodyOf<'fs_op_result'> | BodyOf<'fs_chunks_result'>;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);
const RESULT_OF: Record<Request['kind'], Reply['kind']> = { fs_tree: 'fs_tree_result', fs_put: 'fs_put_result', fs_op: 'fs_op_result', fs_chunks: 'fs_chunks_result' };
const resultOf = (kind: Request['kind']): Reply['kind'] => RESULT_OF[kind];

/** Versions of each synced folder kept to tell what a friend lacks; most behind paths said. */
const VERSIONS_KEPT = 24;
const BEHIND_SHOWN = 200;

const sameEntry = (a: Stat, b: Stat): boolean => a.dir === b.dir && (a.dir || (a.hash && b.hash ? a.hash === b.hash : a.size === b.size && a.mtime === b.mtime));

/** What a copy as it was (`then`) lacks of the folder now: new, changed, and removed paths (a removed folder once). */
export function behindOf(then: ReadonlyMap<string, Stat>, now: ReadonlyMap<string, Stat>): BehindPath[] {
  const out: BehindPath[] = [];
  for (const [p, st] of now) {
    const was = then.get(p);
    if (!was) out.push({ path: p, what: 'new' });
    else if (!sameEntry(was, st)) out.push({ path: p, what: 'changed' });
  }
  const gone = [...then.keys()].filter((p) => !now.has(p)).sort();
  for (const p of gone) if (!gone.some((q) => p.startsWith(`${q}/`))) out.push({ path: p, what: 'removed' });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Chunk lists kept for files asked about lately (a big file is asked for page by page). */
const CHUNKED_KEPT = 8;

/** Read `length` bytes of `abs` from `from` (as a stream: any size): → them, and their SHA-256. */
async function readRange(abs: string, from: number, length: number): Promise<{ data: Buffer; sha: string }> {
  const handle = await fs.open(abs, 'r');
  try {
    const data = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await handle.read(data, got, length - got, from + got);
      if (bytesRead === 0) throw new Error('The file there changed while it was used');
      got += bytesRead;
    }
    return { data, sha: createHash('sha256').update(data).digest('hex') };
  } finally {
    await handle.close();
  }
}

/**
 * The owner's side of synced folders (BLG-1313): answers a friend's listing of the whole folder,
 * takes the files they write and the folders they make or remove (removed ones go to the Trash),
 * and tells them when something changes here, so their copy catches up.
 */
export class SyncHost {
  private readonly watchers = new Map<string, { root: string; watcher: FSWatcher }>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly chunked = new Map<string, Chunked & { readonly mtime: number }>();
  /** Each synced folder as it is now, and as it was at its last few digests (BLG-1375). */
  private readonly now = new Map<string, { readonly digest: string; readonly tree: ReadonlyMap<string, Stat> }>();
  private readonly versions = new Map<string, Map<string, ReadonlyMap<string, Stat>>>();
  /** What each friend's copy has (their last digest, and when), by folder. */
  private readonly has = new Map<string, Map<string, { readonly digest: string; readonly at: number }>>();
  private stopped = false;

  constructor(private readonly deps: SyncHostDeps) {}

  /** Watch each folder shared to sync (and stop watching the ones that aren't any more). */
  refresh(): void {
    if (this.stopped) return;
    const synced = this.deps.shares.configs.filter((c) => c.sync);
    for (const [name, w] of this.watchers) {
      if (synced.some((c) => c.name === name && c.root === w.root)) continue;
      void w.watcher.close();
      this.watchers.delete(name);
    }
    for (const c of synced) if (!this.watchers.has(c.name)) this.watchers.set(c.name, { root: c.root, watcher: this.watchShare(c) });
  }

  private watchShare(c: ShareConfig): FSWatcher {
    const ignored = (abs: string): boolean => {
      const rel = path.relative(c.root, abs).split(path.sep).join('/');
      return Boolean(rel) && !rel.startsWith('..') && (isSyncIgnored(path.basename(abs)) || isDenied(rel));
    };
    const w = watch(c.root, { ignoreInitial: true, ignorePermissionErrors: true, ignored, awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 } });
    w.on('error', () => undefined);
    const changed = (abs: string): void => this.changed(c.name, path.relative(c.root, abs).split(path.sep).join('/'));
    w.on('add', changed).on('change', changed).on('unlink', changed).on('addDir', changed).on('unlinkDir', changed);
    return w;
  }

  /** Something changed in a synced folder: once it settles, the people it's shared with hear of it. */
  changed(share: string, rel: string): void {
    clearTimeout(this.timers.get(share));
    this.timers.set(
      share,
      setTimeout(() => {
        this.timers.delete(share);
        const config = this.deps.shares.configs.find((c) => c.name === share);
        if (!config) return;
        void this.look(share);
        this.deps.changedHere?.(share);
        const body = { kind: 'fs_changed' as const, share, path: rel };
        if (config.private) for (const to of config.allowed ?? []) this.deps.send(body, { to });
        else this.deps.send(body);
      }, this.deps.settleMs ?? 400),
    );
  }

  /** Answer a friend (or yourself): the reply goes back to `from`. */
  async serve(from: string, body: Request): Promise<void> {
    this.deps.send(await this.answer(from, body), { to: from });
  }

  /**
   * The reply to one request (exported for tests: no network needed). `hashAll`: for another
   * computer of yours, every file's content id, however long it takes (BLG-1485).
   */
  async answer(from: string, body: Request, opts: { readonly hashAll?: boolean } = {}): Promise<Reply> {
    const self = this.deps.selfId();
    const fail = (error: string): Reply => ({ kind: resultOf(body.kind), reqId: body.reqId, ok: false, error }) as Reply;
    const { shares } = this.deps;
    if (!shares.canAccess(body.share, from, self)) return fail('That folder is not shared with you');
    if (body.kind !== 'fs_tree' && !shares.canSync(body.share, from, self)) return fail('That folder is shared read-only');
    try {
      if (body.kind === 'fs_tree') return await this.tree(from, body, opts.hashAll === true);
      if (body.kind === 'fs_put') return await this.put(from, body);
      if (body.kind === 'fs_chunks') return await this.chunks(body);
      return await this.op(from, body);
    } catch (err) {
      return fail(errorText(err));
    }
  }

  private async tree(from: string, body: BodyOf<'fs_tree'>, hashAll: boolean): Promise<Reply> {
    const share = this.deps.shares.find(body.share);
    if (body.sync && from !== this.deps.selfId()) this.deps.dispatch({ type: 'sync_peer_seen', share: body.share, peerId: from, at: Date.now() });
    const scan = await scanTree(share.root, MAX_TREE_ENTRIES);
    // Content ids (BLG-1373): asked for, and as far as hashing gets in time; the rest come next time.
    const tree = body.hashes ? await this.deps.index(share.root).withIds(scan.tree, hashAll ? HASH_ALL_MS : undefined) : scan.tree;
    const digest = treeDigest(tree);
    if (body.hashes) this.remember(body.share, digest, tree);
    const said = { kind: 'fs_tree_result' as const, reqId: body.reqId, ok: true, caps: [...SYNC_CAPS], digest, ...(scan.truncated ? { truncated: true } : {}) };
    if (body.known && body.known === digest) return { ...said, same: true };
    const entries = [...tree].map(([p, st]) => ({ path: p, dir: st.dir, size: st.size, mtime: st.mtime, ...(st.hash ? { hash: st.hash } : {}) }));
    return { ...said, entries };
  }

  // ---------------------------------------------------------------- who has your latest (BLG-1375)

  /** A friend's Mac caught up: its copy's digest. Yours now: they're up to date; else what they lack. */
  peerHas(from: string, share: string, digest: string): void {
    const self = this.deps.selfId();
    if (!this.deps.shares.canSync(share, from, self)) return;
    const peers = this.has.get(share) ?? new Map<string, { digest: string; at: number }>();
    peers.set(from, { digest, at: Date.now() });
    this.has.set(share, peers);
    this.tell(share, from);
  }

  /** Look at a synced folder again (it changed): who's behind now. */
  async look(share: string): Promise<void> {
    const config = this.deps.shares.configs.find((c) => c.name === share && c.sync);
    if (!config) return;
    const scan = await scanTree(config.root, MAX_TREE_ENTRIES).catch(() => undefined);
    if (!scan) return;
    const tree = await this.deps.index(config.root).withIds(scan.tree, 60_000);
    this.remember(share, treeDigest(tree), tree);
    for (const peer of this.has.get(share)?.keys() ?? []) this.tell(share, peer);
  }

  private remember(share: string, digest: string, tree: ReadonlyMap<string, Stat>): void {
    this.now.set(share, { digest, tree });
    const kept = this.versions.get(share) ?? new Map<string, ReadonlyMap<string, Stat>>();
    kept.delete(digest);
    kept.set(digest, tree);
    while (kept.size > VERSIONS_KEPT) kept.delete(kept.keys().next().value!);
    this.versions.set(share, kept);
  }

  private tell(share: string, peerId: string): void {
    const theirs = this.has.get(share)?.get(peerId);
    const now = this.now.get(share);
    if (!theirs) return;
    if (!now) {
      void this.look(share);
      return;
    }
    if (theirs.digest === now.digest) {
      this.deps.dispatch({ type: 'sync_peer_has', share, peerId, has: { upToDate: true, syncedAt: theirs.at } });
      return;
    }
    const then = this.versions.get(share)?.get(theirs.digest);
    const behind = then ? behindOf(then, now.tree) : undefined;
    this.deps.dispatch({ type: 'sync_peer_has', share, peerId, has: { upToDate: false, syncedAt: theirs.at, ...(behind ? { behind: behind.slice(0, BEHIND_SHOWN), behindCount: behind.length } : {}) } });
  }

  /** A file cut into chunks (BLG-1373), a page at a time; kept a while for the pages after the first. */
  private async chunks(body: BodyOf<'fs_chunks'>): Promise<Reply> {
    const abs = this.target(body.share, body.path);
    const st = await fs.stat(abs);
    if (!st.isFile()) throw new Error('That is not a file');
    const key = `${body.share}/${body.path}`;
    let c = this.chunked.get(key);
    if (!c || c.size !== st.size || c.mtime !== Math.round(st.mtimeMs)) {
      c = { ...(await chunkFile(abs)), mtime: Math.round(st.mtimeMs) };
      this.chunked.delete(key);
      this.chunked.set(key, c);
      while (this.chunked.size > CHUNKED_KEPT) this.chunked.delete(this.chunked.keys().next().value!);
    }
    const start = body.start ?? 0;
    const page = c.chunks.slice(start, start + MAX_CHUNKS_PAGE);
    const next = start + page.length < c.chunks.length ? start + page.length : undefined;
    return { kind: 'fs_chunks_result', reqId: body.reqId, ok: true, size: c.size, mtime: c.mtime, hash: c.hash, chunks: page, ...(next !== undefined ? { next } : {}) };
  }

  /** Where a friend's write lands: inside the share, never a secret's name or one of Finder's files. */
  private target(shareName: string, rel: string): string {
    const clean = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some((seg) => !seg || seg === '.' || isSyncIgnored(seg))) throw new Error('That name can’t be synced');
    return resolveInShare(this.deps.shares.find(shareName), clean);
  }

  private async put(from: string, body: BodyOf<'fs_put'>): Promise<Reply> {
    const abs = this.target(body.share, body.path);
    // A piece the file here already has (BLG-1373): taken from it, and checked like one that came over.
    const data = body.copy ? (await readRange(abs, body.copy.from, body.copy.length)).data : Buffer.from(body.data, 'base64');
    if (createHash('sha256').update(data).digest('hex') !== body.sha) throw new Error(body.copy ? 'The file there changed while it was used' : 'A piece arrived damaged');
    const part = `${abs}.beluga-part-${createHash('sha1').update(`${from}:${body.upload}`).digest('hex').slice(0, 12)}`;
    if (body.offset === 0) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(part, data);
    } else {
      const have = await fs.stat(part).catch(() => undefined);
      if (have?.size !== body.offset) throw new Error('Transfer got out of sync');
      await fs.appendFile(part, data);
    }
    if (body.offset + data.length < body.total) return { kind: 'fs_put_result', reqId: body.reqId, ok: true };
    if (body.hash && (await hashFile(part)) !== body.hash) {
      await fs.rm(part, { force: true });
      throw new Error('The file arrived damaged');
    }
    const existed = Boolean(await fs.stat(abs).catch(() => undefined));
    await fs.rename(part, abs);
    const st = await fs.stat(abs);
    if (body.hash) this.deps.index(this.deps.shares.find(body.share).root).set(this.rel(body.share, abs), { size: st.size, mtime: Math.round(st.mtimeMs) }, body.hash);
    this.event(from, body.share, existed ? 'changed' : 'added', body.path);
    return { kind: 'fs_put_result', reqId: body.reqId, ok: true, size: st.size, mtime: Math.round(st.mtimeMs) };
  }

  private async op(from: string, body: BodyOf<'fs_op'>): Promise<Reply> {
    const abs = this.target(body.share, body.path);
    if (body.op === 'copy') return this.copy(from, body, abs);
    if (body.op === 'mkdir') {
      await fs.mkdir(abs, { recursive: true });
      this.event(from, body.share, 'folder', body.path);
      return { kind: 'fs_op_result', reqId: body.reqId, ok: true, mtime: Math.round((await fs.stat(abs)).mtimeMs) };
    }
    if (await fs.lstat(abs).catch(() => undefined)) {
      await moveToTrash(abs, this.deps.trash);
      this.event(from, body.share, 'removed', body.path);
    }
    return { kind: 'fs_op_result', reqId: body.reqId, ok: true };
  }

  /** `path` made from a file already in the folder (BLG-1373): a rename or copy on their Mac costs nothing to send. */
  private async copy(from: string, body: BodyOf<'fs_op'>, abs: string): Promise<Reply> {
    if (!body.from) throw new Error('Copy from where?');
    const src = this.target(body.share, body.from);
    if (!(await fs.stat(src)).isFile()) throw new Error('That is not a file');
    const part = `${abs}.beluga-part-${createHash('sha1').update(`${from}:${body.reqId}`).digest('hex').slice(0, 12)}`;
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.copyFile(src, part);
    if (body.hash && (await hashFile(part)) !== body.hash) {
      await fs.rm(part, { force: true });
      throw new Error('That file changed here meanwhile');
    }
    const existed = Boolean(await fs.stat(abs).catch(() => undefined));
    await fs.rename(part, abs);
    const st = await fs.stat(abs);
    if (body.hash) this.deps.index(this.deps.shares.find(body.share).root).set(this.rel(body.share, abs), { size: st.size, mtime: Math.round(st.mtimeMs) }, body.hash);
    this.event(from, body.share, existed ? 'changed' : 'added', body.path);
    return { kind: 'fs_op_result', reqId: body.reqId, ok: true, size: st.size, mtime: Math.round(st.mtimeMs) };
  }

  /** A file's path in a share as its tree names it. */
  private rel(share: string, abs: string): string {
    let root = this.deps.shares.find(share).root;
    try {
      root = realpathSync(root);
    } catch {
      // not there: as given
    }
    return path.relative(root, abs).split(path.sep).join('/');
  }

  private event(from: string, share: string, what: SyncEvent['what'], p: string): void {
    const who = from === this.deps.selfId() ? 'You' : this.deps.nameOf(from);
    this.deps.dispatch({ type: 'sync_events', events: [{ id: randomUUID(), owner: this.deps.selfId(), share, ts: Date.now(), who, what, path: p, dir: 'in' }] });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.all([...this.watchers.values()].map((w) => w.watcher.close().catch(() => undefined)));
    this.watchers.clear();
  }
}
