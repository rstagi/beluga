import { useEffect } from 'react';
import type { View } from '@beluga/core/store.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { openChatBeside, viewOfRow } from './split-actions.js';
import { type SplitState, besideable, paneKey } from './split-model.js';
import { getSplit, setSplit } from './split-store.js';

/** A second click this soon after the first is a double-click (the Mac's own default is about this). */
const DOUBLE_MS = 500;

/**
 * Opening a chat in the sidebar beside the one on screen (BLG-1498), as ⌥-click opens a file to
 * the side in an editor:
 * - ⌥-click a chat: it opens beside. The row's own click (and the selection's ⌘ and ⇧) never sees it.
 * - Double-click a chat: the first click opened it where you were, as ever; the second puts back
 *   what was there and opens the chat beside it instead.
 */
export function useBesideClicks(): void {
  const { client } = useBeluga();
  const actions = useActions();
  useEffect(() => {
    /** What was on screen as a row was pressed: where a double-click on it goes back to. */
    let pressed: { readonly row: string; readonly at: number; readonly view: View; readonly split: SplitState } | undefined;
    const rowOf = (e: MouseEvent): HTMLElement | undefined => {
      if (!(e.target instanceof Element) || e.button !== 0) return undefined;
      // A row's own buttons (its fold arrow, its menu) keep their clicks.
      if (e.target.closest('button, a, input, [data-no-drag]')) return undefined;
      return e.target.closest<HTMLElement>('nav[aria-label="Sidebar"] [data-chat-row]') ?? undefined;
    };
    const down = (e: MouseEvent): void => {
      const row = rowOf(e);
      if (!row || e.detail > 1) return;
      pressed = { row: row.dataset.chatRow!, at: Date.now(), view: client.store.getState().view, split: getSplit() };
    };
    const click = (e: MouseEvent): void => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const view = viewOfRow(rowOf(e)?.dataset.chatRow);
      if (!view) return;
      e.preventDefault();
      e.stopPropagation();
      openChatBeside(client, actions, view);
    };
    const twice = (e: MouseEvent): void => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const channel = rowOf(e)?.dataset.chatRow;
      const view = viewOfRow(channel);
      const was = pressed;
      pressed = undefined;
      if (!view || !was || was.row !== channel || Date.now() - was.at > DOUBLE_MS) return;
      // Nothing to open it beside: the chat it replaced was no chat, or was this one.
      if (!besideable(view) || !besideable(was.view) || paneKey(was.view) === paneKey(view)) return;
      e.preventDefault();
      e.stopPropagation();
      // Back as it was before the first click, then beside.
      setSplit(was.split);
      client.store.dispatch({ type: 'view', view: was.view });
      openChatBeside(client, actions, view);
    };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('click', click, true);
    window.addEventListener('dblclick', twice, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('dblclick', twice, true);
    };
  }, [client, actions]);
}
