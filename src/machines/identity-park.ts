import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { type Identity, saveIdentity } from '../net/crypto.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { FriendBook, type FriendRecord } from '../net/mesh/friends.js';
import { dmLogOf, mergeDmLog } from '../net/mesh/moves.js';
import { IDENTITY_FILE, NETWORK_DIRS, NETWORK_FILES } from './network-files.js';
import { readIdentityFile } from './identity-load.js';

/**
 * Identity moves, on the computer that moved (BLG-1477). Whenever a join or a takeover is about to put
 * another identity in place of this install's own, `parkIdentity` copies the old one first (its key, its
 * friends, chats and trust levels) to ~/.beluga/moved/<old peer id>/. Nothing there is ever deleted.
 *
 * When this install next runs the network as the new identity, `takeInMoves` brings the old identity's
 * friends, their chats and your trust in them into the new one, and hands back what the network needs to
 * tell those friends (net/mesh/move-beacon.ts): the old key signs that it moved, and they follow.
 */

export const MOVED_DIR = 'moved';
const STATE_FILE = 'move.json';
export const PEOPLE_FILE = 'people.json';

const MoveState = z.object({
  v: z.literal(1),
  /** The identity its friends were brought into. */
  to: z.string(),
  at: z.number(),
  /** Friends whose Mac took the move (they stop hearing it). */
  delivered: z.array(z.string()).default([]),
});
type MoveState = z.infer<typeof MoveState>;

const movedRoot = (dir: string): string => path.join(dir, MOVED_DIR);
export const parkedAt = (dir: string, peerId: string): string => path.join(movedRoot(dir), peerId.replace(/[^\w-]/g, '_'));

/** An identity parked whole already (its identity file is written last). */
export const isParkedMove = (dir: string, peerId: string): boolean => existsSync(path.join(parkedAt(dir, peerId), IDENTITY_FILE));

/**
 * Keep this install's identity and its network files before `next` takes its place. Copies only:
 * the files in ~/.beluga stay for the caller to replace. Once parked, an identity's copy isn't
 * written again (the first copy is the one its friends knew). → the parked identity, if one was.
 */
export function parkIdentity(dir: string, next: string): Identity | undefined {
  const current = readIdentityFile(path.join(dir, IDENTITY_FILE));
  if (!current || current.peerId === next) return undefined;
  if (isParkedMove(dir, current.peerId)) return current;
  const to = parkedAt(dir, current.peerId);
  copyNetwork(dir, to);
  // Your trust levels as the old identity had them (settings.json's `people`).
  const people = (readJson(path.join(dir, 'settings.json')) as { people?: unknown } | undefined)?.people;
  if (people && typeof people === 'object') writeJson(path.join(to, PEOPLE_FILE), people);
  // Last: an identity file there means the copy is whole.
  saveIdentity(path.join(to, IDENTITY_FILE), current);
  return current;
}

/** Copy the friends network's files and folders of `from` (a ~/.beluga, or a kept account's) into `to`. */
export function copyNetwork(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const f of NETWORK_FILES) if (existsSync(path.join(from, f))) cpSync(path.join(from, f), path.join(to, f));
  for (const d of NETWORK_DIRS) if (existsSync(path.join(from, d))) cpSync(path.join(from, d), path.join(to, d), { recursive: true });
}

/** What the network says for one parked identity: who to tell, signed with the old key. */
export interface PendingMove {
  readonly identity: Identity;
  /** The old identity's friends (their cards), less those whose Mac took the move. */
  readonly friends: readonly FriendRecord[];
  /** Note that a friend's Mac took it. */
  readonly delivered: (peerId: string) => void;
}

/**
 * Before the network starts as `self`: every parked identity with friends that isn't `self` has them
 * brought in (once: friends, their chats, your trust levels), and comes back to be announced until each
 * of its friends took the move. `people` gets your trust levels from the old identity, for ids it lacks.
 */
export function takeInMoves(dir: string, self: string, people?: { readonly add: (levels: Record<string, unknown>) => void }, now = Date.now()): PendingMove[] {
  let names: string[];
  try {
    names = readdirSync(movedRoot(dir));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const at = path.join(movedRoot(dir), name);
    const identity = readIdentityFile(path.join(at, IDENTITY_FILE));
    if (!identity || identity.peerId === self) return [];
    const theirs = new FriendBook(path.join(at, 'friends.json')).all().filter((f) => f.peerId !== self);
    if (!theirs.length) return [];
    const file = path.join(at, STATE_FILE);
    const saved = MoveState.safeParse(readJson(file));
    let state: MoveState;
    if (saved.success && saved.data.to === self) state = saved.data;
    else {
      bringIn(dir, at, identity.peerId, self, theirs);
      const levels = readJson(path.join(at, PEOPLE_FILE));
      if (levels && typeof levels === 'object') people?.add(levels as Record<string, unknown>);
      state = { v: 1, to: self, at: now, delivered: [] };
      writeJson(file, state);
    }
    const done = new Set(state.delivered);
    const left = theirs.filter((f) => !done.has(f.peerId));
    if (!left.length) return [];
    const delivered = (peerId: string): void => {
      if (done.has(peerId)) return;
      done.add(peerId);
      writeJson(file, { ...state, delivered: [...done] });
    };
    return [{ identity, friends: left, delivered }];
  });
}

/** The old identity's friends and chats, into this install's (the new identity's) files. */
function bringIn(dir: string, parked: string, oldSelf: string, self: string, theirs: readonly FriendRecord[]): void {
  const book = new FriendBook(path.join(dir, 'friends.json'));
  for (const f of theirs) {
    try {
      if (!book.has(f.peerId)) book.add(f.card, f.name);
    } catch {
      // A card that clashes with a friend here (the same address under another id): that one stays.
      continue;
    }
    // A copy: the parked log stays as it was (mergeDmLog keeps its source as `.moved`).
    const copy = `${dmLogOf(parked, f.peerId)}.take`;
    if (!existsSync(dmLogOf(parked, f.peerId))) continue;
    cpSync(dmLogOf(parked, f.peerId), copy);
    mergeDmLog(copy, dmLogOf(dir, f.peerId), { [oldSelf]: self });
  }
}
