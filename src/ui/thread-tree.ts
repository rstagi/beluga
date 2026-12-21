import type { AppState } from '../core/store.js';
import { defaultAgentOf } from '../protocol.js';
import { familyIds, handmadeIn, projectFamily } from '../core/threads/family.js';
import { parentIdOf } from '../core/threads/holder.js';
import { type RequestEnd, type ThreadLive, type ThreadNode, deriveThreadState, requestEnd, settleStale, subtree } from '../core/threads/model.js';
import { type ThreadState, isThreadWorking } from '../shared/threads.js';
import type { Workspace } from '../workspaces/types.js';
import { isRunning } from './format.js';
import { activityOf } from './workspace-models.js';

/**
 * Child threads as both screens read them: which chat holds which, how each is doing and what an
 * archive or a delete would touch. A child is a normal workspace chat with a thread record on it;
 * the daemon keeps the record. Pure: no React.
 */

const WS = 'ws:';

export interface ThreadFamilyParent {
  readonly title: string;
  readonly state?: ThreadState;
  /** The chat to open. Unset: the parent is gone, or it is not a workspace chat. */
  readonly openId?: string;
  readonly gone: boolean;
}

type LiveSource = Pick<AppState, 'log' | 'approvals' | 'questions'>;

/** mixedHarnesses, once per projects list and self. */
const mixes = new WeakMap<object, { readonly self: unknown; readonly value: boolean }>();

/**
 * Whether harness marks show at all: only when the chats and worktrees listed now (not archived, not
 * a main folder) run two or more harnesses. One harness everywhere says nothing a mark would add.
 */
export function mixedHarnesses(state: Pick<AppState, 'prefs' | 'projects' | 'self'>): boolean {
  if (!state.prefs.agentThreads) return false;
  const known = mixes.get(state.projects);
  if (known && known.self === state.self) return known.value;
  const runtimes = new Set(state.projects.flatMap((p) => p.workspaces.flatMap((w) => (w.archived || w.kind === 'main' ? [] : [(w.agent ?? defaultAgentOf(state.self)).runtime]))));
  const value = runtimes.size >= 2;
  mixes.set(state.projects, { self: state.self, value });
  return value;
}

/**
 * A thread's state on this screen. The rules are the daemon's. A turn that is owed with no run yet
 * and no card yet is on its way here: queued. One whose card ended already is not: the daemon
 * settles it (settleStale), and this shows what it settles to.
 */
export function threadStateOf(state: LiveSource, ws: Workspace): ThreadState | undefined {
  const thread = ws.thread;
  if (!thread) return undefined;
  const channel = `${WS}${ws.id}`;
  const activity = activityOf(state.log, channel);
  const live: ThreadLive | undefined = activity.running ? { run: 'running', ...(activity.awaiting || state.approvals.some((a) => a.channel === channel) || state.questions.some((q) => q.channel === channel) ? { needsYou: true } : {}) } : undefined;
  if (live || !thread.owed.length) return deriveThreadState(thread, live);
  const endOf = (id: string): RequestEnd | undefined => requestEnd(state.log, channel, id);
  return thread.owed.some((id) => !endOf(id)) ? 'queued' : deriveThreadState(settleStale(thread, endOf, Date.now()));
}

/**
 * As a chat's list of threads shows it: a thread with one under it that needs you needs you too, and
 * one whose threads work is running. The list is the way to them, as none has a row in the sidebar.
 */
export function threadStateWithin(state: LiveSource & Pick<AppState, 'projects'>, ws: Workspace): ThreadState | undefined {
  const own = threadStateOf(state, ws);
  if (!own || own === 'needs_you') return own;
  const live = state.projects.flatMap((p) => p.workspaces).filter((w) => !w.archived);
  const byId = new Map(live.map((w) => [w.id, w]));
  const under = subtree(threadNodes(live), `${WS}${ws.id}`).map((n) => threadStateOf(state, byId.get(n.id)!));
  if (under.includes('needs_you')) return 'needs_you';
  return !isThreadWorking(own) && under.some((x) => x === 'running' || x === 'queued') ? 'running' : own;
}

/** The chat that started a thread. `byId`: the chats that are live. */
export function threadParent(state: LiveSource & Pick<AppState, 'assistant'>, ws: Workspace, byId: ReadonlyMap<string, Workspace>): ThreadFamilyParent {
  const thread = ws.thread!;
  const id = parentIdOf(ws);
  const parent = id === undefined ? undefined : byId.get(id);
  // A Your Mac parent has no workspace: it is there while its chat is.
  if (!parent) return { title: thread.parentTitle, gone: !state.assistant.chats.some((c) => c.channel === thread.parent) };
  const stateNow = parent.thread ? threadStateOf(state, parent) : activityOf(state.log, `${WS}${parent.id}`).running ? 'running' : undefined;
  return { title: parent.name, openId: parent.id, gone: false, ...(stateNow ? { state: stateNow } : {}) };
}

export { threadRank } from '../shared/threads.js';

/** What goes with the picked chats, for a dialog to say (core/threads/family.ts is what does it). */
export interface ThreadFamily {
  /** Their threads that are not picked themselves: all of them for a delete, those not archived yet for an archive. */
  readonly ids: readonly string[];
  readonly count: number;
  readonly running: number;
  /** The worktrees made by hand in the chats' own folders. */
  readonly handmade: readonly string[];
}

export function threadFamily(st: Pick<AppState, 'projects' | 'log' | 'selfId'>, picked: string | readonly string[], action: 'archive' | 'delete'): ThreadFamily {
  const chats = typeof picked === 'string' ? [picked] : picked;
  const all = st.projects.flatMap((p) => p.workspaces);
  const byId = new Map(all.map((w) => [w.id, w]));
  const ids = [...new Set(chats.flatMap((id) => familyIds(all, id)))].filter((id) => !chats.includes(id) && (action === 'delete' || !byId.get(id)?.archived));
  return { ids, ...tally(st, ids), handmade: [...new Set([...chats, ...ids].flatMap((id) => handmadeIn(all, id)))].filter((w) => !chats.includes(w.id)).map((w) => w.id) };
}

/** What deleting a project takes besides its own work, for its dialog: threads of its chats in other projects, and threads here of chats elsewhere. */
export function projectThreads(st: Pick<AppState, 'projects' | 'log' | 'selfId'>, projectId: string): { readonly away: ThreadTally; readonly guests: ThreadTally } {
  const { away, guests } = projectFamily(st.projects.flatMap((p) => p.workspaces), projectId);
  return { away: tally(st, away), guests: tally(st, guests) };
}

export interface ThreadTally {
  readonly count: number;
  readonly running: number;
}

function tally(st: Pick<AppState, 'log' | 'selfId'>, ids: readonly string[]): ThreadTally {
  const working = new Set(st.log.flatMap((l) => (l.type === 'agent' && l.owner === st.selfId && isRunning(l.status) ? [l.channel] : [])));
  return { count: ids.length, running: ids.filter((id) => working.has(`${WS}${id}`)).length };
}

export const threadNodes = (all: readonly Workspace[]): ThreadNode[] => all.flatMap((w) => (w.thread ? [{ id: w.id, channel: `${WS}${w.id}`, thread: w.thread }] : []));
