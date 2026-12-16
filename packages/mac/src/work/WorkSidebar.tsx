import { useMemo } from 'react';
import type { Plan } from '@beluga/core/plans/model.js';
import { Icon } from '../components/Icon.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { planShare, sidebarPlans } from '../layout/places-model.js';
import { Row, Section } from '../layout/sidebar-parts.js';
import { titleOf } from '../plans/plans-model.js';
import { usePlanActions, usePlanView } from '../plans/use-plans.js';
import { boardChoices } from '../tasks/tasks-model.js';
import w from './work.module.css';

/**
 * The sidebar in Work mode: your plans, each with how far it got, and your boards. A click opens the
 * plan or the board in the center.
 */
export function WorkSidebar() {
  const actions = useActions();
  const plansOn = useApp((s) => s.plans.enabled);
  const boardOn = useApp((s) => s.board.enabled);
  // The lists themselves (the same until they change), not a deep look at every plan on each event (KLD-48).
  const allPlans = useApp((s) => s.plans.plans);
  const board = useApp((s) => s.board);
  const projects = useApp((s) => s.projects);
  const plans = useMemo(() => (plansOn ? sidebarPlans(allPlans) : []), [plansOn, allPlans]);
  const boards = useMemo(() => (boardOn ? boardChoices(board, projects.filter((p) => p.root && !p.error)) : []), [boardOn, board, projects]);
  const boardShown = useApp((s) => (s.view.kind === 'tasks' ? s.view.projectId : undefined));
  return (
    <>
      {plansOn ? (
        <Section id="work-plans" title="Plans" count={plans.length || undefined}>
          {plans.map((plan) => (
            <PlanLine key={plan.id} plan={plan} />
          ))}
          {plans.length ? null : <div className={w.none}>No plans yet</div>}
        </Section>
      ) : null}
      {boardOn ? (
        <Section id="work-boards" title="Boards" count={boards.length || undefined}>
          {boards.map((b) => (
            <Row key={b.id} icon={<Icon name="columns" size={13} />} label={b.name} selected={boardShown === b.id} onClick={() => actions.run({ type: 'view', view: { kind: 'tasks', projectId: b.id } })} />
          ))}
          {boards.length ? null : <div className={w.none}>No boards yet</div>}
        </Section>
      ) : null}
    </>
  );
}

/** One plan: its name and a bar of its tasks done. */
function PlanLine({ plan }: { plan: Plan }) {
  const view = usePlanView(plan);
  const { open } = usePlanActions();
  const selected = useApp((s) => s.view.kind === 'plan' && s.view.id === plan.id);
  const title = titleOf(plan);
  const share = view ? planShare(view.done, view.total) : 0;
  const percent = Math.round(share * 100);
  return (
    <Row
      icon={<Icon name="flag" size={13} />}
      label={title}
      selected={selected}
      aria-label={`${title}, ${percent}% done`}
      data-plan-line={plan.id}
      onClick={() => open(plan.id)}
      trailing={
        <span className={w.bar} role="progressbar" aria-label={`${title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </span>
      }
    />
  );
}
