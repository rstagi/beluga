import { createHash } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJson } from './files.js';
import { type Card, verifyCard } from './keys.js';
import { CardSchema, NameSchema } from './schemas.js';

/** Your friends on the Beluga network, kept in ~/.beluga/friends.json (readable only by you). */

export const FriendRecord = z.object({
  peerId: z.string(),
  /** Their identity key (as on their card). */
  publicKey: z.string(),
  name: NameSchema,
  addedAt: z.number(),
  card: CardSchema,
  /** When this record last changed here (BLG-1482): your computers keep the latest one. A record from before it has none. */
  at: z.number().int().min(0).optional(),
});
export type FriendRecord = z.infer<typeof FriendRecord>;

/** Two names that read the same (case, spaces and punctuation aside). */
const sameName = (name: string): string => name.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/** `gone` (BLG-1482): friends removed (or moved to another id), and when, so another computer of yours never brings them back. */
const FriendsFile = z.object({ version: z.literal(1), friends: z.array(z.unknown()), gone: z.record(z.string(), z.number().int().min(0)).optional() });

/** One friend as your computers pass it to each other (BLG-1482): their record, or that they were removed, and when. */
export const FriendItem = z.object({ peerId: z.string().regex(/^[\w-]{32}$/), at: z.number().int().min(0), rec: z.unknown().optional() });
export type FriendItem = z.infer<typeof FriendItem>;

/** What merging another computer's friends changed here. */
export interface FriendsTaken {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

/** Removals kept at most (the oldest go first). */
const MAX_GONE = 5_000;

export class FriendBook {
  private list: readonly FriendRecord[];
  private gone: ReadonlyMap<string, number>;

  constructor(private readonly file: string) {
    const parsed = FriendsFile.safeParse(readJson(file));
    this.list = (parsed.success ? parsed.data.friends : []).flatMap((raw) => {
      const f = FriendRecord.safeParse(raw);
      // A friend whose card doesn't check out (edited by hand?) is dropped rather than trusted.
      return f.success && verifyCard(f.data.card) && f.data.card.peerId === f.data.peerId ? [f.data] : [];
    });
    this.gone = new Map(Object.entries(parsed.success ? (parsed.data.gone ?? {}) : {}));
  }

  // ---- your computers (BLG-1482): the latest change of each friend wins, a removal on a tie

  /** Every friend and every removal, each with a short version of it. */
  versions(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [peerId, at] of this.gone) out.set(peerId, `x${at}`);
    for (const f of this.list) out.set(f.peerId, `${f.at ?? f.addedAt}:${createHash('sha256').update(`${f.name}\u0000${f.card.sig}\u0000${f.addedAt}`).digest('base64url').slice(0, 12)}`);
    return out;
  }

  /** What another computer of yours needs to know these friends as this one does. */
  items(peerIds: readonly string[]): FriendItem[] {
    return peerIds.flatMap((peerId): FriendItem[] => {
      const f = this.get(peerId);
      if (f) return [{ peerId, at: f.at ?? f.addedAt, rec: f }];
      const at = this.gone.get(peerId);
      return at !== undefined ? [{ peerId, at }] : [];
    });
  }

  /**
   * Friends as another computer of yours has them: a later change wins (a removal over a change at
   * the same moment); a record whose card doesn't check out is let go.
   */
  take(raw: readonly unknown[]): FriendsTaken {
    const added: string[] = [];
    const removed: string[] = [];
    const changed: string[] = [];
    let list = [...this.list];
    const gone = new Map(this.gone);
    for (const one of raw) {
      const item = FriendItem.safeParse(one);
      if (!item.success) continue;
      const { peerId, at } = item.data;
      const have = list.find((f) => f.peerId === peerId);
      const haveAt = have ? (have.at ?? have.addedAt) : gone.get(peerId);
      if (item.data.rec === undefined) {
        // A removal: it wins over a record changed no later than it.
        if (gone.has(peerId) && (gone.get(peerId) ?? 0) >= at) continue;
        if (have && haveAt !== undefined && haveAt > at) continue;
        gone.set(peerId, at);
        if (have) {
          list = list.filter((f) => f.peerId !== peerId);
          removed.push(peerId);
        }
        continue;
      }
      const rec = FriendRecord.safeParse(item.data.rec);
      if (!rec.success || rec.data.peerId !== peerId || rec.data.card.peerId !== peerId || !verifyCard(rec.data.card)) continue;
      if (haveAt !== undefined && (haveAt > at || (haveAt === at && (!have || gone.has(peerId))))) continue;
      if (have && have.card.address !== rec.data.card.address) continue;
      if (list.some((f) => f.peerId !== peerId && f.card.address === rec.data.card.address)) continue;
      const next: FriendRecord = { ...rec.data, at };
      if (have) {
        if (have.name === next.name && have.addedAt === next.addedAt && (have.at ?? have.addedAt) === at) continue;
        list = list.map((f) => (f.peerId === peerId ? next : f));
        changed.push(peerId);
      } else {
        list.push(next);
        gone.delete(peerId);
        added.push(peerId);
      }
    }
    if (added.length || removed.length || changed.length || gone.size !== this.gone.size) {
      this.gone = trimGone(gone);
      this.save(list);
    }
    return { added, removed, changed };
  }

  all = (): readonly FriendRecord[] => this.list;
  get = (peerId: string): FriendRecord | undefined => this.list.find((f) => f.peerId === peerId);
  has = (peerId: string): boolean => this.list.some((f) => f.peerId === peerId);

  /** Add someone (or refresh their card and name if they're already a friend). */
  add(card: Card, name: string): FriendRecord {
    if (!verifyCard(card)) throw new Error("That person's keys don't check out");
    const existing = this.get(card.peerId);
    // One address, one person (BLG-1076): an address comes from its owner's identity and never changes,
    // so a card moving a friend to a new address, or naming another friend's, is someone else's doing.
    if (existing && existing.card.address !== card.address) throw new Error(`That isn't ${existing.name}'s address on the network`);
    const taken = this.list.find((f) => f.peerId !== card.peerId && f.card.address === card.address);
    if (taken) throw new Error(`That address on the network is ${taken.name}'s`);
    const now = Date.now();
    const record: FriendRecord = { peerId: card.peerId, publicKey: card.publicKey, name, addedAt: existing?.addedAt ?? now, card, at: Math.max(now, (existing?.at ?? 0) + 1, (this.gone.get(card.peerId) ?? 0) + 1) };
    if (this.gone.has(card.peerId)) this.gone = new Map([...this.gone].filter(([p]) => p !== card.peerId));
    this.save(existing ? this.list.map((f) => (f.peerId === card.peerId ? record : f)) : [...this.list, record]);
    return record;
  }

  /**
   * A friend now goes by another name (their hello says so; BLG-1229): their record follows it,
   * unless another friend already goes by that name (nobody takes on a friend's name). → whether it changed.
   */
  rename(peerId: string, raw: string): boolean {
    const name = NameSchema.safeParse(raw);
    const friend = this.get(peerId);
    if (!name.success || !friend || friend.name === name.data) return false;
    const key = sameName(name.data);
    if (this.list.some((f) => f.peerId !== peerId && sameName(f.name) === key)) return false;
    this.save(this.list.map((f) => (f.peerId === peerId ? { ...f, name: name.data, at: Math.max(Date.now(), (f.at ?? f.addedAt) + 1) } : f)));
    return true;
  }

  /**
   * A friend moved to another identity (moves.ts, checked before this): one record on the new id, with
   * the name and the date you became friends kept. Already a friend on the new id too: that one stays,
   * dated from the older of the two. → the record on the new id.
   */
  move(from: string, card: Card): FriendRecord {
    if (!verifyCard(card)) throw new Error("That person's keys don't check out");
    const old = this.get(from);
    if (!old) throw new Error('Not a friend');
    const there = this.get(card.peerId);
    const taken = this.list.find((f) => f.peerId !== from && f.peerId !== card.peerId && f.card.address === card.address);
    if (taken) throw new Error(`That address on the network is ${taken.name}'s`);
    const now = Date.now();
    const record: FriendRecord = { peerId: card.peerId, publicKey: card.publicKey, name: there?.name ?? old.name, addedAt: Math.min(old.addedAt, there?.addedAt ?? old.addedAt), card, at: now };
    this.gone = trimGone(new Map([...this.gone].filter(([p]) => p !== card.peerId)).set(from, Math.max(now, (old.at ?? old.addedAt) + 1)));
    this.save([...this.list.filter((f) => f.peerId !== from && f.peerId !== card.peerId), record]);
    return record;
  }

  remove(peerId: string): boolean {
    const had = this.get(peerId);
    if (!had) return false;
    this.gone = trimGone(new Map(this.gone).set(peerId, Math.max(Date.now(), (had.at ?? had.addedAt) + 1)));
    this.save(this.list.filter((f) => f.peerId !== peerId));
    return true;
  }

  private save(next: readonly FriendRecord[]): void {
    this.list = next;
    writeJson(this.file, { version: 1, friends: next, ...(this.gone.size ? { gone: Object.fromEntries(this.gone) } : {}) });
  }
}

function trimGone(gone: Map<string, number>): Map<string, number> {
  if (gone.size <= MAX_GONE) return gone;
  return new Map([...gone].sort((a, b) => b[1] - a[1]).slice(0, MAX_GONE));
}
