import { useSyncExternalStore } from 'react';
import { GROUP_BYS, MINE_ONLY, type PlaceFilter } from './sidebar-model.js';

/**
 * The sidebar's place filter (BLG-1587): whose, which place, which person, and Group By. Remembered
 * per window (each window has its own session storage), so two windows can look at different places.
 */

const KEY = 'beluga.placeFilter';
const listeners = new Set<() => void>();

function read(): PlaceFilter {
  try {
    const raw = JSON.parse(globalThis.sessionStorage?.getItem(KEY) ?? 'null') as Partial<PlaceFilter> | null;
    if (!raw || typeof raw !== 'object') return MINE_ONLY;
    return {
      whose: raw.whose === 'everyone' ? 'everyone' : 'mine',
      ...(typeof raw.place === 'string' ? { place: raw.place } : {}),
      ...(typeof raw.person === 'string' ? { person: raw.person } : {}),
      group: GROUP_BYS.includes(raw.group as never) ? (raw.group as PlaceFilter['group']) : 'none',
    };
  } catch {
    return MINE_ONLY;
  }
}

let current: PlaceFilter = read();

export function setPlaceFilter(next: PlaceFilter): void {
  current = next;
  try {
    globalThis.sessionStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // A window without storage keeps it in memory only.
  }
  for (const l of listeners) l();
}

/** Change one part of it, keeping the rest. */
export const patchPlaceFilter = (patch: Partial<PlaceFilter>): void => {
  const next = { ...current, ...patch };
  setPlaceFilter({ whose: next.whose, group: next.group, ...(next.place ? { place: next.place } : {}), ...(next.person ? { person: next.person } : {}) });
};

export const clearPlaceFilter = (): void => setPlaceFilter(MINE_ONLY);

const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));

export const usePlaceFilter = (): PlaceFilter => useSyncExternalStore(subscribe, () => current);
