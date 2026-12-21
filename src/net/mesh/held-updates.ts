import type { KeyObject } from 'node:crypto';
import path from 'node:path';
import type { KeyPair } from 'hyperdht';
import { z } from 'zod';
import { canonical, readJson, writeJson } from './files.js';
import { openSealedWith, sealTo, signWithAddress, verifyAddress } from './keys.js';
import { PeerIdSchema } from './schemas.js';

/**
 * Sealed updates (BLG-1483, opt-in): a computer of yours leaves what changed with a friend for
 * another computer of yours that's off, so it catches up even if the two are never on together.
 *
 *  - The friend says yes first, per friend (`holdUpdatesFor`, kept in held.json), and then says
 *    `account.hold` in its hello to that friend only.
 *  - Each update is sealed to the box key of the one computer it's for (its entry in your device
 *    list, signed by your account), signed by the address key of the computer that sent it, and
 *    numbered by it: the receiver opens only what a computer of its own account sent it, and
 *    drops one it took before.
 *  - The friend can't read or change them, keeps at most 4 MB per account (the oldest go first)
 *    for 7 days, and hands each one over once, to the computer it's for, on that computer's own link.
 *
 * What's inside is items of your stores (account-sync.ts), merged as if they came over a link.
 */

export const HELD_TTL_MS = 7 * 24 * 60 * 60_000;
export const HELD_MAX_BYTES = 4 * 1024 * 1024;
/** One update's items at most, before sealing. */
export const HELD_BUNDLE_BYTES = 256 * 1024;
/** Keys noted per computer away, per store, until they're sealed. */
const MAX_PENDING_KEYS = 5_000;
const MAX_SEEN = 2_000;
const LABEL = 'beluga-held-v1';

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const b64 = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9+/=_-]*$/);
const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const HeldUpdate = z.object({
  /** The computer it's for, and the one that sent it (addresses). */
  to: hex64,
  from: hex64,
  n: Ts,
  ts: Ts,
  box: z.object({ epk: b64(100), iv: b64(40), ct: b64(Math.ceil((HELD_BUNDLE_BYTES * 2) / 3) * 4), tag: b64(40) }),
  sig: b64(200),
});
export type HeldUpdate = z.infer<typeof HeldUpdate>;

const Payload = z.object({ s: z.string().regex(/^[a-z0-9-]{1,40}$/), items: z.array(z.unknown()).max(5_000) });
export type HeldPayload = z.infer<typeof Payload>;

const aadOf = (owner: string, u: Pick<HeldUpdate, 'from' | 'to' | 'n'>): string => `${LABEL}:${owner}:${u.from}:${u.to}:${u.n}`;
const signedText = (owner: string, u: Omit<HeldUpdate, 'sig'>): string => canonical({ owner, to: u.to, from: u.from, n: u.n, ts: u.ts, box: u.box });

/** Seal one update for another computer of yours (`toBox`: its box key), signed by this computer. */
export function sealUpdate(owner: string, from: KeyPair, to: string, toBox: string, n: number, payload: HeldPayload, ts = Date.now()): HeldUpdate {
  const head = { to, from: from.publicKey.toString('hex'), n, ts };
  const box = sealTo(toBox, Buffer.from(JSON.stringify(payload)), aadOf(owner, head));
  const unsigned = { ...head, box };
  return { ...unsigned, sig: signWithAddress(from, LABEL, signedText(owner, unsigned)) };
}

/** The sending computer signed it, as it is. */
export const signedBy = (owner: string, u: HeldUpdate): boolean => verifyAddress(u.from, LABEL, signedText(owner, u), u.sig);

export interface Opener {
  readonly owner: string;
  /** This computer's address and box key. */
  readonly me: string;
  readonly boxPrivate: KeyObject;
  readonly box: string;
  /** A computer of this account (another one, now in its list). */
  readonly sibling: (addr: string) => boolean;
  readonly now?: number;
}

/** What an update says, when it's for this computer, from one of yours, recent, and unchanged. */
export function openUpdate(o: Opener, u: HeldUpdate): HeldPayload | undefined {
  if (u.to !== o.me || !o.sibling(u.from) || (o.now ?? Date.now()) - u.ts > HELD_TTL_MS || !signedBy(o.owner, u)) return undefined;
  const plain = openSealedWith(o.boxPrivate, o.box, u.box, aadOf(o.owner, u));
  if (!plain) return undefined;
  try {
    const parsed = Payload.safeParse(JSON.parse(plain.toString('utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const sizeOf = (u: HeldUpdate): number => u.box.ct.length + 400;

const HoldFile = z.object({ v: z.literal(1), for: z.array(PeerIdSchema), held: z.record(z.string(), z.array(z.unknown())) });

/** What this Mac keeps for friends who asked it to (the holder's side), in held.json. */
export class HeldStore {
  private holdFor: Set<string>;
  private held: Map<string, HeldUpdate[]>;

  constructor(private readonly dir: string) {
    const parsed = HoldFile.safeParse(readJson(this.file));
    this.holdFor = new Set(parsed.success ? parsed.data.for : []);
    this.held = new Map(
      Object.entries(parsed.success ? parsed.data.held : {}).map(([owner, list]) => [owner, list.flatMap((raw) => {
        const u = HeldUpdate.safeParse(raw);
        return u.success ? [u.data] : [];
      })]),
    );
  }

  holdsFor(peerId: string): boolean {
    return this.holdFor.has(peerId);
  }

  /** Keep updates for this friend's computers, or stop (what's kept for them goes). → whether it changed. */
  setHoldFor(peerId: string, on: boolean): boolean {
    if (on === this.holdFor.has(peerId)) return false;
    if (on) this.holdFor.add(peerId);
    else {
      this.holdFor.delete(peerId);
      this.held.delete(peerId);
    }
    this.save();
    return true;
  }

  /** Bytes kept for one account now. */
  bytesFor(owner: string): number {
    return (this.held.get(owner) ?? []).reduce((n, u) => n + sizeOf(u), 0);
  }

  /**
   * An update from one of `owner`'s computers (`computers`: its addresses as this Mac knows them).
   * Kept when this Mac holds for them, it's signed by a computer of theirs for another, and it's
   * recent; past the cap, the oldest go. → whether it was kept.
   */
  put(owner: string, u: HeldUpdate, computers: readonly string[], now = Date.now()): boolean {
    if (!this.holdFor.has(owner) || !computers.includes(u.from) || !computers.includes(u.to) || u.from === u.to) return false;
    if (now - u.ts > HELD_TTL_MS || u.ts - now > HELD_TTL_MS || sizeOf(u) > HELD_MAX_BYTES || !signedBy(owner, u)) return false;
    const list = (this.held.get(owner) ?? []).filter((h) => now - h.ts <= HELD_TTL_MS && !(h.from === u.from && h.n === u.n));
    list.push(u);
    let bytes = list.reduce((n, h) => n + sizeOf(h), 0);
    while (bytes > HELD_MAX_BYTES && list.length) bytes -= sizeOf(list.shift()!);
    this.held.set(owner, list);
    this.save();
    return list.includes(u);
  }

  /** Everything kept for one computer: handed over once, then gone from here. */
  takeFor(owner: string, to: string, now = Date.now()): HeldUpdate[] {
    const list = this.held.get(owner) ?? [];
    const mine = list.filter((u) => u.to === to && now - u.ts <= HELD_TTL_MS);
    if (!mine.length && list.every((u) => now - u.ts <= HELD_TTL_MS)) return [];
    this.held.set(owner, list.filter((u) => u.to !== to && now - u.ts <= HELD_TTL_MS));
    this.save();
    return mine;
  }

  private get file(): string {
    return path.join(this.dir, 'held.json');
  }

  private save(): void {
    writeJson(this.file, { v: 1, for: [...this.holdFor], held: Object.fromEntries(this.held) });
  }
}

const SeenFile = z.object({ v: z.literal(1), n: Ts, seen: z.record(z.string(), z.array(Ts)) });

/**
 * This computer's side (held-io.json): the number its next update gets, what changed while each of
 * your other computers was away (in memory, sealed on the next round a friend is there to hold it),
 * and which updates it took from each of your computers (a copy handed over twice is dropped).
 */
export class HeldIo {
  private next: number;
  private seen: Map<string, number[]>;
  private readonly pending = new Map<string, Map<string, Set<string>>>();

  constructor(private readonly dir: string) {
    const parsed = SeenFile.safeParse(readJson(this.file));
    this.next = parsed.success ? parsed.data.n : 0;
    this.seen = new Map(parsed.success ? Object.entries(parsed.data.seen) : []);
  }

  /** These keys of a store changed while these computers were away. */
  note(store: string, keys: readonly string[], away: readonly string[]): void {
    for (const addr of away) {
      const stores = this.pending.get(addr) ?? new Map<string, Set<string>>();
      const set = stores.get(store) ?? new Set<string>();
      for (const k of keys) if (set.size < MAX_PENDING_KEYS) set.add(k);
      stores.set(store, set);
      this.pending.set(addr, stores);
    }
  }

  /** What waits for each computer away. */
  waiting(): ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> {
    return this.pending;
  }

  /** That computer is linked again (it compares for itself), or its updates were sealed. */
  clear(addr: string): void {
    this.pending.delete(addr);
  }

  /** The number for the next update this computer seals. */
  take(): number {
    const n = this.next++;
    this.save();
    return n;
  }

  /** An update from that computer not taken before: remembered now. → false for one taken already. */
  fresh(from: string, n: number): boolean {
    const list = this.seen.get(from) ?? [];
    if (list.includes(n)) return false;
    this.seen.set(from, [...list, n].sort((a, b) => a - b).slice(-MAX_SEEN));
    this.save();
    return true;
  }

  private get file(): string {
    return path.join(this.dir, 'held-io.json');
  }

  private save(): void {
    writeJson(this.file, { v: 1, n: this.next, seen: Object.fromEntries(this.seen) });
  }
}

/** Items of one store cut into payloads of at most HELD_BUNDLE_BYTES. */
export function bundles(store: string, items: readonly unknown[]): HeldPayload[] {
  const out: HeldPayload[] = [];
  let batch: unknown[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = JSON.stringify(item)?.length ?? 0;
    if (size > HELD_BUNDLE_BYTES) continue;
    if (batch.length && (bytes + size > HELD_BUNDLE_BYTES || batch.length >= 5_000)) {
      out.push({ s: store, items: batch });
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) out.push({ s: store, items: batch });
  return out;
}
