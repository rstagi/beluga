import { useEffect, useLayoutEffect } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import type { View } from '@beluga/core/store.js';
import { inApp } from '../../lib/boot.js';
import { useApp, useBeluga, useMachine } from '../../lib/beluga.js';
import { besideChannels, follow, prune, splitShowing } from './split-model.js';
import { getSplit, setSplit, subscribeSplit, useSplit } from './split-store.js';

/**
 * The window and its chats side by side kept in step (once, in the frame): the window going to a
 * chat puts it in the focused pane (or focuses the pane that has it), a chat that's gone leaves
 * its pane, and the chats in the other panes count as seen.
 */
export function useSplitFollow(): void {
  const { client } = useBeluga();
  useLayoutEffect(() => {
    let last: { view: View; projects: unknown } | undefined;
    const sync = (): void => {
      const state = client.store.getState();
      if (last?.view !== state.view || last.projects !== state.projects) {
        last = { view: state.view, projects: state.projects };
        let next = follow(getSplit(), state.view);
        // Only once the projects are here: at launch they're on their way, not gone.
        if (state.projectsLoaded) next = prune(next, (v) => v.kind !== 'workspace' || Boolean(findWorkspace(state.projects, v.id) && !findWorkspace(state.projects, v.id)?.archived));
        setSplit(next);
      }
      client.store.setBeside(besideChannels(getSplit(), state.view));
    };
    sync();
    const offStore = client.store.subscribe(sync);
    const offSplit = subscribeSplit(sync);
    return () => {
      offStore();
      offSplit();
      client.store.setBeside([]);
    };
  }, [client]);
}

/** The chats side by side are on screen here (this Mac's page is a chat; a computer's page is its own). */
export function useSplitShowing(): boolean {
  const machine = useMachine();
  const view = useApp((st) => st.view);
  const split = useSplit((st) => st);
  return !machine && splitShowing(split, view);
}

/** Full Screen is on now: the panes fill the window (a page that's no chat shows the window as usual). */
export function useFullNow(): boolean {
  const showing = useSplitShowing();
  const full = useSplit((st) => st.full);
  return showing && full;
}

/**
 * The Mac's own full screen along with ours: on as the panes fill the window, off again as they
 * stop (only if it was ours: a window you'd made full screen yourself stays so).
 */
export function useNativeFull(full: boolean): void {
  useEffect(() => {
    if (!inApp()) return;
    let made = false;
    let gone = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        if (!full || gone || (await win.isFullscreen())) return;
        await win.setFullscreen(true);
        // Left again while it was going full screen: back at once.
        if (gone) return void (await win.setFullscreen(false));
        made = true;
        document.documentElement.dataset.nativeFull = '';
        // The Mac's full screen left its own way (the green button, ⌃⌘F): ours ends with it.
        const off = await win.onResized(() => {
          void win.isFullscreen().then((still) => {
            if (still || gone) return;
            made = false;
            delete document.documentElement.dataset.nativeFull;
            const split = getSplit();
            if (split.full) setSplit({ ...split, full: false });
          });
        });
        if (gone) off();
        else unlisten = off;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      unlisten?.();
      if (!made) return;
      delete document.documentElement.dataset.nativeFull;
      void import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => getCurrentWindow().setFullscreen(false))
        .catch(() => undefined);
    };
  }, [full]);
}

/**
 * The sidebar's rows of the chats in the other panes, tinted lightly (the focused one is the
 * selected row, as ever): what's on screen, at a glance. A style for those rows, whichever list
 * they're drawn in, without drawing a row again.
 */
export function BesideMarks() {
  const showing = useSplitShowing();
  const view = useApp((st) => st.view);
  const split = useSplit((st) => st);
  const rows = showing ? besideChannels(split, view).map((c) => `[data-chat-row=${JSON.stringify(c)}]`) : [];
  // Your Mac's row is named for its open chat (assistant, assistant:…).
  if (showing && split.panes.some((p, i) => i !== split.focus && p.view.kind === 'assistant')) rows.push('[data-chat-row^="assistant"]');
  if (!rows.length) return null;
  const css = rows.map((r) => `nav[aria-label="Sidebar"] ${r}`).join(',\n');
  return <style>{`${css} { background: color-mix(in srgb, var(--bg-selected) 55%, transparent); }`}</style>;
}
