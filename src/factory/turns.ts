import { currentAsker } from '../core/client-context.js';

/**
 * Who wrote last in each conversation on a factory (BLG-1571): the member whose message starts the
 * next turn ('' the factory's own terminal or user). The run-settings tools compare it with the
 * item's owner: only the owner's own message changes what their work runs with. Set from the door's
 * certificate (currentAsker), never from the caller's words.
 */

const books = new WeakMap<object, Map<string, string>>();

export function noteTurnBy(session: object, channel: string | undefined): void {
  if (!channel) return;
  const by = currentAsker();
  let book = books.get(session);
  if (!book) books.set(session, (book = new Map()));
  book.set(channel, by?.kind === 'member' ? by.id : by ? `${by.kind}:${by.id}` : '');
}

/** The member whose message started this turn here ('' the factory's own), undefined: nobody wrote here since it started. */
export const turnByOf = (session: object, channel: string): string | undefined => books.get(session)?.get(channel);
