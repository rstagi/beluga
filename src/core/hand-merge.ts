import type { DomainState } from './store.js';
import { planOwnerOf } from './plans/owner.js';
import { worktreeOrigin } from '../workspaces/origin.js';
import type { Workspace } from '../workspaces/types.js';

/**
 * A worktree merged into main outside Beluga (a `git merge` in the main folder, then maybe a push;
 * by hand or by an agent, BLG-1428): Beluga notices it in git's status and does what its own Merge
 * does. Its chat gets the merged line, and its task moves (Done, or In Review until the remote has it).
 */

/**
 * After Beluga starts, hand merges wait this long: a pull request merged while it was closed is
 * heard from GitHub first, so it is said as that pull request, never as a merge by hand.
 */
export const HAND_MERGE_GRACE_MS = 90_000;

/**
 * Whether `ws` reads as merged by hand and nothing said so yet: all its work is in its base, with no
 * changes left, and no pull request, Merge into main, Straight to main or plan accounts for it.
 * `mergedHead` is set once it's said, so each merge is said once, across restarts too.
 */
export function handMergeDue(state: Pick<DomainState, 'prs' | 'plans' | 'board'>, ws: Workspace): boolean {
  if (ws.kind !== 'worktree' || ws.archived || ws.pending || !ws.branch || worktreeOrigin(ws) !== 'beluga') return false;
  // A Plastic task has no git: its merge is Beluga's, on the server, kept on its record (plasticTask.merged).
  if (ws.plasticTask) return false;
  if (!ws.status?.landed || ws.status.changed > 0) return false;
  if (ws.mergedHead || ws.prDone !== undefined || ws.landOnBase || state.prs[ws.id]) return false;
  return !planOwnerOf(state.plans, state.board, ws.id);
}
