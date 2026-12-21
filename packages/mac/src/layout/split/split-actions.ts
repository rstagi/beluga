import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { View } from '@beluga/core/store.js';
import type { Actions } from '../../lib/actions.js';
import type { UiStore } from '../../lib/beluga.js';
import { shortcutKeys } from '../../lib/shortcuts.js';
import { closePane, evenOut, isSplit, openBeside, openTogether, paneKey, paneRoom, splitShowing, stepPane } from './split-model.js';
import { carrySolo, getSplit, keepAsSolo, markEntering, markLeaving, newPaneId, setSplit } from './split-store.js';
import { reducedMotion } from '../../lib/reduced-motion.js';

/**
 * What every way in does (the toolbar's Split, ⌘\, ⌥-click on a row, a row's menu, the
 * selection's Actions, a row dropped at the center's edge, the palette): chats side by side.
 */

/** How many panes fit now: the center's width (the window's, in Full Screen). */
export function roomNow(): number {
  const split = getSplit();
  if (split.full) return paneRoom(window.innerWidth);
  const center = document.querySelector<HTMLElement>('[data-region="center"]');
  return paneRoom(center?.clientWidth ?? window.innerWidth);
}

/** Go to a chat the way the sidebar does (a worktree or chat opens through the daemon, Your Mac is a page). */
export function goTo(actions: Pick<Actions, 'run'>, view: View): void {
  if (view.kind === 'workspace') actions.run({ type: 'open_ws', id: view.id, tab: 'chat' });
  else actions.run({ type: 'view', view });
}

/** Open `view` beside the chat on screen: a pane of its own, focused. */
export function openChatBeside(home: SocketClient, actions: Pick<Actions, 'run'>, view: View, side: 'left' | 'right' = 'right'): void {
  const windowView = home.store.getState().view;
  const alone = !splitShowing(getSplit(), windowView);
  const result = openBeside(getSplit(), windowView, view, roomNow(), newPaneId, side);
  if (result.kind === 'full') {
    home.store.dispatch({ type: 'toast', text: `${result.room} chats fit side by side here. Close one, or use Full Screen${shortcutKeys('split-full') ? ` (${shortcutKeys('split-full')})` : ''} for more room.`, level: 'info' });
    return;
  }
  if (result.kind === 'split') {
    // The one opened now grows in beside (the chat that was there makes room).
    const fresh = result.split.panes.find((p) => paneKey(p.view) === paneKey(view) && !getSplit().panes.some((q) => q.id === p.id));
    if (fresh && !reducedMotion()) markEntering(fresh.id);
    // The chat that was alone keeps its pane: it stays drawn as it is (SplitView.tsx).
    setSplit(alone ? carrySolo(result.split, (v) => paneKey(v) === paneKey(windowView)) : result.split);
  }
  goTo(actions, view);
}

/** Several chats at once, side by side (the sidebar's selection). */
export function openSideBySide(home: SocketClient, actions: Pick<Actions, 'run'>, views: readonly View[]): void {
  const windowView = home.store.getState().view;
  const alone = !splitShowing(getSplit(), windowView);
  const made = openTogether(getSplit(), views, roomNow(), newPaneId);
  if (!made) return;
  const split = alone ? carrySolo(made, (v) => paneKey(v) === paneKey(windowView)) : made;
  if (!reducedMotion()) for (const p of split.panes.slice(1)) markEntering(p.id);
  setSplit(split);
  goTo(actions, split.panes[0]!.view);
}

/** The pane with `id` gets the focus: the window goes to its chat. */
export function focusPane(home: SocketClient, id: string): void {
  const split = getSplit();
  const at = split.panes.findIndex((p) => p.id === id);
  if (at < 0) return;
  if (at !== split.focus) setSplit({ ...split, focus: at });
  const view = split.panes[at]!.view;
  if (home.store.getState().view !== view) home.store.dispatch({ type: 'view', view });
}

/** How long a closing pane takes to shrink away (split.module.css). */
const LEAVE_MS = 240;

/** Close the pane with `id`: it shrinks away, then its neighbour has its width (and the focus, if it had it). */
export function closePaneById(home: SocketClient, id: string): void {
  if (!getSplit().panes.some((p) => p.id === id)) return;
  if (reducedMotion()) return closeNow(home, id);
  markLeaving(id, true);
  setTimeout(() => {
    markLeaving(id, false);
    closeNow(home, id);
  }, LEAVE_MS);
}

function closeNow(home: SocketClient, id: string): void {
  const split = getSplit();
  const at = split.panes.findIndex((p) => p.id === id);
  if (at < 0) return;
  const { split: next, go } = closePane(split, at);
  // The split ends: the chat left keeps its pane, alone (SplitView.tsx).
  if (!isSplit(next)) keepAsSolo(split.panes.find((_, i) => i !== at)?.id);
  setSplit(next);
  if (go) home.store.dispatch({ type: 'view', view: go });
}

/** The next or previous pane (⌥⌘→ ⌥⌘←). False: no chats side by side here. */
export function stepFocus(home: SocketClient, step: 1 | -1): boolean {
  const split = getSplit();
  if (!splitShowing(split, home.store.getState().view)) return false;
  const view = stepPane(split, step);
  if (view) home.store.dispatch({ type: 'view', view });
  // From the keyboard, to the keyboard: the pane's message box takes it, once it's drawn focused.
  requestAnimationFrame(() => document.querySelector('[data-pane-focus="true"]')?.querySelector<HTMLTextAreaElement>('textarea:not(.xterm-helper-textarea)')?.focus());
  return true;
}

/** The focused pane closes (its menu, the palette). */
export function closeFocused(home: SocketClient): boolean {
  const split = getSplit();
  if (!splitShowing(split, home.store.getState().view)) return false;
  closePaneById(home, split.panes[split.focus]!.id);
  return true;
}

/** Back to one chat: the focused one. */
export function endSplit(): void {
  const split = getSplit();
  keepAsSolo(split.panes[split.focus]?.id);
  setSplit({ ...split, panes: [] });
}

/** The panes fill the window (no sidebar, panel or toolbar), or not. False: no chats side by side here. */
export function toggleFull(home: SocketClient): boolean {
  const split = getSplit();
  if (!splitShowing(split, home.store.getState().view)) return false;
  setSplit({ ...split, full: !split.full });
  return true;
}

export const evenPanes = (): void => setSplit(evenOut(getSplit()));

/** Pick a chat to open beside (the palette, as ⌘K, its rows opening beside). */
export function pickBeside(ui: UiStore): void {
  ui.patch({ palette: true, paletteBeside: true });
}

export const splitNow = (): boolean => isSplit(getSplit());

/** The chat a sidebar row (its `data-chat-row`) is, as a pane holds it: a worktree or chat, or Your Mac. */
export function viewOfRow(channel: string | undefined): View | undefined {
  if (!channel) return undefined;
  if (channel.startsWith('ws:') && channel.length > 3) return { kind: 'workspace', id: channel.slice(3), tab: 'chat' };
  if (channel === 'assistant' || channel.startsWith('assistant:')) return { kind: 'assistant' };
  return undefined;
}
