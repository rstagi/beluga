import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';

/**
 * Your shared folders as your account has them (BLG-1485): one ledger, kept in step between your
 * computers (net/mesh/account-sync.ts, store `shares`), so a share is the person's, not one
 * computer's. Two kinds of entry:
 *
 *   s:<id>           the share: its name for people, read-only or synced, whether your agent may
 *                    edit it, who sees it. The same on every computer; friends hear it as one share.
 *   p:<id>@<device>  a computer of yours that keeps it, and in which folder there. Only between your
 *                    own computers: never sent to a friend.
 *
 * Each entry is last-writer-wins by (at, by), and removals stay as tombstones, so the computers end
 * up the same whatever order they hear things in. A share's id is given once, when it's made, and
 * never changes (its folder can move, another computer can keep it elsewhere). Two computers that
 * made a share of the same id while apart: the one made first keeps it, and the other computer
 * gives its own share a new id (`born` tells them apart).
 *
 * Saved in `~/.beluga/sync/share-ledger.json`. Before this computer knows its address on the
 * network, its entries are written as `here` and take the address once the network starts.
 */

/** This computer, until it knows its address on the network. */
export const HERE = 'here';

const ID = z.string().regex(/^[\w.-]{1,64}$/);
const DEVICE = z.string().regex(/^[\w-]{1,130}$/).refine((d) => d !== HERE);
const PEER = z.string().min(1).max(200);
const AT = z.number().int().min(0);

const ShareItem = z.object({
  k: z.literal('s'),
  id: ID,
  label: z.string().max(200),
  sync: z.boolean(),
  writable: z.boolean(),
  private: z.boolean(),
  allowed: z.array(PEER).max(500),
  /** When and by which computer the share was made: never changes. */
  born: AT,
  maker: DEVICE,
  at: AT,
  by: DEVICE,
  gone: z.literal(true).optional(),
});

const PlaceItem = z.object({
  k: z.literal('p'),
  id: ID,
  device: DEVICE,
  root: z.string().min(1).max(4096),
  /** That computer's name, for what it does ("a conflict on Studio"). */
  host: z.string().max(200),
  born: AT,
  maker: DEVICE,
  at: AT,
  by: DEVICE,
  gone: z.literal(true).optional(),
});

/** Entries as kept here (this computer may still be `here` in one, until it knows its address). */
export type ShareEntry = Readonly<z.infer<typeof ShareItem>>;
export type PlaceEntry = Readonly<z.infer<typeof PlaceItem>>;
type Entry = ShareEntry | PlaceEntry;

/** What a share says, as it's made or changed here. */
export interface ShareInput {
  readonly label: string;
  readonly sync: boolean;
  readonly writable: boolean;
  readonly private: boolean;
  readonly allowed: readonly string[];
}

/** A folder you shared before shares were your account's (shared-folders.json). */
export interface LegacyShare {
  readonly root: string;
  readonly writable: boolean;
  readonly sync?: boolean;
  readonly only?: readonly string[];
}

/** A share kept on this computer: what it is, and where it is here. */
export interface HeldHere {
  readonly share: ShareEntry;
  readonly root: string;
}

/** A computer of yours that keeps a share. */
export interface Holder {
  readonly device: string;
  readonly root: string;
  readonly host: string;
}

const keyOf = (e: Entry): string => (e.k === 's' ? `s:${e.id}` : `p:${e.id}@${e.device}`);
const sameBirth = (a: { born: number; maker: string }, b: { born: number; maker: string }): boolean => a.born === b.born && a.maker === b.maker;
/** a before b: earlier, then by computer. */
const before = (a: number, ad: string, b: number, bd: string): boolean => a < b || (a === b && ad < bd);

/** Does `a` replace `b` (the same key)? A share made first keeps its id; otherwise the later write. */
export function wins(a: Entry, b: Entry): boolean {
  if (a.k === 's' && b.k === 's' && !sameBirth(a, b)) return before(a.born, a.maker, b.born, b.maker);
  return before(b.at, b.by, a.at, a.by);
}

/** A share's id from its folder's name, as people see it (the room shows it): letters, digits, . _ -. */
export function slugOf(label: string): string {
  return label.replace(/[^\w.-]/g, '_').slice(0, 64) || 'share';
}

/** `base`, or `base-2`, `base-3`… the first one not taken. */
export function freeId(base: string, taken: (id: string) => boolean): string {
  if (!taken(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const id = `${base.slice(0, 58)}-${i}`;
    if (!taken(id)) return id;
  }
  return `${base.slice(0, 40)}-${createHash('sha1').update(String(Math.random())).digest('hex').slice(0, 12)}`;
}

export class ShareLedger {
  readonly name = 'shares';
  private readonly entries = new Map<string, Entry>();
  private me = HERE;
  private migrated = false;
  private lastAt = 0;
  private readonly listeners = new Set<(keys: readonly string[], remote: boolean) => void>();

  /** `file`: where it's saved (left out: kept in memory only, as in tests). */
  constructor(private readonly file?: string) {
    const saved = file ? (readJson(file) as { self?: unknown; migrated?: unknown; entries?: unknown } | undefined) : undefined;
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.self === 'string' && saved.self) this.me = saved.self;
    this.migrated = saved.migrated === true;
    for (const raw of Array.isArray(saved.entries) ? saved.entries : []) {
      const e = this.parseLocal(raw);
      if (e) this.entries.set(keyOf(e), e);
    }
  }

  /** This computer: its address on the network, or `here` until it knows it. */
  get self(): string {
    return this.me;
  }

  /** Told when entries change (`remote`: another computer of yours changed them). */
  onChange(fn: (keys: readonly string[], remote: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /**
   * This computer's address on the network: entries written before it was known (or under an
   * address it had before) are this computer's under it now.
   */
  bindSelf(device: string): void {
    if (device === this.me || !DEVICE.safeParse(device).success) return;
    const old = this.me;
    this.me = device;
    const swap = (d: string): string => (d === old || d === HERE ? device : d);
    const keys: string[] = [];
    for (const [key, e] of [...this.entries]) {
      const mine = e.by === old || e.by === HERE || e.maker === old || e.maker === HERE || (e.k === 'p' && (e.device === old || e.device === HERE));
      if (!mine) continue;
      const next: Entry = e.k === 'p' ? { ...e, device: swap(e.device), maker: swap(e.maker), by: swap(e.by) } : { ...e, maker: swap(e.maker), by: swap(e.by) };
      this.entries.delete(key);
      this.entries.set(keyOf(next), next);
      keys.push(keyOf(next));
    }
    this.save();
    if (keys.length) this.emit(keys, false);
  }

  // ---------------------------------------------------------------- reading

  /** A share, alive. */
  get(id: string): ShareEntry | undefined {
    const e = this.entries.get(`s:${id}`);
    return e?.k === 's' && !e.gone ? e : undefined;
  }

  /** Every share alive. */
  shares(): ShareEntry[] {
    return [...this.entries.values()].filter((e): e is ShareEntry => e.k === 's' && !e.gone);
  }

  /** Every share, stopped ones too (what friends were last told of each). */
  all(): ShareEntry[] {
    return [...this.entries.values()].filter((e): e is ShareEntry => e.k === 's');
  }

  /** The computers that keep a share now (an id of a share made elsewhere at the same time doesn't count). */
  holders(id: string): Holder[] {
    const share = this.get(id);
    if (!share) return [];
    return [...this.entries.values()]
      .filter((e): e is PlaceEntry => e.k === 'p' && e.id === id && !e.gone && sameBirth(e, share))
      .map((e) => ({ device: e.device, root: e.root, host: e.host }))
      .sort((a, b) => (a.device < b.device ? -1 : a.device > b.device ? 1 : 0));
  }

  /** The shares this computer keeps, and where. */
  here(): HeldHere[] {
    return this.shares().flatMap((share) => {
      const p = this.entries.get(`p:${share.id}@${this.me}`);
      return p?.k === 'p' && !p.gone && sameBirth(p, share) ? [{ share, root: p.root }] : [];
    });
  }

  /** Does this computer keep this share? */
  isHere(id: string): boolean {
    return this.holders(id).some((h) => h.device === this.me);
  }

  /** The share this computer keeps (or kept, before it was stopped) at `root`: sharing it again goes on under the same id. */
  idAt(root: string): string | undefined {
    const want = path.resolve(root);
    let found: PlaceEntry | undefined;
    for (const e of this.entries.values()) {
      if (e.k !== 'p' || e.device !== this.me || path.resolve(e.root) !== want) continue;
      const share = this.entries.get(`s:${e.id}`);
      if (share?.k !== 's' || !sameBirth(share, e)) continue;
      if (!found || before(found.at, found.by, e.at, e.by)) found = e;
    }
    return found?.id;
  }

  /** Is this id any share's, alive or stopped? */
  has(id: string): boolean {
    return this.entries.has(`s:${id}`);
  }

  // ---------------------------------------------------------------- changing, here

  /**
   * Share a folder of this computer, or change how it's shared: `id` (one already in the ledger) or
   * a new one from its name, never one used before. → the share's id.
   */
  put(input: ShareInput, root: string, host: string, opts: { id?: string; taken?: (id: string) => boolean } = {}): string {
    const was = opts.id ? this.entries.get(`s:${opts.id}`) : undefined;
    const id = was?.id ?? freeId(slugOf(input.label), (x) => this.has(x) || Boolean(opts.taken?.(x)));
    const at = this.next(was?.at);
    const birth = was?.k === 's' ? { born: was.born, maker: was.maker } : { born: at, maker: this.me };
    const share: ShareEntry = { k: 's', id, label: input.label.slice(0, 200), sync: input.sync, writable: input.writable, private: input.private, allowed: [...input.allowed].slice(0, 500), ...birth, at, by: this.me };
    const place: PlaceEntry = { k: 'p', id, device: this.me, root: path.resolve(root), host: host.slice(0, 200), ...birth, at: this.next(at), by: this.me };
    this.write([share, place]);
    return id;
  }

  /** Stop sharing it, on every computer of yours. */
  remove(id: string): boolean {
    const share = this.entries.get(`s:${id}`);
    if (share?.k !== 's' || share.gone) return false;
    const gone: Entry[] = [{ ...share, at: this.next(share.at), by: this.me, gone: true }];
    for (const e of this.entries.values()) if (e.k === 'p' && e.id === id && !e.gone) gone.push({ ...e, at: this.next(e.at), by: this.me, gone: true });
    this.write(gone);
    return true;
  }

  /** Keep a share on this computer too, in `root`. */
  place(id: string, root: string, host: string): void {
    const share = this.get(id);
    if (!share) throw new Error('That folder isn’t shared any more');
    const was = this.entries.get(`p:${id}@${this.me}`);
    this.write([{ k: 'p', id, device: this.me, root: path.resolve(root), host: host.slice(0, 200), born: share.born, maker: share.maker, at: this.next(was?.at), by: this.me }]);
  }

  /** Stop keeping a share on this computer (your other computers still do). */
  unplace(id: string): boolean {
    const was = this.entries.get(`p:${id}@${this.me}`);
    if (was?.k !== 'p' || was.gone) return false;
    this.write([{ ...was, at: this.next(was.at), by: this.me, gone: true }]);
    return true;
  }

  /**
   * The folders you shared before shares were your account's (shared-folders.json), once: each gets
   * the id it had (its folder's name, the first free one in the order they were shared again), so a
   * friend's link to it and their copy go on as they were. `taken`: names in use here already.
   */
  migrate(legacy: readonly LegacyShare[], taken: ReadonlySet<string>, hostName: () => string, exists: (root: string) => boolean): boolean {
    if (this.migrated) return false;
    const host = legacy.length ? hostName() : '';
    this.migrated = true;
    const used = new Set(taken);
    // Those still there first: they took their names in this order when Beluga started.
    const order = [...legacy.filter((f) => exists(f.root)), ...legacy.filter((f) => !exists(f.root))];
    const out: Entry[] = [];
    for (const f of order) {
      const root = path.resolve(f.root);
      if (this.idAt(root)) continue;
      const label = path.basename(root) || 'share';
      const id = freeId(slugOf(label), (x) => used.has(x) || this.has(x));
      used.add(id);
      const at = this.next();
      // Born at 0: a folder shared before this keeps its id over one made since on another computer.
      const birth = { born: 0, maker: this.me };
      out.push({ k: 's', id, label, sync: Boolean(f.sync), writable: f.writable, private: Boolean(f.only?.length), allowed: [...(f.only ?? [])], ...birth, at, by: this.me });
      out.push({ k: 'p', id, device: this.me, root, host: host.slice(0, 200), ...birth, at: this.next(at), by: this.me });
    }
    if (out.length) this.write(out);
    else this.save();
    return true;
  }

  // ---------------------------------------------------------------- in step with your other computers (SyncStore)

  versions(): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const [key, e] of this.entries) {
      if (e.by === HERE || e.maker === HERE) continue;
      out.set(key, createHash('sha256').update(`${e.at}|${e.by}|${e.born}|${e.maker}|${e.gone ? 1 : 0}`).digest('base64url').slice(0, 22));
    }
    return out;
  }

  items(keys: readonly string[]): unknown[] {
    return keys.map((k) => this.entries.get(k)).filter((e): e is Entry => Boolean(e) && e!.by !== HERE && e!.maker !== HERE);
  }

  take(items: readonly unknown[], _from: string): void {
    const changed: string[] = [];
    const ours: Entry[] = [];
    for (const raw of items) {
      const parsed = raw && typeof raw === 'object' && (raw as { k?: unknown }).k === 'p' ? PlaceItem.safeParse(raw) : ShareItem.safeParse(raw);
      if (!parsed.success) continue;
      const e = parsed.data as Entry;
      const key = keyOf(e);
      const cur = this.entries.get(key);
      if (cur && !wins(e, cur)) continue;
      // Our own share lost its id to one made first elsewhere: ours goes on under a new id.
      if (cur?.k === 's' && e.k === 's' && cur.maker === this.me && !sameBirth(cur, e)) ours.push(...this.renamed(cur));
      this.entries.set(key, e);
      changed.push(key);
    }
    if (ours.length) {
      for (const e of ours) this.entries.set(keyOf(e), e);
      this.save();
      this.emit(ours.map(keyOf), false);
    }
    if (!changed.length) return;
    this.lastAt = Math.max(this.lastAt, ...changed.map((k) => this.entries.get(k)!.at));
    this.save();
    this.emit(changed, true);
  }

  /** This computer's share `cur` under a new id (its old one went to a share made first), with its placement here. */
  private renamed(cur: ShareEntry): Entry[] {
    const id = freeId(slugOf(cur.label), (x) => x === cur.id || this.has(x));
    const at = this.next(cur.at);
    const share: ShareEntry = { ...cur, id, born: at, maker: this.me, at, by: this.me };
    const p = this.entries.get(`p:${cur.id}@${this.me}`);
    if (p?.k !== 'p' || !sameBirth(p, cur)) return [share];
    return [share, { ...p, id, born: at, maker: this.me, at: this.next(at), by: this.me }, { ...p, at: this.next(at), by: this.me, gone: true }];
  }

  // ---------------------------------------------------------------- inside

  /** A time later than anything this computer said, and than `after`. */
  private next(after = 0): number {
    this.lastAt = Math.max(Date.now(), this.lastAt + 1, after + 1);
    return this.lastAt;
  }

  private write(entries: readonly Entry[]): void {
    for (const e of entries) this.entries.set(keyOf(e), e);
    this.save();
    this.emit(entries.map(keyOf), false);
  }

  private emit(keys: readonly string[], remote: boolean): void {
    for (const fn of this.listeners) {
      try {
        fn(keys, remote);
      } catch {
        // One listener's trouble is its own.
      }
    }
  }

  /** An entry as saved here: this computer may still be `here` in it. */
  private parseLocal(raw: unknown): Entry | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const swap = (v: unknown): unknown => (v === HERE ? 'x' : v);
    const probe = { ...r, by: swap(r.by), maker: swap(r.maker), ...(r.k === 'p' ? { device: swap(r.device) } : {}) };
    const ok = r.k === 'p' ? PlaceItem.safeParse(probe).success : ShareItem.safeParse(probe).success;
    if (!ok) return undefined;
    this.lastAt = Math.max(this.lastAt, Number(r.at) || 0);
    return raw as Entry;
  }

  private save(): void {
    if (!this.file) return;
    try {
      writeJson(this.file, { self: this.me, migrated: this.migrated, entries: [...this.entries.values()] });
    } catch {
      // Best effort: it's in memory, and written again on the next change.
    }
  }
}
