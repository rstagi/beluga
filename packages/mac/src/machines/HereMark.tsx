import { useEffect, useSyncExternalStore } from 'react';
import { useBeluga } from '../lib/beluga.js';
import { placeMark } from './MachineMark.js';
import { type HereLook, askHere, hereLookNow, subscribeHere } from './here-look.js';

/** This Mac's kind, once its daemon has said (BLG-1441). */
export function useHereLook(): HereLook | undefined {
  const { home } = useBeluga();
  useEffect(() => askHere(home), [home]);
  return useSyncExternalStore(subscribeHere, hereLookNow);
}

/** This Mac's mark at `size`, as Your Computers draws its kind (a laptop until it's known). */
export function HereMark({ size = 12 }: { size?: number }) {
  useHereLook();
  return <>{placeMark(undefined, size)}</>;
}
