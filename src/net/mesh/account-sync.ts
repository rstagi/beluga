import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Your computers keep each other in step (BLG-1482), with no server and no main one: each holds
 * everything, and two that meet find what either is missing and fill it in, store by store. It is
 * the same whether they meet directly, through a friend's Mac (a relayed link) or late (a sealed
 * update a friend kept), and whether a friend was online meanwhile or not.
 *
 * A store (direct messages, reads, friends, groups, team-ups, shares, …) says, for every key it has,
 * a short version of what it holds there: equal state, equal version. Finding the gaps costs little
 * when little differs:
 *
 *   sum   one digest of the whole store          equal: nothing more is said
 *   bkt   a digest per bucket of keys (64)       only differing buckets go on
 *   keys  every key's version in those buckets   each side sends what the other lacks or has older
 *   items the items themselves                   the store merges them (idempotent, any order)
 *
 * A change made here goes out at once as `items` to every computer linked now. Merging is the
 * store's: a store's items must merge the same whichever order they come in and however often
 * (append-only by id, last writer by a clock, a union with tombstones), so the computers converge.
 */

export interface SyncStore {
  /** Its name on the wire (lower case, digits and dashes). */
  readonly name: string;
  /** Every key with a short version of what this computer holds for it. */
  versions(): ReadonlyMap<string, string>;
  /** What this computer has for these keys (unknown keys are left out). */
  items(keys: readonly string[]): unknown[];
  /** Items from another computer of yours: check each one and merge it. */
  take(items: readonly unknown[], from: string): void;
}

const NAME = z.string().regex(/^[a-z0-9-]{1,40}$/);
const VERSION = z.string().min(1).max(80);
const KEY = z.string().min(1).max(300);
const BUCKETS = 64;
/** Items per frame stop growing past this many bytes of JSON (a frame's limit is 2 MB). */
const FRAME_BYTES = 384 * 1024;
const MAX_KEYS = 20_000;

export const SyncFrame = z.discriminatedUnion('k', [
  z.object({ k: z.literal('sum'), s: NAME, h: VERSION }),
  z.object({ k: z.literal('bkt'), s: NAME, b: z.record(z.string().regex(/^\d{1,2}$/), VERSION) }),
  z.object({ k: z.literal('keys'), s: NAME, b: z.array(z.number().int().min(0).max(BUCKETS - 1)).max(BUCKETS), v: z.record(KEY, VERSION), ask: z.boolean() }),
  z.object({ k: z.literal('items'), s: NAME, items: z.array(z.unknown()).max(5_000) }),
]);
export type SyncFrame = z.infer<typeof SyncFrame>;

export interface AccountSyncOptions {
  /** Send a frame to another computer of yours (a link key, as `peerUp` named it). */
  readonly send: (peer: string, frame: SyncFrame) => void;
  /** Something went wrong with one store's items (recorded, never thrown). */
  readonly onError?: (store: string, err: unknown) => void;
  /** A store changed here (`changed`): for a computer of yours that's away (sealed updates, held-updates.ts). */
  readonly onChange?: (store: string, keys: readonly string[] | undefined) => void;
}

const bucketOf = (key: string): number => createHash('sha256').update(key).digest()[0]! % BUCKETS;

interface Digests {
  readonly whole: string;
  readonly buckets: ReadonlyMap<number, string>;
  readonly versions: ReadonlyMap<string, string>;
}

function digestsOf(versions: ReadonlyMap<string, string>): Digests {
  const byBucket = new Map<number, string[]>();
  for (const [key, v] of versions) {
    const b = bucketOf(key);
    const list = byBucket.get(b) ?? [];
    list.push(`${key}\u0000${v}`);
    byBucket.set(b, list);
  }
  const buckets = new Map<number, string>();
  for (const [b, list] of byBucket) buckets.set(b, createHash('sha256').update(list.sort().join('\u0001')).digest('base64url').slice(0, 22));
  const whole = createHash('sha256')
    .update([...buckets].sort((x, y) => x[0] - y[0]).map(([b, h]) => `${b}:${h}`).join(','))
    .digest('base64url')
    .slice(0, 22);
  return { whole: versions.size ? whole : 'empty', buckets, versions };
}

export class AccountSync {
  private readonly stores = new Map<string, SyncStore>();
  private readonly peers = new Set<string>();
  private readonly cache = new Map<string, Digests>();

  constructor(private readonly opts: AccountSyncOptions) {}

  /** Keep a store in step with your other computers. */
  add(store: SyncStore): () => void {
    NAME.parse(store.name);
    this.stores.set(store.name, store);
    this.cache.delete(store.name);
    for (const peer of this.peers) this.sendSum(peer, store.name);
    return () => {
      if (this.stores.get(store.name) !== store) return;
      this.stores.delete(store.name);
      this.cache.delete(store.name);
    };
  }

  has(name: string): boolean {
    return this.stores.has(name);
  }

  /** A link to another computer of yours came up: compare everything. */
  peerUp(peer: string): void {
    this.peers.add(peer);
    for (const name of this.stores.keys()) this.sendSum(peer, name);
  }

  peerDown(peer: string): void {
    this.peers.delete(peer);
  }

  linked(): readonly string[] {
    return [...this.peers];
  }

  /**
   * Something changed here: `keys` go to every computer linked now at once (none named: they
   * compare digests). A store that changed on its own (a merge it took) says so the same way.
   */
  changed(name: string, keys?: readonly string[]): void {
    this.cache.delete(name);
    if (this.stores.has(name)) this.opts.onChange?.(name, keys);
    const store = this.stores.get(name);
    if (!store || !this.peers.size) return;
    if (!keys?.length) {
      for (const peer of this.peers) this.sendSum(peer, name);
      return;
    }
    const items = this.safely(name, () => store.items(keys)) ?? [];
    for (const peer of this.peers) this.sendItems(peer, name, items);
  }

  /** Compare again with everyone (now and then, and after a computer woke up). */
  tick(): void {
    for (const peer of this.peers) for (const name of this.stores.keys()) this.sendSum(peer, name);
  }

  /** What one store has for these keys (to seal for a computer of yours that's away). */
  itemsOf(name: string, keys: readonly string[]): unknown[] {
    const store = this.stores.get(name);
    return store ? (this.safely(name, () => store.items(keys)) ?? []) : [];
  }

  /** Items another computer of yours left sealed (held-updates.ts): merged as if they came over a link. */
  takeItems(name: string, items: readonly unknown[], from: string): void {
    const store = this.stores.get(name);
    if (!store || !items.length) return;
    this.safely(name, () => store.take(items, from));
    this.cache.delete(name);
  }

  /** The digest of one store as it is here (tests, and what a friend's copy is compared with). */
  digest(name: string): string | undefined {
    return this.stores.has(name) ? this.digests(name).whole : undefined;
  }

  /** A frame from another computer of yours; anything malformed or about a store this one doesn't keep is let go. */
  handle(peer: string, raw: unknown): void {
    const parsed = SyncFrame.safeParse(raw);
    if (!parsed.success) return;
    const frame = parsed.data;
    const store = this.stores.get(frame.s);
    if (!store) return;
    switch (frame.k) {
      case 'sum':
        if (frame.h !== this.digests(frame.s).whole) this.opts.send(peer, { k: 'bkt', s: frame.s, b: Object.fromEntries([...this.digests(frame.s).buckets].map(([b, h]) => [String(b), h])) });
        return;
      case 'bkt': {
        const mine = this.digests(frame.s).buckets;
        const differ = new Set<number>();
        for (let b = 0; b < BUCKETS; b++) if ((mine.get(b) ?? '') !== (frame.b[String(b)] ?? '')) differ.add(b);
        if (differ.size) this.sendKeys(peer, frame.s, [...differ], true);
        return;
      }
      case 'keys': {
        const buckets = new Set(frame.b);
        const { versions } = this.digests(frame.s);
        const send: string[] = [];
        for (const [key, v] of versions) if (buckets.has(bucketOf(key)) && frame.v[key] !== v) send.push(key);
        if (send.length) this.sendItems(peer, frame.s, this.safely(frame.s, () => store.items(send)) ?? []);
        if (frame.ask) this.sendKeys(peer, frame.s, frame.b, false);
        return;
      }
      case 'items':
        if (!frame.items.length) return;
        this.safely(frame.s, () => store.take(frame.items, peer));
        this.cache.delete(frame.s);
        return;
      default:
    }
  }

  private digests(name: string): Digests {
    let d = this.cache.get(name);
    if (!d) {
      const store = this.stores.get(name);
      d = digestsOf(store ? (this.safely(name, () => store.versions()) ?? new Map()) : new Map());
      this.cache.set(name, d);
    }
    return d;
  }

  private sendSum(peer: string, name: string): void {
    this.opts.send(peer, { k: 'sum', s: name, h: this.digests(name).whole });
  }

  private sendKeys(peer: string, name: string, buckets: readonly number[], ask: boolean): void {
    const wanted = new Set(buckets);
    const v: Record<string, string> = {};
    let n = 0;
    let bytes = 0;
    for (const [key, version] of this.digests(name).versions) {
      if (!wanted.has(bucketOf(key))) continue;
      // Within a frame's limit (a store with many keys, BLG-1483): what's left out is sent as missing, and merged once.
      bytes += key.length + version.length + 6;
      if (++n > MAX_KEYS || bytes > FRAME_BYTES * 3) break;
      v[key] = version;
    }
    this.opts.send(peer, { k: 'keys', s: name, b: [...wanted], v, ask });
  }

  private sendItems(peer: string, name: string, items: readonly unknown[]): void {
    let batch: unknown[] = [];
    let bytes = 0;
    for (const item of items) {
      const size = JSON.stringify(item)?.length ?? 0;
      if (batch.length && (bytes + size > FRAME_BYTES || batch.length >= 5_000)) {
        this.opts.send(peer, { k: 'items', s: name, items: batch });
        batch = [];
        bytes = 0;
      }
      if (size > FRAME_BYTES * 4) continue;
      batch.push(item);
      bytes += size;
    }
    if (batch.length) this.opts.send(peer, { k: 'items', s: name, items: batch });
  }

  private safely<T>(name: string, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (err) {
      this.opts.onError?.(name, err);
      return undefined;
    }
  }
}
