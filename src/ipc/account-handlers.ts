import { accountOf } from '../account/engine.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `account.*` method does (see account-api.ts). A passphrase is passed on, never kept or logged. */

type AccountMethod = Extract<Method, `account.${string}`>;
type AccountHandlers = { readonly [M in AccountMethod]: (s: Session, ...args: Args<M>) => unknown };

export const ACCOUNT_HANDLERS: AccountHandlers = {
  'account.status': (s) => accountOf(s).status(),
  'account.save': (s, file, passphrase) => accountOf(s).saveTo(file, passphrase),
  'account.signOut': (s) => accountOf(s).signOut(),
  'account.signIn': (s, from) => accountOf(s).signInFrom(from),
  'account.switch': (s, peerId) => accountOf(s).switchTo(peerId),
  'account.forget': (s, peerId) => accountOf(s).forget(peerId),
  'account.startNew': (s) => accountOf(s).startNew(),
  'account.startToJoin': (s) => accountOf(s).startToJoin(),
};
