import type { AppState } from '@beluga/core/store.js';
import type { Plan } from '@beluga/core/plans/model.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { planPrs } from '../../../../src/core/plans/model.js';
import { planShelf } from '../../../../src/core/plans/owner.js';
import { laterUntil } from '../../../../src/core/triage/facts.js';
import { defaultAgentOf } from '../../../../src/protocol.js';
import { modelName } from '../../../../src/shared/agent-label.js';
import { myModel } from '../chat/my-agent.js';
import { rowHolders } from '../../../../src/core/threads/holder.js';
import { type Signal, type UnreadEntry, conversationEntries, planSignal, workspaceSignal } from './attention-model.js';
import { hereOf } from './here.js';
import { type ChatFilter, FILTER_GROUPS, type FilterStatus, type FilterType, type Starter } from './filter-prefs.js';

export { type ChatFilter, FILTER_GROUPS, type FilterStatus, type FilterType, NO_FILTER, type Starter, filterOf } from './filter-prefs.js';

/**
 * The sidebar's chat filter: what each conversation row is (its type, status, project, agent and
 * model, and who started it), and whether it passes. Any option of a group passes it; a row must
 * pass every group that has one on. Kept in this Mac's own prefs (lib/prefs.ts), never synced.
 */

/** What a row is, for the filter. A row with no agent (a message) or no starter (a sentinel's run) fails a group that asks for one. */
export interface RowFacts {
  readonly type: FilterType;
  readonly status: readonly FilterStatus[];
  readonly project: string;
  readonly agent?: { readonly runtime: string; readonly label: string; readonly model: string };
  readonly started?: Starter;
}

export interface FilterOption<K extends string = string> {
  readonly key: K;
  readonly label: string;
}
export interface AgentOption extends FilterOption {
  readonly models: readonly FilterOption[];
}
export interface FilterOptions {
  readonly type: readonly FilterOption<FilterType>[];
  readonly status: readonly FilterOption<FilterStatus>[];
  readonly project: readonly FilterOption[];
  readonly agent: readonly AgentOption[];
  readonly started: readonly FilterOption<Starter>[];
}

export const TYPE_LABELS: Readonly<Record<FilterType, string>> = { chat: 'Chat', question: 'Project question', worktree: 'Worktree', plan: 'Plan', shared: 'Shared with me', message: 'Message', sentinel: 'Sentinel run' };
export const STATUS_LABELS: Readonly<Record<FilterStatus, string>> = { needs: 'Needs you', unread: 'Unread', working: 'Working', pr: 'Has a pull request', later: 'Later' };
export const STARTER_LABELS: Readonly<Record<Starter, string>> = { me: 'Me', agent: 'An agent', friend: 'A friend' };

type Source = Parameters<typeof workspaceSignal>[0] & Pick<AppState, 'prefs' | 'prs' | 'triage'>;

/** Whether a row passes: every group with an option on has one the row matches. */
export function passes(filter: ChatFilter, row: RowFacts): boolean {
  if (filter.type.length && !filter.type.includes(row.type)) return false;
  if (filter.status.length && !filter.status.some((x) => row.status.includes(x))) return false;
  if (filter.project.length && !filter.project.includes(row.project)) return false;
  if (filter.agent.length && !(row.agent && filter.agent.some((k) => k === row.agent!.runtime || k === `${row.agent!.runtime}:${row.agent!.model}`))) return false;
  if (filter.started.length && !(row.started && filter.started.includes(row.started))) return false;
  return true;
}

/** How many options are on. */
export const filterCount = (filter: ChatFilter): number => FILTER_GROUPS.reduce((n, g) => n + filter[g].length, 0);

/** A conversation in a list (the categories, Unread). */
export function entryFacts(state: Source, e: UnreadEntry): RowFacts {
  switch (e.kind) {
    case 'workspace':
      return workspaceFacts(state, e.ws, e.signal);
    case 'plan':
      return planFacts(state, e.plan, e.signal);
    case 'shared':
      return { type: 'shared', status: statusOf(state, e.channel, e.signal, false), project: '', started: 'friend' };
    case 'dm':
    case 'group':
      return { type: 'message', status: statusOf(state, e.channel, e.signal, false), project: '' };
    case 'sentinel':
      return { type: 'sentinel', status: statusOf(state, e.channel, e.signal, false), project: e.project?.id ?? '' };
  }
}

/** A chat or worktree of yours. `signal`: when the caller has it already. */
export function workspaceFacts(state: Source, ws: Workspace, signal: Signal = workspaceSignal(state, ws)): RowFacts {
  const project = state.projects.find((p) => p.id === ws.projectId);
  // A task taking turns in the main folder (BLG-1068) has a branch of its own: it's work, as a worktree is.
  const type: FilterType = ws.kind === 'chat' && !ws.turn ? (project?.root ? 'question' : 'chat') : 'worktree';
  const pr = state.prs[ws.id];
  return {
    type,
    status: statusOf(state, `ws:${ws.id}`, signal, pr !== undefined && pr.state !== 'CLOSED'),
    project: project?.root ? project.id : '',
    agent: agentOf(state, ws.agent, ws.model),
    started: ws.startedByAgent ? 'agent' : ws.handedFrom || ws.askedFrom?.by ? 'friend' : 'me',
  };
}

/** A plan: one row for its conversation and its tasks. */
export function planFacts(state: Source, plan: Plan, signal: Signal = planSignal(state, plan)): RowFacts {
  const shelf = planShelf(plan);
  const project = state.projects.find((p) => p.id === shelf && p.root);
  return { type: 'plan', status: statusOf(state, `plan:${plan.id}`, signal, planPrs(plan).length > 0), project: project ? project.id : '', agent: agentOf(state, plan.agent, undefined), started: 'me' };
}

/**
 * The options there are now: those some row has, and those you picked (so you can take one off when
 * no row has it any more). Later only with the categories on.
 */
export function filterOptions(state: Pick<AppState, 'projects'>, rows: readonly RowFacts[], picked: ChatFilter, categories: boolean): FilterOptions {
  const has = <K extends string>(keys: readonly K[], got: (k: K) => boolean, chosen: readonly K[]): K[] => keys.filter((k) => got(k) || chosen.includes(k));
  const type = has(Object.keys(TYPE_LABELS) as FilterType[], (k) => rows.some((r) => r.type === k), picked.type).map((key) => ({ key, label: TYPE_LABELS[key] }));
  const status = has((Object.keys(STATUS_LABELS) as FilterStatus[]).filter((k) => k !== 'later' || categories), (k) => rows.some((r) => r.status.includes(k)), picked.status).map((key) => ({ key, label: STATUS_LABELS[key] }));
  const projectKeys = new Set([...rows.map((r) => r.project), ...picked.project]);
  const project = [...state.projects.filter((p) => p.root && projectKeys.has(p.id)).map((p) => ({ key: p.id, label: p.name })), ...(projectKeys.has('') ? [{ key: '', label: 'No project' }] : [])];
  const agents = new Map<string, { label: string; models: Map<string, string> }>();
  for (const r of rows) {
    if (!r.agent) continue;
    const a = agents.get(r.agent.runtime) ?? { label: r.agent.label, models: new Map<string, string>() };
    a.models.set(`${r.agent.runtime}:${r.agent.model}`, r.agent.model ? modelName(r.agent.model) : 'Default model');
    agents.set(r.agent.runtime, a);
  }
  const agent = [...agents].map(([key, a]) => ({ key, label: a.label, models: [...a.models].sort(([x], [y]) => x.localeCompare(y)).map(([k, label]) => ({ key: k, label })) }));
  const started = has(Object.keys(STARTER_LABELS) as Starter[], (k) => rows.some((r) => r.started === k), picked.started).map((key) => ({ key, label: STARTER_LABELS[key] }));
  return { type, status, project, agent, started };
}

function statusOf(state: Source, channel: string, signal: Signal, pr: boolean): FilterStatus[] {
  const out: FilterStatus[] = [];
  if (signal.level === 'needs') out.push('needs');
  if (signal.unread > 0) out.push('unread');
  if (signal.working) out.push('working');
  if (pr) out.push('pr');
  if (state.prefs.chatCategories && laterUntil(state, channel) !== undefined) out.push('later');
  return out;
}

/** The agent and model a conversation runs on: its own, else your default agent, and that agent's model, else your default model. */
function agentOf(state: Pick<AppState, 'prefs'>, own: Workspace['agent'], model: string | undefined): RowFacts['agent'] {
  const mine = defaultAgentOf(state.prefs);
  const agent = own ?? mine;
  const fallback = own && own.runtime !== mine.runtime ? (own.model ?? '') : (own?.model ?? myModel(state.prefs));
  return { runtime: agent.runtime, label: agent.label, model: model ?? fallback };
}

/**
 * What the sidebar shows with a filter on: the channels of the rows that pass, and the projects they
 * are in. The conversation you're in always shows (and its project), as a folded list keeps it.
 * `matches`: how many rows pass on their own (0: "No chats match").
 */
export function filterView(state: AppState, filter: ChatFilter): { readonly channels: ReadonlySet<string>; readonly projects: ReadonlySet<string>; readonly matches: number } {
  const here = hereOf(state);
  const channels = new Set<string>();
  const projects = new Set<string>();
  let matches = 0;
  for (const e of conversationEntries(state)) {
    const pass = passes(filter, entryFacts(state, e));
    if (pass) matches++;
    if (!pass && e.channel !== here) continue;
    channels.add(e.channel);
    if (e.kind === 'workspace' || e.kind === 'plan') projects.add(e.project?.id ?? '');
  }
  // A thread you're in shows as its chat's row.
  const holder = state.view.kind === 'workspace' ? rowHolders(state).get(state.view.id) : undefined;
  if (holder) channels.add(`ws:${holder}`);
  return { channels, projects, matches };
}

