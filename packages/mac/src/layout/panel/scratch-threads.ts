/**
 * The Scratch tab's other folders: the threads a chat started (and theirs, in turn), each with its
 * own worktree and so its own scratch folder. Pure: no React, so it's tested on its own.
 */

import type { Workspace } from '../../../../../src/workspaces/types.js';

const WS = 'ws:';

/** One thread whose folder the tab can show. `depth`: 1 for the chat's own threads, 2 for theirs. */
export interface ScratchThread {
  readonly id: string;
  readonly title: string;
  readonly depth: number;
}

/** How deep the list goes: a thread's thread's thread is rare, and the row stays readable. */
const MAX_DEPTH = 3;

/**
 * The threads under `channel` (a worktree's `ws:<id>`, or a Your Mac chat's), each followed by its
 * own, in start order. Archived ones have no folder to look at and are left out.
 */
export function scratchThreads(workspaces: readonly Workspace[], channel: string, depth = 1): ScratchThread[] {
  if (depth > MAX_DEPTH) return [];
  return workspaces
    .filter((w) => !w.archived && w.thread?.parent === channel)
    .sort((a, b) => a.thread!.startedAt - b.thread!.startedAt)
    .flatMap((w) => [{ id: w.id, title: w.name, depth }, ...scratchThreads(workspaces, `${WS}${w.id}`, depth + 1)]);
}

/** The pick that shows every folder at once: the chat's own and each thread's, in one list. */
export const ALL = '*';

/** The folder shown: All, or the thread picked while it is still there, else the chat's own (undefined). */
export const pickedThread = (threads: readonly ScratchThread[], picked: string | undefined): string | undefined =>
  picked === ALL || (picked && threads.some((t) => t.id === picked)) ? picked : undefined;

/** The pick next to `current` (All first, then the chat's own: undefined, then each thread), going `dir`; it stops at either end. */
export function stepThread(threads: readonly ScratchThread[], current: string | undefined, dir: 1 | -1): string | undefined {
  const ids: (string | undefined)[] = [ALL, undefined, ...threads.map((t) => t.id)];
  const at = Math.max(0, ids.indexOf(current));
  return ids[Math.max(0, Math.min(ids.length - 1, at + dir))];
}

/** One file in All: which folder it is in (`from`: its index in the folders given) and a key no other file has. */
export interface MergedEntry<T> {
  readonly key: string;
  readonly from: number;
  readonly file: T;
}

/**
 * Every folder's files in one list, newest first: what the agents saved (`keep`), not the copies of
 * what you sent. A folder not looked at yet (or gone) adds nothing.
 */
export function mergeScratch<T extends { readonly path: string; readonly mtime: number }>(folders: readonly ({ readonly files: readonly T[] } | null | undefined)[], keep: (path: string) => boolean): MergedEntry<T>[] {
  return folders
    .flatMap((f, from) => (f?.files ?? []).filter((file) => keep(file.path)).map((file) => ({ key: `${from}:${file.path}`, from, file })))
    .sort((a, b) => b.file.mtime - a.file.mtime);
}
