import { type AppState, type View, shownChannel } from '@beluga/core/store.js';
import type { Plan } from '@beluga/core/plans/model.js';
import type { RunSummary, Sentinel, SentinelState } from '@beluga/core/sentinel/model.js';
import { planShelf } from '../../../../src/core/plans/owner.js';
import { anyRunning, chatPlaceOf, isSentinelView, sidebarLine, sidebarSentinels } from '../sentinel/sentinel-model.js';
import { type UnreadEntry, sentinelEntries } from './attention-model.js';
import type { SidebarMode } from './sidebar-mode.js';

export { type SidebarMode, sidebarModeOf } from './sidebar-mode.js';

/**
 * The bar of places at the sidebar's foot (PlacesBar.tsx): what each tile puts in the sidebar (its
 * mode), what it says of Sentinel, and the plans that still need a row.
 */

/** A place's mark: something waits for you, something is wrong, or something runs now. */
export type PlaceMark = 'needs' | 'problem' | 'live';

const CHAT_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['assistant', 'draft', 'draft_worktree', 'workspace', 'shared', 'room', 'conversation']);
const WORK_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['tasks', 'task', 'issues', 'gh_issue', 'pulls', 'actions', 'gh_run', 'plans', 'plan', 'team_plan', 'queue']);

/**
 * The sidebar's mode once a page opens: Work for Work's lists and pages, Sentinel for Sentinel's, Files
 * for Files, Chats for a conversation (opened from ⌘K, a link, Start on a task). Two stay where they
 * are: a plan opened from its row in Chats, and a run's chat opened from Sentinel's list (`runChat`).
 * Any other page (the Overview, Usage, Search) keeps the mode.
 */
export function modeOfView(view: View, current: SidebarMode, runChat: (channel: string) => boolean = () => false): SidebarMode {
  if (view.kind === 'plan' && current === 'chats') return current;
  if (WORK_VIEWS.has(view.kind)) return 'work';
  if (isSentinelView(view.kind)) return 'sentinel';
  if (view.kind === 'files') return 'files';
  if (!CHAT_VIEWS.has(view.kind)) return current;
  const channel = shownChannel(view);
  return current === 'sentinel' && channel !== undefined && runChat(channel) ? current : 'chats';
}

/** Sentinel's sidebar: each sentinel by name, with its runs (the chats it had) newest first. */
export function sentinelRunGroups(state: Pick<SentinelState, 'items' | 'runs'>): ReadonlyArray<{ readonly sentinel: Sentinel; readonly runs: readonly RunSummary[] }> {
  return [...state.items]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((sentinel) => ({ sentinel, runs: state.runs.filter((r) => r.sentinelId === sentinel.id).sort((a, b) => b.startedAt - a.startedAt) }));
}

/** The chat a run opens to from Sentinel's sidebar: none once it was put away or deleted (its page says so). */
export function runChatOf(run: Pick<RunSummary, 'channel' | 'steps' | 'putAway' | 'chatDeleted'>): string | undefined {
  if (run.putAway || run.chatDeleted) return undefined;
  const channel = run.channel ?? run.steps.find((x) => x.channel)?.channel;
  return channel && chatPlaceOf(channel) ? channel : undefined;
}

/** Work's sidebar: the plans not closed nor moved to another computer, running ones first, then drafts, then done; latest first in each. */
export function sidebarPlans(plans: readonly Plan[]): Plan[] {
  const rank = (p: Plan): number => (p.status === 'active' ? 0 : p.status === 'draft' ? 1 : 2);
  return plans.filter((p) => !p.closedAt && !p.movedTo).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** How full a plan's bar is: its tasks done of all (none yet: empty). */
export const planShare = (done: number, total: number): number => (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0);

/**
 * Sentinel's mark and hint. The sentinels have no rows in the sidebar, so the mark stands for all of
 * them, what matters most first, and the hint names the ones it is about.
 */
export function sentinelPlace(state: Parameters<typeof sentinelEntries>[0]): { readonly tip: string; readonly mark?: PlaceMark } {
  const line = sidebarLine(state.sentinel);
  if (!state.sentinel.enabled) return { tip: line.text };
  const all = sidebarSentinels(state.sentinel);
  // Its run waits for you, or the run's agent asks you something while the run goes on.
  const asking = new Set(sentinelEntries(state).flatMap((e: UnreadEntry) => (e.kind === 'sentinel' ? [e.sentinel.id] : [])));
  const needs = all.filter((x) => x.needs || asking.has(x.sentinel.id));
  const broken = all.filter((x) => x.broken);
  const failed = all.filter((x) => x.failed && !x.broken);
  const live = all.filter((x) => x.live && !needs.includes(x));
  const mark: PlaceMark | undefined = needs.length ? 'needs' : broken.length || failed.length ? 'problem' : live.length || anyRunning(state.sentinel) ? 'live' : undefined;
  const tip = [
    needs.length ? `${names(needs)} ${needs.length === 1 ? 'waits' : 'wait'} for you` : '',
    broken.length ? `${names(broken)}: ${broken[0]!.broken}` : '',
    failed.length ? `${names(failed)}: the last run failed` : '',
    live.length ? `${names(live)} ${live.length === 1 ? 'is' : 'are'} running` : '',
    // Its problem is one of those above, named.
    line.problem ? '' : line.text,
  ];
  return { tip: tip.filter(Boolean).join(' · '), ...(mark ? { mark } : {}) };
}

/**
 * The running plans to list under Your Mac, the latest first: all of them, or (with the categories
 * on, which list every plan of a project Beluga has) only those whose project is gone.
 */
export function plansWithoutRow(state: Pick<AppState, 'plans' | 'projects'>, categories: boolean): readonly Plan[] {
  const shelves = new Set(categories ? state.projects.map((p) => p.id) : []);
  return state.plans.plans
    .filter((x) => x.status === 'active' && !x.movedTo && !x.closedAt && !x.archivedAt && !shelves.has(planShelf(x)))
    .sort((a, b) => (b.approvedAt ?? b.createdAt) - (a.approvedAt ?? a.createdAt));
}

/** "Morning brief", "Morning brief and Update deps", "Morning brief and 2 more". */
function names(list: ReadonlyArray<{ readonly sentinel: { readonly name: string } }>): string {
  const [first, second] = list;
  if (!first) return '';
  if (!second) return first.sentinel.name;
  return list.length === 2 ? `${first.sentinel.name} and ${second.sentinel.name}` : `${first.sentinel.name} and ${list.length - 1} more`;
}
