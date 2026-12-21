import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BodyInput, BodyOf } from '../../protocol.js';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { type ShareConfig, type ShareService, isNeverSent, isSecretPath } from '../shares.js';
import { ATTACHMENT_SHARE } from '../attachment-share.js';
import { HashIndex } from './hashes.js';
import { type HostRequest, SyncHost } from './host.js';
import { type LinkRecord, type Requester, SyncLink, pushFile, safeRel } from './link.js';
import { scanTree } from './fs-ops.js';
import type { Base, BaseEntry } from './plan.js';
import type { SyncAction } from './sync-store.js';
import type { KnownFolder } from './known.js';
import { ShareLedger } from './ledger.js';
import { OwnSync } from './own.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';

/** A folder you share, as it's saved so it's shared again after a restart. */
export interface SavedShare {
  readonly root: string;
  readonly writable: boolean;
  readonly sync?: boolean;
  readonly only?: readonly string[];
}

export type { KnownFolder } from './known.js';

/** One of your account's shares, as the Files page can show it (BLG-1485). */
export interface AccountShare {
  readonly id: string;
  readonly label: string;
  readonly sync: boolean;
  readonly writable: boolean;
  readonly private: boolean;
  /** Where it is on this computer, when this one keeps it. */
  readonly here?: string;
  /** The names of your computers that keep it. */
  readonly on: readonly string[];
}

export interface FolderSyncDeps {
  /** Where links, bases and your shared folders are kept (left out: nothing is saved, as in tests). */
  readonly dir?: string;
  readonly dispatch: (action: SyncAction) => void;
  readonly request: Requester;
  readonly send: (body: BodyInput, opts?: { to?: string }) => boolean;
  readonly shares: ShareService;
  readonly selfId: () => string;
  readonly selfName: () => string;
  readonly nameOf: (peerId: string) => string;
  /** Friends' folders you can see now, to tell a synced one and its name. */
  readonly folders: () => readonly KnownFolder[];
  /** This computer's name ("Studio"): in a conflict copy's name, and to your other computers (BLG-1485). */
  readonly computerName?: () => string;
  readonly trash?: string;
  /** Watch folders for changes (tests run by hand). */
  readonly watch?: boolean;
  readonly settleMs?: number;
}

const keyOf = (owner: string, share: string): string => `${owner}/${share}`;
const home = (): string => process.env.HOME || os.homedir();
const inOrSame = (a: string, b: string): boolean => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

/**
 * Synced folders (BLG-1313): friends' folders kept in step with folders on this Mac (links), your
 * own synced folders served to them (the host), and the folders you share: your account's (the
 * ledger, BLG-1485), each computer of yours keeping the ones placed on it, and a synced one kept
 * the same on all of them (own.ts).
 */
export class FolderSync {
  readonly host: SyncHost;
  /** Your account's shares, in step with your other computers (BLG-1485). */
  readonly ledger: ShareLedger;
  /** Synced shares kept the same on your computers that keep them. */
  readonly own: OwnSync;
  private readonly links = new Map<string, SyncLink>();
  private readonly indexes = new Map<string, HashIndex>();
  /** The shares in ShareService that came from the ledger (by id). */
  private placed = new Set<string>();

  constructor(private readonly deps: FolderSyncDeps) {
    this.host = new SyncHost({ shares: deps.shares, selfId: deps.selfId, send: deps.send, dispatch: deps.dispatch, nameOf: deps.nameOf, index: (root) => this.index(root), changedHere: (share) => this.own.changedHere(share), ...(deps.trash ? { trash: deps.trash } : {}), ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}) });
    this.ledger = new ShareLedger(this.file('share-ledger.json'));
    this.own = new OwnSync({
      ledger: this.ledger,
      shares: deps.shares,
      host: this.host,
      selfId: deps.selfId,
      selfName: deps.selfName,
      computerName: () => this.computerName(),
      index: (root) => this.index(root),
      loadBase: (key) => this.loadBase(key),
      saveBase: (key, base) => this.saveBase(key, base),
      dispatch: deps.dispatch,
      ...(deps.trash ? { trash: deps.trash } : {}),
      ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
      ...(deps.watch !== undefined ? { watch: deps.watch } : {}),
    });
  }

  /** This computer's name, as your other computers and conflict copies say it. */
  computerName(): string {
    return this.deps.computerName?.() ?? 'this computer';
  }

  // ---------------------------------------------------------------- your account's shares, kept here (BLG-1485)

  /**
   * The shares the ledger places on this computer, into ShareService (the ones it no longer places
   * out of it); what else uses them (the host, links to your other computers) follows. A folder no
   * longer on disk is skipped until it's back. → what came and went.
   */
  placeShares(exists: (root: string) => boolean = existsSync): { readonly added: readonly { readonly config: ShareConfig; readonly was?: ShareConfig }[]; readonly removed: readonly ShareConfig[] } {
    const { shares } = this.deps;
    const want = new Map<string, ShareConfig>();
    // A folder shared here already some other way (given when Beluga started) stays as it is; a worktree's own share doesn't count.
    const other = new Set(shares.configs.filter((c) => !this.placed.has(c.name) && !/^(ws|local)-/.test(c.name) && c.name !== ATTACHMENT_SHARE).map((c) => path.resolve(c.root)));
    for (const { share, root } of this.ledger.here()) {
      if (!exists(root) || (other.has(path.resolve(root)) && !shares.configs.some((c) => c.name === share.id))) continue;
      want.set(share.id, { name: share.id, root, writable: share.writable, ...(share.private ? { private: true, allowed: [...share.allowed] } : {}), ...(share.sync ? { sync: true } : {}) });
    }
    const added: { config: ShareConfig; was?: ShareConfig }[] = [];
    const removed: ShareConfig[] = [];
    for (const id of this.placed) {
      if (want.has(id)) continue;
      const was = shares.configs.find((c) => c.name === id);
      if (!was) continue;
      shares.remove(id);
      removed.push(was);
    }
    for (const [id, config] of want) {
      const now = shares.configs.find((c) => c.name === id);
      if (now && JSON.stringify(now) === JSON.stringify(config)) continue;
      shares.upsert(config);
      added.push({ config, ...(now ? { was: now } : {}) });
    }
    this.placed = new Set(want.keys());
    this.host.refresh();
    this.own.refresh();
    return { added, removed };
  }

  /** Is this share one of your account's (the ledger's), placed here now? */
  isPlaced(id: string): boolean {
    return this.placed.has(id);
  }

  /** Your account's shares, which of your computers keep each, and where it is on this one. */
  accountShares(): AccountShare[] {
    const self = this.ledger.self;
    return this.ledger.shares().map((s) => {
      const holders = this.ledger.holders(s.id);
      const here = holders.find((h) => h.device === self)?.root;
      return { id: s.id, label: s.label, sync: s.sync, writable: s.writable, private: s.private, ...(here ? { here } : {}), on: holders.map((h) => (h.device === self ? this.computerName() : h.host || 'another computer')) };
    });
  }

  /** Keep one of your synced shares on this computer too, in `dir` (made if it isn't there): it stays the same as on the others. */
  async keepHere(id: string, dir: string): Promise<void> {
    const share = this.ledger.get(id);
    if (!share) throw new Error('That folder isn’t shared any more');
    if (!share.sync) throw new Error('Only a synced folder can be kept on more than one computer');
    const root = path.resolve(dir);
    this.checkRoot(root, '');
    if (existsSync(root) && !statSync(root).isDirectory()) throw new Error(`${root} is a file, not a folder`);
    await fs.mkdir(root, { recursive: true });
    this.ledger.place(id, root, this.computerName());
  }

  /** Stop keeping a share on this computer (the files here stay; your other computers keep it). */
  leaveHere(id: string): boolean {
    return this.ledger.unplace(id);
  }

  /** The content ids of a folder's files (BLG-1373), one index per folder, saved under `hash/`. */
  index(root: string): HashIndex {
    const key = path.resolve(root);
    let index = this.indexes.get(key);
    if (!index) {
      index = new HashIndex(key, this.file(path.join('hash', `${createHash('sha1').update(key).digest('hex').slice(0, 20)}.json`)));
      this.indexes.set(key, index);
    }
    return index;
  }

  private file(name: string): string | undefined {
    return this.deps.dir ? path.join(this.deps.dir, name) : undefined;
  }

  /** Pick up the saved links and start keeping them in step. */
  start(): void {
    const file = this.file('links.json');
    const saved = file ? (readJson(file) as { links?: unknown } | undefined) : undefined;
    const records = Array.isArray(saved?.links) ? (saved.links as LinkRecord[]).filter((r) => r && typeof r.owner === 'string' && typeof r.share === 'string' && typeof r.localRoot === 'string' && path.isAbsolute(r.localRoot)) : [];
    for (const r of records) this.open({ owner: r.owner, ownerName: String(r.ownerName ?? 'Friend'), share: r.share, label: String(r.label ?? r.share), localRoot: r.localRoot, ...(r.paused ? { paused: true } : {}) });
    this.host.refresh();
    this.publish();
  }

  // ---------------------------------------------------------------- your shared folders, kept

  /** The folders you shared, as saved. */
  savedShares(): readonly SavedShare[] {
    const file = this.file('shared-folders.json');
    const saved = file ? (readJson(file) as { folders?: unknown } | undefined) : undefined;
    return Array.isArray(saved?.folders) ? (saved.folders as SavedShare[]).filter((f) => f && typeof f.root === 'string' && path.isAbsolute(f.root)) : [];
  }

  rememberShare(share: SavedShare): void {
    const file = this.file('shared-folders.json');
    if (file) writeJson(file, { folders: [...this.savedShares().filter((f) => path.resolve(f.root) !== path.resolve(share.root)), share] });
    this.host.refresh();
  }

  forgetShare(root: string): void {
    const file = this.file('shared-folders.json');
    if (file) writeJson(file, { folders: this.savedShares().filter((f) => path.resolve(f.root) !== path.resolve(root)) });
    this.host.refresh();
  }

  // ---------------------------------------------------------------- friends' folders linked here

  /** Keep a friend's synced folder in step with `localRoot` on this Mac (made if it isn't there). */
  async link(owner: string, share: string, localRoot: string): Promise<void> {
    const known = this.deps.folders().find((f) => f.owner === owner && f.share === share);
    if (!known) throw new Error('That folder isn’t shared with you');
    if (!known.sync) throw new Error(`${known.ownerName} shares ${known.label} read-only. Ask them to turn on syncing`);
    const root = path.resolve(localRoot);
    this.checkRoot(root, keyOf(owner, share));
    if (existsSync(root) && !statSync(root).isDirectory()) throw new Error(`${root} is a file, not a folder`);
    await fs.mkdir(root, { recursive: true });
    const old = this.links.get(keyOf(owner, share));
    if (old) await this.close(old, old.record.localRoot !== root);
    this.open({ owner, ownerName: known.ownerName, share, label: known.label, localRoot: root });
    this.save();
    this.publish();
  }

  /** Where a link may not go: the whole disk, your home, Beluga's own files, or a folder another link has. */
  private checkRoot(root: string, key: string): void {
    if (!path.isAbsolute(root)) throw new Error('Pick a folder');
    if (root === path.parse(root).root || root === path.resolve(home())) throw new Error('Pick a folder of its own, not your whole home or disk');
    if (isNeverSent(root) || isSecretPath(root)) throw new Error(`That folder is private to ${THIS_COMPUTER}`);
    for (const l of this.links.values()) if (l.key !== key && inOrSame(path.resolve(l.record.localRoot), root)) throw new Error(`${l.record.label} is already synced there`);
    for (const c of this.deps.shares.configs) if (c.sync && inOrSame(path.resolve(c.root), root)) throw new Error('That folder is one you share to sync');
  }

  async unlink(owner: string, share: string): Promise<void> {
    const link = this.links.get(keyOf(owner, share));
    if (!link) return;
    await this.close(link, true);
    this.save();
    this.publish();
  }

  pause(owner: string, share: string, paused: boolean): void {
    const link = this.links.get(keyOf(owner, share));
    if (!link) return;
    link.setPaused(paused);
    this.save();
  }

  /** Run now (Sync Now). */
  syncNow(owner: string, share: string): Promise<void> {
    return this.links.get(keyOf(owner, share))?.run() ?? Promise.resolve();
  }

  /** Something changed in a friend's folder (their fs_changed): its link catches up. */
  remoteChanged(owner: string, share: string): void {
    this.links.get(keyOf(owner, share))?.schedule();
  }

  /** A friend came online: links to their folders try again now. */
  peerOnline(peerId: string): void {
    for (const l of this.links.values()) if (l.record.owner === peerId) l.schedule(0);
  }

  linked(owner: string, share: string): boolean {
    return this.links.has(keyOf(owner, share));
  }

  // ---------------------------------------------------------------- a friend's synced folder, from Files

  /**
   * Copies of files and folders of this Mac put into a friend's synced folder, under `dir` (a path in
   * it, '' for its top): → how many files went. Names already there are replaced, as a sync would.
   */
  async putInto(owner: string, share: string, dir: string, sources: readonly string[]): Promise<number> {
    const into = dir.replace(/^\/+|\/+$/g, '');
    if (into && !safeRel(into)) throw new Error('That folder can’t take files');
    let sent = 0;
    for (const src of sources) {
      const abs = path.resolve(src);
      if (isNeverSent(abs) || isSecretPath(abs)) throw new Error(`${path.basename(abs)} is private to ${THIS_COMPUTER}`);
      const top = into ? `${into}/${path.basename(abs)}` : path.basename(abs);
      if (!safeRel(top)) throw new Error(`${path.basename(abs)} can’t be synced`);
      if (!statSync(abs).isDirectory()) {
        await pushFile(this.deps.request, owner, share, top, abs);
        sent++;
        continue;
      }
      await this.remoteOp(owner, share, top, 'mkdir');
      const { tree } = await scanTree(abs, 10_000);
      for (const [rel, st] of tree) {
        if (st.dir) await this.remoteOp(owner, share, `${top}/${rel}`, 'mkdir');
        else {
          await pushFile(this.deps.request, owner, share, `${top}/${rel}`, path.join(abs, ...rel.split('/')));
          sent++;
        }
      }
    }
    return sent;
  }

  /** A new folder in a friend's synced folder. */
  newRemoteFolder(owner: string, share: string, at: string): Promise<void> {
    if (!safeRel(at)) throw new Error('Pick another name');
    return this.remoteOp(owner, share, at, 'mkdir');
  }

  /** A file or folder of a friend's synced folder to their Trash. */
  removeRemote(owner: string, share: string, at: string): Promise<void> {
    if (!safeRel(at)) throw new Error('That can’t be removed');
    return this.remoteOp(owner, share, at, 'delete');
  }

  private async remoteOp(owner: string, share: string, at: string, op: 'mkdir' | 'delete'): Promise<void> {
    await this.deps.request<BodyOf<'fs_op_result'>>(owner, { kind: 'fs_op', reqId: randomUUID(), share, path: at, op });
  }

  /** Requests on your synced folders from friends (or yourself). */
  serve(from: string, body: HostRequest): Promise<void> {
    return this.host.serve(from, body);
  }

  private open(record: LinkRecord): void {
    const key = keyOf(record.owner, record.share);
    const link = new SyncLink(record, this.loadBase(key), {
      request: this.deps.request,
      selfName: this.deps.selfName,
      changed: () => this.publish(),
      events: (events) => this.deps.dispatch({ type: 'sync_events', events }),
      saveBase: (base) => this.saveBase(key, base),
      ...(this.deps.trash ? { trash: this.deps.trash } : {}),
      ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
      watchLocal: this.deps.watch !== false,
      index: this.index(record.localRoot),
      send: (body, opts) => void this.deps.send(body, opts),
      ...(this.deps.computerName ? { computerName: this.deps.computerName } : {}),
    });
    this.links.set(key, link);
    link.start();
  }

  private async close(link: SyncLink, dropBase: boolean): Promise<void> {
    this.links.delete(link.key);
    await link.stop();
    const file = this.baseFile(link.key);
    if (dropBase && file) rmSync(file, { force: true });
  }

  private baseFile(key: string): string | undefined {
    return this.file(path.join('base', `${createHash('sha1').update(key).digest('hex').slice(0, 20)}.json`));
  }

  private loadBase(key: string): Base {
    const file = this.baseFile(key);
    const saved = file ? (readJson(file) as { entries?: unknown } | undefined) : undefined;
    return new Map(Array.isArray(saved?.entries) ? (saved.entries as [string, BaseEntry][]).filter((e) => Array.isArray(e) && typeof e[0] === 'string' && e[1] && typeof e[1] === 'object') : []);
  }

  private saveBase(key: string, base: Base): void {
    const file = this.baseFile(key);
    if (file) writeJson(file, { entries: [...base] });
  }

  private save(): void {
    const file = this.file('links.json');
    if (file) writeJson(file, { links: [...this.links.values()].map((l) => l.record) });
  }

  private publish(): void {
    this.deps.dispatch({ type: 'sync_links', links: [...this.links.values()].map((l) => l.view()) });
  }

  async stop(): Promise<void> {
    await Promise.all([...this.links.values()].map((l) => l.stop()));
    await this.own.stop();
    await this.host.stop();
  }
}
