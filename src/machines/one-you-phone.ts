import { accountOf } from '../account/engine.js';
import type { OneYouHere } from '../companion/views.js';
import { copyViewOf } from './copy-check.js';
import type { Machines } from './machines.js';
import { setupRunsOf } from './setup-registry.js';

/**
 * What the phone's Home shows of one you on every device (BLG-1352), read off this daemon's session:
 * whether this Beluga is held as a copy (and where it came from), your account in words (signed in
 * or out, its name, how many are kept: never the file, its passphrase or a path), and the messages
 * waiting for your offline computers.
 */
export function oneYouHere(session: object, machines: Pick<Machines, 'list' | 'outbox'>): OneYouHere {
  const copy = copyViewOf(session);
  let account: OneYouHere['account'];
  try {
    const st = accountOf(session).status();
    account = { signedIn: st.signedIn, ...(st.name ? { name: st.name } : {}), kept: st.accounts.length };
  } catch {
    // A daemon without accounts (the terminal's own network, tests): nothing to say.
    account = undefined;
  }
  const waiting = machines
    .list()
    .flatMap((m) => machines.outbox.list(m.id).map((w) => ({ id: w.id, computer: m.name, text: w.text, at: w.at })))
    .sort((a, b) => a.at - b.at);
  const setups = setupRunsOf(session);
  return { ...(copy.copied ? { copy: copy.from ? { from: copy.from } : {} } : {}), ...(account ? { account } : {}), ...(waiting.length ? { waiting } : {}), ...(setups.length ? { setups } : {}) };
}
