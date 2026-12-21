import { shortBranch } from '@beluga/shared/branch-label.js';
import { useRunAllOnItem } from './MilestoneRunsOn.js';
import { type ReactElement, Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AUTONOMIES, AUTONOMY_INFO, type Autonomy, FULL_AUTOPILOT_INFO, type Plan, type PlanRole, TESTS_AT, TESTS_AT_INFO, filedUnder, planMainMerge, planPlaces, planProjects, planPrs, planSubscriptionProject, reviewState, shownBody, startsByItself } from '@beluga/core/plans/model.js';
import { type PlanView, tidyOffer } from '@beluga/core/plans/progress.js';
import { shipAction, shipLead, shipRepos } from '@beluga/core/plans/ship.js';
import { CONTINUE_PROMPT, decodeFailure, resetWords } from '@beluga/shared/run-failure.js';
import { formatDuration } from '@beluga/shared/text.js';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { useNow } from '../chat/Items.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { usePrefs } from '../lib/prefs.js';
import { taskChatsItem } from '../layout/plan-task-chats.js';
import { Button, Empty, IconButton, Segmented, Tip, Working, cx } from '../components/ui.js';
import { copyText } from '../lib/copy.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { RunsOnLabel } from '../chat/RunsOn.js';
import { useStartWith } from '../components/agent-options.js';
import { SplitButton } from '../components/SplitButton.js';
import { agentName, useMyAgent } from '../lib/agent-words.js';
import { agentMark } from '@beluga/shared/agent-marks.js';
import type { AgentRef } from '@beluga/protocol.js';
import { openSheet } from '../lib/sheets.js';
import { mod, openExternal } from '../lib/system.js';
import { MilestoneBar, PlanPrChips, PlanProgress, Said, TonePill } from './marks.js';
import { BRANCH, DECISIONS, FEED, PlanDetails } from './PlanDetails.js';
import { PlanOutline } from './PlanOutline.js';
import { ReviewLine } from './ReviewLine.js';
import { DEFAULT_PLAN_LAYOUT, type Display, PLAN_LAYOUT_KEY, type PlanLayout, readPlanLayout } from './plan-layout.js';
import { PlanReadOnly } from './read-only.js';
import { barColumns, changeWords, headline, nextWords, projectsOf, titleOf } from './plans-model.js';
import { useCheckerChat, useConversationLoaded, usePlanActions, usePlanDone, usePlanStep, usePlanView, usePlans, useProjectName } from './use-plans.js';
import { parallelOptions } from './use-plan-defaults.js';
import { parallelWarning } from '@beluga/shared/plan-defaults.js';
import p from './plans.module.css';
import { TeamReviews, usePlanTeamItems } from '../team/SharedPlans.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { revealLabel } from '../lib/os-words.js';
import { useActions } from '../lib/actions.js';
import { onMachine } from '../machines/pane-model.js';
import { useMoveTo } from './move-to.js';
import { PlanAgentsButton } from './AgentRoles.js';
import { planWayOutItems } from './plan-way-out.js';
import { planRequestCount } from '@beluga/core/triage/facts.js';

const PlanCanvas = lazy(() => import('./PlanCanvas.js'));

/** The plan's chat, where it sits beside the stage (the Plan page): open or not, and how to open it. */
export interface StageChat {
  readonly open: boolean;
  readonly show: (open: boolean) => void;
}

/** The stage in a chat's Plan tab: one header for both, in two short rows. */
export interface StageTab {
  /** What the tab adds to ••• (Earlier Plans, Close Plan), first. */
  readonly menu: readonly ActionItem[];
  /** The plan's own page, this chat beside it. */
  readonly open: () => void;
  /** An earlier plan, only to read: the way back, and what it says. */
  readonly reading?: { readonly back: string; readonly onBack: () => void } | undefined;
}

export interface PlanStageProps {
  readonly planId: string;
  /** Opened at this task (a notification about it): it starts picked. */
  readonly task?: string;
  /** An earlier plan: shown as it is, with no edit, approve, start or close control. */
  readonly readOnly?: boolean;
  /** The ← All Plans button (the Plan page has it; a panel doesn't). */
  readonly back?: boolean;
  /** The chat beside the stage, when there is one: its toggle in the header, and Decide… opens it. */
  readonly chat?: StageChat;
  /** With no chat beside the stage, but the plan's chat on screen (a chat's Plan tab): Decide… goes to it. */
  readonly decide?: () => void;
  /** In a chat's right panel, not on a page. */
  readonly tab?: StageTab;
  /** Wraps the stage in what sits beside it (the Plan page's chat column); the stage alone otherwise. */
  readonly beside?: (stage: ReactElement) => ReactElement;
}

let layout: PlanLayout | undefined;
const layoutListeners = new Set<() => void>();

/**
 * A plan's stage: what it is and the one thing it waits for, at the top; the plan as a living graph
 * (or an outline) in the middle; a task's or a gate's details beside it. The Plan page puts its chat
 * beside it (`beside`); a chat's right panel shows it alone. Everything else is a click away (⋯, a
 * task, a gate).
 */
export function PlanStage({ planId, task, readOnly: reading = false, back = true, chat, decide, tab, beside }: PlanStageProps) {
  const plan = usePlans().plans.find((x) => x.id === planId);
  // A closed plan is read-only wherever it's opened (its page too).
  const readOnly = reading || Boolean(plan?.closedAt);
  const view = usePlanView(plan);
  const prefs = usePlanLayout();
  const [picked, setPicked] = useState<string | undefined>(task);
  // Opened at a task (a notification about it): that task is picked.
  useEffect(() => {
    if (task) setPicked(task);
  }, [task]);
  const { openList } = usePlanActions();
  // A task taken out of the plan isn't picked any more.
  useEffect(() => {
    if (picked && view && picked !== FEED && picked !== BRANCH && picked !== DECISIONS && !picked.startsWith('gate:') && !view.milestones.some((m) => m.tasks.some((t) => t.task.id === picked))) setPicked(undefined);
  }, [view, picked]);
  if (!plan || !view) return <Empty icon="flag" title="This plan is gone" detail="It was deleted. Its tasks stay on the board." action={back ? <Button size="small" onClick={() => openList()}>Back to Plans</Button> : undefined} />;
  return (
    <PlanReadOnly.Provider value={readOnly}>
      <Stage view={view} prefs={prefs} picked={picked} setPicked={setPicked} readOnly={readOnly} back={back} chat={chat} decide={decide} tab={tab} beside={beside} />
    </PlanReadOnly.Provider>
  );
}

/** The plan pages' layout (canvas or list, each chat open, the chat's width), one for every stage on screen. */
export function usePlanLayout(): PlanLayout {
  return useSyncExternalStore(subscribeLayout, currentLayout);
}

/** Change the plan pages' layout: saved, and every stage on screen follows. */
export function setPlanLayout(change: (layout: PlanLayout) => PlanLayout): void {
  layout = change(currentLayout());
  try {
    localStorage.setItem(PLAN_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Kept for now.
  }
  for (const f of layoutListeners) f();
}

function currentLayout(): PlanLayout {
  if (layout) return layout;
  try {
    layout = readPlanLayout(JSON.parse(localStorage.getItem(PLAN_LAYOUT_KEY) ?? '{}'));
  } catch {
    layout = DEFAULT_PLAN_LAYOUT;
  }
  return layout;
}

function subscribeLayout(f: () => void): () => void {
  layoutListeners.add(f);
  return () => void layoutListeners.delete(f);
}

/** It moved to another computer (BLG-806): this is its record here; it runs there. */
function MovedAway({ plan }: { plan: Plan }) {
  const actions = useActions();
  const to = plan.movedTo;
  if (!to) return null;
  const page = { kind: 'plan' as const, id: to.planId ?? plan.id };
  return (
    <div className={p.changes} role="status">
      <Icon name="send" size={13} />
      <strong>Moved to {to.name}</strong>
      <span>It runs there now, with its chat and tasks; this is its record.</span>
      <span className={p.grow} />
      <Button size="small" onClick={() => actions.run({ type: 'view', view: to.id ? onMachine(to.id, page) : page })}>
        Open There
      </Button>
    </div>
  );
}

/**
 * Your usage limit stopped the plan: when it goes on by itself, and Resume now. Beluga resumes the
 * head Claude and each paused task once the limit resets (see core/plans/watchdog.ts).
 */
function LimitPause({ view }: { view: PlanView }) {
  const { plan } = view;
  const { api, act } = usePlanActions();
  const { client } = useBeluga();
  const paused = view.active.filter((t) => t.pulse?.kind === 'paused');
  // The head Claude's own last turn, when your limit stopped it.
  const home = useApp((st) => {
    const card = st.log.findLast((l) => l.type === 'agent' && l.channel === plan.home);
    const f = card?.type === 'agent' && card.status === 'error' ? decodeFailure(card.text) : undefined;
    return f?.kind === 'usage_limit' ? (f.resetsAt ?? 0) : undefined;
  });
  if (plan.status !== 'active' || (!paused.length && home === undefined)) return null;
  const until = Math.max(home ?? 0, ...paused.map((t) => (t.pulse?.kind === 'paused' ? t.pulse.until : 0)));
  const resume = (): void => {
    if (home !== undefined) void act(() => client.api.session.submit(CONTINUE_PROMPT, { channel: plan.home, urgent: true }));
    for (const t of paused) void act(() => api.resumeTask(plan.id, t.task.id));
  };
  return (
    <div className={p.changes} role="status">
      <Icon name="clock" size={13} />
      <strong>Paused: usage limit</strong>
      <span>{until > Date.now() ? `resumes at ${resetWords(until)}` : 'resuming as usage comes back'}</span>
      <span className={p.grow} />
      <Button size="small" variant="primary" icon="play" onClick={resume}>
        Resume now
      </Button>
    </div>
  );
}

interface StageProps {
  readonly view: PlanView;
  readonly prefs: PlanLayout;
  readonly picked?: string;
  readonly setPicked: (id: string | undefined) => void;
  readonly readOnly: boolean;
  readonly back: boolean;
  readonly chat?: StageChat | undefined;
  readonly decide?: (() => void) | undefined;
  readonly tab?: StageTab | undefined;
  readonly beside?: ((stage: ReactElement) => ReactElement) | undefined;
}

function Stage({ view, prefs, picked, setPicked, readOnly, back, chat, decide, tab, beside }: StageProps) {
  const { plan } = view;
  const show = chat?.show;
  const showChat = useCallback((open: boolean) => (show ? show(open) : open ? decide?.() : undefined), [show, decide]);
  const { api, act, openList, openWorktree } = usePlanActions();
  const { client } = useBeluga();
  // What it asks of you, paused or not: Clear Requests is offered while there's any (BLG-75).
  const requests = useApp((st) => planRequestCount(st, plan.id));
  const startWith = useStartWith(planSubscriptionProject(plan));
  const mine = useMyAgent();
  // The plan's conversation (its chat, the head Claude's last turn) loads with the page, the chat shown or not.
  useConversationLoaded(plan.home);
  const uiPrefs = usePrefs();
  const body = shownBody(plan);
  const keys = useMemo(() => new Map(view.milestones.flatMap((m) => m.tasks.flatMap((t) => (t.issue ? [[t.task.id, t.issue.key] as const] : [])))), [view]);
  const startable = useMemo(() => {
    if (readOnly || !plan.body || plan.draft || !view.open.length) return new Set<string>();
    // Yours never start in a worktree: their button is Decide…, which opens the plan's conversation (its card asks you).
    const yours = view.ready.filter((t) => t.forYou).map((t) => t.task.id);
    if (view.active.length >= plan.maxParallel) return new Set(yours);
    const step = new Set(view.open.filter((m) => !startsByItself(plan, m.autonomy)).map((m) => m.milestone.id));
    return new Set([...yours, ...view.ready.filter((t) => !t.forYou && (plan.paused || step.has(t.milestoneId))).map((t) => t.task.id)]);
  }, [view, plan, readOnly]);
  const start = useCallback(
    (taskId: string, agent?: AgentRef) => (view.ready.some((t) => t.task.id === taskId && t.forYou) ? showChat(true) : void act(() => api.startTask(plan.id, taskId, agent))),
    [plan.id, act, api, view, showChat],
  );
  const next = view.next;
  const words = nextWords(next, plan);
  const checker = useCheckerChat(next.kind === 'checking' ? next.milestone : undefined);
  const doneIn = usePlanDone(plan);
  const projectName = useProjectName();
  const line = headline(view, doneIn, projectName);
  // The way to main: the step every repo that's at it takes at once (see core/plans/ship.ts).
  const several = planProjects(plan).length > 1;
  const ship = next.kind === 'ship' ? shipLead(shipRepos(plan, doneIn)) : undefined;
  // Claude is writing the first plan: one placeholder and one line say so, nothing else.
  const drafting = !plan.body && !body?.milestones.length;

  // The big steps (Open PR, Merge, Resolve Conflicts, Pass): the button says what's under way and
  // waits; what went wrong stays on the page with Try Again (see usePlanStep).
  const step = usePlanStep(plan.id);
  const prs = planPrs(plan);
  const mainMerge = planMainMerge(plan)?.merge;
  const conflictWaits = Boolean(mainMerge?.conflict?.stuck || Object.values(plan.merging ?? {}).some((m) => m.conflict?.stuck));
  const conflictHere = Boolean(mainMerge?.conflict || Object.values(plan.merging ?? {}).some((m) => m.conflict) || Object.values(plan.combining ?? {}).some((c) => c.conflict));
  // Conflicts go to the plan's head agent: yours.
  const who = agentName(mine);
  const askAgain = (): void => void step.run(`ask ${who} to fix the conflict again`, `Asking ${who}…`, () => api.retryConflicts(plan.id), `${who} is on the conflict again`);
  const numbers = (ship?.at ?? []).flatMap((r) => (r.pr ? [`#${r.pr.number}${several ? ` in ${projectName(r.project) ?? 'another project'}` : ''}`] : [])).join(' and ');
  const many = (ship?.at.length ?? 0) > 1;
  const mergeNow = (auto: boolean): void =>
    void step.run(auto ? `turn on Merge When Checks Pass for ${numbers}` : `merge ${numbers} on GitHub`, auto ? 'Turning On…' : 'Merging…', () => api.mergePr(plan.id, auto ? { auto: true } : {}), auto ? `${numbers} ${many ? 'merge' : 'merges'} once ${many ? 'their' : 'its'} checks pass` : `Merged ${numbers}: ${several ? 'their' : 'the plan’s'} tasks are Done`);
  const openPr = (): void => void step.run(many ? 'open the plan’s pull requests' : 'open the plan’s pull request', many ? 'Opening PRs…' : 'Opening PR…', () => api.openPr(plan.id), many ? 'Opened a pull request in each project' : 'Opened the plan’s pull request');
  // A Plastic-mode project's plan merges into the branch it was made under, on Plastic, or goes to a Plastic review (its board's Finished tasks).
  const soleProject = several ? undefined : planProjects(plan)[0];
  const plastic = useApp((s) => soleProject !== undefined && s.projects.find((x) => x.id === soleProject)?.plastic?.native === true);
  const plasticReview = useApp((s) => soleProject !== undefined && s.board.projects[soleProject]?.plasticFinish === 'review');
  const mergeHere = (branch: string): void => {
    const into = branch.slice(0, branch.lastIndexOf('/'));
    if (plastic && plasticReview) return openSheet({ kind: 'confirm', title: `Request a Plastic review of ${branch}?`, message: `The plan’s tasks go to Done once it’s merged into ${into} in Plastic.`, confirm: 'Request Review', run: () => void step.run(`request a Plastic review of ${branch}`, 'Requesting…', () => api.mergeLocal(plan.id), 'Plastic review requested') });
    if (plastic) return openSheet({ kind: 'confirm', title: `Merge ${branch} into ${into}?`, message: 'It merges on Plastic. The plan’s tasks go to Done.', confirm: 'Merge', run: () => void step.run(`merge ${branch} into ${into}`, 'Merging…', () => api.mergeLocal(plan.id), `Merged into ${into}: the plan’s tasks are Done`) });
    openSheet({ kind: 'confirm', title: `Merge ${branch} into main here?`, message: `${several ? 'Each project’s main folder' : 'The main folder'} must be on main with no uncommitted changes. The plan’s tasks go to Done.`, confirm: 'Merge', run: () => void step.run(`merge ${branch} into main here`, 'Merging…', () => api.mergeLocal(plan.id), 'Merged into main: the plan’s tasks are Done') });
  };

  // Start with ▸ (BLG-506): "Your agent" over a plan with its own agent is yours by name (none would mean the plan's again).
  const startTasks = (tasks: readonly { readonly task: { readonly id: string } }[], agent?: AgentRef): void => tasks.forEach((t) => void act(() => api.startTask(plan.id, t.task.id, agent)));
  const approvePlan = (): void => void act(() => api.approve(plan.id), 'Plan approved: its tasks are on the board');
  // Verifying a first draft with a fresh agent, when you ask (BLG-772): Approve Plan waits for it, or Fix what it found.
  const review = reviewState(plan);
  const fixReview = (): void => void act(() => api.fixReview(plan.id), 'Sent to your agent');
  const verify = (thenApprove: boolean): void => void act(() => api.verify(plan.id, { thenApprove }), thenApprove ? 'A fresh agent is verifying the plan: it’s approved once nothing needs fixing' : 'A fresh agent is verifying the plan');
  // `with`: the same action by another agent, as the ▾ of a split button.
  const primary = ((): { label: string; run?: () => void; icon?: IconName; busy?: boolean; with?: { readonly label: string; readonly items: ActionItem[] } } | undefined => {
    if (readOnly) return undefined;
    if (step.busy) return { label: step.busy, busy: true };
    switch (next.kind) {
      case 'approve':
        if (body?.milestones.length && review === 'reviewing') return { label: 'Verifying the Plan…', busy: true };
        if (body?.milestones.length && review === 'findings' && !plan.review?.fixAsked) return { label: 'Fix', icon: 'wand', run: fixReview, with: { label: 'Approve anyway', items: [{ label: 'Approve Anyway', onSelect: approvePlan }] } };
        // Approve, worked by ▸: who works its milestones and tasks, set as it's approved.
        return body?.milestones.length
          ? {
              label: 'Approve Plan',
              icon: 'check',
              run: approvePlan,
              with: {
                label: 'More ways to approve',
                items: [
                  // A fresh agent reads it first (contradictions, duplicates, stale decisions), and approves it once nothing needs fixing.
                  // Who: the same agents and models as Approve, worked by ▸; the one picked verifies it and then works it.
                  {
                    label: 'Verify, Then Approve',
                    icon: 'eye',
                    onSelect: () => undefined,
                    submenu: startWith(plan.agent, (a) => void act(async () => (await api.setWorkAgent(plan.id, a ?? null), api.verify(plan.id, { thenApprove: true })), 'A fresh agent is verifying the plan: it’s approved once nothing needs fixing'), ''),
                  },
                  ...startWith(plan.agent, (a) => void act(async () => (await api.setWorkAgent(plan.id, a ?? null), api.approve(plan.id)), 'Plan approved: its tasks are on the board'), 'Approve, worked by').map((item, i) => (i === 0 ? { ...item, separate: true } : item)),
                ],
              },
            }
          : undefined;
      case 'review_changes':
        return { label: 'Apply Changes', icon: 'check', run: () => void act(() => api.approve(plan.id), 'Changes applied') };
      case 'resume':
        return { label: 'Resume', icon: 'play', run: () => void act(() => api.setPaused(plan.id, false)) };
      case 'start':
        // Yours: the plan's conversation, where its card asks you; Claude's: started.
        if (next.tasks.every((t) => t.forYou)) return { label: words.title, run: () => showChat(true) };
        return {
          label: words.title,
          icon: 'play',
          run: () => startTasks(next.tasks.filter((t) => !t.forYou)),
          with: { label: 'Start with another agent', items: startWith(plan.agent, (a) => startTasks(next.tasks.filter((t) => !t.forYou), a ?? (plan.agent ? mine : undefined))) },
        };
      case 'pass': {
        const again = Boolean(next.milestone.run.mergeFailed);
        return { label: again ? 'Pass Again' : 'Pass Milestone', icon: 'check', run: () => void step.run(`pass “${next.milestone.milestone.title}”`, 'Passing…', () => api.pass(plan.id, next.milestone.milestone.id)) };
      }
      case 'merging': {
        // Merging runs by itself; a conflict goes to Claude, and only one it couldn't fix waits for you.
        const c = next.milestone.merging?.conflict;
        if (c?.stuck) return { label: `Ask ${who} Again`, icon: agentMark(mine), run: askAgain };
        return { label: c ? `${who} Is Fixing the Conflict` : 'Merging…', busy: true };
      }
      case 'checking':
        // Its checker's conversation (off the sidebar, folded into the plan); the head Claude's own check: the plan's chat.
        return { label: 'Watch the Check', icon: 'eye', run: checker ? () => openWorktree(checker) : () => showChat(true) };
      case 'failed':
        return { label: 'Not Yet…', run: () => openSheet({ kind: 'plan_send_back', planId: plan.id, milestone: next.milestone.milestone.id }) };
      case 'ship': {
        // One pull request per repo (plan/<slug> → main): opened, brought up to date with main when it conflicts, merged.
        const a = ship?.action;
        if (!a) return undefined;
        switch (a.kind) {
          case 'local':
            return { label: plastic ? (plasticReview ? 'Request Plastic Review' : `Merge into ${shortBranch(next.branch.slice(0, next.branch.lastIndexOf('/')))}`) : 'Merge into Main', icon: 'merge', run: () => mergeHere(next.branch) };
          case 'status': {
            const to = a.status === 'done' ? 'Done' : 'In Review';
            return { label: `Move Tasks to ${to}`, icon: 'check', run: () => void step.run(`move the plan’s tasks to ${to}`, 'Moving…', async () => api.finish(plan.id), `The plan’s tasks are ${to}`) };
          }
          case 'agent':
            return { label: `Ask ${who}`, icon: agentMark(mine), run: () => void step.run(`ask ${who} to do the next steps`, `Asking ${who}…`, async () => api.finish(plan.id), `${who} is on the next steps`) };
          case 'open':
            return { label: a.again ? 'Open PR Again' : many ? 'Open PRs' : 'Open PR', icon: 'pr', run: openPr };
          case 'catching_up':
            return { label: 'Bringing Main In…', busy: true };
          case 'fixing':
            return { label: `${who} Is Fixing the Conflict`, busy: true };
          case 'stuck':
            return { label: `Ask ${who} Again`, icon: agentMark(mine), run: askAgain };
          case 'resolve':
            return { label: 'Resolve Conflicts', icon: 'merge', run: () => void step.run(`bring main into ${next.branch}`, 'Bringing Main In…', () => api.bringInMain(plan.id)) };
          case 'draft':
            // Marked ready and merged from here: now if its checks passed, else once they pass.
            return ship.at.every((r) => r.pr && shipAction({ pr: { ...r.pr, draft: false } }, doneIn(r.project)).kind === 'merge') ? { label: 'Mark Ready and Merge', icon: 'merge', run: () => mergeNow(false) } : { label: 'Mark Ready, Merge When Checks Pass', icon: 'check', run: () => mergeNow(true) };
          case 'wait':
            return { label: 'Merge When Checks Pass', icon: 'check', run: () => mergeNow(true) };
          case 'merge':
            return { label: many ? 'Merge All' : 'Merge', icon: 'merge', run: () => mergeNow(false) };
          default:
            return undefined;
        }
      }
      case 'answer':
        return next.tasks[0]?.worktree ? { label: `Answer in ${next.tasks[0].issue?.key ?? 'Its Worktree'}`, run: () => openWorktree(next.tasks[0]!.worktree!) } : undefined;
      case 'stalled':
        return { label: words.title, icon: 'play', run: () => next.tasks.forEach((t) => void act(() => api.resumeTask(plan.id, t.task.id))) };
      default:
        return undefined;
    }
  })();

  const teamItems = usePlanTeamItems(plan.id, planPlaces(plan));
  // Move To ▸ another computer of yours (BLG-806): Pause and Move To while something runs in it.
  const moveTo = useMoveTo(plan, view, step);
  // Every milestone not started yet built there (BLG-1559); the plan stays here.
  const runAllOn = useRunAllOnItem(plan, (where) => {
    const ids = (plan.draft ?? plan.body)?.milestones.filter((m) => !plan.runs[m.id]?.agent && !plan.runs[m.id]?.away && !plan.runs[m.id]?.passedAt).map((m) => m.id) ?? [];
    if (ids.length) void act(() => api.edit(plan.id, ids.map((id) => ({ op: 'update_milestone' as const, id, runsOn: where }))));
  });
  // Who plans, builds and checks it (BLG-982), from the header's Agents: from now on; milestones at work keep theirs (the toast says so).
  const roleAgent = (role: PlanRole, agent: AgentRef | null): void =>
    void act(() => api.setRoleAgent(plan.id, role, agent)).then((said) => {
      if (typeof said === 'string') toast(client, said, 'success');
    });
  // Where its work went: its pull request, or its branch on an origin that isn't GitHub (cnb.cool, GitLab…), whose merge request is opened there.
  const links: ActionItem[] = Object.entries(plan.along ?? {}).flatMap(([project, there]): ActionItem[] => {
    const where = several ? ` in ${projectName(project) ?? 'another project'}` : '';
    const { pr, published } = there;
    if (pr) return [{ label: `View PR #${pr.number}${where} on ${/\/\/(dev\.azure\.com|[\w-]+\.visualstudio\.com)\//.test(pr.url) ? 'Azure DevOps' : 'GitHub'}`, onSelect: () => void openExternal(pr.url) }];
    return published?.url && plan.branch ? [{ label: `Open ${plan.branch}${where} on ${hostOf(published.url)}`, onSelect: () => void openExternal(published.url!) }] : [];
  });
  // An earlier plan: only what reads it (where its work went, the Markdown).
  const own: ActionItem[] = readOnly
    ? [...links, { label: 'Copy as Markdown', onSelect: () => void copyText(markdownOf(view)) }]
    : [
    // Pause, Clear Requests, Archive (BLG-75): ways out short of Delete.
    ...planWayOutItems(plan, requests, { api, act }),
    // Many at once warns (BLG-1366): it can use your limits fast and slow or freeze this computer.
    { label: 'Run at Once', submenu: parallelOptions(plan.maxParallel).map(({ value, label }) => ({ label, ...(parallelWarning(Number(value)) ? { hint: 'A lot at once: may slow or freeze this computer' } : {}), checked: plan.maxParallel === Number(value), onSelect: () => void act(() => api.setParallel(plan.id, Number(value)), parallelWarning(Number(value))) })), onSelect: () => undefined },
    { label: 'When to Run Tests', submenu: TESTS_AT.map((t) => ({ label: TESTS_AT_INFO[t].label, hint: TESTS_AT_INFO[t].hint, checked: plan.testsAt === t, onSelect: () => void act(() => api.setTestsAt(plan.id, t), t === 'end' ? 'From now on, milestone checks skip the test suites; they all run once, in the final step' : 'From now on, each milestone’s check runs the full suites once, on its combined work') })), onSelect: () => undefined },
    ...(review === 'reviewing' ? [{ label: 'Approve Without Waiting', onSelect: approvePlan }] : []),
    ...(review !== 'off' && review !== 'reviewing' ? [{ label: review === 'none' ? 'Verify the Plan' : 'Verify the Plan Again', onSelect: () => verify(false) }] : []),
    ...(next.kind === 'stalled' ? next.tasks.flatMap((t) => (t.worktree ? [{ label: `Open ${t.issue?.key ?? 'Its'} Chat`, onSelect: () => openWorktree(t.worktree!) }] : [])) : []),
    ...(next.kind === 'pass' ? [{ label: 'Not Yet…', onSelect: () => openSheet({ kind: 'plan_send_back', planId: plan.id, milestone: next.milestone.milestone.id }) }] : []),
    ...(next.kind === 'failed' || next.kind === 'checking'
      ? [
          { label: 'Check Again', onSelect: () => void act(() => api.recheck(plan.id, next.milestone.milestone.id)) },
          { label: 'Pass Anyway', onSelect: () => void act(() => api.pass(plan.id, next.milestone.milestone.id)) },
        ]
      : []),
    ...links,
    ...(next.kind === 'ship'
      ? [
          ...(ship?.action.kind === 'wait' ? [{ label: 'Merge Now', onSelect: () => mergeNow(false) }] : []),
          ...(prs.some(({ pr }) => pr.state === 'OPEN') && !prs.some(({ pr }) => pr.conflicts) && !mainMerge ? [{ label: 'Bring Main In', hint: `Merge main into ${next.branch} now`, onSelect: () => void step.run(`bring main into ${next.branch}`, 'Bringing Main In…', () => api.bringInMain(plan.id), `Main is in ${next.branch}`) }] : []),
          ...(ship?.action.kind === 'local' ? [] : [{ label: 'Merge into Main Locally', onSelect: () => mergeHere(next.branch) }]),
        ]
      : []),
    ...(conflictWaits && primary?.run !== askAgain ? [{ label: `Ask ${who} Again`, onSelect: askAgain }] : []),
    ...(conflictHere ? [{ label: revealLabel('Conflict'), onSelect: () => void act(() => api.showConflict(plan.id)) }] : []),
    ...(plan.status === 'active' ? [taskChatsItem(plan.id, uiPrefs)] : []),
    ...teamItems,
    ...(moveTo ? [moveTo] : []),
    ...(runAllOn && !readOnly ? [runAllOn] : []),
    { label: 'Copy as Markdown', separate: true, onSelect: () => void copyText(markdownOf(view)) },
    { label: 'Planning Style…', onSelect: () => openSheet({ kind: 'plan_style' }) },
    // How it runs and when its tests run, in one sheet (plans/PlanSettingsSheet.tsx).
    ...(plan.status !== 'done' ? [{ label: 'Plan Settings…', onSelect: () => openSheet({ kind: 'plan_settings', planId: plan.id }) }] : []),
    ...(plan.draft ? [{ label: plan.body ? 'Discard Changes' : 'Discard Draft', danger: true, separate: true, onSelect: () => openSheet({ kind: 'confirm', title: plan.body ? 'Discard the proposed changes?' : 'Discard this draft?', message: plan.body ? 'The plan stays as you approved it.' : 'Nothing was put on the board, so nothing else changes.', confirm: 'Discard', destructive: true, run: () => void act(() => api.discard(plan.id)) }) }] : []),
    ...(plan.body ? [{ label: 'Delete Plan…', danger: true, separate: !plan.draft, hint: 'Archive it instead to keep it', onSelect: () => openSheet({ kind: 'confirm', title: `Delete “${titleOf(plan)}”?`, message: 'Its tasks stay on the board; only the plan goes.', confirm: 'Delete', destructive: true, run: () => void act(() => api.remove(plan.id)).then(() => openList(filedUnder(plan))) }) }] : []),
  ];
  const more = tab ? [...tab.menu, ...own.map((item, i) => (i === 0 && tab.menu.length ? { ...item, separate: true } : item))] : own;

  const stage = (
    <div className={p.stage}>
      <div className={p.stageTools} data-list={(!drafting && prefs.display === 'outline') || undefined}>
        {drafting ? null : (
          <Segmented<Display> size="small"
            label="Show"
            value={prefs.display}
            onChange={(display) => setPlanLayout((l) => ({ ...l, display }))}
            options={[
              { value: 'graph', label: 'Canvas', hint: 'The plan as a graph' },
              { value: 'outline', label: 'List', hint: 'Milestone by milestone' },
            ]}
          />
        )}
        {drafting ? null : (
          <Button size="small" variant="quiet" icon="clock" onClick={() => setPicked(picked === FEED ? undefined : FEED)} aria-pressed={picked === FEED}>
            What Happened
          </Button>
        )}
        {/* What the plan has decided (BLG-772): there once it decided something. */}
        {body?.decisions?.length ? (
          <Button size="small" variant="quiet" icon="bulb" onClick={() => setPicked(picked === DECISIONS ? undefined : DECISIONS)} aria-pressed={picked === DECISIONS}>
            Decisions
          </Button>
        ) : null}
        {/* Where the work goes: each milestone into the plan's branch, the branch into main as one PR. */}
        {plan.body && !plan.draft ? (
          <Button size="small" variant="quiet" icon="branch" onClick={() => setPicked(picked === BRANCH ? undefined : BRANCH)} aria-pressed={picked === BRANCH} title={`Where the plan’s work goes, step by step${plan.branch ? ` (${plan.branch})` : ''}`} className={p.branchButton}>
            {plan.branch ?? 'Branch'}
          </Button>
        ) : null}
      </div>
      {!body?.milestones.length ? (
        <Drafting plan={plan} />
      ) : prefs.display === 'graph' ? (
        <Suspense fallback={<div className={p.canvasNote}>Laying out…</div>}>
          <PlanCanvas view={view} keys={keys} selected={picked} onSelect={setPicked} onStart={start} startable={startable} readOnly={readOnly} />
        </Suspense>
      ) : (
        <PlanOutline view={view} keys={keys} selected={picked} onSelect={setPicked} startable={startable} />
      )}
      {picked ? <PlanDetails view={view} picked={picked} canStart={startable.has(picked)} onPick={setPicked} onClose={() => setPicked(undefined)} /> : null}
    </div>
  );

  return (
    <div className={cx(p.page, tab && p.tabPage)}>
      <header className={p.pageHead}>
        <div className={p.headMain}>
          <div className={p.titleRow}>
            {back ? <IconButton size="small" icon="back" label="All Plans" className={p.back} onClick={() => openList(filedUnder(plan))} /> : null}
            <TitleField value={titleOf(plan)} readOnly={readOnly} onSave={(title) => void act(() => api.edit(plan.id, [{ op: 'retitle', title }]))} />
          </div>
          {drafting ? null : (
            <div className={p.headNow}>
              {tab?.reading ? <TonePill tone="muted">Earlier plan · read-only</TonePill> : null}
              {view.milestones.length && plan.body ? <PlanProgress columns={barColumns(view)} /> : null}
              <button type="button" className={p.saidButton} onClick={() => setPicked(picked === FEED ? undefined : FEED)} aria-label={`${line.who === 'you' ? 'You: ' : ''}${line.text}. Show what happened`}>
                <Said line={line} />
              </button>
            </div>
          )}
        </div>
        <div className={p.headActions}>
          <div className={p.headHow}>
            {/* Where it runs (BLG-786): the computer it was made on. Only with a computer paired. */}
            <RunsOnLabel tip="It runs on the computer it was made on until you move it." />
            {/* The plan's pull requests, always one click from GitHub, with what stands in their way. */}
            <PlanPrChips plan={plan} />
            {/* How it runs: nothing to run while Claude writes it. A real decision: its sheet says what changes. */}
            {/* The mode's name alone beside where it runs (BLG-1441); "Runs on …" stays what a screen reader says. */}
            {drafting || readOnly ? null : (() => {
              const mode = `${plan.fullAuto ? FULL_AUTOPILOT_INFO.label : AUTONOMY_INFO[plan.autonomy].label}${!plan.fullAuto && view.milestones.some((m) => m.milestone.autonomy && m.milestone.autonomy !== plan.autonomy) ? ' (mixed)' : ''}`;
              return (
                <Button size="small" variant="quiet" icon={plan.fullAuto ? 'bot' : 'gauge'} title={plan.fullAuto ? FULL_AUTOPILOT_INFO.hint : AUTONOMY_INFO[plan.autonomy].hint} aria-label={`Runs on ${mode}`} onClick={() => openSheet({ kind: 'plan_mode', planId: plan.id })}>
                  {mode}
                </Button>
              );
            })()}
            {/* Who plans, builds and checks it (BLG-982): one name, or how many; each part changed from its menu. */}
            {plan.status !== 'done' && !readOnly ? <PlanAgentsButton plan={plan} pick={roleAgent} /> : null}
            {/* The orchestrator's chat beside the plan, in and out: always here, whichever way it is. */}
            {chat ? (
              <Tip label={chat.open ? 'Hide the orchestrator’s chat' : 'Open the orchestrator’s chat'} keys={shortcutKeys('toggle-inspector')}>
                <Button size="small" variant="quiet" icon="claude" aria-pressed={chat.open} onClick={() => showChat(!chat.open)}>
                  {chat.open ? 'Hide Orchestrator' : 'Open Orchestrator'}
                </Button>
              </Tip>
            ) : null}
          </div>
          <div className={p.headDo}>
            {tab ? <IconButton size="small" icon="expand" label="Open the Whole Plan" onClick={tab.open} /> : null}
            <ActionsDropdown items={more}>
              <IconButton size="small" icon="more" label="Plan Options" />
            </ActionsDropdown>
            {tab?.reading ? (
              <Button size="small" icon="back" onClick={tab.reading.onBack}>
                {tab.reading.back}
              </Button>
            ) : null}
            {primary?.with && !primary.busy ? (
              <SplitButton label={primary.with.label} items={primary.with.items}>
                <Button variant="primary" size="small" {...(primary.icon ? { icon: primary.icon } : {})} onClick={primary.run}>
                  {primary.label}
                </Button>
              </SplitButton>
            ) : primary ? (
              <Button variant="primary" size="small" {...(primary.icon && !primary.busy ? { icon: primary.icon } : {})} disabled={primary.busy} aria-busy={primary.busy || undefined} className={primary.busy ? p.busyButton : undefined} onClick={primary.run}>
                {primary.busy ? <Working /> : null}
                {primary.label}
              </Button>
            ) : null}
          </div>
        </div>
      </header>
      {step.trouble ? (
        <div className={cx(p.changes, p.trouble)} role="alert">
          <Icon name="alert" size={13} />
          <strong>Couldn’t {step.trouble.what}</strong>
          <span className={p.troubleWhy}>{step.trouble.why}</span>
          <span className={p.grow} />
          <Button size="small" variant="quiet" onClick={step.dismiss}>
            Dismiss
          </Button>
          {step.trouble.retry ? (
            <Button size="small" onClick={step.trouble.retry}>
              Try Again
            </Button>
          ) : null}
        </div>
      ) : null}
      <MovedAway plan={plan} />
      <ConflictLine view={view} onShow={setPicked} />
      {readOnly ? null : (
        <>
          <MergeFailed view={view} onPass={(id, title) => void step.run(`pass “${title}”`, 'Passing…', () => api.pass(plan.id, id))} />
          <LimitPause view={view} />
          <TidyOffer view={view} />
          <TeamReviews planId={plan.id} />
          <ReviewLine plan={plan} onApprove={approvePlan} />
        </>
      )}
      {plan.body && plan.draft && !readOnly ? (
        <div className={p.changes} role="status">
          <Icon name="wand" size={13} />
          <strong>Your agent proposes changes</strong>
          <span>{changeWords(plan)}</span>
          <span className={p.grow} />
          <Button size="small" variant="quiet" onClick={() => void act(() => api.discard(plan.id))}>
            Discard
          </Button>
          <Button size="small" variant="primary" onClick={() => void act(() => api.approve(plan.id), 'Changes applied')}>
            Apply Changes
          </Button>
        </div>
      ) : null}
      {beside ? beside(stage) : <div className={p.split}>{stage}</div>}
    </div>
  );
}

/** The plan's name, changed in place: wraps instead of clipping (descenders and long names show whole); Enter saves. */
function TitleField({ value, readOnly, onSave }: { value: string; readOnly: boolean; onSave: (title: string) => void }) {
  const [text, setText] = useState(value);
  const box = useRef<HTMLTextAreaElement>(null);
  // What you typed and haven't saved: a name arriving meanwhile (your last rename coming back) never overwrites it.
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) setText(value);
  }, [value]);
  // As tall as its lines: on every change and whenever a new width changes the wrapping.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = (): void => {
      el.style.height = '0px';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      // Next frame: resizing the box inside its own observer's callback is a ResizeObserver loop.
      if (el.clientWidth !== width) (width = el.clientWidth), cancelAnimationFrame(frame), (frame = requestAnimationFrame(fit));
    });
    let frame = 0;
    watch.observe(el);
    return () => (watch.disconnect(), cancelAnimationFrame(frame));
  }, [text]);
  const save = (): void => {
    if (typed.current && text.trim() && text.trim() !== value) onSave(text.trim());
    else setText(value);
    typed.current = false;
  };
  return (
    <textarea
      ref={box}
      className={cx(p.title, 'selectable')}
      aria-label="Plan name"
      readOnly={readOnly}
      rows={1}
      spellCheck={false}
      value={text}
      onChange={(e) => ((typed.current = true), setText(e.target.value.replace(/\s*\n\s*/g, ' ')))}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === 'Escape') {
          typed.current = false;
          setText(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/**
 * While Claude writes the first plan: the outline of three milestone columns, drawn softly inside
 * the canvas, and the one line that says what's going on (how long it's been at it).
 */
function Drafting({ plan }: { plan: Plan }) {
  const projectName = useProjectName();
  const reading = projectsOf(plan).flatMap((id) => projectName(id) ?? []);
  const activity = useApp((s) => activityOf(s.log, plan.home));
  const now = useNow(true);
  const since = activity.startedAt ?? plan.createdAt;
  const fresh = now - plan.createdAt < 20_000;
  const line = activity.running
    ? `Your agent is reading ${reading.length === 1 ? reading[0] : 'the code'} and writing the plan · ${formatDuration(Math.max(0, now - since))}`
    : fresh
      ? 'Your agent is starting on the plan…'
      : 'Your agent isn’t writing the plan right now. Tell it what to plan in the conversation.';
  return (
    <div className={p.writing}>
      <div className={p.skeleton} data-live={activity.running || fresh ? 'true' : undefined} aria-hidden="true">
        {[3, 2, 2].map((n, i) => (
          <div key={i} className={p.skMilestone} style={{ animationDelay: `${i * 220}ms` }}>
            <div className={p.skHead} />
            {Array.from({ length: n }, (_, j) => (
              <div key={j} className={p.skTask} />
            ))}
          </div>
        ))}
      </div>
      <p className={p.writingLine} role="status">
        {line}
      </p>
    </div>
  );
}

/** The plan as Markdown (to paste somewhere). */
function markdownOf(view: PlanView): string {
  const body = shownBody(view.plan);
  if (!body) return '';
  const lines = [`# ${body.title}`, '', body.goal, ''];
  for (const m of view.milestones) {
    lines.push(`## ${m.index + 1}. ${m.milestone.title}`, '');
    if (m.milestone.goal) lines.push(m.milestone.goal, '');
    for (const t of m.tasks) lines.push(`- [${t.state === 'done' ? 'x' : ' '}] ${t.issue ? `${t.issue.key} ` : ''}${t.task.title}${t.task.blockedBy.length ? ` (after ${t.task.blockedBy.join(', ')})` : ''}`);
    if (m.milestone.criteria.length) lines.push('', '**Passes when:**', ...m.milestone.criteria.map((c) => `- ${c}`));
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * The plan adopted a branch after some milestones passed: their tasks still In Review can be merged
 * into it and their worktrees cleared away, but only on your Yes (never by itself, nor on a restart).
 */
function TidyOffer({ view }: { view: PlanView }) {
  const { api, act } = usePlanActions();
  const tasks = tidyOffer(view);
  if (!tasks.length) return null;
  const plan = view.plan;
  return (
    <div className={p.changes} role="status" aria-label="Tidy up">
      <Icon name="branch" size={13} />
      <strong>
        Tidy up {tasks.length} merged task {tasks.length === 1 ? 'worktree' : 'worktrees'}?
      </strong>
      <span title={tasks.map((t) => `${t.issue!.key} ${t.task.title}`).join('\n')}>
        {tasks.map((t) => t.issue!.key).join(', ')}: their milestones passed before {plan.branch} was the plan’s branch. Tidy Up merges each into it, then archives its worktree (the conversation stays) and deletes its branch only if merged.
      </span>
      <span className={p.grow} />
      <Button size="small" variant="quiet" onClick={() => void act(() => api.tidyUp(plan.id, false), 'Left as they are')}>
        No
      </Button>
      <Button size="small" variant="primary" onClick={() => void act(() => api.tidyUp(plan.id, true), `Tidying up ${tasks.length === 1 ? '1 worktree' : `${tasks.length} worktrees`}`)}>
        Tidy Up
      </Button>
    </div>
  );
}


/**
 * A merge conflict in the plan (a milestone merging into its branch, or main into it for the PR):
 * which files, and whether Claude is on it. One it couldn't fix waits for you: Ask Claude Again
 * and Show in Finder sit in ••• and the main button.
 */
function ConflictLine({ view, onShow }: { view: PlanView; onShow: (id: string) => void }) {
  const { plan } = view;
  const merging = Object.entries(plan.merging ?? {}).find(([, m]) => m.conflict);
  const toMain = planMainMerge(plan);
  const main = toMain?.merge.conflict;
  const c = main ?? merging?.[1].conflict;
  if (!c) return null;
  const m = merging ? view.milestones.find((x) => x.milestone.id === merging[0]) : undefined;
  const what = main ? `${toMain!.merge.main} into ${plan.branch}` : `${merging![1].conflict!.key ?? merging![1].conflict!.merging} (“${m?.milestone.title ?? 'a milestone'}”) into ${plan.branch}`;
  const projectName = useProjectName();
  const where = main ? toMain!.project : merging?.[1].conflict?.project;
  const inProject = where && planProjects(plan).length > 1 ? projectName(where) : undefined;
  const shown = c.files.slice(0, 4);
  return (
    <div className={cx(p.changes, c.stuck ? p.trouble : undefined)} role="status" aria-label="Merge conflict">
      <Icon name="merge" size={13} />
      <strong>{c.stuck ? 'Conflict: needs you' : 'Your agent is fixing a conflict'}</strong>
      <span className={p.troubleWhy} title={c.files.join('\n')}>
        Merging {what}{inProject ? ` in ${inProject}` : ''} · {shown.map((f) => (
          <code key={f} className={p.conflictFile}>{f}</code>
        ))}
        {c.files.length > shown.length ? ` and ${c.files.length - shown.length} more` : ''}
      </span>
      <span className={p.grow} />
      {!c.stuck ? <Working /> : null}
      <Button size="small" variant="quiet" onClick={() => onShow(main ? BRANCH : `gate:${merging![0]}`)}>
        Details
      </Button>
    </div>
  );
}

/** A milestone you passed whose work couldn't go into the plan's branch (not a conflict): why, kept, and Pass Again. */
function MergeFailed({ view, onPass }: { view: PlanView; onPass: (milestoneId: string, title: string) => void }) {
  const failed = view.milestones.filter((m) => m.run.mergeFailed && !m.run.passedAt && m.state !== 'merging');
  if (!failed.length) return null;
  return (
    <>
      {failed.map((m) => (
        <div key={m.milestone.id} className={cx(p.changes, p.trouble)} role="alert">
          <Icon name="alert" size={13} />
          <strong>
            “{m.milestone.title}” couldn’t merge into {view.plan.branch ?? 'the plan’s branch'}
          </strong>
          <span className={p.troubleWhy}>{m.run.mergeFailed!.reason}</span>
          <span className={p.grow} />
          <Button size="small" onClick={() => onPass(m.milestone.id, m.milestone.title)}>
            Pass Again
          </Button>
        </div>
      ))}
    </>
  );
}

/** "cnb.cool" from a page's address (the address itself when it isn't one). */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
