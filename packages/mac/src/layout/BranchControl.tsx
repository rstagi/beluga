import { useRef, useState } from 'react';
import { type BranchKind, type BranchState, type BranchStep, type BranchStepId, type BranchTone, pinKinds } from '@beluga/core/branch-state.js';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import { lastMethod, rememberMethod } from '../dialogs/native/PullRequestSheet.js';
import { Icon, type IconName } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { updateWords } from '@beluga/shared/update-words.js';
import { THIS_COMPUTER } from '@beluga/shared/assistant.js';
import { MERGE_METHODS } from '../lib/pr-checks.js';
import { type GitRetry, showGitTrouble } from '../lib/git-trouble.js';
import { attemptStep } from '../lib/step-attempt.js';
import type { GitTrouble } from '@beluga/shared/git-trouble.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import { openSheet } from '../lib/sheets.js';
import { useMorphButton } from '../lib/morph-button.js';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { holdsToRun, useHoldToConfirm } from '../lib/hold-confirm.js';
import { useWsBusy } from '../lib/ws-busy.js';
import { planToShipOf, shipsBranch, unfinishedPlanOf } from './plan-hold.js';
import { usePlanShip } from '../plans/use-plan-ship.js';
import s from './BranchControl.module.css';
import { useOwnerWhy } from '../factory/item/use-factory-item.js';

const PILL_ICON: Record<BranchTone, IconName> = { merged: 'merge', ok: 'check', error: 'alert', warn: 'alert', wait: 'clock', info: 'branch', muted: 'branch' };

export type BranchFold = 'none' | 'pill' | 'all';

const STEP_ICON: Partial<Record<BranchStep['id'], IconName>> = { merge_pr: 'merge', merge: 'merge', merge_push: 'up', land: 'merge', land_on: 'merge', land_off: 'branch', checkin_pending: 'commit', finish: 'check', merge_auto: 'clock', cancel_auto: 'x', update_branch: 'refresh', mark_ready: 'check', open_pr: 'pr', continue_after_merge: 'branch', archive: 'archive', delete: 'x', commit: 'commit', pr: 'pr', pr_draft: 'pr', pr_original: 'pr', pr_own: 'pr', push: 'up', push_main: 'up', plastic_review: 'pr', update_main: 'download', rerun_checks: 'refresh' };

/** The steps that put a worktree's branch into another (on a factory: its owner's to take). */
const MERGES: ReadonlySet<string> = new Set(['merge', 'merge_push', 'merge_pr', 'merge_auto', 'merge_admin', 'land', 'push_main']);

const STEP_SHORT: Partial<Record<BranchStep['id'], string>> = { finish: 'Finish', pr: 'Create PR', open_pr: 'Open PR', pr_draft: 'Draft PR', pr_original: 'Create PR', pr_own: 'Own PR', pr_claude: 'Create PR', pr_custom: 'Create PR', merge_pr: 'Merge', merge: 'Merge', merge_push: 'Merge', land: 'Land', land_on: 'Straight', land_off: 'Stay', merge_auto: 'Auto-merge', merge_admin: 'Merge', cancel_auto: 'Cancel', update_branch: 'Update', mark_ready: 'Ready', review_claude: 'Review', fix_checks: 'Fix Checks', investigate_deploy: 'Fix Deploy', resolve_pr: 'Resolve Conflicts', merge_claude: 'Resolve Conflicts', push: 'Push', push_main: 'Push', plastic_review: 'Review', update_main: 'Update', rerun_checks: 'Re-run' };

/**
 * A step in a word or two, for the folded toolbar: the icon alone didn't say enough ("PR" alone didn't
 * either), and a bare "Resolve" or "Fix" read as the review comments or anything at all (BLG-753).
 */
export const shortLabel = (step: BranchStep): string => STEP_SHORT[step.id] ?? step.label.replace(/…$/, '').split(' ')[0]!;

/**
 * Folded, a quiet pill (no pull request, nothing to fix: "3 changes") is only an icon that reads as
 * a warning, so it goes: its words move to the step's tip.
 */
export const pillHidden = (branch: BranchState, fold: BranchFold): boolean => fold !== 'none' && !branch.pr && Boolean(branch.steps[0]) && (branch.tone === 'muted' || branch.tone === 'info');

interface BranchProps {
  wsId: string;
  branch: BranchState;
  fold?: BranchFold;
  /** The deploy after its merge failed: Fix Deploy leads, the branch's steps move to its menu. */
  deployFailed?: boolean;
  /** The deploy after its merge still runs: Archive and Delete can wait for it (When the Deploy Succeeds). */
  deployLive?: boolean;
  /** What it waits to do once the deploy passes (the worktree's afterDeploy). */
  afterDeploy?: 'archive' | 'delete';
}

/** After a failed deploy: your agent finds out why (see core/ci/deploy.ts's prompt). */
const INVESTIGATE: BranchStep = { id: 'investigate_deploy', label: 'Fix Deploy…', hint: 'The deploy after this merge failed: your agent reads the failed logs, finds the cause and fixes it with a new pull request (or says which setting to change)', claude: true };

/** The branch with Fix Deploy leading, when the deploy failed. */
export const withDeploy = (branch: BranchState, failed: boolean | undefined): BranchState => (failed ? { ...branch, steps: [INVESTIGATE, ...branch.steps], menu: [INVESTIGATE, ...branch.menu] } : branch);

/**
 * Where a worktree's branch stands, as a small pill beside its name on the title line (Merged in
 * purple, Ready to merge in green, Conflicts in red…, its pull request's number too). It sits with
 * the name rather than the buttons, so the right side keeps only what you can do. It opens the pull
 * request when there is one. Folded (`pill` or `all`), it keeps its icon and number, its words in its tip.
 */
export function BranchPill({ wsId, branch, fold = 'none' }: BranchProps) {
  const actions = useActions();
  if (pillHidden(branch, fold)) return null;
  const pill = (
    <span className={cx(s.pill, s[`pill_${branch.tone}`])} data-branch-state={branch.kind}>
      <Icon name={PILL_ICON[branch.tone]} size={10} />
      {fold === 'none' ? branch.label : null}
      {branch.pr ? <span className={s.pillPr}>#{branch.pr.number}</span> : null}
    </span>
  );
  return (
    <Tip label={`${fold === 'none' ? '' : `${branch.label}: `}${branch.detail}${branch.pr ? ' · open the pull request' : ''}`}>
      {branch.pr ? (
        <button type="button" className={s.pillButton} onClick={() => actions.run({ type: 'ws', id: wsId, action: 'pr' })}>
          {pill}
        </button>
      ) : (
        pill
      )}
    </Tip>
  );
}

/**
 * The step a worktree's branch needs next, as one button. Its chevron has the other steps: one-click
 * ones (git or GitHub does them) and the ones Claude does, marked with Claude's icon. In a narrow
 * toolbar it folds: `all` keeps the step's icon and one short word ("PR", "Merge"), the full words
 * moving to its tip. Where the branch stands is the BranchPill beside the worktree's name.
 */
export function BranchControl({ wsId, branch: plain, fold = 'none', deployFailed, deployLive, afterDeploy }: BranchProps) {
  const branch = withDeploy(plain, deployFailed);
  const api = useApi();
  const { client } = useBeluga();
  const pins = useApp((st) => st.prefs.branchPins ?? {});
  const actions = useActions();
  const [method, setMethod] = useState<MergeMethod>(lastMethod);
  // This worktree's, not the component's: it's the same one when you switch to another worktree.
  const busy = useWsBusy(wsId);
  const [main] = branch.steps;
  // On a factory (BLG-1572): Merge and Archive only for its owner, whom they let in, or an admin; shown disabled, with why.
  const mergeRule = useOwnerWhy('merge');
  const archiveRule = useOwnerWhy('archive');
  const ownerWhy = (id: string | undefined): string | undefined => (id === undefined ? undefined : MERGES.has(id) ? mergeRule.why : id === 'archive' || id === 'delete' ? archiveRule.why : undefined);
  const mainWhy = ownerWhy(main?.id);
  // Its agent is working (a step it was asked for, or anything else): the main button waits for it,
  // so a second click never starts the same work again. Open PR stays: it only looks.
  const agentWorking = useApp((st) => activityOf(st.log, `ws:${wsId}`).running);
  // Its plan isn't done (BLG-1371): Merge, Land and Create PR wait for it, grayed out like the
  // agent's wait. The plan's milestones run in other worktrees, so this one's agent is often idle.
  const planWait = useApp((st) => unfinishedPlanOf(st.plans, wsId));
  const planHolds = planWait !== undefined && main !== undefined && shipsBranch(main.id);
  const locked = (agentWorking && main !== undefined && main.id !== 'open_pr') || planHolds;
  // Its plan is done but not in main yet: Merge ships the plan's branch (every milestone's work),
  // never this worktree's own branch, which has only the planning conversation's few changes.
  const shipPlan = usePlanShip(useApp((st) => planToShipOf(st.plans, wsId)), wsId);
  const planShips = shipPlan !== undefined && main !== undefined && shipsBranch(main.id);
  const holdsShip = planWait !== undefined || shipPlan !== undefined;
  // A new main step (one just pinned): the button becomes it in one motion (lib/morph-button.ts).
  const button = useRef<HTMLButtonElement>(null);
  useMorphButton(button, main?.id, wsId);
  // A step that can't be taken back runs only when held (lib/hold-confirm.ts): a quick click does nothing.
  const held = holdsToRun(main?.id) && !busy && !locked && !planShips && !mainWhy;
  const hold = useHoldToConfirm(held, () => {
    if (main) run(main);
  });

  // A step that didn't go says so, with Fix with Your Agent (BLG-1428): no button fails in silence.
  const attempt = (step: { readonly id: string; readonly label: string }, work: () => Promise<unknown>): void => void attemptStep(client, wsId, step, work);
  // Couldn't reach GitHub (gh logged out, no network): its card says why and how to fix it, and that's its answer.
  const viaGitHub = <T extends { readonly ok: boolean; readonly trouble?: GitTrouble }>(out: T | undefined, retry: GitRetry): T | undefined => (showGitTrouble(wsId, out, retry) ? undefined : out);
  const merge = (step: BranchStep, how: MergeMethod, mode?: 'auto' | 'admin'): void => {
    setMethod(how);
    rememberMethod(how);
    // GitHub's new state shows here; a merge that didn't go says why.
    attempt(step, async () => viaGitHub(await api.workbench.mergePr(wsId, { method: how, ...(mode ? { [mode]: true } : {}) }), 'none'));
  };
  const run = (step: BranchStep): void => {
    if (busy) return;
    switch (step.id) {
      case 'merge_pr':
        return merge(step, method);
      case 'merge_auto':
        return merge(step, method, 'auto');
      case 'merge_admin':
        return merge(step, method, 'admin');
      case 'cancel_auto':
        return attempt(step, () => api.workbench.cancelMergeWhenReady(wsId));
      case 'push':
        // Straight to GitHub; trouble reaching it opens its card (Try Again just says it's set up).
        return attempt(step, async () => viaGitHub(await api.workbench.pushPr(wsId), 'none'));
      case 'rerun_checks':
        return attempt(step, async () => viaGitHub(await api.workbench.rerunChecks(wsId), 'none'));
      case 'update_branch':
      case 'mark_ready':
        return attempt(step, async () => viaGitHub(await api.workbench.prStep(wsId, step.id === 'mark_ready' ? 'ready' : 'update_branch'), 'none'));
      case 'resolve_pr':
      case 'fix_checks':
      case 'continue_after_merge':
      case 'investigate_deploy':
        return askBeforeWork(wsId, step.id);
      case 'open_pr':
      case 'pr_claude':
      case 'pr_custom':
        // With your agent: the sheet, for anything extra for this one (or nothing).
        return actions.run({ type: 'ws', id: wsId, action: 'pr' });
      case 'pr':
      case 'pr_draft':
        // Straight to GitHub, no Claude in between (one that didn't go says why; trouble reaching GitHub opens its card).
        return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, step.id === 'pr_draft' ? { draft: true } : {}), step.id === 'pr_draft' ? 'pr_draft' : 'pr'));
      case 'pr_original':
        // Into the fork's original (BLG-727): pushed to the fork, opened there for its maintainers.
        return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, { original: true }), 'pr_original'));
      case 'pr_own':
        // A fork's PR that can't be pushed to (BLG-948): a branch and pull request of your own. Once
        // it's yours, trying again is a plain Create PR.
        return attempt(step, async () => viaGitHub(await api.workbench.quickPr(wsId, { own: true }), 'pr'));
      case 'merge_push':
        // The merge sheet is the confirmation: it says main goes to origin too.
        return askBeforeWork(wsId, 'merge_push');
      case 'land':
        // Straight to main, now: committed into the main folder only (not pushed); a line in its chat says how it went.
        return attempt(step, () => api.workspaces.land(wsId));
      case 'checkin_pending':
        // Pending changes mode: the comment is asked, then the task's files in the main folder are checked in; how it went is a toast.
        return openSheet({ kind: 'checkin_pending', wsId, into: branch.into });
      case 'push_main':
        // Main goes to origin; how it went is a line in its chat, and one that didn't go opens the alert.
        return attempt(step, () => api.git.pushMain(wsId));
      case 'plastic_review':
        // A Plastic project's pull request: checked in to its own child branch, reviewed in Plastic; one that didn't go opens the alert.
        return attempt(step, () => api.git.plasticReview(wsId));
      case 'finish':
        // The project's own last step: its tasks move, or its agent is asked; one that didn't go opens the alert.
        return attempt(step, () => api.workspaces.finish(wsId));
      case 'update_main':
        // After a merge on GitHub: main in the main folder catches up.
        return attempt(step, async () => {
          const words = updateWords(await api.git.updateMain(wsId));
          if (!words.ok) throw new Error(words.text);
        });
      case 'land_on':
      case 'land_off':
        return attempt(step, () => api.workspaces.setLandOnBase(wsId, step.id === 'land_on'));
      default:
        return actions.run({ type: 'ws', id: wsId, action: step.id });
    }
  };
  const iconOf = (step: BranchStep): IconName => (step.claude ? 'claude' : (STEP_ICON[step.id] ?? 'branch'));
  const labelOf = (step: BranchStep): string => (step.id === 'merge_pr' ? (MERGE_METHODS.find((m) => m.method === method)?.label ?? step.label) : step.label);

  // Every step carries a pin (BLG-1260): the pinned one is this state's main button, from now on and
  // in every worktree in this state. The menu keeps its usual order, the main step in it too, so
  // pinning another doesn't move the rows under your pointer. Its pin pressed again unpins it.
  const pinned = main !== undefined && pins[branch.kind] === main.id;
  const pinAll = (id: BranchStepId | undefined): void => {
    const next: Partial<Record<BranchKind, BranchStepId>> = { ...pins };
    for (const k of pinKinds(branch.kind)) {
      if (id) next[k] = id;
      else delete next[k];
    }
    void api.session.setPrefs({ branchPins: next });
  };
  const pinOf = (step: BranchStep): ActionItem['pin'] => {
    // Fix Deploy leads only while a deploy failed: nothing to pin.
    if (branch.menu.length < 2 || step.id === 'investigate_deploy' || main?.id === 'investigate_deploy') return undefined;
    const leads = step.id === main?.id;
    // Pinned, but another step leads while work is left (Commit before a pinned Merge, Continue After
    // Merge before a pinned Archive or Delete, core/branch-state.ts): it shows pinned, so pressing it never looks like it did nothing.
    const waits = !leads && main !== undefined && pins[branch.kind] === step.id;
    const on = leads || waits;
    const onLabel = waits && main ? `Pinned · ${labelOf(main).replace(/…$/, '')} leads while work is left · press to unpin` :pinned ? 'Pinned as the main button · press to unpin' : 'This is the main button';
    return { on, label: 'Make this the main button', onLabel, onPin: () => (waits || (leads && pinned) ? pinAll(undefined) : leads ? undefined : pinAll(step.id)) };
  };
  // Squash, merge commit or rebase: picking one merges that way (and is remembered).
  const methods: ActionItem[] = main?.id === 'merge_pr' ? MERGE_METHODS.map((m) => ({ label: m.label, hint: m.hint, checked: m.method === method, ...(m.method === method && main ? { pin: pinOf(main) } : {}), onSelect: () => void merge(main, m.method) })) : [];
  // Where its work goes when the agent finishes is a setting, not a step: its own submenu, with the
  // choice checked, never a row that reads like "send it to main now".
  const landSteps = branch.menu.filter((x) => x.id === 'land_on' || x.id === 'land_off');
  const landing = landSteps.some((x) => x.id === 'land_off');
  // With the ways to merge listed (Squash, merge commit, rebase), they stand for the main step.
  const listed = (methods.length ? branch.menu.filter((x) => x.id !== main?.id) : branch.menu).filter((x) => !landSteps.includes(x));
  const whenDone: ActionItem[] = landSteps.length
    ? [
        {
          label: 'When Your Agent Finishes',
          icon: 'branch',
          separate: true,
          onSelect: () => undefined,
          submenu: [
            // One with no branch of its own reads "Work on a Branch" (B2-164): the step's own label.
            { label: landing ? landSteps[0]!.label : 'Stay on Its Branch', hint: `Nothing reaches ${branch.into} until you open a PR or merge it`, checked: !landing, onSelect: () => (landing ? requestAnimationFrame(() => run(landSteps[0]!)) : undefined) },
            { label: `Straight to ${branch.into} on ${THIS_COMPUTER}`, hint: `Each time it finishes, its work is committed to ${branch.into} in your main folder. Nothing is pushed`, checked: landing, onSelect: () => (landing ? undefined : requestAnimationFrame(() => run(landSteps[0]!))) },
          ],
        },
      ]
    : [];
  // While the deploy after its merge runs, Archive and Delete can wait for it: each is a submenu,
  // Now or When the Deploy Succeeds (core/ci/after-deploy.ts). A failed deploy keeps the worktree.
  const wait = (then: 'archive' | 'delete' | null): void =>
    attempt({ id: 'after_deploy', label: then ? `${then === 'archive' ? 'Archive' : 'Delete'} When the Deploy Succeeds` : 'Stop Waiting for the Deploy' }, () => api.ci.afterDeploy(wsId, then));
  const afterDeployMenu = (step: BranchStep): ActionItem[] | undefined => {
    if (step.id !== 'archive' && step.id !== 'delete') return undefined;
    const then = step.id;
    const on = afterDeploy === then;
    if (!deployLive && !on) return undefined;
    const pin = pinOf(step);
    return [
      { label: then === 'archive' ? 'Archive Now' : 'Delete Now…', hint: step.hint, icon: iconOf(step), ...(step.danger ? { danger: true } : {}), ...(pin ? { pin } : {}), onSelect: () => requestAnimationFrame(() => run(step)) },
      {
        label: 'When the Deploy Succeeds',
        hint: `Beluga waits for the deploy, then ${then === 'archive' ? 'archives it' : 'deletes it (work that would be lost makes it archive instead)'}. If the deploy fails, it stays here and its chat says what failed`,
        icon: 'clock',
        checked: on,
        onSelect: () => (on ? undefined : wait(then)),
      },
      ...(on ? [{ label: 'Don’t Wait', hint: 'Keeps it here after the deploy', icon: 'x' as const, separate: true, onSelect: () => wait(null) }] : []),
    ];
  };
  // While its agent works the ▾ stays (Archive, Delete, Open PR and the pins are still a pick away),
  // without the steps that hand your agent more work: those wait for it, as the main button does.
  const items: ActionItem[] = [
    ...(holdsShip ? [] : methods),
    ...listed.filter((step) => !(locked && step.claude) && !(holdsShip && shipsBranch(step.id))).map((step, i) => {
      const pin = pinOf(step);
      const submenu = afterDeployMenu(step);
      const label = afterDeploy === step.id ? `${labelOf(step).replace(/…$/, '')} After Deploy` : labelOf(step);
      const why = ownerWhy(step.id);
      return { label, hint: why ?? (step.claude ? `Agent · ${step.hint}` : step.hint), icon: iconOf(step), ...(why ? { disabled: true } : {}), ...(step.danger ? { danger: true } : {}), ...(pin && !submenu ? { pin } : {}), ...(submenu ? { submenu } : {}), separate: i === 0 && methods.length > 0, onSelect: () => (submenu ? undefined : requestAnimationFrame(() => run(step))) };
    }),
    ...whenDone,
  ];
  if (!main) return null;
  const hidePill = pillHidden(branch, fold);
  // GitHub's colours, which people already read without thinking: green merges, purple is merged,
  // red is something that failed (conflicts, failing checks, a failed deploy) or can't be undone
  // (Delete Worktree, Merge Now skipping checks), blue is the usual next step.
  const red = branch.tone === 'error' || Boolean(main.danger) || main.id === 'investigate_deploy';
  const variant = main.id === 'merge_pr' || main.id === 'merge' || main.id === 'merge_push' ? 'merge' : 'primary';
  const words = busy ? (fold === 'all' ? '…' : 'Working…') : hold.nudged ? (fold === 'all' ? 'Hold' : `Hold to ${shortLabel(main)}`) : fold === 'all' ? shortLabel(main) : labelOf(main);

  if (locked) {
    return (
      <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
        {/* The next step, dimmed and still: the tab and the sidebar row already move while it works. */}
        <Tip label={planHolds ? `${labelOf(main)} is ready when the plan “${planWait}” is done` : `${labelOf(main)} is ready when your agent is done · see what it’s doing`}>
          <Button ref={button} size="large" icon={iconOf(main)} aria-label={fold === 'all' ? labelOf(main) : undefined} aria-disabled="true" className={cx(s.main, s.waiting, items.length > 0 && s.mainSplit)} data-branch-step={main.id} data-agent-working={planHolds ? undefined : ''} data-plan-waiting={planHolds ? '' : undefined} data-tool-ws={wsId} onClick={() => (planHolds ? undefined : actions.run({ type: 'open_ws', id: wsId }))}>
            <span className={s.swap}>{fold === 'all' ? shortLabel(main) : labelOf(main)}</span>
          </Button>
        </Tip>
        {items.length ? (
          <ActionsDropdown items={items} align="end">
            <Button size="large" className={cx(s.more, s.moreWaiting)} aria-label="Other steps for this branch" data-branch-more={wsId}>
              <Icon name="chevronDown" size={11} />
            </Button>
          </ActionsDropdown>
        ) : null}
      </span>
    );
  }

  if (planShips) {
    const plan = shipPlan!;
    return (
      <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
        <Tip label={plan.hint}>
          <Button ref={button} size="large" variant={plan.icon === 'merge' ? 'merge' : 'primary'} icon={plan.icon} aria-label={fold === 'all' ? plan.label : undefined} className={cx(s.main, items.length > 0 && s.mainSplit)} disabled={busy} data-branch-step={main.id} data-plan-ship="" data-tool-ws={wsId} onClick={plan.run}>
            <span className={s.swap}>{busy ? (fold === 'all' ? '…' : 'Working…') : plan.label}</span>
          </Button>
        </Tip>
        {items.length ? (
          <ActionsDropdown items={items} align="end">
            <Button size="large" variant={plan.icon === 'merge' ? 'merge' : 'primary'} className={s.more} disabled={busy} aria-label="Other steps for this branch" data-branch-more={wsId}>
              <Icon name="chevronDown" size={11} />
            </Button>
          </ActionsDropdown>
        ) : null}
      </span>
    );
  }

  return (
    <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
      <Tip label={mainWhy ?? `${held ? 'Press and hold · ' : ''}${hidePill ? `${branch.detail} · ` : ''}${fold === 'all' ? `${labelOf(main)}: ` : ''}${main.claude ? `Agent · ${main.hint}` : main.hint}`}>
        <Button ref={button} size="large" variant={variant} icon={iconOf(main)} aria-label={fold === 'all' ? labelOf(main) : undefined} className={cx(s.main, items.length > 0 && s.mainSplit, red && s.mainError, !red && branch.tone === 'merged' && s.mainMerged, held && s.hold, hold.holding && s.holding, hold.nudged && s.nudged)} disabled={busy || Boolean(mainWhy)} data-owner-why={mainWhy} data-branch-step={main.id} data-tool-ws={wsId} data-hold={held ? (hold.holding ? 'filling' : 'ready') : undefined} aria-description={held ? 'Press and hold' : undefined} {...(held ? hold.bind : {})} onClick={held ? undefined : () => run(main)}>
          <span className={s.swap}>{words}</span>
        </Button>
      </Tip>
      {items.length ? (
        <ActionsDropdown items={items} align="end">
          <Button size="large" variant={variant} className={cx(s.more, red && s.mainError, !red && branch.tone === 'merged' && s.mainMerged)} disabled={busy} aria-label="Other steps for this branch" data-branch-more={wsId}>
            <Icon name="chevronDown" size={11} />
          </Button>
        </ActionsDropdown>
      ) : null}
    </span>
  );
}
