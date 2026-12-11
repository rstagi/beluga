import type { AppState } from '@beluga/core/store.js';
import type { Plan } from '@beluga/core/plans/model.js';
import { planShelf } from '../../../../src/core/plans/owner.js';
import { anyRunning, sidebarLine, sidebarSentinels } from '../sentinel/sentinel-model.js';
import { type UnreadEntry, sentinelEntries } from './attention-model.js';

/** What the bar of places at the sidebar's foot (PlacesBar.tsx) says of Sentinel, and the plans that still need a row. */

/** A place's mark: something waits for you, something is wrong, or something runs now. */
export type PlaceMark = 'needs' | 'problem' | 'live';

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
    .filter((x) => x.status === 'active' && !x.movedTo && !x.closedAt && !shelves.has(planShelf(x)))
    .sort((a, b) => (b.approvedAt ?? b.createdAt) - (a.approvedAt ?? a.createdAt));
}

/** "Morning brief", "Morning brief and Update deps", "Morning brief and 2 more". */
function names(list: ReadonlyArray<{ readonly sentinel: { readonly name: string } }>): string {
  const [first, second] = list;
  if (!first) return '';
  if (!second) return first.sentinel.name;
  return list.length === 2 ? `${first.sentinel.name} and ${second.sentinel.name}` : `${first.sentinel.name} and ${list.length - 1} more`;
}
