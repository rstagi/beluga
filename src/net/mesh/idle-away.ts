import { z } from 'zod';
import type { SyncStore } from './account-sync.js';
import type { Presence } from './views.js';

/**
 * Away when you're idle, for the whole account (BLG-1501). Your status is the account's, so the
 * idle timer must be too: before, each Mac's window turned the shared status to Away when that one
 * Mac was idle, so an idle Mac mini made you Away for everyone while you worked on the MacBook,
 * and it did it again 30 s after you chose Online by hand.
 *
 * Now each computer of yours tells the others when it was last used ("activity", below), and the
 * status turns to Away only when none of them was used for IDLE_AWAY_MS. It only ever replaces a
 * plain Online (no note, emoji or end time); the Away it makes is marked `auto`, so any computer of
 * yours turns it back to Online when you use it. A status you set by hand counts as use.
 */

/** How long none of your computers is used before your status turns to Away by itself. */
export const IDLE_AWAY_MS = 10 * 60_000;

/** How often a computer in use tells your others (the threshold is minutes; this is well under it). */
export const USED_SHARE_MS = 60_000;

/** What the idle rule does with this status: turn it to Away, back to Online, or leave it. */
export function idleStep(presence: Presence, usedAt: number, now: number, threshold = IDLE_AWAY_MS): 'away' | 'online' | undefined {
  const idle = now - usedAt >= threshold;
  const plainOnline = presence.state === 'online' && !presence.auto && !presence.note && !presence.emoji && presence.until === undefined;
  if (plainOnline && idle) return 'away';
  if (presence.state === 'away' && presence.auto && !idle) return 'online';
  return undefined;
}

export const AUTO_AWAY: Presence = { state: 'away', auto: true };

export const ACTIVITY_STORE = 'activity';
const USED = 'used';

const Item = z.object({ k: z.literal(USED), at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });

/** When any computer of yours was last used: the latest one wins (an older Beluga doesn't know this store). */
export class ActivitySync implements SyncStore {
  readonly name = ACTIVITY_STORE;

  constructor(private readonly host: { usedAt(): number; setUsedAt(at: number): void }) {}

  versions(): Map<string, string> {
    return new Map([[USED, String(this.host.usedAt())]]);
  }

  items(keys: readonly string[]): unknown[] {
    return keys.includes(USED) ? [{ k: USED, at: this.host.usedAt() }] : [];
  }

  take(raw: readonly unknown[]): void {
    for (const one of raw) {
      const parsed = Item.safeParse(one);
      // A clock ahead of this one can't keep you Online forever: no later than now.
      const at = parsed.success ? Math.min(parsed.data.at, Date.now()) : 0;
      if (at > this.host.usedAt()) this.host.setUsedAt(at);
    }
  }
}
