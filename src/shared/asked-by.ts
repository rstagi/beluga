/**
 * Work another of your devices asked for (BLG-1340): a worktree, chat, plan or sentinel started on
 * this computer through a device link remembers which device asked, so that device owns it (its
 * questions go there) and this one shows it to watch. Set only by the host, from the link's
 * certificate; a caller can't give it. Browser-safe and pure: the daemon and the screens read it.
 */

/**
 * Who asked: one of your devices (its id, the first 16 hex of its key, and its name), or a member of
 * a factory this Beluga is (BLG-1521: its id is their peer id, and their name). `friend` is kept open for later.
 */
export interface AskedBy {
  readonly kind: 'device' | 'friend' | 'member';
  readonly id: string;
  readonly name: string;
}

const KINDS: ReadonlySet<string> = new Set(['device', 'friend', 'member']);

/**
 * The asker as this version reads it from anything (a newer or older host's state): an AskedBy, or
 * undefined when there's none or it isn't one this version knows (read as none: ordinary work).
 */
export function askedByOf(value: unknown): AskedBy | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, id, name } = value as Record<string, unknown>;
  if (typeof kind !== 'string' || !KINDS.has(kind) || typeof id !== 'string' || !id || typeof name !== 'string') return undefined;
  return { kind: kind as AskedBy['kind'], id, name };
}

/** Whether a piece of work is another device's (asked for there, not taken over here). */
export const isAsked = (work: { readonly askedBy?: unknown } | undefined): boolean => askedByOf(work?.askedBy) !== undefined;
