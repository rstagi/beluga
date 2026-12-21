import { useEffect, useSyncExternalStore } from 'react';
import type { Places } from '@beluga/core/local-files.js';
import { useApi } from '../../lib/beluga.js';
import type { Where } from './files-page-model.js';

/**
 * Where Files is, and this Mac's places: shared by the sidebar's Files mode (FilesSidebar) and the
 * Files page, so a folder picked in the sidebar opens on the page. Kept for this run of the app:
 * coming back to Files opens where it was.
 */

interface FilesWhere {
  readonly places: Places | undefined;
  readonly where: Where | undefined;
}

let current: FilesWhere = { places: undefined, where: undefined };
const listeners = new Set<() => void>();

/** Where Files is, and the places (asked again each time Files shows: a disk can come or go). */
export function useFilesWhere(): FilesWhere {
  const api = useApi();
  useEffect(() => {
    let alive = true;
    void api.files.places().then((places) => {
      if (alive) set({ places, where: current.where ?? { kind: 'local', path: places.start } });
    });
    return () => {
      alive = false;
    };
  }, [api]);
  return useSyncExternalStore(subscribe, () => current);
}

/** Show a folder in Files. */
export function goFiles(where: Where): void {
  set({ ...current, where });
}

function set(next: FilesWhere): void {
  current = next;
  for (const l of [...listeners]) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
