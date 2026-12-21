import { worktreeTasks } from './branch-state.js';
import { needBoard } from './board/registry.js';
import type { Session } from './session.js';

/**
 * A worktree's Finish step: the project's "When a plan is ready" choice (beluga.json planDone),
 * done for this one worktree. "Move its tasks" moves the board tasks it does; "Ask the agent" sends the
 * project's steps to its conversation. A pull request or a merge here have their own steps.
 */
export function finishWorktree(s: Session, id: string): { readonly ok: boolean; readonly message: string } {
  const ctl = s.workspaces;
  const ws = ctl?.manager.find(id);
  if (!ctl || !ws) return { ok: false, message: 'Couldn’t find this worktree' };
  const state = s.store.getState();
  const step = state.projects.find((p) => p.id === ws.projectId)?.scripts?.planDone;
  if (step?.do === 'agent') {
    ctl.askClaudeToFinish(id, step.prompt);
    return { ok: true, message: 'Your agent is doing this project’s steps in this conversation' };
  }
  if (step?.do === 'status') {
    const work = needBoard(s);
    const tasks = worktreeTasks(state.board.issues, id);
    if (!tasks.length) return { ok: false, message: 'This worktree has no task on the board to move' };
    for (const t of tasks) work.board.move(t.id, step.status, {}, work.me());
    return { ok: true, message: `${tasks.map((t) => t.key).join(', ')} moved to ${step.status === 'done' ? 'Done' : 'In Review'}` };
  }
  return { ok: false, message: 'This project opens a pull request or merges here: use that step' };
}
