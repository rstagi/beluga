import type { OwnedLike } from '../shared/factory.js';
import { type MemberSide, memberMay } from './member-coverage.js';

/**
 * Who may act on an item on a factory (BLG-1523, BLG-1572): the one rule the daemon enforces on a
 * member's call (access.ts memberRefuses) and the screens ask before they draw a button, so the two
 * can't disagree. Browser-safe: data only.
 *
 * An `owner` method on an item: its owner, whom they let in, or an admin. Posting to an Open item
 * (a message, a reaction): any member who may work on it.
 */

/** Beyond the member table: what only an admin does. */
export const ADMIN_TOO: ReadonlySet<string> = new Set(['session.setPrefs', 'people.setTrust']);
/** The calls that only post to an item: any member may, on an open one. */
export const POSTS: ReadonlySet<string> = new Set(['session.submit', 'host.sendNext', 'session.btw', 'session.react']);

export const sideOf = (method: string): MemberSide => (ADMIN_TOO.has(method) ? 'admin' : memberMay(method));

/** May `peer` make `method` on an item with this owner and access. */
export function mayActOn(method: string, item: OwnedLike, peer: string | undefined, admin: boolean): boolean {
  const side = sideOf(method);
  if (side === 'refuse') return false;
  if (admin) return true;
  if (side === 'admin') return false;
  if (side === 'all') return true;
  if (peer === undefined) return false;
  return POSTS.has(method) ? item.access === 'open' || item.owner === peer || item.letIn.includes(peer) : item.owner === peer || item.letIn.includes(peer);
}
