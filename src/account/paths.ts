import path from 'node:path';
import { IDENTITY_FILE, LEASE_FOLDERS, NETWORK_DIRS, NETWORK_FILES } from '../machines/network-files.js';
import { STANDBY_IDENTITY } from '../machines/identity-load.js';

/**
 * Which of ~/.beluga's files are your account and which are this device's (BLG-1344).
 *
 * The account: your identity (and this computer's copy of it), the friends network's files and
 * folders, your account's computers on the network, the device set, your phones, your computers and
 * their caches, what the lease era left (cleared once the network runs), settings sync, and the
 * carried settings out of settings.json. Everything else is the
 * device's: projects, worktrees, the board, plans, the device's own settings, and device-key.json
 * (the binding to this hardware stays with the hardware).
 *
 * Parked accounts live in ~/.beluga/accounts/<peer id>/, with the same layout as ~/.beluga.
 */

/** Every account entry, relative to ~/.beluga with `/`. A folder moves whole. */
export const ACCOUNT_ENTRIES: readonly string[] = [
  IDENTITY_FILE,
  STANDBY_IDENTITY,
  ...NETWORK_FILES,
  ...NETWORK_DIRS,
  'device-set.json',
  'devices.json',
  'machines.json',
  'cache/computer-state',
  'cache/computer-files',
  'cache/computer-copies',
  'friends-mirror.json',
  'always-on.json',
  'standin-settings.json',
  'settings-sync.json',
  // Your account's computers on the network, and the people's you know (net/mesh/device-book.ts, BLG-1482).
  'account-devices.json',
  'device-lists.json',
  ...LEASE_FOLDERS,
];

export const ACCOUNTS_DIR = 'accounts';
/** The carried settings, parked beside the files (they come out of settings.json, and go back in). */
export const CARRIED_FILE = 'carried-settings.json';
/** What a parked account holds and each file's hash: checked before it is restored. */
export const MANIFEST_FILE = 'manifest.json';

const PEER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** A peer id safe to use as a folder name; throws otherwise. */
export function checkPeerId(peerId: string): string {
  if (!PEER_ID.test(peerId)) throw new Error('Not an account id');
  return peerId;
}

export const accountsRoot = (home: string): string => path.join(home, ACCOUNTS_DIR);
export const parkedDir = (home: string, peerId: string): string => path.join(accountsRoot(home), checkPeerId(peerId));
export const listFile = (home: string): string => path.join(accountsRoot(home), 'accounts.json');
export const journalFile = (home: string): string => path.join(accountsRoot(home), 'move.json');
/** Where a park copies to before it commits. */
export const parkStaging = (home: string): string => path.join(accountsRoot(home), '.parking');
/** Where a restore copies to before it commits (inside ~/.beluga, so the moves are renames). */
export const restoreStaging = (home: string): string => path.join(home, '.account-incoming');
export const avatarsDir = (home: string): string => path.join(accountsRoot(home), 'avatars');
export const settingsFile = (home: string): string => path.join(home, 'settings.json');

/** An entry's place under `root`, joined with this system's separator. */
export const entryPath = (root: string, rel: string): string => path.join(root, ...rel.split('/'));
