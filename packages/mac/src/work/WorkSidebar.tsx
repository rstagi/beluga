import { useMemo } from 'react';
import { filedUnder, type Plan } from '@beluga/core/plans/model.js';
import { planRequestCount } from '@beluga/core/triage/facts.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import { planShare, sidebarPlans } from '../layout/places-model.js';
import { Row, Section } from '../layout/sidebar-parts.js';
import { planWayOutItems } from '../plans/plan-way-out.js';
import { titleOf } from '../plans/plans-model.js';
import { usePlanActions, usePlanView } from '../plans/use-plans.js';
import { useDeleteBoard } from '../tasks/boards.js';
import { type BoardChoice, boardChoices, doneCount } from '../tasks/tasks-model.js';
import { useTaskActions } from '../tasks/use-tasks.js';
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
            <BoardLine key={b.id} board={b} selected={boardShown === b.id} onOpen={() => actions.run({ type: 'view', view: { kind: 'tasks', projectId: b.id } })} />
          ))}
          {boards.length ? null : <div className={w.none}>No boards yet</div>}
        </Section>
      ) : null}
    </>
  );
}

/**
 * One board, with a right-click menu of what the Tasks ••• menu offers for it (so the webview's own
 * Reload menu never shows): open it, a new task, its settings, pipeline and notes, archive Done
 * tasks, and Delete for a board of its own.
 */
function BoardLine({ board: b, selected, onOpen }: { board: BoardChoice; selected: boolean; onOpen: () => void }) {
  const { client } = useBeluga();
  const { api, act } = useTaskActions();
  const deleteBoard = useDeleteBoard();
  // Built when the menu opens, as a workspace row's: always the board as it is now.
  const items = (): ActionItem[] => {
    const state = client.store.getState().board;
    const synced = !b.own && Boolean(state.sync?.[b.id]);
    const projects = client.store.getState().projects;
    const repoName = (id: string): string => projects.find((p) => p.id === id)?.name ?? id;
    const settingsOf = (id: string) => (): void => openSheet({ kind: 'project_env', projectId: id, tab: 'general' });
    // Its project's settings, as a project's gear opens them; a board of several repos lists each one (a submenu).
    const projectSettings: ActionItem[] =
      b.repos.length > 1
        ? [{ label: 'Project Settings', icon: 'folder', submenu: b.repos.map((r) => ({ label: `${repoName(r)}…`, onSelect: settingsOf(r) })), onSelect: () => undefined }]
        : b.repos[0]
          ? [{ label: 'Project Settings…', icon: 'folder', onSelect: settingsOf(b.repos[0]) }]
          : [];
    return [
      { label: 'Open Board', icon: 'chevronRight', onSelect: onOpen },
      { label: 'New Task…', icon: 'plus', onSelect: () => openSheet({ kind: 'new_task', boardId: b.id }) },
      { label: b.repos.length > 1 ? 'Repos on This Board…' : 'Board Settings…', icon: 'gear', separate: true, onSelect: () => openSheet({ kind: 'task_board', boardId: b.id }) },
      ...projectSettings,
      { label: b.own ? 'About This Board…' : 'About This Project…', icon: 'book', onSelect: () => openSheet({ kind: 'project_context', projectId: b.id }) },
      // A synced board follows its tracker's workflow: no pipeline of its own.
      ...(synced ? [] : [{ label: 'Pipeline…', icon: 'columns' as const, onSelect: () => openSheet({ kind: 'task_pipeline', boardId: b.id }) }]),
      { label: 'Archive Done Tasks', icon: 'archive', separate: true, disabled: !doneCount(state, b.id), onSelect: () => void act(() => api.archiveDone(b.id), 'Done tasks are in the Archive') },
      ...(b.own ? [{ label: 'Delete Board…', icon: 'trash' as const, separate: true, danger: true, onSelect: () => deleteBoard(b.id) }] : []),
    ];
  };
  return (
    <ActionsContext items={items}>
      <Row icon={<Icon name="columns" size={13} />} label={b.name} selected={selected} data-board-line={b.id} onClick={onOpen} />
    </ActionsContext>
  );
}

/** One plan: its name and a bar of its tasks done, with the plan row's right-click menu. */
function PlanLine({ plan }: { plan: Plan }) {
  const view = usePlanView(plan);
  const { open, openList, api, act } = usePlanActions();
  const { client } = useBeluga();
  const selected = useApp((s) => s.view.kind === 'plan' && s.view.id === plan.id);
  const title = titleOf(plan);
  const share = view ? planShare(view.done, view.total) : 0;
  const percent = Math.round(share * 100);
  // Built when the menu opens: Open, the ways out (Pause, Clear Requests, Archive), All Plans, as on a plan row.
  const items = (): ActionItem[] => [
    { label: 'Open Plan', icon: 'chevronRight', onSelect: () => open(plan.id) },
    ...planWayOutItems(plan, planRequestCount(client.store.getState(), plan.id), { api, act }).map((item, i) => (i === 0 ? { ...item, separate: true } : item)),
    { label: 'All Plans', separate: true, onSelect: () => openList(filedUnder(plan)) },
  ];
  return (
    <ActionsContext items={items}>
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
    </ActionsContext>
  );
}
