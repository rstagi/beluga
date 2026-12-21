import { readdirSync } from 'node:fs';
import path from 'node:path';
import { listAccounts } from '../../account/store.js';
import { ACCOUNTS_DIR } from '../../account/paths.js';
import { MOVED_DIR } from '../../machines/identity-park.js';
import { BEFORE_ENROL_IDENTITY, IDENTITY_FILE, STANDBY_IDENTITY, accountOwnerOf, readIdentityFile } from '../../machines/identity-load.js';

/**
 * Every peer id that is this user (BLG-1478), so a team never lists you as your own teammate.
 * A computer keeps the ids it was before on disk: the account now (the device set's owner), your
 * identity and standby copy, the identity it had before it joined your account
 * (identity-before-enrol.json), the accounts parked here (~/.beluga/accounts/<peer id>/), and the
 * identities that moved to this account (~/.beluga/moved/<peer id>/, BLG-1477).
 */

export { BEFORE_ENROL_IDENTITY };

const PEER_ID = /^[A-Za-z0-9_-]{8,64}$/;

function parkedIds(dir: string, under: string): string[] {
  try {
    return readdirSync(path.join(dir, under), { withFileTypes: true })
      .filter((e) => e.isDirectory() && PEER_ID.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** This user's own ids: `self` (the running network's) and the ones on disk in `dir` (~/.beluga). */
export function ownIds(dir: string | null, self: string): ReadonlySet<string> {
  if (!dir) return new Set([self]);
  const files = [IDENTITY_FILE, STANDBY_IDENTITY, BEFORE_ENROL_IDENTITY].map((f) => readIdentityFile(path.join(dir, f))?.peerId);
  const remembered = listAccounts(dir).accounts.map((a) => a.peerId);
  const ids = [self, accountOwnerOf(dir), ...files, ...remembered, ...parkedIds(dir, ACCOUNTS_DIR), ...parkedIds(dir, MOVED_DIR)];
  return new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0));
}
