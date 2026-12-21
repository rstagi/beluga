import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Identity } from '../crypto.js';
import { readLines, safeName, writeLines } from './files.js';
import { type Card, signText, verifyCard, verifyText } from './keys.js';
import { CardSchema, NameSchema } from './schemas.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';

/**
 * Identity moves (BLG-1477). A computer with friends of its own joins another account: its identity
 * changes, and its friends would keep writing to an id nobody answers any more. Before the switch the
 * old identity is parked (machines/identity-park.ts); afterwards the old key signs "I moved to <new id>"
 * and the new key signs that it agrees. A friend's Mac takes a move only when both signatures check and
 * both cards are genuine; it then moves the friend record, trust, direct messages and team links from
 * the old id to the new one, so the two chats become one.
 *
 * Nobody but the old key's holder can move a friend away (the old signature), and nobody can move
 * someone onto an id whose key didn't agree (the new signature).
 */

const LABEL = 'beluga-move-v1';

export const MoveNotice = z.object({
  v: z.literal(1),
  /** The identity that moved away (its card, as friends know it). */
  from: CardSchema,
  /** The identity it moved to. */
  to: CardSchema,
  /** The name it goes by now. */
  name: NameSchema,
  at: z.number().int().min(0),
  /** The old key's signature over the move. */
  sig: z.string().max(200),
  /** The new key's signature over the same move: it agrees to take the friends on. */
  agree: z.string().max(200),
});
export type MoveNotice = z.infer<typeof MoveNotice>;

const moveText = (from: Card, to: Card, at: number): string => `${from.peerId}:${to.peerId}:${to.address}:${to.box}:${at}`;

/** Sign a move from `old` to `next` (both keys are on this computer at the time of the switch). */
export function signMove(old: { identity: Identity; card: Card }, next: { identity: Identity; card: Card }, name: string, at: number): MoveNotice {
  const text = moveText(old.card, next.card, at);
  return { v: 1, from: old.card, to: next.card, name, at, sig: signText(old.identity, LABEL, text), agree: signText(next.identity, LABEL, text) };
}

/** Why a move is refused, or undefined when it checks out. */
export function checkMove(raw: unknown): string | undefined {
  const parsed = MoveNotice.safeParse(raw);
  if (!parsed.success) return 'not a move notice';
  const n = parsed.data;
  if (n.from.peerId === n.to.peerId) return 'a move to the same id';
  if (!verifyCard(n.from) || !verifyCard(n.to)) return 'a card does not check out';
  const text = moveText(n.from, n.to, n.at);
  if (!verifyText(n.from.publicKey, LABEL, text, n.sig)) return 'the old key did not sign this move';
  if (!verifyText(n.to.publicKey, LABEL, text, n.agree)) return 'the new key did not agree to this move';
  return undefined;
}

/**
 * Fold one direct-message log into another: `src`'s lines first (they're older), each id in `swap`
 * replaced (an old peer id by the new one), then `dst`'s. `src` is kept beside as `.moved`, never deleted.
 */
export function mergeDmLog(src: string, dst: string, swap: Readonly<Record<string, string>>): number {
  if (!existsSync(src)) return 0;
  const renamed = readLines(src).map((line) => swapIds(line, swap));
  const theirs = readLines(dst);
  const known = new Set(theirs.map((l) => JSON.stringify(l)));
  writeLines(dst, [...renamed.filter((l) => !known.has(JSON.stringify(l))), ...theirs]);
  if (src !== dst) renameSync(src, `${src}.moved`);
  return renamed.length;
}

/** One direct-message line with each id in `swap` replaced in its `from` and `to`: a new object, or the same line when nothing changes. */
export function swapIds(line: unknown, swap: Readonly<Record<string, string>>): unknown {
  if (!line || typeof line !== 'object') return line;
  const l = line as Record<string, unknown>;
  const from = typeof l.from === 'string' ? (swap[l.from] ?? l.from) : l.from;
  const to = typeof l.to === 'string' ? (swap[l.to] ?? l.to) : l.to;
  return from === l.from && to === l.to ? l : { ...l, from, to };
}

export const dmLogOf =(dir: string, peerId: string): string => path.join(dir, 'dms', `${safeName(peerId)}.jsonl`);

/** What a Mac does with a move notice: `full` (the old id is a friend: one friend on the new id), `fold` (the old id isn't a friend any more: fold only what's still kept under it), or `ack` (nothing left to do). */
export type MovePlan = { readonly act: 'full' | 'fold' | 'ack'; readonly notice: MoveNotice } | { readonly act: 'refuse'; readonly why: string };

/**
 * Decide on a notice that came over a link with `via` (BLG-1477). Either over the old id's link (the
 * beacon, signed in with the old key) from a friend whose key is `from`'s; or over the new id's link
 * from a friend who is `to` (the account telling friends of its new id, for those who removed the old
 * one). The channel never makes a notice true: both signatures and both cards are checked first. A move
 * never adds a friend.
 */
export function planMove(raw: unknown, via: string, self: string, friendKey: (peerId: string) => string | undefined): MovePlan {
  const why = checkMove(raw);
  if (why) return { act: 'refuse', why };
  const notice = raw as MoveNotice;
  const { from, to } = notice;
  if (to.peerId === self || from.peerId === self) return { act: 'refuse', why: `a move about ${THIS_COMPUTER}` };
  const oldKey = friendKey(from.peerId);
  if (oldKey !== undefined && oldKey !== from.publicKey) return { act: 'refuse', why: 'the old id is a friend with another key' };
  if (via === from.peerId) {
    if (oldKey !== undefined) return { act: 'full', notice };
    // Taken before (said again before the ok reached them): only say so again.
    return friendKey(to.peerId) === undefined ? { act: 'refuse', why: 'neither id is a friend' } : { act: 'ack', notice };
  }
  if (via !== to.peerId) return { act: 'refuse', why: 'a move for someone else' };
  const newKey = friendKey(to.peerId);
  if (newKey !== to.publicKey) return { act: 'refuse', why: 'the new id is not a friend with that key' };
  return { act: oldKey !== undefined ? 'full' : 'fold', notice };
}
