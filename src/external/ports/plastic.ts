import type { AgentId } from './chat-control.js';

/**
 * A Plastic project (its tasks are Plastic workspaces, no git anywhere) as an agent works it: its
 * state, its changesets, a merge on the server, a check-in, the main folder's update. Each answer is
 * in Plastic's words, and nothing here runs git.
 */

export interface PendingPath {
  readonly path: string;
  readonly state: string;
  /** A moved file: where it was. */
  readonly from?: string;
}

/** A page of changesets takes these, as the History tab does. */
export interface ChangesetsOptions {
  /** A branch ("/main/beluga-task"), "current" (the folder's), "default" (the one tasks start from) or "all". */
  readonly branch?: string;
  readonly owner?: string;
  /** `next` of the page before. */
  readonly before?: string;
  readonly limit?: number;
}

export interface PlasticPort {
  /** The Plastic project a project, a task or a chat (by id) is in. Undefined: a git project, or none. */
  projectOf(id: string): { readonly id: string; readonly name: string } | undefined;
  /**
   * A task in pending changes mode (no branch: its work goes in the main folder as pending changes
   * and nothing is checked in), read from its record with no cm: the branch it is on, and the paths
   * Beluga put in the main folder for it. Undefined: any other task, or none.
   */
  pendingTask(id: string): { readonly onBranch: string; readonly paths: readonly string[] } | undefined;
  /** A project's main folder or a task, asked of cm now: its branch, its changesets ahead and behind, what is pending. */
  status(where: string): Promise<unknown>;
  /** What a task changed: its changesets, its files (checked in and pending), or one file's diff. */
  changes(task: string, file?: string): Promise<unknown>;
  changesets(where: string, options: ChangesetsOptions): Promise<unknown>;
  changeset(where: string, changeset: number): Promise<unknown>;
  mergePreview(task: string): Promise<unknown>;
  /**
   * Check in only these pending paths: in a project's main folder, or in a task's folder on its branch.
   * A task in pending changes mode: its work in the main folder, all of it, and `paths` is what the
   * card listed (pendingTask): refused when that is no longer what would go in.
   */
  checkin(where: string, paths: readonly string[], comment?: string): Promise<{ readonly checkedIn: readonly string[]; readonly changeset?: number }>;
  /** Check in what is pending in a task, then merge its branch on the server. */
  land(task: string): Promise<unknown>;
  updateMain(projectId: string): Promise<unknown>;
  /** A new task under a changeset's branch, at that changeset, marked as this agent's. No agent runs. */
  taskAt(projectId: string, changeset: number, by: AgentId, name?: string): Promise<{ readonly id: string; readonly branch?: string }>;
}
