import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

/**
 * Moving a project's folder (Keep This Project). On one disk it's a rename. Across disks it's a copy,
 * and a copy can be cut short: it goes to a hidden folder next to the target first, is renamed into
 * place once complete, and only then does the original go. A move a quit cut short is finished or
 * undone on the next start (settleMove), from the mark saved before the copy began.
 */

/** A cross-disk move under way, saved before its copy starts (projects.json `moving`). */
export interface FolderMove {
  readonly from: string;
  readonly to: string;
  readonly tmp: string;
}

/** Where a cross-disk copy goes until it's complete: hidden, next to the target. */
export function moveTmpOf(to: string): string {
  return path.join(path.dirname(to), `.${path.basename(to)}.beluga-moving`);
}

export interface MoveSteps {
  readonly rename?: (from: string, to: string) => void;
  readonly copy?: (from: string, to: string) => void;
  /** Saved before the copy starts, cleared once the original is gone (undefined). */
  readonly mark?: (move: FolderMove | undefined) => void;
}

/**
 * Move `from` to `to` (which must not exist). → when the original goes: `done` removes it (call it
 * once the new place is saved, so a quit before then still has a complete original).
 */
export function moveFolder(from: string, to: string, steps: MoveSteps = {}): { readonly done: () => void } {
  const rename = steps.rename ?? renameSync;
  try {
    rename(from, to);
    return { done: () => undefined };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
  }
  const tmp = moveTmpOf(to);
  rmSync(tmp, { recursive: true, force: true });
  steps.mark?.({ from, to, tmp });
  try {
    (steps.copy ?? ((a, b) => cpSync(a, b, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true })))(from, tmp);
    // Same disk as the target: one rename, so `to` is either missing or complete.
    rename(tmp, to);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    steps.mark?.(undefined);
    throw err;
  }
  return {
    done: () => {
      rmSync(from, { recursive: true, force: true });
      steps.mark?.(undefined);
    },
  };
}

/**
 * A cross-disk move a quit cut short, on the next start. Its new place saved (`listed`): finished
 * (the original goes). Not saved: undone (the copy goes; the original was never touched).
 */
export function settleMove(move: FolderMove, listed: boolean): void {
  rmSync(move.tmp, { recursive: true, force: true });
  if (listed) {
    if (existsSync(move.to)) rmSync(move.from, { recursive: true, force: true });
  } else if (existsSync(move.from)) rmSync(move.to, { recursive: true, force: true });
}
