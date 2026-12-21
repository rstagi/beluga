import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { MAX_ENV_SEND_BYTES, MAX_ENV_SEND_FILES } from '../shared/env-send.js';
import { originOf, readForSending, refusedEnvPath, sameRepoKey, sendableEnvFiles } from './env-send.js';

/**
 * The same .env files on every device of yours with the app (BLG-1418). Each device keeps, for the
 * projects it has, each env file's hash with when and on which device it last changed; your devices
 * swap that list on every device-set sync (machines.ts, every 30 s and on a change) and the newest
 * wins, both ways, with no ask. A file's bytes go only to a device that last said another hash.
 * A file removed on one device is removed on the others.
 *
 * Projects match across devices by their origin (else, with none, by name), and only a project's
 * main folder is written: its new worktrees copy the files from there as always (env.ts).
 *
 * Headless computers keep the ask (env-send.ts): only your Macs and PCs with the app sync this way,
 * and only while Your Devices Keep the Same .env Files and Variables is on. Never what env-send.ts
 * refuses (keys, certificates, .ssh, .aws, ~/.beluga, links), checked on both sides. Values are never
 * logged: names and counts only. Never to a phone.
 *
 * Kept in ~/.beluga/env-sync.json (0600, hashes only).
 */

/** At most this much file data in one sync; what's left goes in the next. */
const MAX_FRAME_DATA = 2 * 1024 * 1024;
const MAX_ENTRIES = 2_000;
/** A scan this recent is used again (a sync both ways, several devices at once): git lists every project's files. */
const RESCAN_MS = 15_000;

const at = z.number().int().min(0);
const by = z.string().max(64);
const name = z.string().max(64);
const hash = z.string().regex(/^[0-9a-f]{32}$/);

const WireFile = z.object({
  project: z.string().min(1).max(500).refine((p) => !p.includes('\n')),
  path: z.string().min(1).max(500),
  at,
  by,
  name,
  /** None: removed there. */
  hash: hash.optional(),
  /** The file's bytes, base64, when the other side said another hash. */
  data: z.string().max(Math.ceil((MAX_ENV_SEND_BYTES * 4) / 3) + 4).optional(),
});

/** What a device of yours says of your env files in a sync (MachineSync.envFiles). */
export const EnvFrame = z.object({ files: z.array(WireFile).max(MAX_ENTRIES) });
export type EnvFrame = z.infer<typeof EnvFrame>;

const Stamp = z.object({ at, by, name, hash: hash.optional() });
type Stamp = z.infer<typeof Stamp>;

const Ledger = z.object({
  v: z.literal(1),
  /** Each env file (project key, newline, path) with its newest change. */
  files: z.record(z.string(), Stamp).default({}),
  /** Each file's hash as last seen here, to tell a change made here. */
  base: z.record(z.string(), hash).default({}),
  /** What each device last said it has (its hash, '' for none): bytes go only where it differs. */
  told: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** When each device was last heard from (this device's clock). */
  seen: z.record(z.string(), z.number()).default({}),
});
type Ledger = z.infer<typeof Ledger>;

export interface EnvSyncProject {
  readonly name: string;
  readonly root: string;
}

export interface EnvSyncDeps {
  readonly file: string;
  readonly projects: () => readonly EnvSyncProject[];
  /** Your Devices Keep the Same .env Files and Variables (the sameEnvOnDevices setting). */
  readonly on: () => boolean;
  readonly origin?: (root: string) => Promise<string | undefined>;
  /** Where nothing is ever read from or written to (~/.beluga). */
  readonly home?: string;
  /** Where a file a sync replaced or removed here is kept, once, never sent (~/.beluga/env-replaced). */
  readonly replaced?: string;
  readonly now?: () => number;
  /** Names and counts only: a value never reaches it. */
  readonly log?: (line: string) => void;
}

export interface EnvSyncPeer {
  readonly id: string;
  readonly name: string;
}

const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex').slice(0, 32);
const keyOf = (project: string, rel: string): string => `${project}\n${rel}`;
const split = (key: string): { project: string; path: string } => {
  const i = key.indexOf('\n');
  return { project: key.slice(0, i), path: key.slice(i + 1) };
};
/** `a` is newer than `b`: later, or at the same time from the larger device id (every device picks the same). */
const newer = (a: Stamp, b: Stamp | undefined): boolean => !b || a.at > b.at || (a.at === b.at && a.by > b.by);

/** A project's key on every device: its origin, else (none) its name. */
export async function projectKey(p: EnvSyncProject, origin: (root: string) => Promise<string | undefined> = originOf): Promise<string> {
  const remote = await origin(p.root).catch(() => undefined);
  return remote ? `git:${sameRepoKey(remote)}` : `name:${p.name.trim().toLowerCase()}`;
}

/** `dir` is `top` or inside it. */
const inside = (top: string, dir: string): boolean => dir === top || dir.startsWith(top + path.sep);

async function nearestThere(dir: string): Promise<string> {
  let at = dir;
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/**
 * Write a synced env file into a project folder, over the one there only when that's a plain file
 * (never a link): a 0600 temp file renamed into place. Refused paths, and anything leading outside
 * the folder or into ~/.beluga, are left alone. → whether it was written.
 */
export async function writeSyncedEnv(root: string, rel: string, bytes: Buffer, home = path.join(os.homedir(), '.beluga')): Promise<boolean> {
  if (refusedEnvPath(rel) || bytes.length > MAX_ENV_SEND_BYTES || !existsSync(root)) return false;
  const top = await realpath(root);
  const beluga = await realpath(home).catch(() => home);
  if (inside(beluga, top)) return false;
  const target = path.join(top, rel);
  if (!inside(top, await realpath(await nearestThere(path.dirname(target))))) return false;
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  if (!inside(top, await realpath(path.dirname(target)))) return false;
  const there = await lstat(target).catch(() => undefined);
  if (there && !there.isFile()) return false;
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.beluga-${randomUUID().slice(0, 8)}`);
  const handle = await open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  try {
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return true;
}

/** Remove a synced env file from a project folder: only a plain file inside it. → whether it went. */
export async function removeSyncedEnv(root: string, rel: string): Promise<boolean> {
  if (refusedEnvPath(rel) || !existsSync(root)) return false;
  const top = await realpath(root);
  const target = path.join(top, rel);
  const there = await lstat(target).catch(() => undefined);
  if (!there?.isFile()) return false;
  if (!inside(top, await realpath(path.dirname(target)))) return false;
  await unlink(target);
  return true;
}

interface Local {
  /** Project key → its folder here (the first project with that key). */
  readonly roots: ReadonlyMap<string, string>;
  /** File key → its bytes (base64) and hash, as they are now. */
  readonly data: ReadonlyMap<string, { readonly data: string; readonly hash: string }>;
}

export class EnvSync {
  private ledger: Ledger;
  private local: Local = { roots: new Map(), data: new Map() };
  private scanned = 0;
  private scanning?: Promise<void>;
  /** One merge or scan at a time: they write the same folders and ledger. */
  private queue: Promise<unknown> = Promise.resolve();

  private self: () => EnvSyncPeer = () => ({ id: 'here', name: 'this device' });

  constructor(private readonly deps: EnvSyncDeps) {
    const parsed = Ledger.safeParse(readJson(deps.file));
    this.ledger = parsed.success ? parsed.data : Ledger.parse({ v: 1 });
  }

  /** Which device this is, for the changes made here (machines.ts, once its keys are known). */
  start(self: () => EnvSyncPeer): void {
    this.self = self;
  }

  on(): boolean {
    return this.deps.on();
  }

  /** What this device says to `peer`: every env file with when and where it changed, and the bytes it lacks. */
  async frame(peer: Pick<EnvSyncPeer, 'id'>): Promise<EnvFrame | undefined> {
    if (!this.on()) return undefined;
    await this.refresh();
    const told = this.ledger.told[peer.id] ?? {};
    let budget = MAX_FRAME_DATA;
    const files: EnvFrame['files'] = [];
    for (const [key, s] of Object.entries(this.ledger.files)) {
      const { project, path: rel } = split(key);
      if (!this.local.roots.has(project) || refusedEnvPath(rel)) continue;
      const here = s.hash ? this.local.data.get(key) : undefined;
      const send = here && here.hash === s.hash && told[key] !== s.hash && here.data.length <= budget;
      if (send) budget -= here.data.length;
      files.push({ project, path: rel, at: s.at, by: s.by, name: s.name, ...(s.hash ? { hash: s.hash } : {}), ...(send ? { data: here.data } : {}) });
      if (files.length >= MAX_ENTRIES) break;
    }
    return { files };
  }

  /** Take what `peer` said: newer files are written here (or removed). → how many changed here. */
  merge(peer: EnvSyncPeer, raw: unknown): Promise<number> {
    const run = this.queue.then(() => this.mergeNow(peer, raw));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** A device was forgotten: nothing more is kept of it. */
  forget(id: string): void {
    if (!(id in this.ledger.told) && !(id in this.ledger.seen)) return;
    const { [id]: _t, ...told } = this.ledger.told;
    const { [id]: _s, ...seen } = this.ledger.seen;
    this.ledger = { ...this.ledger, told, seen };
    this.save();
  }

  /** Look at this device's env files now: a change made here is stamped. */
  refresh(force = false): Promise<void> {
    if (!force && this.scanning) return this.scanning;
    if (!force && Date.now() - this.scanned < RESCAN_MS) return Promise.resolve();
    const run = this.queue.then(() => this.scan());
    this.queue = run.catch(() => undefined);
    this.scanning = run.finally(() => {
      this.scanning = undefined;
    });
    return this.scanning;
  }

  // ---- inside

  private async scan(): Promise<void> {
    const origin = this.deps.origin ?? originOf;
    const roots = new Map<string, string>();
    for (const p of this.deps.projects()) {
      // A folder that isn't there now (a disk not plugged in) says nothing: its files aren't removed.
      if (!existsSync(p.root)) continue;
      const key = await projectKey(p, origin);
      if (!roots.has(key)) roots.set(key, p.root);
    }
    const data = new Map<string, { data: string; hash: string }>();
    for (const [project, root] of roots) {
      const files = (await sendableEnvFiles(root).catch(() => [] as string[])).slice(0, MAX_ENV_SEND_FILES);
      for (const f of await readForSending(root, files, this.deps.home).catch(() => [])) data.set(keyOf(project, f.path), { data: f.data, hash: hashOf(Buffer.from(f.data, 'base64')) });
    }
    this.local = { roots, data };
    this.scanned = Date.now();
    this.noteLocal();
  }

  /** What changed here since last seen gets a new stamp from this device. */
  private noteLocal(): void {
    const self = this.self();
    let next = this.ledger;
    const stamp = (key: string, h: string | undefined): void => {
      const base = { ...next.base };
      if (h) base[key] = h;
      else delete base[key];
      next = { ...next, base, files: { ...next.files, [key]: { at: this.stampAfter(next, next.files[key]?.at), by: self.id, name: self.name, ...(h ? { hash: h } : {}) } } };
    };
    for (const [key, f] of this.local.data) if (next.base[key] !== f.hash) stamp(key, f.hash);
    // Seen here before and gone now (in a project that's here): removed here.
    for (const key of Object.keys(next.base)) if (this.local.roots.has(split(key).project) && !this.local.data.has(key)) stamp(key, undefined);
    if (next === this.ledger) return;
    this.ledger = next;
    this.save();
  }

  private async mergeNow(peer: EnvSyncPeer, raw: unknown): Promise<number> {
    if (!this.on()) return 0;
    const parsed = EnvFrame.safeParse(raw);
    if (!parsed.success) return 0;
    if (Date.now() - this.scanned >= RESCAN_MS) await this.scan();
    const told: Record<string, string> = {};
    const took: string[] = [];
    for (const theirs of parsed.data.files) {
      if (refusedEnvPath(theirs.path)) continue;
      const key = keyOf(theirs.project, theirs.path);
      told[key] = theirs.hash ?? '';
      const root = this.local.roots.get(theirs.project);
      if (!root) continue;
      const ours = this.ledger.files[key];
      if (!newer(theirs, ours)) continue;
      const stamp: Stamp = { at: theirs.at, by: theirs.by, name: theirs.name, ...(theirs.hash ? { hash: theirs.hash } : {}) };
      const here = this.local.data.get(key);
      if (here && here.hash !== theirs.hash) await this.keepReplaced(theirs.project, theirs.path, here.data);
      if (theirs.hash && here?.hash !== theirs.hash) {
        // The bytes come once it knows this device lacks them.
        if (!theirs.data) continue;
        const bytes = Buffer.from(theirs.data, 'base64');
        if (hashOf(bytes) !== theirs.hash) continue;
        const ok = await writeSyncedEnv(root, theirs.path, bytes, this.deps.home).catch((err: unknown) => {
          this.deps.log?.(`env-sync: couldn't write ${theirs.path} from ${peer.name}: ${err instanceof Error ? err.message : 'refused'}`);
          return false;
        });
        if (!ok) continue;
        took.push(theirs.path);
      } else if (!theirs.hash && here) {
        const gone = await removeSyncedEnv(root, theirs.path).catch(() => false);
        if (!gone) continue;
        took.push(`${theirs.path} (removed)`);
      }
      const base = { ...this.ledger.base };
      if (theirs.hash) base[key] = theirs.hash;
      else delete base[key];
      this.ledger = { ...this.ledger, base, files: { ...this.ledger.files, [key]: stamp } };
    }
    this.ledger = { ...this.ledger, told: { ...this.ledger.told, [peer.id]: told }, seen: { ...this.ledger.seen, [peer.id]: this.now() } };
    this.save();
    if (took.length) {
      this.deps.log?.(`env-sync: took ${took.length} env file(s) from ${peer.name}: ${took.join(', ')}`);
      // What this device has now is what the next frame says.
      await this.scan();
    }
    return took.length;
  }

  /** A copy of what a sync replaces here, readable only by you, in case the newest wasn't the one you wanted. */
  private async keepReplaced(project: string, rel: string, data: string): Promise<void> {
    if (!this.deps.replaced) return;
    try {
      await mkdir(this.deps.replaced, { recursive: true, mode: 0o700 });
      const name = `${createHash('sha256').update(keyOf(project, rel)).digest('hex').slice(0, 12)}-${path.basename(rel)}`;
      const handle = await open(path.join(this.deps.replaced, name), 'w', 0o600);
      try {
        await handle.writeFile(Buffer.from(data, 'base64'));
      } finally {
        await handle.close();
      }
    } catch (err) {
      this.deps.log?.(`env-sync: couldn't keep a copy of ${rel}: ${err instanceof Error ? err.message : 'refused'}`);
    }
  }

  /** After the last stamp, and after this device last heard from any other. */
  private stampAfter(ledger: Ledger, previous = 0): number {
    return Math.max(this.now(), previous + 1, ...Object.values(ledger.seen).map((t) => t + 1));
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private save(): void {
    try {
      writeJson(this.deps.file, this.ledger);
    } catch (err) {
      this.deps.log?.(`env-sync: couldn't keep its list: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
