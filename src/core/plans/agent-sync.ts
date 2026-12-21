import type { Issue, IssueStatus } from '../board/model.js';
import type { MilestoneView, PlanView, TaskView } from './progress.js';

/**
 * BLG-1511: the board follows a milestone's Claude. It does its tasks one after another in one
 * worktree and is asked to move each along itself (task_update), but it often goes on without
 * doing so: the task it took up stayed Ready, and the one it left stayed In Progress (or the
 * other way round), so the plan looked stalled. What Beluga moves for it, worked out from the
 * plan's view (pure: pilot.ts applies it).
 */

export interface AgentMove {
  readonly issue: Issue;
  readonly to: Extract<IssueStatus, 'in_progress' | 'in_review'>;
  /** For the plan's log: “BLG-12 picked up by the agent doing “Staging””. */
  readonly why: string;
}

/** Started on the board and still open in the agent's hands: In Progress, at work, asking or stopped. */
const STARTED: ReadonlySet<TaskView['state']> = new Set(['running', 'asking', 'idle', 'stalled']);

/** When a task last changed status on the board (its newest status line), else when it was made. */
export function movedAt(issue: Issue): number {
  for (let i = issue.activity.length - 1; i >= 0; i--) if (issue.activity[i]!.kind === 'status') return issue.activity[i]!.at;
  return issue.createdAt;
}

/** The moves one milestone's Claude needs: the task it took up goes In Progress, and one it left behind In Progress goes In Review. */
function milestoneMoves(m: MilestoneView): AgentMove[] {
  const agent = m.agent;
  if (!agent || m.state === 'passed' || m.state === 'merging') return [];
  const mine = new Set([agent.worktree, ...(agent.along ?? []).map((a) => a.worktree)]);
  const who = `the agent doing “${m.milestone.title}”`;
  const out: AgentMove[] = [];
  // Taken up with the board still saying Ready.
  for (const t of m.tasks) if (t.pickedUp && t.issue) out.push({ issue: t.issue, to: 'in_progress', why: `${t.issue.key} picked up by ${who}` });
  // Its own tasks In Progress on the board, in its worktrees (one is only taken up while none is).
  const started = m.tasks.filter((t) => t.issue && !t.pickedUp && t.issue.status === 'in_progress' && STARTED.has(t.state) && mine.has(t.issue.worktrees.at(-1) ?? ''));
  if (started.length < 2) return out;
  // One at a time: the one it moved last is what it's on; the ones before, it moved on from.
  const on = started.reduce((a, b) => (movedAt(b.issue!) >= movedAt(a.issue!) ? b : a));
  const next = on.issue?.key ?? `“${on.task.title}”`;
  for (const t of started) if (t !== on) out.push({ issue: t.issue!, to: 'in_review', why: `${t.issue!.key} moved to In Review: ${who} went on to ${next}` });
  return out;
}

/** Every move the plan's milestone Claudes need now (none before it's approved). */
export function agentMoves(view: PlanView): readonly AgentMove[] {
  if (!view.plan.body) return [];
  return view.open.flatMap(milestoneMoves);
}
