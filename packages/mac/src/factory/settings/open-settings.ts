import { useSyncExternalStore } from 'react';

/**
 * Which factory's pane Settings › Your Computers shows (BLG-1588): none (the list), or one factory's.
 * Kept in this window while Settings is open; opening it from a card or a row's menu sets it first.
 */

let open: string | undefined;
const listeners = new Set<() => void>();

export function setFactoryPane(id: string | undefined): void {
  open = id;
  for (const l of listeners) l();
}

export const useFactoryPane = (): string | undefined =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => open,
  );

/** Open Settings › Your Computers › this factory. */
export function openFactorySettings(ui: { patch: (p: { settings: 'computers' }) => void }, id: string): void {
  setFactoryPane(id);
  ui.patch({ settings: 'computers' });
}

let shown = 0;

/**
 * Settings › Your Computers is on screen: the pane stays while it is, and goes back to the list once
 * it isn't (another pane, Settings closed). A remount in the same tick (React's strict mode) keeps it.
 */
export function keepFactoryPane(): () => void {
  shown += 1;
  return () => {
    shown -= 1;
    queueMicrotask(() => {
      if (shown === 0) setFactoryPane(undefined);
    });
  };
}
