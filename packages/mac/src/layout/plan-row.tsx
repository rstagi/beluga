import { type Plan, filedUnder } from '@beluga/core/plans/model.js';
import { planOfPlace } from '@beluga/core/plans/owner.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { Badge } from '../components/ui.js';
import { t } from '../i18n/index.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { chatLinkItems } from '../lib/chat-links.js';
import { sameDeep } from '../lib/stable.js';
import { useCloseItem } from '../plans/ChatPlanPanel.js';
import { ProgressRing } from '../plans/PlansNav.js';
import { nextWords, planStatus, titleOf } from '../plans/plans-model.js';
import { usePlanActions, usePlanView } from '../plans/use-plans.js';
import { rememberPlanPlace, reopenPlan } from '../plans/use-plan-place.js';
import { planRowSignal } from './attention-model.js';
import { usePrefs } from '../lib/prefs.js';
import { taskChatsItem } from './plan-task-chats.js';
import { planWayOutItems } from '../plans/plan-way-out.js';
import { planRequestCount } from '@beluga/core/triage/facts.js';
import { DotMark, nameClass, signalClass } from './signal-marks.js';
import { triageItems } from './row-triage-actions.js';
import { ExtrasName, Row, type RowExtras } from './sidebar-parts.js';
import { useProjectColor } from './row-color-view.js';
import m from './signal.module.css';

/**
 * A plan under its project: one row for the plan, its conversation and all its task worktrees
 * (they stay off the sidebar). Its name, a small ring of how far it got (breathing while Claude
 * works its tasks), a dot when it waits for you, a count of what's new in its own conversation
 * (never its tasks' added up: news there is a quiet dot), as a chat row has.
 * It stays marked while you're in its conversation or in one of its tasks.
 * `extras`: what a list of conversations (the categories, Unread) adds to it; it stays this row.
 * `tall`: in two lines without them, as in Chats.
 */
export function PlanRow({ plan, indent, extras, tall }: { plan: Plan; indent: number; extras?: RowExtras; tall?: boolean }) {
  const view = usePlanView(plan)!;
  const { open, openList, openWorktree, api, act } = usePlanActions();
  // The way you last saw it in the chats: its page, or its whole conversation (its right panel as it was).
  const reopen = (): void => reopenPlan(plan, { open, openWorktree });
  const uiPrefs = usePrefs();
  // The colour of the project it's listed in, so that project's rows line up as one rail.
  const color = useProjectColor(plan.defaultProject);
  // Only what the row shows (not the whole state): drawn again when that changes (KLD-48).
  const selected = useApp((st) => planOfPlace(st.plans, st.board, st.view) === plan.id);
  // What's new at the plan's level (its own conversation); its tasks' worktrees only add a quiet dot (BLG-12).
  const inside = useApp((st) => planRowSignal(st, plan), sameDeep);
  const title = titleOf(plan);
  const status = planStatus(view);
  const unread = inside.unread;
  const planNeeds = status.tone === 'accent' || status.tone === 'error';
  const needs = planNeeds || inside.level === 'needs';
  const working = view.active.some((t) => t.state === 'running') || inside.working;
  const next = nextWords(view.next, plan);
  const why = planNeeds ? (next.detail ? `${next.title}: ${next.detail}` : next.title) : inside.level === 'needs' ? inside.tip : status.label;
  const tip = [`${title}: ${why}`, view.total ? `${view.done} of ${view.total} tasks done` : '', unread ? `${unread} new message${unread === 1 ? '' : 's'}` : inside.inside && !needs ? 'New in its tasks' : ''].filter(Boolean).join(' · ');
  const signal = { level: needs ? 'needs' : unread ? 'unread' : working ? 'working' : 'idle', unread, working, tip } as const;
  const actions = useActions();
  const { client } = useBeluga();
  // A done plan can always leave the sidebar from here, even with its chat gone (BLG-1383).
  const closeItem = useCloseItem(plan.status === 'done' && !plan.closedAt ? plan : undefined, true);
  // Built when the menu opens, as a workspace row's: a pick with a new onSelect each time never settles (#185).
  const items = (): ActionItem[] => [
    { label: 'Open Plan', icon: 'chevronRight', onSelect: () => (rememberPlanPlace(plan.id, 'plan'), open(plan.id)) },
    ...chatLinkItems(client.store.getState(), client, plan.home),
    ...triageItems(client.store.getState(), `plan:${plan.id}`, actions.run, client),
    ...(plan.status === 'active' ? [taskChatsItem(plan.id, uiPrefs)] : []),
    // Pause, Clear Requests, Archive (BLG-75), as on its page.
    ...planWayOutItems(plan, planRequestCount(client.store.getState(), plan.id), { api, act }).map((item, i) => (i === 0 ? { ...item, separate: true } : item)),
    { label: 'All Plans', separate: true, onSelect: () => openList(filedUnder(plan)) },
    ...(closeItem ? [closeItem] : []),
  ];
  return (
    <ActionsContext items={items}>
      <Row
        indent={indent}
        selected={selected}
        color={color}
        className={signalClass(signal, selected)}
        aria-label={extras?.label ?? title}
        data-plan-row={plan.id}
        data-chat-row={plan.home}
        {...extras?.data}
        data-signal-row={signal.level}
        icon={<Icon name="flag" size={14} />}
        label={<ExtrasName name={title} extras={extras} className={nameClass(signal)} />}
        detail={extras ? `${extras.where} › ${tip}` : tip}
        second={extras || tall ? { where: extras?.where, line: t(needs ? why : view.total ? `${view.done} of ${view.total} tasks done` : status.label) } : undefined}
        onClick={() => (extras ? extras.open() : reopen())}
        trailing={
          <>
            {extras?.trailing}
            {unread ? (
              <span className={m.count} data-signal="unread">
                <Badge count={unread} urgent />
              </span>
            ) : null}
            {needs ? <DotMark tone={status.tone === 'error' ? 'error' : 'warn'} signal="needs" /> : inside.inside && !unread && !selected ? <DotMark tone="muted" signal="inside" /> : null}
            {/* Tasks running: the plan's orbit (how far it got stays in the tooltip); otherwise how far, as a ring. */}
            {working ? (
              <DotMark tone="plan" live signal="working" />
            ) : (
              <span className={m.mark}>
                <ProgressRing share={view.total ? view.done / view.total : 0} />
              </span>
            )}
          </>
        }
      />
    </ActionsContext>
  );
}
