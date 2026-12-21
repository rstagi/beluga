import type { MacTools, PhoneTools } from '../../agent/types.js';
import type { AgentPlanOptions } from '../../core/plans/work.js';
import type { AgentId } from './chat-control.js';
import type { FamilyReads } from './family.js';
import type { PlasticPort } from './plastic.js';

/**
 * The worktree life cycle, and looking at this Mac and the phone. A task or plan started here runs
 * nothing as you: a task's first message goes through the chat port, and an agent writes its own plan.
 */

export interface WorktreeRef {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly archived: boolean;
  /** A chat archives and restores as a worktree does, but has no branch to merge. */
  readonly kind: 'worktree' | 'chat';
}

export type MergeOutcome = { readonly merged: true; readonly mainFolder?: { readonly kind: string; readonly message: string }; /** force, on Plastic: an agent was asked to update the main folder around your changes there. */ readonly resolving?: boolean; readonly note?: string } | { readonly merged: false; readonly reason: string; readonly files: readonly string[]; /** handleConflicts: its agent was asked to resolve them (the merge follows), or why it wasn't. */ readonly resolving?: boolean; readonly note?: string };

/** What came along with a new task: where from, how many files, their paths (the first 200), and what stayed behind. */
export interface CarriedResult {
  readonly from: string;
  readonly count: number;
  readonly paths: readonly string[];
  readonly skipped?: readonly string[];
}

/** Where a new task's work goes, as the new task form's Then: its own branch, Straight to main, or (Plastic) pending changes in the main folder. */
export type TaskThen = 'branch' | 'land' | 'pending';

export interface WorkspacePort extends Pick<FamilyReads, 'family'> {
  /** A worktree or a chat, archived or not. Never a main folder. */
  worktree(ref: string): WorktreeRef | undefined;
  /** A task an agent can see, by its key. */
  /** runtime: the agent the task names to work it, when it names one. */
  /** workingIn: the chat of the live worktree already on it, where its work goes on. */
  /** starting: a start in flight (preparing) or one that failed, and why (B2-155). */
  task(key: string): { readonly key: string; readonly projectId: string; readonly runtime?: string; readonly workingIn?: string; readonly starting?: { readonly state: 'preparing' | 'failed'; readonly why?: string } } | undefined;
  /**
   * Starts the task: what is quick and may refuse happens first (reading local changes, the check-in),
   * then the task shows preparing (a second start while it does is refused) and `ready` makes its
   * worktree, marked as this agent's. → what was checked in and carried, and `ready`: its chat and
   * what its first message says. Settle it with startSettled. `checkinPaths`: main-folder paths of a
   * Plastic project checked in first (only those), so the task's branch starts from them.
   * `localChanges`: the task's folder starts with a workspace's local changes (uncommitted, or pending
   * on Plastic), as local changes; `from`: that workspace's id (unset: the main folder). Refused, with
   * the reason, before the task is made. → `carried`: what came along, and what was left behind
   * (`skipped`: secrets and Beluga's own files).
   * `then`: where the task's work goes, as the new task form's Then; unset, as the project is set.
   */
  startTask(key: string, by: AgentId, checkinPaths?: readonly string[], localChanges?: { readonly from?: string }, then?: TaskThen): Promise<{ readonly ready: Promise<{ readonly chatId: string; readonly message: string }>; readonly checkedIn?: { readonly paths: readonly string[]; readonly changeset?: number }; readonly carried?: CarriedResult }>;
  /** Tasks with a start preparing or failed (B2-155), for list_work. */
  starts(): ReadonlyArray<{ readonly key: string; readonly projectId: string; readonly state: 'preparing' | 'failed'; readonly why?: string }>;
  /** A start's end: its agent started (no why), or it failed (why, shown on the task) and the worktree it made (chatId) is archived. */
  startSettled(key: string, failed?: { readonly why: string; readonly chatId?: string }): Promise<void>;
  /** A plan with no run: the agent writes its draft, or sends the goal to its chat. `options`: the New Plan sheet's picks. → the plan and its chat. */
  startPlan(projectId: string, goal: string, by: AgentId, options?: AgentPlanOptions): Promise<{ readonly id: string; readonly chatId: string }>;
  archive(id: string): Promise<boolean>;
  restore(id: string): Promise<boolean>;
  /**
   * `handleConflicts`: on a conflict, the worktree's agent is asked to resolve it, and the merge follows.
   * `force`: the worktree's uncommitted changes are committed first, and the main folder's own don't stop it.
   * Where the merge would overwrite one of those, the worktree's agent merges with them set aside and back (B2-71).
   */
  merge(id: string, handleConflicts?: boolean, force?: boolean): Promise<MergeOutcome | undefined>;
  /** The keys of the open tasks that a worktree's task waits on (B2-156): merge_worktree notes them, and still merges. */
  openBlockers?(id: string): readonly string[];
  /** A Plastic project's own steps (its tasks are Plastic workspaces, no git). */
  readonly plastic: PlasticPort;
  mac(): MacTools;
  /** Undefined: no phone is set up. */
  phone(): PhoneTools | undefined;
  /** You turned the phone off for agents. */
  phoneOff(): boolean;
  /** The phone's own setting for agents and your runs. */
  phoneUse(): 'off' | 'ask' | 'use' | 'full';
}
