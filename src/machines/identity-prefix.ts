import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listAccounts } from '../account/store.js';
import { ACCOUNTS_DIR, CARRIED_FILE } from '../account/paths.js';
import { type Identity, saveIdentity } from '../net/crypto.js';
import { readJson, readLines, writeJson, writeLines } from '../net/mesh/files.js';
import { FriendBook } from '../net/mesh/friends.js';
import { swapIds } from '../net/mesh/moves.js';
import { ENROL_FILE } from './enrol-self.js';
import { PEOPLE_FILE, copyNetwork, isParkedMove, parkedAt } from './identity-park.js';
import { BEFORE_ENROL_IDENTITY, IDENTITY_FILE, STANDBY_IDENTITY, accountOwnerOf, readIdentityFile } from './identity-load.js';

/**
 * Identity moves for computers that joined your account before moves existed (BLG-1480). Those never
 * parked their old identity in ~/.beluga/moved/, so no move was ever announced. Their old keys may still
 * be on disk: the identity before it joined (identity-before-enrol.json), a standby key that isn't the
 * account's, or a kept account's folder (~/.beluga/accounts/<peer id>/). Each one the account replaced
 * is parked once here, as a join would have, and machines/identity-park.ts takeInMoves announces it.
 *
 * A kept account you may still sign back into (it is in the remembered list) is yours apart: never
 * announced as moved.
 */

const PEER_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** Old chat lines, as they were before their ids were changed to the new one. */
const DMS_BEFORE = 'dms-before';

interface OldIdentity {
  readonly identity: Identity;
  /** A kept account's own folder, or undefined when its friends and chats are this install's (~/.beluga). */
  readonly folder?: string;
}

/** Park every old identity of this install that the account (`self`) replaced. → the ids parked now. */
export function parkPreFix(dir: string, self: string): string[] {
  const olds = oldIdentities(dir, self);
  for (const old of olds) {
    if (old.folder) parkKept(dir, old.identity, old.folder);
    else parkHere(dir, self, old.identity);
  }
  return olds.map((o) => o.identity.peerId);
}

/** The old identities on disk, without a moved/ folder yet. A kept account's own folder wins over ~/.beluga's files. */
function oldIdentities(dir: string, self: string): OldIdentity[] {
  const remembered = new Set(listAccounts(dir).accounts.map((a) => a.peerId));
  const owner = accountOwnerOf(dir) ?? self;
  const found = new Map<string, OldIdentity>();
  const consider = (identity: Identity | undefined, folder?: string): void => {
    if (!identity || found.has(identity.peerId)) return;
    const id = identity.peerId;
    if (id === self || id === owner || remembered.has(id) || isParkedMove(dir, id)) return;
    found.set(id, folder ? { identity, folder } : { identity });
  };
  for (const name of keptFolders(dir)) {
    const folder = path.join(dir, ACCOUNTS_DIR, name);
    // A kept account enrolled elsewhere holds its key as the standby copy; identity.json is then a key of the device's own.
    consider(readIdentityFile(path.join(folder, STANDBY_IDENTITY), name) ?? readIdentityFile(path.join(folder, IDENTITY_FILE), name), folder);
  }
  for (const file of [BEFORE_ENROL_IDENTITY, STANDBY_IDENTITY]) consider(readIdentityFile(path.join(dir, file)));
  return [...found.values()];
}

function keptFolders(dir: string): string[] {
  try {
    return readdirSync(path.join(dir, ACCOUNTS_DIR), { withFileTypes: true })
      .filter((e) => e.isDirectory() && PEER_ID.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** A kept account's folder has its own friends and chats: parked as a join parks them. */
function parkKept(dir: string, old: Identity, folder: string): void {
  const to = parkedAt(dir, old.peerId);
  copyNetwork(folder, to);
  const people = (readJson(path.join(folder, CARRIED_FILE)) as { people?: unknown } | undefined)?.people;
  if (people && typeof people === 'object') writeJson(path.join(to, PEOPLE_FILE), people);
  // Last: an identity file there means the copy is whole.
  saveIdentity(path.join(to, IDENTITY_FILE), old);
}

/**
 * The old identity's friends and chats stayed in ~/.beluga when it joined. Only friends added before it
 * joined are its own (later ones are the account's). Their chats are already here: lines under the old
 * id are changed to the new one in place, once, with a copy kept in moved/<old id>/dms-before/.
 */
function parkHere(dir: string, self: string, old: Identity): void {
  const to = parkedAt(dir, old.peerId);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const joined = enrolledAt(dir);
  const friends = new FriendBook(path.join(dir, 'friends.json')).all().filter((f) => f.peerId !== self && f.peerId !== old.peerId && f.addedAt <= joined);
  writeJson(path.join(to, 'friends.json'), { version: 1, friends });
  swapChats(dir, path.join(to, DMS_BEFORE), { [old.peerId]: self });
  saveIdentity(path.join(to, IDENTITY_FILE), old);
}

/** When this install joined your account (self-enrol.json); unknown: every friend counts. */
function enrolledAt(dir: string): number {
  const at = (readJson(path.join(dir, ENROL_FILE)) as { at?: unknown } | undefined)?.at;
  return typeof at === 'number' ? at : Number.POSITIVE_INFINITY;
}

function swapChats(dir: string, backup: string, swap: Readonly<Record<string, string>>): void {
  const dms = path.join(dir, 'dms');
  let files: string[];
  try {
    files = readdirSync(dms).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return;
  }
  for (const name of files) {
    const file = path.join(dms, name);
    const lines = readLines(file);
    const swapped = lines.map((l) => swapIds(l, swap));
    if (swapped.every((l, i) => l === lines[i])) continue;
    mkdirSync(backup, { recursive: true, mode: 0o700 });
    if (!existsSync(path.join(backup, name))) cpSync(file, path.join(backup, name));
    writeLines(file, swapped);
  }
}
