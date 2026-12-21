import { z } from 'zod';
import { readJson, writeJson } from '../files.js';
import { PeerIdSchema } from '../schemas.js';

/**
 * Your groups on all your computers (BLG-1483): the "groups" store your computers keep in step
 * (account-sync.ts) is an index, one key per group: kept here (`in`, with whom to fetch it from),
 * or deleted here and when (`x<when>`, with the entry that took you out). The log itself comes
 * the way it comes to any member (hub.ts): from another computer of yours, or from anyone in it.
 *
 * ~/.beluga/groups/account.json keeps what's on its way:
 *  - wanted: groups another computer of yours is in, not here yet, and who to ask for them;
 *  - forgetting: groups another computer of yours deleted while this one still has you in them
 *    (their log hasn't heard you left yet): deleted here once it has.
 */

export const GROUPS_STORE = 'groups';

/** How long a group is looked for, or waits to be deleted, before it's let go. */
export const ACCOUNT_GROUP_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_WANTED = 500;

const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const GroupId = z.string().regex(/^[0-9a-f]{32}$/);
const EntryId = z.string().regex(/^[0-9a-f]{64}$/);

const Wanted = z.object({ ask: z.array(PeerIdSchema).max(100), since: Ts });
const Forgetting = z.object({ at: Ts, removal: EntryId, since: Ts });
const AccountFile = z.object({ v: z.literal(1), wanted: z.record(GroupId, Wanted), forgetting: z.record(GroupId, Forgetting) });

/** One group as your computers pass it to each other. */
export const GroupIndexItem = z.object({
  g: GroupId,
  /** Deleted then (none: kept). */
  x: Ts.optional(),
  /** The entry that took you out, and the entry itself (so a computer of yours that hasn't heard it yet can). */
  r: EntryId.optional(),
  e: z.unknown().optional(),
  /** Kept: who's in it (to fetch it from). */
  ask: z.array(PeerIdSchema).max(100).optional(),
});
export type GroupIndexItem = z.infer<typeof GroupIndexItem>;

export type WantedGroup = z.infer<typeof Wanted>;
export type ForgettingGroup = z.infer<typeof Forgetting>;

export class AccountGroups {
  private wantedList: Map<string, WantedGroup>;
  private forgettingList: Map<string, ForgettingGroup>;

  constructor(private readonly file: string) {
    const parsed = AccountFile.safeParse(readJson(file));
    this.wantedList = new Map(parsed.success ? Object.entries(parsed.data.wanted) : []);
    this.forgettingList = new Map(parsed.success ? Object.entries(parsed.data.forgetting) : []);
  }

  wanted(groupId: string): WantedGroup | undefined {
    return this.wantedList.get(groupId);
  }

  allWanted(): ReadonlyMap<string, WantedGroup> {
    return this.wantedList;
  }

  /** Another computer of yours is in this group: look for it (from them, or from `ask`). */
  want(groupId: string, ask: readonly string[], now = Date.now()): void {
    if (this.wantedList.size >= MAX_WANTED && !this.wantedList.has(groupId)) return;
    this.wantedList.set(groupId, { ask: [...ask].slice(0, 100), since: this.wantedList.get(groupId)?.since ?? now });
    this.forgettingList.delete(groupId);
    this.save();
  }

  /** Here now, or not looked for any more. */
  done(groupId: string): void {
    const a = this.wantedList.delete(groupId);
    const b = this.forgettingList.delete(groupId);
    if (a || b) this.save();
  }

  forgetting(): ReadonlyMap<string, ForgettingGroup> {
    return this.forgettingList;
  }

  /** Delete this group here once its log says you left (by `removal`). */
  forgetLater(groupId: string, at: number, removal: string, now = Date.now()): void {
    const had = this.forgettingList.get(groupId);
    if (had && had.at >= at) return;
    this.forgettingList.set(groupId, { at, removal, since: had?.since ?? now });
    this.save();
  }

  /** What waited too long goes. */
  sweep(now = Date.now()): void {
    let changed = false;
    for (const [g, w] of this.wantedList) if (now - w.since > ACCOUNT_GROUP_TTL_MS) changed = this.wantedList.delete(g) || changed;
    for (const [g, f] of this.forgettingList) if (now - f.since > ACCOUNT_GROUP_TTL_MS) changed = this.forgettingList.delete(g) || changed;
    if (changed) this.save();
  }

  private save(): void {
    writeJson(this.file, { v: 1, wanted: Object.fromEntries(this.wantedList), forgetting: Object.fromEntries(this.forgettingList) });
  }
}
