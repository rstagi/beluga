// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { AppState } from '../../../../src/core/store.js';
import { rowHolders } from '../../../../src/core/threads/holder.js';
import { filedUnder, planTitle, plansHere } from '../../../../src/core/plans/model.js';
import { liveFrom, planView } from '../../../../src/core/plans/progress.js';
import { planStatus } from '../plans/plans-model.js';
import type { MachineView } from '../../../../src/machines/machines.js';
import { sameRepo } from '../../../../src/shared/repo-key.js';
import { stateOf } from '../../../../src/ui/workspace-models.js';
import type { Workspace } from '../../../../src/workspaces/types.js';
import { type Signal, workspaceSignal } from '../layout/attention-model.js';
import { seenAgo } from './model.js';

/**
 * Every computer's work in this app's lists (BLG-785), as plain data: what each computer has
 * (its projects with their worktrees and chats, plans, sentinels, tasks, dashboards), kept as last
 * seen so an offline computer's items stay, greyed, with when it was seen. Matched to this Mac's
 * projects by git origin, else by name (BLG-1434). No DOM here (tests/mac-remote-work.test.ts).
 */

/** What a row's git dot says there, when it says something (uncommitted work to land, ready to merge, a conflict). */
export interface RemoteGit {
  readonly tone: 'warn' | 'info' | 'error';
  readonly label: string;
}

export interface RemoteWorkspace {
  readonly id: string;
  readonly name: string;
  readonly kind: 'main' | 'worktree' | 'chat';
  /** What it waits on there (BLG-1434): needs you, news, Claude at work. None: idle. */
  readonly signal?: Signal;
  /** Its git state there, when the row shows a dot for it. */
  readonly git?: RemoteGit;
}

export interface RemoteProject {
  readonly id: string;
  readonly name: string;
  /** Its git origin there, without any sign-in (BLG-1434): how it's matched to this Mac's project. */
  readonly origin?: string;
  readonly workspaces: readonly RemoteWorkspace[];
}

/** A project of this Mac's, as remote work is matched to it. */
export interface LocalProject {
  readonly name: string;
  readonly origin?: string;
}

export interface RemoteSnapshot {
  readonly projects: readonly RemoteProject[];
  /** `home`: its conversation (`ws:<id>`), so a demo computer lists only the plan it runs. */
  /** `status`: how it is, in words (Running, Waiting for you), as this Mac's own list says it. */
  readonly plans: ReadonlyArray<{ readonly id: string; readonly title: string; readonly projectId: string; readonly status: string; readonly home?: string }>;
  readonly sentinels: ReadonlyArray<{ readonly id: string; readonly name: string; readonly projectId?: string; readonly paused?: boolean }>;
  readonly tasks: ReadonlyArray<{ readonly id: string; readonly key: string; readonly title: string; readonly status: string; readonly projectId: string }>;
  readonly dashboards: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

/** One computer's work: live while its screen is open, else as last seen. */
export interface RemoteSource {
  readonly machine: MachineView;
  readonly snapshot?: RemoteSnapshot;
  /** Its screen is open now (else this is what it had when last seen). */
  readonly live: boolean;
  /** When the snapshot was taken. */
  readonly at?: number;
}

/**
 * Each computer's source: its snapshot as last kept, live while its screen is open. `machines` holds
 * your computers and the factories you're in (runs-on-model.ts withFactories): a member's factory is
 * never one of their computers, and without it here the work they start there shows nowhere.
 */
export function sourcesOf(machines: readonly MachineView[], kept: ReadonlyMap<string, { readonly snapshot: RemoteSnapshot; readonly at: number }>, live: (id: string) => boolean): RemoteSource[] {
  return machines.map((machine) => {
    const k = kept.get(machine.id);
    return { machine, live: live(machine.id), ...(k ? { snapshot: k.snapshot, at: k.at } : {}) };
  });
}

const LIMIT = 200;

const GIT_TONES: ReadonlySet<string> = new Set(['warn', 'info', 'error']);

/** A workspace as its row there draws it: what it waits on, and its git dot (as workspace-row.tsx). */
function rowOf(state: AppState, w: Workspace, now: number): RemoteWorkspace {
  const signal = workspaceSignal(state, w, now);
  const st = stateOf(state, w, 0, now);
  return {
    id: w.id,
    name: w.name,
    kind: w.kind,
    ...(signal.level !== 'idle' || signal.remindAt ? { signal } : {}),
    ...(GIT_TONES.has(st.tone) ? { git: { tone: st.tone as RemoteGit['tone'], label: st.label } } : {}),
  };
}

/** How many of a computer's tasks its snapshot carries: far more than anyone keeps open. */
export const TASK_LIMIT = 2000;

type BoardIssue = AppState['board']['issues'][number];

/**
 * A computer's tasks for the other computers (BLG-1468): every one not archived, so your computers
 * see all of each other's. The board keeps its oldest first: past the limit, the newest stay.
 */
export function tasksOf(issues: readonly BoardIssue[]): RemoteSnapshot['tasks'] {
  const open = issues.filter((i) => i.archivedAt === undefined);
  return open.slice(Math.max(0, open.length - TASK_LIMIT)).map((i) => ({ id: i.id, key: i.key, title: i.title, status: i.status, projectId: i.projectId }));
}

/** What the lists need of a computer's state (nothing else is kept). A chat's threads stay off them, as on that computer. */
export function snapshotOf(state: AppState, now = Date.now()): RemoteSnapshot {
  const holders = rowHolders(state);
  return {
    projects: state.projects.slice(0, LIMIT).map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.origin ? { origin: p.origin } : {}),
      workspaces: p.workspaces
        .filter((w) => !w.archived && !holders.has(w.id))
        .slice(0, LIMIT)
        .map((w) => rowOf(state, w, now)),
    })),
    // Only plans that run there (one moved away is a record there: it's listed where it went, BLG-1447), the newest kept.
    plans: plansHere(state.plans).slice(-LIMIT).map((p) => ({ id: p.id, title: planTitle(p), projectId: filedUnder(p) ?? 'chats', status: planStatus(planView(p, state.board, liveFrom(state))).label, home: p.home })),
    sentinels: state.sentinel.items.slice(0, LIMIT).map((x) => ({ id: x.id, name: x.name, ...(x.projectId ? { projectId: x.projectId } : {}), ...(x.paused ? { paused: true } : {}) })),
    tasks: state.board.enabled ? tasksOf(state.board.issues) : [],
    dashboards: (state.sentinel.dashboards ?? []).slice(0, 50).map((d) => ({ id: d.id, name: d.name })),
  };
}

/** A row from a computer: the computer, and whether it's offline (greyed, with when it was seen). */
export interface Tagged<T> {
  readonly machine: MachineView;
  readonly item: T;
  readonly offline: boolean;
  readonly at?: number;
}

const tag = <T,>(src: RemoteSource, item: T): Tagged<T> => ({ machine: src.machine, item, offline: !src.live || src.machine.status !== 'online', ...(src.at !== undefined ? { at: src.at } : {}) });

/**
 * Whether a computer's project is this Mac's `local` one: the same repository by origin, else the
 * same name (but never two different origins that only share a folder name).
 */
export function sameProject(remote: Pick<RemoteProject, 'id' | 'name' | 'origin'>, local: LocalProject): boolean {
  if (remote.id === CHATS) return false;
  if (remote.origin && local.origin) return sameRepo(remote.origin, local.origin);
  return remote.name === local.name;
}

/** A computer's project with its origin: its own, else what the computer says of it (an older one's snapshot has none). */
function withOrigin(src: RemoteSource, p: RemoteProject): RemoteProject {
  if (p.origin) return p;
  const origin = src.machine.info?.projects?.find((x) => x.name === p.name)?.origin;
  return origin ? { ...p, origin } : p;
}

/** A computer's worktrees and chats in this Mac's project `local` (its main folder's own conversation is the project's). */
export function remoteWorkIn(local: LocalProject, sources: readonly RemoteSource[]): Array<Tagged<RemoteWorkspace & { readonly projectId: string }>> {
  return remoteWorkWhere((p) => sameProject(p, local), sources);
}

/** The id of a computer's chats outside a project (src/workspaces/manager.ts CHATS_PROJECT). */
const CHATS = 'chats';

/** A computer's chats outside a project, for this Mac's Chats (BLG-1426): a chat there is a chat here too. */
export function remoteChats(sources: readonly RemoteSource[]): Array<Tagged<RemoteWorkspace & { readonly projectId: string }>> {
  return remoteWorkWhere((p) => p.id === CHATS, sources);
}

function remoteWorkWhere(pick: (p: RemoteProject) => boolean, sources: readonly RemoteSource[]): Array<Tagged<RemoteWorkspace & { readonly projectId: string }>> {
  return sources.flatMap((src) =>
    (src.snapshot?.projects ?? [])
      .map((p) => withOrigin(src, p))
      .filter(pick)
      .flatMap((p) => p.workspaces.filter((w) => w.kind !== 'main').map((w) => tag(src, { ...w, projectId: p.id }))),
  );
}

/** A computer's projects this Mac doesn't have (by origin, else by name), with their worktrees and chats. */
export function remoteOnlyProjects(locals: readonly LocalProject[], sources: readonly RemoteSource[]): Array<Tagged<RemoteProject>> {
  return sources.flatMap((src) =>
    (src.snapshot?.projects ?? [])
      .map((p) => withOrigin(src, p))
      .filter((p) => p.id !== CHATS && !locals.some((l) => sameProject(p, l)))
      .map((p) => tag(src, p)),
  );
}

/** The project's name on its computer (for a plan's or a task's row). */
const projectName = (src: RemoteSource, id: string | undefined): string | undefined => src.snapshot?.projects.find((p) => p.id === id)?.name;

export const remotePlans = (sources: readonly RemoteSource[]) => sources.flatMap((src) => (src.snapshot?.plans ?? []).map((p) => tag(src, { ...p, project: projectName(src, p.projectId) })));
export const remoteSentinels = (sources: readonly RemoteSource[]) => sources.flatMap((src) => (src.snapshot?.sentinels ?? []).map((x) => tag(src, { ...x, project: projectName(src, x.projectId) })));
export const remoteTasks = (sources: readonly RemoteSource[]) => sources.flatMap((src) => (src.snapshot?.tasks ?? []).map((t) => tag(src, { ...t, project: projectName(src, t.projectId) })));
/**
 * A computer's tasks in any of this Mac's projects `locals` (by origin, else by name, as worktrees
 * are matched; BLG-1468). A task this Mac already has (a teamed one, the same id) isn't listed twice.
 */
export function remoteTasksIn(locals: readonly LocalProject[], sources: readonly RemoteSource[], here: ReadonlySet<string> = new Set()) {
  return sources.flatMap((src) => {
    const projects = (src.snapshot?.projects ?? []).map((p) => withOrigin(src, p)).filter((p) => locals.some((l) => sameProject(p, l)));
    const ids = new Map(projects.map((p) => [p.id, p.name] as const));
    return (src.snapshot?.tasks ?? []).filter((t) => ids.has(t.projectId) && !here.has(t.id)).map((t) => tag(src, { ...t, project: ids.get(t.projectId) }));
  });
}
export const remoteDashboards =(sources: readonly RemoteSource[]) => sources.flatMap((src) => (src.snapshot?.dashboards ?? []).map((d) => tag(src, d)));

/** "build-box", or "build-box · offline, seen 5 min ago". */
export function whereLine(t: Pick<Tagged<unknown>, 'machine' | 'offline' | 'at'>, now = Date.now()): string {
  if (!t.offline) return t.machine.name;
  const seen = t.machine.lastSeen ?? t.at;
  return seen ? `${t.machine.name} · offline, seen ${seenAgo(now - seen)}` : `${t.machine.name} · offline`;
}

/** A computer's short name for a tag: its first word or two, at most 14 characters. */
export function shortName(name: string): string {
  const words = name.trim().split(/\s+/);
  const two = words.slice(0, 2).join(' ');
  return (two.length <= 14 ? two : words[0]!).slice(0, 14);
}

/**
 * A demo computer is this daemon pretending (src/machines/demo.ts): only the work it says it runs
 * is its own, so nothing of this Mac's shows twice.
 */
export function onlyItsWork(snapshot: RemoteSnapshot, work: ReadonlyArray<{ readonly channel: string }> | undefined): RemoteSnapshot {
  const ids = new Set((work ?? []).map((w) => w.channel.replace(/^ws:/, '')));
  const projects = snapshot.projects.map((p) => ({ ...p, workspaces: p.workspaces.filter((w) => ids.has(w.id)) })).filter((p) => p.workspaces.length);
  // A plan whose conversation is its work: the plan it runs (BLG-1447).
  return { projects, plans: snapshot.plans.filter((p) => p.home && ids.has(p.home.replace(/^ws:/, ''))), sentinels: [], tasks: [], dashboards: [] };
}
