import type { FactoryView } from '@beluga/shared/factory.js';

/** The mailbox's words (BLG-1577): shared by the member's sheet and the admins' section. Pure. */

/** "3 messages · 1.2 MB". */
export function boxWords(use: { readonly items: number; readonly bytes: number } | undefined): string {
  if (!use || !use.items) return 'Empty';
  const mb = use.bytes / 1024 ** 2;
  const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(use.bytes / 1024))} KB`;
  return `${use.items} ${use.items === 1 ? 'message' : 'messages'} · ${size}`;
}

/** The line when the drop runs as a plain process, not in its own sandbox; undefined when it is sandboxed. */
export const isolationLine = (drop: FactoryView['drop']): string | undefined =>
  drop?.isolation === 'process' ? 'The mailbox runs as a plain process here, not in its own sandbox: it is kept apart from the factory less strongly.' : undefined;
