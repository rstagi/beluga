import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Settings } from '../shared/settings-schema.js';
import { IDENTITY_FILE } from './identity-load.js';

/**
 * Your friends network's files in ~/.beluga, and the settings that are you on it: what an account
 * file carries (src/account), what a copy's Start Fresh puts aside (copy-choice.ts) and what an old
 * identity of this computer keeps when it's parked (identity-park.ts). Every computer of yours keeps
 * its own copy since BLG-1486, kept in step over the network itself (net/mesh/account-sync.ts).
 */

/** Team-ups (BLG-1476): the links (each saying which computer of yours has its project), who's on each team, and what waits for a teammate. */
export const TEAM_FILES = ['teams.json', 'team-roster.json', 'team-outbox.json'] as const;
export const NETWORK_FILES = ['friends.json', 'invitations.json', 'outbox.json', 'dm-changes.json', 'dm-reactions.json', 'reads.json', 'presence.json', ...TEAM_FILES] as const;
export const NETWORK_DIRS = ['dms', 'groups', 'avatars'] as const;
export { IDENTITY_FILE };

/** The settings that are you to friends: an account file carries them. */
export const CARRIED_SETTINGS = ['name', 'displayName', 'people', 'policy', 'askMeFor', 'askFreely', 'capabilities', 'mailbox', 'mailboxAfterMin'] as const;
export const CarriedSettings = Settings.pick({ name: true, displayName: true, people: true, policy: true, askMeFor: true, askFreely: true, capabilities: true, mailbox: true, mailboxAfterMin: true }).partial();
export type CarriedSettings = z.infer<typeof CarriedSettings>;

/** The most files, and bytes, one account file carries. */
export const MAX_FILES = 20_000;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

/** The folders the lease era kept beside your network (replicas, a handover's staging): only ever cleared now. */
export const LEASE_FOLDERS = ['always-on-standby', 'always-on-incoming'] as const;

function walk(dir: string, rel: string, out: string[]): void {
  let names: string[];
  try {
    names = readdirSync(path.join(dir, rel));
  } catch {
    return;
  }
  for (const name of names.sort()) {
    if (name.endsWith('.tmp')) continue;
    const child = `${rel}/${name}`;
    const st = statSync(path.join(dir, child), { throwIfNoEntry: false });
    if (st?.isDirectory()) walk(dir, child, out);
    else if (st?.isFile()) out.push(child);
  }
}

/** Every file of your friends network in `dir`, relative to it. */
export function networkFiles(dir: string): string[] {
  const out = NETWORK_FILES.filter((f) => statSync(path.join(dir, f), { throwIfNoEntry: false })?.isFile());
  const files: string[] = [...out];
  for (const d of NETWORK_DIRS) walk(dir, d, files);
  return files;
}
