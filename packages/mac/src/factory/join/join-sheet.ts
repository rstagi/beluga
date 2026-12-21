import { useSyncExternalStore } from 'react';

/**
 * The Join a Factory sheet (BLG-1527), opened from anywhere: a beluga://factory#… link, a friend's
 * invite card in a DM, or Settings › Your Computers. `accept`: the link that came in, ready to join.
 */
export interface FactoryJoinAsk {
  readonly accept?: string;
}

let current: FactoryJoinAsk | undefined;
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of [...listeners]) l();
};

export function openFactoryJoin(ask: FactoryJoinAsk = {}): void {
  current = ask;
  emit();
}

export function closeFactoryJoin(): void {
  if (!current) return;
  current = undefined;
  emit();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useFactoryJoin = (): FactoryJoinAsk | undefined => useSyncExternalStore(subscribe, () => current);
