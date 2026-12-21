/**
 * How long waitFor waits when not told: longer on CI and on Windows (git and new processes are several
 * times slower there, and a full suite stalls them for seconds), as shared runners can stall for seconds
 * (only a wait that fails takes the extra time). Give a wait that has more to do its own. 20 s: a
 * macOS runner once took over 10 s to end a stopped run that ends at once here (BLG-721), and it
 * stays under the 30 s a test gets (vitest.config.ts).
 */
export const WAIT_MS = process.env.CI || process.platform === 'win32' ? 20_000 : 3_000;
/** A wait a test sized on a Mac, on Windows: three times as long (as above, only a failing wait pays it). */
const SLOWER = process.platform === 'win32' ? 3 : 1;

export async function waitFor<T>(fn: () => T | undefined | false | null, timeoutMs = WAIT_MS): Promise<T> {
  if (timeoutMs !== WAIT_MS) timeoutMs *= SLOWER;
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

import { ClientStore } from '../src/client/client-store.js';
import type { Intent } from '../src/core/intents.js';
import type { Session } from '../src/core/session.js';
import type { AppState, DomainState, Store } from '../src/core/store.js';
import { compose, initialScreen } from '../src/client/screen.js';
import { InProcessClient } from '../src/ipc/in-process.js';

/** A screen over a bare store (for tests that drive core parts directly): intents show in it. */
export function screenOver(store: Store): { screen: ClientStore; intend: (intent: Intent) => void } {
  const screen = new ClientStore(store);
  return { screen, intend: (intent) => screen.applyIntent(intent) };
}

/** What a screen showing the room would draw for this domain state (for UI models in core tests). */
export const appOf = (domain: DomainState): AppState => compose(domain, initialScreen);

/** A screen attached to a session, the way the terminal UI attaches (view, tabs and toasts live here). */
export const attach = (session: Session): InProcessClient => new InProcessClient(session, { kind: 'test' });
