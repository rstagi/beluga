import { createContext, useContext } from 'react';

/**
 * Inside one of the chats side by side (BLG-1498): which pane, and whether it has the focus. What
 * the whole window asks of "the chat" (⌘F, a message box to type in, back to the newest message)
 * is only the focused pane's to answer; outside a split, every chat answers as it always did.
 */
export interface PaneInfo {
  readonly id: string;
  readonly focused: boolean;
}

export const PaneContext = createContext<PaneInfo | undefined>(undefined);

/** The pane this is drawn in, if it's one of the chats side by side. */
export const usePane = (): PaneInfo | undefined => useContext(PaneContext);

/**
 * Whether a window-wide ask (an event on the document) is for the chat that `el` is in: always
 * outside a split; inside one, only in the focused pane. Read from the page, so a listener added
 * once still answers right after the focus moves.
 */
export function answersHere(el: Element | null | undefined): boolean {
  const pane = el?.closest('[data-chat-pane]');
  return !pane || pane.getAttribute('data-pane-focus') === 'true';
}
