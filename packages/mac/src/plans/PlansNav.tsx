import type { Plan } from '@beluga/core/plans/model.js';
import { plansWithoutRow } from '../layout/places-model.js';
import { useFilterView } from '../layout/ChatFilter.js';
import { cx } from '../components/ui.js';
import { t } from '../i18n/index.js';
import { useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { Row } from '../layout/sidebar-parts.js';
import { DotMark } from '../layout/signal-marks.js';
import { nextWords, planStatus, titleOf } from './plans-model.js';
import { usePlanActions, usePlanView } from './use-plans.js';
import n from './PlansNav.module.css';

/**
 * Each running plan as a row under Your Mac (with the categories on, only one they can't list): how far it got, a pulse while Claude works on
 * its tasks, a dot when it waits for you.
 */
export function PlanSideRows({ categories }: { categories: boolean }) {
  const running = useApp((s) => (s.plans.enabled ? plansWithoutRow(s, categories) : []), sameDeep);
  const filter = useFilterView();
  return (
    <>
      {running.filter((plan) => filter.shows(`plan:${plan.id}`)).map((plan) => (
        <PlanSideRow key={plan.id} plan={plan} />
      ))}
    </>
  );
}

/** How far a plan got, as a small ring (finished tasks of all). */
export function ProgressRing({ share, live }: { share: number; live?: boolean }) {
  const r = 5;
  const around = 2 * Math.PI * r;
  return (
    <svg className={cx(n.ring, live && n.ringLive)} width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
      <circle className={n.ringTrack} cx={7} cy={7} r={r} />
      <circle className={n.ringFill} cx={7} cy={7} r={r} strokeDasharray={around} strokeDashoffset={around * (1 - Math.min(1, Math.max(0, share)))} transform="rotate(-90 7 7)" />
    </svg>
  );
}

/**
 * One plan as a sidebar row: its name, a progress ring (in the plan color while tasks run), and a dot when it
 * needs you (why, in the tooltip). Clicking opens the plan.
 */
function PlanSideRow({ plan }: { plan: Plan }) {
  const view = usePlanView(plan)!;
  const { open } = usePlanActions();
  const selected = useApp((s) => s.view.kind === 'plan' && s.view.id === plan.id);
  const title = titleOf(plan);
  const status = planStatus(view);
  const needs = status.tone === 'accent' || status.tone === 'error';
  const working = view.active.some((t) => t.state === 'running');
  const next = nextWords(view.next, plan);
  const why = next.detail ? `${next.title}: ${next.detail}` : next.title;
  const tip = `${title}: ${needs ? why : status.label} · ${view.done} of ${view.total} tasks done`;
  return (
    <Row
      selected={selected}
      aria-label={title}
      data-plan-row={plan.id}
      data-needs={needs || undefined}
      data-working={working || undefined}
      icon={<ProgressRing share={view.total ? view.done / view.total : 0} live={working} />}
      label={title}
      second={{ line: `${t(`${view.done} of ${view.total} tasks done`)} · ${t(needs ? next.title : status.label)}` }}
      detail={tip}
      onClick={() => open(plan.id)}
      trailing={needs ? <DotMark tone={status.tone === 'error' ? 'error' : 'warn'} signal="needs" /> : working ? <DotMark tone="plan" live signal="working" /> : null}
    />
  );
}
