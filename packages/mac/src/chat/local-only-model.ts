// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { CommitInfo } from '../../../../src/workspaces/history.js';
import { thisComputer } from '../lib/os-words.js';

/**
 * A worktree chat's "only on this Mac" line (BLG-1392): its work was merged into main here, but
 * main isn't pushed, so the task isn't shipped and the worktree isn't safe to let go. Work that is
 * simply not pushed yet (a worktree's normal state) gets no line.
 */

export interface LocalOnly {
  /** "main". */
  readonly branch: string;
  /** "origin/main". */
  readonly upstream: string;
  /** This worktree's commits in main here and not on the upstream. */
  readonly count: number;
  /** When the newest of them was made (epoch ms). */
  readonly until: number;
}

/** A page of the worktree's history ("current") → what is merged here and not pushed (unset: nothing). */
export function localOnlyOf(commits: readonly Pick<CommitInfo, 'localMain' | 'date'>[], upstream: string | undefined, branch: string): LocalOnly | undefined {
  const merged = commits.filter((c) => c.localMain);
  if (!upstream || !merged.length) return undefined;
  return { branch, upstream, count: merged.length, until: Math.max(...merged.map((c) => c.date)) };
}

/** A chat row as far as placing the line goes. */
export interface PlacedRow {
  readonly type: string;
  readonly ts: number;
  readonly endTs?: number;
  /** A merged line (the chat's "Above was merged into …"). */
  readonly merged?: unknown;
}

/**
 * Where the line goes (the index it's put at): right under the chat's last merged line, which it
 * qualifies; else (merged outside Beluga) under the turn that made the newest merged commit.
 */
export function localOnlyIndex(rows: readonly PlacedRow[], until: number): number {
  let merged = -1;
  rows.forEach((r, i) => {
    if (r.type === 'system' && r.merged) merged = i;
  });
  if (merged >= 0) return merged + 1;
  const at = rows.findIndex((r) => (r.type === 'agent' ? (r.endTs ?? Number.POSITIVE_INFINITY) : r.ts) >= until);
  return at < 0 ? rows.length : at + 1;
}

/** "Merged into main on ${thisComputer()} only: not pushed to origin/main yet". */
export const localOnlyText = (u: LocalOnly): string => `Merged into ${u.branch} on ${thisComputer()} only: not pushed to ${u.upstream} yet`;
