/**
 * A direct message your Claude writes to a friend for you (message_person): it goes from your
 * account to your chat with them, and says your Claude wrote it.
 */

export interface FriendRef {
  readonly peerId: string;
  readonly name: string;
  readonly online?: boolean;
}

/** How a name is written after "@" (src/core/person-mentions.ts). */
export const handle = (name: string): string => name.replace(/[^\p{L}\p{N}_.-]+/gu, '').toLowerCase();

/** A friend by name ("Theo", "@theo") or by peer id; undefined when nobody matches. */
export function findFriend<F extends FriendRef>(person: string, friends: readonly F[]): F | undefined {
  const raw = person.trim();
  const wanted = raw.replace(/^@/, '').toLowerCase();
  return (
    friends.find((f) => f.peerId === raw) ??
    friends.find((f) => f.name.trim().toLowerCase() === wanted) ??
    friends.find((f) => handle(f.name) === handle(wanted))
  );
}

/** The words the friend gets: who wrote it, then the message. */
export function agentMessage(me: string, text: string): string {
  return `${me}'s Claude, for ${me}:\n\n${text.trim()}`;
}
