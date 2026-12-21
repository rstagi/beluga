import type { AgentRef } from '../../protocol.js';
import { agentName } from '../../shared/agent-label.js';
import { type PlanBody, milestoneAgent, milestoneOfTask } from './model.js';

/**
 * The agent a plan's task card names, with its model (Mac: packages/mac/src/plans/TaskAgentChip.tsx).
 * Read from what plans already keep: the builder (`Plan.agent`, BLG-982), a task's own agent, and
 * the workspace a task runs in. Browser-safe.
 */

/** A workspace as the store keeps it: its agent without the model, the model beside it (the manager's agentFields). */
type SeenWorkspace = { readonly id: string; readonly agent?: AgentRef; readonly model?: string };

export interface TaskAgentState {
  readonly projects: ReadonlyArray<{ readonly id: string; readonly name: string; readonly workspaces: ReadonlyArray<SeenWorkspace> }>;
  readonly prefs: { readonly projectAgents?: Readonly<Record<string, AgentRef>> };
}

/** A plan as it's read here: its builder, and its milestones (each may have its own, BLG-1558). */
type SeenPlan = { readonly agent?: AgentRef; readonly body?: PlanBody; readonly draft?: PlanBody };

/** A plan's task as it's read here: the repo it runs in, and who it's given to. */
interface SeenTask {
  readonly worktree?: string;
  readonly forYou?: boolean;
  readonly task?: { readonly id?: string; readonly project?: string };
  readonly issue?: { readonly agent?: AgentRef; readonly projectId?: string };
}

export interface TaskAgentSeen {
  /** The agent and model; none: nothing to show (your default agent works it, or it's yours to do). */
  readonly agent?: AgentRef;
  /** It's at work (its worktree's agent), or not yet (who will work it). */
  readonly ran: boolean;
}

/** A workspace's agent with its model put back (none: your default agent). */
export const workspaceAgent = (w: SeenWorkspace | undefined): AgentRef | undefined => (w?.agent ? { ...w.agent, ...(w.model ? { model: w.model } : {}) } : undefined);

/**
 * Who a task card names. At work: its worktree's agent now (changing it in that conversation shows
 * here). Not yet: the agent it will start on, in the order `PlanPilot` starts it (: the task's own, else
 * its milestone's builder (BLG-1558), else the plan's), else its project's agent; none of those: nothing (your default). A task that's
 * yours to do (`forYou`) names no agent. Without `plan` (the canvas), only one at work shows.
 */
export function taskAgentSeen(
  plan: SeenPlan | undefined,
  t: SeenTask,
  st: TaskAgentState,
): TaskAgentSeen {
  if (t.forYou) return { ran: false };
  if (t.worktree) {
    const w = st.projects.flatMap((p) => p.workspaces).find((x) => x.id === t.worktree);
    if (w) {
      const agent = workspaceAgent(w);
      return { ...(agent ? { agent } : {}), ran: true };
    }
  }
  if (!plan) return { ran: false };
  const at = t.issue?.projectId ?? t.task?.project;
  const project = at && st.projects.find((p) => p.id === at)?.name;
  const builder = milestoneAgent(plan, t.task?.id ? milestoneOfTask(plan.body ?? plan.draft, t.task.id) : undefined);
  const own = t.issue?.agent ?? builder ?? (project ? st.prefs.projectAgents?.[project] : undefined);
  return { ...(own ? { agent: own } : {}), ran: false };
}

/** The planning chat's agent: the worktree conversation the plan was made in (`plan.home`); none: your default agent. */
export function homeAgent(plan: { readonly home?: string }, st: TaskAgentState): AgentRef | undefined {
  const id = plan.home?.startsWith('ws:') ? plan.home.slice(3) : undefined;
  return id ? workspaceAgent(st.projects.flatMap((p) => p.workspaces).find((w) => w.id === id)) : undefined;
}

const sameAgent = (a: AgentRef | undefined, b: AgentRef | undefined): boolean => (a && b ? a.runtime === b.runtime && taskAgentWords(a) === taskAgentWords(b) : !a && !b);

/**
 * Every task names the planning chat's agent (`homeAgent`): the cards would only say it again, so
 * none of them names an agent (the canvas, the outline and the phone). One task on another agent,
 * and they all say theirs. Tasks that are yours don't count.
 */
export function planAgentsQuiet(
  plan: SeenPlan & { readonly home?: string },
  tasks: Iterable<SeenTask>,
  st: TaskAgentState,
): boolean {
  const home = homeAgent(plan, st);
  for (const t of tasks) if (!t.forYou && !sameAgent(taskAgentSeen(plan, t, st).agent, home)) return false;
  return true;
}

/** Its words on the card: the agent, with its model when one is known ("Claude (Haiku)"), as a plan's agents are named. */
export const taskAgentWords = (agent: AgentRef): string => agentName(agent, { model: true });
