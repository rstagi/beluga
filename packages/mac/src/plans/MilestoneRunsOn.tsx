import type { MilestoneAway, Plan, PlanMilestone } from '@beluga/core/plans/model.js';
import { Icon } from '../components/Icon.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { useMoveTargets } from '../machines/move-targets.js';
import p from './plans.module.css';

/**
 * Where a milestone is built (BLG-1559): here, Best Available, or one of your computers or a
 * factory. The plan itself stays here; only the milestone's worktree and agent go. A milestone
 * already at work keeps where it is (Pause and Move moves it, as the plan's Move To does).
 * `pick` gets null for here.
 */
export function useMilestoneRunsOnItem(plan: Plan, m: PlanMilestone, pick: (runsOn: string | null) => void): ActionItem | undefined {
  const { none, targets, asleep } = useMoveTargets();
  const away = plan.runs[m.id]?.away;
  // Nowhere else to build it, or it's gone already.
  if ((none && !m.runsOn) || away) return undefined;
  const places = [...targets, ...asleep].filter((t) => t.machine);
  const now = m.runsOn === 'best' ? 'Best Available' : (places.find((t) => t.place.id === m.runsOn || t.place.name === m.runsOn)?.place.name ?? m.runsOn ?? 'Here');
  return {
    label: `Runs On: ${now}`,
    hint: 'Where its worktree and agent run; the plan stays here',
    submenu: [
      { label: 'Here', checked: !m.runsOn, onSelect: () => pick(null) },
      { label: 'Best Available', hint: 'The computer with the most room when it starts', checked: m.runsOn === 'best', onSelect: () => pick('best') },
      ...places.map((t, i) => ({ label: t.place.name, ...(i === 0 ? { separate: true } : {}), ...(t.asleep ? { hint: 'Asleep now: it waits for it' } : {}), checked: m.runsOn === t.place.id, onSelect: () => pick(t.place.id!) })),
    ],
    onSelect: () => undefined,
  };
}

/** A milestone built elsewhere names where, and whether it waits for it. */
export function MilestoneRunsOnChip({ m, away }: { m: PlanMilestone; away: MilestoneAway | undefined }) {
  const { targets, asleep } = useMoveTargets();
  if (!away && !m.runsOn) return null;
  const named = [...targets, ...asleep].find((t) => t.place.id === m.runsOn)?.place.name ?? m.runsOn;
  const words = !away
    ? m.runsOn === 'best'
      ? 'Best Available'
      : `On ${named}`
    : away.state === 'waiting' || away.offline
      ? `Waiting for ${away.name}`
      : away.state === 'refused'
        ? `Can’t come home from ${away.name}`
        : away.state === 'home'
          ? `Built on ${away.name}`
          : `On ${away.name}`;
  return (
    <span className={p.msAuto} title={away?.refused ?? words} aria-label={words}>
      <Icon name="server" size={10} /> {words}
    </span>
  );
}

/** The plan's ⋯ › Run All Milestones On ▸ (BLG-1559): where every milestone not started yet is built. `pick` gets null for here. */
export function useRunAllOnItem(plan: Plan, pick: (runsOn: string | null) => void): ActionItem | undefined {
  const { none, targets, asleep } = useMoveTargets();
  const body = plan.draft ?? plan.body;
  if (none || !body?.milestones.length) return undefined;
  const places = [...targets, ...asleep].filter((t) => t.machine);
  return {
    label: 'Run All Milestones On',
    submenu: [
      { label: 'Here', onSelect: () => pick(null) },
      { label: 'Best Available', onSelect: () => pick('best') },
      ...places.map((t, i) => ({ label: t.place.name, ...(i === 0 ? { separate: true } : {}), onSelect: () => pick(t.place.id!) })),
    ],
    onSelect: () => undefined,
  };
}
