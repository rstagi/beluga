import { useEffect, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { type FactoryView, inFactory } from '@beluga/shared/factory.js';
import { useBeluga } from '../../lib/beluga.js';
import { everyWhileShown } from '../../lib/window-active.js';

/**
 * The factories this Beluga is in (BLG-1527), as `factory.list` says. The daemon doesn't push them,
 * so the app asks: when a screen that shows them mounts, every 30 s while the window is shown, and
 * right after a join or a leave. A Beluga in no factory gets [] and shows nothing new anywhere.
 */

const EVERY_MS = 30_000;

let factories: readonly FactoryView[] = [];
let asking: Promise<void> | undefined;
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** Ask the daemon again (one ask at a time); an older daemon or an error leaves what was known. */
export function refreshFactories(client: SocketClient): Promise<void> {
  asking ??= client
    .call('factory.list')
    .then(
      (list) => {
        const next = Array.isArray(list) ? (list as FactoryView[]) : [];
        if (JSON.stringify(next) === JSON.stringify(factories)) return;
        factories = next;
        emit();
      },
      () => undefined,
    )
    .finally(() => {
      asking = undefined;
    });
  return asking;
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The factories you're in, kept fresh while this screen shows. */
export function useFactories(): readonly FactoryView[] {
  const { home: client } = useBeluga();
  useEffect(() => {
    void refreshFactories(client);
    return everyWhileShown(() => void refreshFactories(client), EVERY_MS);
  }, [client]);
  return useSyncExternalStore(subscribe, () => factories);
}

/** The factories as last heard, outside React (a start sends what its work runs with: BLG-1572). */
export const currentFactories = (): readonly FactoryView[] => factories;

/** Whether you're in any factory: the one check every factory screen asks (shared/factory.ts inFactory). */
export const useInFactory = (): boolean => inFactory({ factories: useFactories() });
