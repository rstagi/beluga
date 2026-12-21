import { shortBranch } from '../shared/branch-label.js';
import type { DomainState } from './store.js';
import type { PrCheck, PullRequest } from './work-store.js';
import type { ForkOf } from '../workspaces/github.js';
import type { PlasticLine, ProjectSync, Workspace } from '../workspaces/types.js';
import { COMPUTER_WORD, THIS_COMPUTER } from '../shared/assistant.js';

/**
 * Where a worktree's branch stands, in one word you can see at the top (Merged, Ready to merge,
 * Conflicts…), and its next steps: the first is the one to take, the rest go in its menu. Steps
 * Claude does are marked `claude`; the others are one click (git or GitHub does them). The Mac's
 * toolbar and the phone both draw it, so the two never disagree. It reads what Beluga knows: the
 * pull request GitHub reports, a merge here that stopped on conflicts, and git's status (which
 * also notices work merged outside Beluga, see `Status.landed`).
 */
export type BranchKind =
  | 'merged'
  | 'merge_conflict'
  | 'not_pushed'
  | 'conflicts'
  | 'checks_failing'
  | 'draft'
  | 'behind'
  | 'changes_requested'
  | 'auto_merge'
  | 'checks_running'
  | 'review'
  | 'blocked'
  | 'checking'
  | 'ready'
  | 'closed'
  | 'uncommitted'
  | 'unshipped'
  | 'clean';

/** merged: purple, as GitHub draws it. */
export type BranchTone = 'merged' | 'ok' | 'error' | 'warn' | 'wait' | 'info' | 'muted';

export type BranchStepId =
  | 'merge_pr'
  | 'merge_auto'
  | 'merge_admin'
  | 'cancel_auto'
  | 'update_branch'
  | 'mark_ready'
  | 'open_pr'
  | 'push'
  | 'resolve_pr'
  | 'fix_checks'
  /** The Mac only: the deploy after a merge failed (core/ci/deploy.ts), never part of branchState's own steps. */
  | 'investigate_deploy'
  | 'rerun_checks'
  | 'merge_claude'
  | 'review_claude'
  | 'commit'
  | 'pr'
  | 'pr_claude'
  | 'pr_custom'
  | 'pr_draft'
  | 'pr_original'
  | 'pr_own'
  | 'merge'
  | 'merge_push'
  | 'land'
  | 'land_on'
  | 'land_off'
  | 'checkin_pending'
  | 'push_main'
  | 'plastic_review'
  | 'update_main'
  | 'continue_after_merge'
  | 'finish'
  | 'archive'
  | 'delete';

export interface BranchStep {
  readonly id: BranchStepId;
  readonly label: string;
  readonly hint: string;
  /** Claude does it, in the worktree's conversation (it asks first). */
  readonly claude?: true;
  readonly danger?: true;
}

export interface BranchState {
  readonly kind: BranchKind;
  /** The pill: "Merged", "Ready to merge", "Conflicts". */
  readonly label: string;
  readonly tone: BranchTone;
  /** One line on why: "PR #12 merged into main on GitHub". */
  readonly detail: string;
  readonly branch: string;
  /** What it merges into ("main"). */
  readonly into: string;
  readonly pr?: { readonly number: number; readonly state: 'OPEN' | 'CLOSED' | 'MERGED' };
  /** The first is the main one (your pin for this state, when it's here). Empty: nothing to do (or the plan does it). */
  readonly steps: readonly BranchStep[];
  /** The same steps in their usual order, whichever is pinned: the menu keeps its rows where they are. */
  readonly menu: readonly BranchStep[];
  /**
   * Its work is in `into` in the main folder only, and that remote branch ("origin/main") doesn't have it yet
   * (BLG-1390): Delete's confirm says so, as deleting is fine but the work isn't shipped.
   */
  readonly notOnRemote?: string;
}

export interface BranchOptions {
  /** Doing a plan's task: the plan merges it, so no merge or PR steps of its own. */
  readonly planned?: boolean;
  /** It does a task on the board (see `worktreeTasks`): "Move its tasks" can lead. */
  readonly task?: boolean;
  /** A Plastic task whose board says "Finished tasks: Request a Plastic review" (`plasticFinish`): the review leads, not Merge. */
  readonly review?: boolean;
  /** Your pins (BLG-1260): for a state, the step its main button does, when that step is there. */
  readonly pins?: BranchPins;
}

/** The branch-state options a worktree's board sets (both screens pass these). */
export const boardOptions = (board: { readonly projects: Readonly<Record<string, { readonly plasticFinish?: string }>> }, ws: Pick<Workspace, 'projectId'>): Pick<BranchOptions, 'review'> =>
  board.projects[ws.projectId]?.plasticFinish === 'review' ? { review: true } : {};

/** The board tasks a worktree does or carries that aren't finished yet (the "Move its tasks" step moves these). */
export const worktreeTasks = <T extends { readonly status: string; readonly worktrees: readonly string[]; readonly carriedBy?: string }>(issues: readonly T[], wsId: string): T[] =>
  issues.filter((i) => (i.worktrees.includes(wsId) || i.carriedBy === wsId) && i.status !== 'done' && i.status !== 'canceled');

/** Your pinned main button per state of the branch (a pin in the branch button's menu, or Settings). */
export type BranchPins = Readonly<Partial<Record<BranchKind, BranchStepId>>>;

/**
 * States that share one pin: work with no PR yet (changes or commits), and a finished worktree
 * (merged, or its PR closed). Pinning in one pins in the others of its family.
 */
const PIN_FAMILIES: ReadonlyArray<readonly BranchKind[]> = [
  ['unshipped', 'uncommitted'],
  ['merged', 'closed'],
];

/** The states a pin made in `kind` applies to. */
export const pinKinds = (kind: BranchKind): readonly BranchKind[] => PIN_FAMILIES.find((f) => f.includes(kind)) ?? [kind];

/** The Main button setting's choices (work with no PR yet). */
export type ShipButton = 'pr' | 'merge' | 'merge_push';

/** The button after merging setting's choices (a finished worktree). */
export type DoneButton = 'archive' | 'delete' | 'continue_after_merge';

/** The steps a finished worktree's pin can pick: they wait while work is still left (see branchState). */
const DONE_STEPS: ReadonlySet<BranchStepId> = new Set<DoneButton>(['archive', 'delete', 'continue_after_merge']);

/** `id` first, when it's there: the rest keep their order. */
const pinFirst = (steps: readonly BranchStep[], id: BranchStepId | undefined): readonly BranchStep[] => {
  const first = id ? steps.find((s) => s.id === id) : undefined;
  return first ? [first, ...steps.filter((s) => s !== first)] : steps;
};

/** "origin/main" → "main". */
const short = (ref: string): string => ref.replace(/^(refs\/heads\/|refs\/remotes\/)?origin\//, '');

/** The workflow name an Azure DevOps build policy's check carries (workspaces/azure.ts). */
export const AZURE_PIPELINES = 'Azure Pipelines';

/** Its pull requests go through the host's own API (cnb.cool, Azure DevOps), so gh isn't needed for them. */
export function prsWithoutGh(project: { readonly cnb?: boolean; readonly azure?: boolean } | undefined): boolean {
  return Boolean(project?.cnb || project?.azure);
}

/** Its project pushes to GitHub and the GitHub CLI isn't known to be missing: PRs are the way to merge. */
export function onGitHub(state: Pick<DomainState, 'projects' | 'gh'>, ws: Pick<Workspace, 'projectId'>): boolean {
  const project = state.projects.find((p) => p.id === ws.projectId);
  const sync = project?.sync;
  // A Plastic project with no git remote merges into main here, then checks in to Plastic.
  if (project && onPlastic(project)) return false;
  // On cnb.cool or Azure DevOps: its pull requests go through the host's API, so gh isn't needed.
  if (prsWithoutGh(project)) return !sync || Boolean(sync.upstream);
  // github false: origin is elsewhere (GitLab, Bitbucket…), where gh can't open one.
  return state.gh !== false && project?.github !== false && (!sync || Boolean(sync.upstream));
}

/** A long text cut to one hint's length (the phone shows hints too). */
const clipped = (text: string, max = 120): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Shared on Plastic, not on a git remote: its main folder is a Plastic workspace and git has no upstream. A project with both keeps git's flows. */
export const onPlastic = (p: { readonly plastic?: unknown; readonly sync?: Pick<ProjectSync, 'upstream'> }): boolean => Boolean(p.plastic) && !p.sync?.upstream;

/** The worktree's project is shared on Plastic only: no PR to ask for, it merges into main here. */
export const plasticOnly = (state: Pick<DomainState, 'projects'>, ws: Pick<Workspace, 'projectId'>): boolean => {
  const project = state.projects.find((p) => p.id === ws.projectId);
  return Boolean(project && onPlastic(project));
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How a finished check ends when it failed (GitHub's conclusions, lower case as parseChecks keeps them). */
const FAILED = new Set(['failure', 'error', 'cancelled', 'timed_out', 'action_required', 'startup_failure']);

/** A check that finished and failed. */
export const checkFailed = (c: PrCheck): boolean => c.state === 'completed' && FAILED.has(c.conclusion ?? '');

/**
 * The GitHub Actions runs behind a PR's failed checks, by the run id in each check's page
 * (…/actions/runs/<id>/job/<job>): what Re-run Failed Checks runs again. Checks from other
 * services (a commit status) aren't Actions runs, so they aren't here.
 */
export function failedRunIds(pr: Pick<PullRequest, 'checkRuns'>): number[] {
  return runIdsOf(pr, checkFailed);
}

/**
 * The GitHub Actions runs behind a PR's checks that haven't finished (queued or running): what
 * Merge Now, Skipping Checks cancels once the PR merged, since nothing waits on them anymore.
 */
export function runningRunIds(pr: Pick<PullRequest, 'checkRuns'>): number[] {
  return runIdsOf(pr, (c) => c.state !== 'completed');
}

/** The Actions run ids (each once) in the pages of the checks that `keep` picks. */
function runIdsOf(pr: Pick<PullRequest, 'checkRuns'>, keep: (c: PrCheck) => boolean): number[] {
  const ids = (pr.checkRuns ?? []).filter(keep).map((c) => Number(/\/actions\/runs\/(\d+)/.exec(c.url ?? '')?.[1]));
  return [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
}

/**
 * What an open PR needs before anything else, from what GitHub says and what's only here. `push`:
 * this worktree has commits on no remote (BLG-617's count), so GitHub's checks and conflicts are
 * for an older commit and pushing is what runs them again; `resolve_pr`: it conflicts with its
 * base; `checks_running`: its checks still run, even if one already failed; `fix_checks`: they
 * failed and nothing runs. Undefined: none of these (or no open PR). GitHub's UNKNOWN mergeability
 * (still working it out) is never a conflict: only CONFLICTING sets `conflicts` (pr.ts).
 */
export type PrBlocker = 'push' | 'resolve_pr' | 'checks_running' | 'fix_checks';

/**
 * Commits here that its open PR doesn't have (BLG-840): what Merge on GitHub would leave out. The
 * count is status.unpushed (on no remote and not in the base), so main merged in here doesn't add
 * to it. Undefined: no open PR, or nothing missing from it.
 */
export function notOnPr(pr: Pick<PullRequest, 'number' | 'state'> | undefined, ws: Pick<Workspace, 'status'>): { readonly count: number; readonly number: number } | undefined {
  const count = ws.status?.unpushed ?? 0;
  return pr?.state === 'OPEN' && count > 0 ? { count, number: pr.number } : undefined;
}

/** "3 commits not on PR #398": the chip on a worktree and its row, and the phone's. */
export const notOnPrLabel = (gap: { readonly count: number; readonly number: number }): string => `${plural(gap.count, 'commit')} not on PR #${gap.number}`;

export function prBlocker(pr: PullRequest | undefined, ws: Pick<Workspace, 'status'>): PrBlocker | undefined {
  if (pr?.state !== 'OPEN') return undefined;
  if (notOnPr(pr, ws)) return 'push';
  if (pr.conflicts) return 'resolve_pr';
  if (pr.checks !== 'failing') return undefined;
  return (pr.checkRuns ?? []).some((c) => c.state !== 'completed') ? 'checks_running' : 'fix_checks';
}

/** The fork's original, when `pr` was opened there (Create PR on the original) rather than on the fork. */
export function prOnOriginal(fork: ForkOf | undefined, pr: Pick<PullRequest, 'url'> | undefined): ForkOf | undefined {
  return fork && pr && pr.url.toLowerCase().startsWith(`${fork.url.toLowerCase()}/pull/`) ? fork : undefined;
}

/**
 * Push main (Straight to main's next step): the main folder's `into` has commits its remote doesn't.
 * Undefined: nothing to push, no remote, or `into` isn't the branch the project tracks.
 */
export function pushMainStep(sync: ProjectSync | undefined, into: string, plastic?: PlasticLine): { readonly step: BranchStep; readonly count: number; readonly upstream: string } | undefined {
  // A Plastic project: Push main checks main's commits in to Plastic.
  if (plastic && !sync?.upstream) {
    if (!sync || sync.branch !== into || plastic.toCheckIn <= 0) return undefined;
    const count = plastic.toCheckIn;
    const upstream = `Plastic ${plastic.branch ?? ''}`.trim();
    return { count, upstream, step: { id: 'push_main', label: `Check In ${into} to Plastic`, hint: `Checks in what the ${plural(count, 'commit')} on ${into} changed to ${upstream}` } };
  }
  if (!sync?.upstream || !sync.local || sync.branch !== into || sync.ahead <= 0) return undefined;
  const remote = sync.remote ?? 'origin';
  const count = sync.ahead;
  return { count, upstream: sync.upstream, step: { id: 'push_main', label: `Push ${into} to ${remote}`, hint: `Sends the ${plural(count, 'commit')} on ${into} that ${sync.upstream} doesn’t have yet, on top of anything new there (never forced)` } };
}

/**
 * Squash, Merge and Push: the local merge, then `into` goes to its remote in the same step. Only
 * when the main folder's `into` tracks a remote branch. Empty: no remote, or `into` isn't the tracked branch.
 */
export function mergePushStep(sync: ProjectSync | undefined, into: string): BranchStep[] {
  if (!sync?.upstream || !sync.local || sync.branch !== into) return [];
  return [{ id: 'merge_push', label: `Squash, Merge and Push to ${sync.upstream}…`, hint: `Merges into ${into} and pushes it to ${sync.upstream}` }];
}

/**
 * Update main here (after a merge on GitHub): the main folder's `into` is behind its remote, so the work
 * merged there isn't in it yet. Undefined: up to date, no remote, or `into` isn't the branch the project tracks.
 */
export function updateMainStep(sync: ProjectSync | undefined, into: string): BranchStep | undefined {
  if (!sync?.upstream || !sync.local || sync.branch !== into || sync.behind <= 0) return undefined;
  return { id: 'update_main', label: `Update ${into} on This ${COMPUTER_WORD}`, hint: `Brings the ${plural(sync.behind, 'new commit')} on ${sync.upstream} into ${into} in your main folder, so it has this work too` };
}

/** The step that puts a pending-changes task's work in the main folder. */
export const PUT_IN_MAIN = 'Put in the Main Folder';

/**
 * A Plastic task in pending changes mode (workspaces/plastic-pending.ts): it has no branch and checks
 * nothing in. Its work waits in its folder, then is pending in the main folder, until the owner
 * checks in (here or in the Plastic client): then it is done.
 */
function pendingModeState(ws: Workspace, conflicts: readonly string[] = []): BranchState {
  const into = ws.base ?? '';
  const st = ws.status;
  const changed = st?.changed ?? 0;
  const waiting = st?.pendingMode?.waiting ?? 0;
  const inMain = st?.pendingMode?.inMain ?? 0;
  const at = (kind: BranchKind, label: string, tone: BranchTone, detail: string, steps: ReadonlyArray<BranchStep | false>): BranchState => {
    // No pins here: the menu is the steps as they are.
    const shown = steps.filter((x): x is BranchStep => Boolean(x));
    return { kind, label, tone, detail, branch: into, into, steps: shown, menu: shown };
  };
  const archive: BranchStep = { id: 'archive', label: 'Archive Task', hint: 'Puts its folder away. What it put in the main folder stays there, and the conversation is kept' };
  const remove: BranchStep = { id: 'delete', label: 'Delete Task…', hint: waiting ? `Its folder and conversation go for good, with the ${plural(waiting, 'change')} that ${waiting === 1 ? 'isn’t' : 'aren’t'} in the main folder yet. What is in the main folder stays there` : 'Its folder and conversation go for good. What it put in the main folder stays there', danger: true };
  const checkIn: BranchStep | false = inMain > 0 && { id: 'checkin_pending', label: 'Check In…', hint: `Checks in the ${plural(inMain, 'file')} this task put in the main folder to ${into} on Plastic, with your comment. Your other pending changes stay pending` };
  // Its folder is behind the branch in a file that can't be merged (not text): the owner picks a side of each (B2-108).
  if (conflicts.length)
    return at('merge_conflict', 'Conflict', 'error', `${plural(conflicts.length, 'file')} changed here and on ${into} and can’t be merged: pick which one to keep`, [
      { id: 'merge_claude', label: 'Resolve Conflicts…', hint: `Shows both sides of ${conflicts.length === 1 ? 'the file' : 'each file'}. You pick one, then the work goes to the main folder as pending changes` },
      remove,
    ]);
  if (st?.landed) return at('merged', 'Checked in', 'merged', `Its work is checked in on ${into}, so this task is done: archive it, or carry on here`, [archive, remove]);
  if (!changed) return at('clean', 'No changes', 'muted', 'Nothing pending from this task', []);
  if (waiting)
    return at('uncommitted', plural(waiting, 'change'), 'info', `${plural(waiting, 'change')} not in the main folder yet: ${waiting === 1 ? 'it goes' : 'they go'} there as pending changes on ${into} when your agent finishes`, [
      { id: 'land', label: PUT_IN_MAIN, hint: `Copies ${waiting === 1 ? 'it' : 'them'} into the main folder as pending changes on ${into} now. Nothing is checked in` },
      remove,
    ]);
  return at('unshipped', 'Pending in main folder', 'ok', `${plural(changed, 'pending change')} in the main folder on ${into}, not checked in: check in here or in the Plastic client`, [checkIn, archive, remove]);
}

/** A worktree's branch, or undefined for what has none (chats, the main folder, archived ones, a detached HEAD). */
export function branchState(state: Pick<DomainState, 'projects' | 'gh' | 'prs' | 'conflicts'>, ws: Workspace, opts: BranchOptions = {}): BranchState | undefined {
  if (ws.kind === 'worktree' && !ws.archived && !ws.pending && ws.plasticTask?.pendingMode) return pendingModeState(ws, state.conflicts[ws.id]);
  // Straight to main with no branch of its own (B2-164): its work is on a detached HEAD and lands on its base.
  if (ws.kind !== 'worktree' || ws.archived || ws.pending || (!ws.branch && !ws.landOnBase)) return undefined;
  const project = state.projects.find((p) => p.id === ws.projectId);
  const into = short(ws.base ?? project?.base ?? 'main');
  // In a label: a Plastic branch by its own name ("/dev"); hints keep the full path (B2-110).
  const name = shortBranch(into);
  const pr = state.prs[ws.id];
  const st = ws.status;
  const changed = st?.changed ?? 0;
  const planned = Boolean(opts.planned);
  const github = onGitHub(state, ws);
  // Its PR is on the fork's original (BLG-727): that repository's maintainers merge it.
  const original = prOnOriginal(project?.fork, pr);
  const originalName = project?.fork ? `${project.fork.owner}/${project.fork.repo}` : '';
  const unpushed = st?.unpushed ?? 0;
  // Your pin for this state leads, when its step is here and safe; the menu keeps the usual order. A finished
  // worktree's pin (Archive, Delete, Continue) waits only while the worktree has new work: Continue
  // After Merge leads then, and Delete never leads while it would lose changes or commits pushed nowhere.
  const pinFor = (kind: BranchKind, menu: readonly BranchStep[]): BranchStepId | undefined => {
    const pin = opts.pins?.[kind];
    // A pinned Merge on GitHub would leave uncommitted changes out: Commit leads until they're in.
    if (pin === 'merge_pr' && changed > 0) return undefined;
    // Where its work goes is a setting, not a next step: it never becomes the main button.
    if (pin === 'land_on' || pin === 'land_off') return undefined;
    if (pin && !DONE_STEPS.has(pin)) return pin;
    // Main to push holds a finished pin back (BLG-1390): the work is only on this Mac, so a pinned
    // Delete or Archive leading would read as shipped. Push leads; both stay in the menu.
    if (menu.some((s) => s.id === 'push_main')) return undefined;
    // Main to update doesn't hold a finished pin back: that work is in main already, so archiving
    // or deleting loses nothing (without a pin, Update main still leads, as it's first in the menu).
    // New work since the merge (changes, or commits pushed nowhere): it isn't done, so carrying on
    // leads, never Archive or Delete.
    const fresh = changed > 0 || unpushed > 0;
    if (fresh && menu.some((s) => s.id === 'continue_after_merge')) return 'continue_after_merge';
    return pin === 'delete' && fresh ? undefined : pin;
  };
  const ordered = (kind: BranchKind, menu: readonly BranchStep[]) => ({ steps: pinFirst(menu, pinFor(kind, menu)), menu });
  const at = (kind: BranchKind, label: string, tone: BranchTone, detail: string, steps: ReadonlyArray<BranchStep | false | undefined>, notOnRemote?: string): BranchState => ({
    kind,
    label,
    tone,
    detail,
    branch: ws.branch ?? into,
    into,
    ...(pr ? { pr: { number: pr.number, state: pr.state } } : {}),
    ...ordered(kind, steps.filter((x): x is BranchStep => Boolean(x))),
    ...(notOnRemote ? { notOnRemote } : {}),
  });

  const commit: BranchStep | false = changed > 0 && { id: 'commit', label: 'Commit…', hint: `Your agent commits the ${plural(changed, 'uncommitted change')} with a message`, claude: true };
  // Merged is done: putting it away leads; carrying on here (a new PR next) is the other way.
  const archive: BranchStep = { id: 'archive', label: 'Archive Worktree', hint: 'Puts it away. Its branch and chat are kept' };
  // Commits pushed nowhere go with the branch (BLG-617): its hint says so, and the phone's confirm leads with Archive.
  const remove: BranchStep = {
    id: 'delete',
    label: 'Delete Worktree…',
    // A Plastic task's branch keeps what is checked in (B2-85); the phone offers Delete only once it is merged.
    hint: ws.plasticTask
      ? 'Remove the folder and the conversation for good (what is checked in stays on Plastic)'
      : unpushed
        ? `${plural(unpushed, 'commit')} on ${ws.branch} ${unpushed === 1 ? 'was' : 'were'} never pushed or merged into ${into}: deleting loses ${unpushed === 1 ? 'it' : 'them'} and the conversation. Archive keeps both.` : 'Remove the folder and its branch for good',
    danger: true,
  };
  // Only in main here (BLG-1390): Delete is still yours, and its hint says the remote doesn't have the work yet.
  const removeUnpushed = (upstream: string, checkIn = false): BranchStep => ({ ...remove, hint: `Its work stays in ${into} on ${THIS_COMPUTER}, but ${upstream} doesn’t have it yet: ${checkIn ? 'check it in' : 'push'} first to put it there` });
  const carryOn: BranchStep = { id: 'continue_after_merge', label: 'Continue After Merge…', hint: `Starts again from the latest ${into}, with the same chat` };
  // A Plastic task carries on after a merge with a new task (it has no git to start its branch again).
  const finish: BranchStep[] = ws.plasticTask ? [archive, remove] : [archive, carryOn, remove];
  const auto: BranchStep = { id: 'merge_auto', label: 'Merge When Ready', hint: `Beluga merges PR #${pr?.number} once its checks pass, and tells you if they fail` };
  const admin: BranchStep = { id: 'merge_admin', label: 'Merge Now, Skipping Checks', hint: 'Past its checks and reviews, and stops the checks still running (needs admin rights on the repository)', danger: true };
  const openPr: BranchStep | false = Boolean(pr) && { id: 'open_pr', label: `Open PR #${pr?.number}`, hint: 'Its checks, review and every way to merge' };

  const conflicts = state.conflicts[ws.id] ?? [];
  if (conflicts.length) {
    return at('merge_conflict', 'Merge conflict', 'error', `Merging into ${into} stopped: ${plural(conflicts.length, 'file')} conflict${conflicts.length === 1 ? 's' : ''}`, [
      { id: 'merge_claude', label: 'Resolve Conflicts…', hint: 'Your agent finishes the merge: it resolves each conflict and commits', claude: true },
    ]);
  }

  if (pr?.state === 'MERGED') {
    if (original) return at('merged', 'Merged', 'merged', `PR #${pr.number} merged into ${originalName} on GitHub: Sync Fork on the project’s home brings it into your fork’s ${into}`, planned ? [] : finish);
    const update = planned ? undefined : updateMainStep(project?.sync, into);
    if (update) return at('merged', 'Merged on GitHub', 'merged', `PR #${pr.number} merged into ${into} on GitHub, and ${into} on ${THIS_COMPUTER} doesn’t have it yet: update it, or archive this worktree as it is`, [update, ...finish]);
    return at('merged', 'Merged', 'merged', `PR #${pr.number} merged into ${into} on GitHub, so this worktree is done: archive it, or continue here with a new PR${changed ? ` (${plural(changed, 'change')} since)` : ''}`, planned ? [] : finish);
  }
  // Continued after its PR merged: the commits already in the base are that PR's, so nothing new is here yet (not Merged again).
  if (ws.prDone !== undefined && st?.landed && !pr && !changed) {
    return at('clean', 'No changes', 'muted', `PR #${ws.prDone} went into ${into}: nothing new on ${ws.branch} yet, and the next change gets a new PR`, []);
  }
  // Straight to main (no open PR): its work lands in the main folder as its agent finishes (core/land-on-base.ts).
  // With no branch of its own, landing is the only way its work goes anywhere: a plan's task too.
  if (ws.landOnBase && ((pr?.state !== 'OPEN' && !planned) || !ws.branch)) {
    // Landed: a Plastic task still counts every changeset on its branch as ahead, though none is left to merge (B2-79).
    const ahead = st?.landed ? 0 : (st?.ahead ?? 0);
    // A Plastic task with no branch (B2-171) works on its base itself: it can't take a branch of its own.
    const off: BranchStep | false = ws.branch
      ? { id: 'land_off', label: 'Stay on Its Branch', hint: `From now on its work stays on ${ws.branch} until you open a PR or merge it. What’s on ${into} already stays` }
      : !ws.plasticTask && { id: 'land_off', label: 'Work on a Branch', hint: `Its work gets a branch of its own and stays there until you open a PR or merge it. What’s on ${into} already stays` };
    const push = pushMainStep(project?.sync, into, project?.plastic);
    // All of it is on main already: Delete loses nothing, so it sits beside Archive, as it does once merged.
    // While main here is ahead of its remote, Delete's hint and confirm say the work isn't there yet (BLG-1390).
    if (!changed && !ahead) {
      const checkIn = Boolean(project && onPlastic(project));
      if (push) return at('not_pushed', `${plural(push.count, 'commit')} not ${checkIn ? 'checked in' : 'pushed'}`, 'info', `Everything here is on ${into} in the main folder, and ${plural(push.count, 'commit')} on ${into} ${push.count === 1 ? 'isn’t' : 'aren’t'} on ${push.upstream} yet`, [push.step, archive, off, removeUnpushed(push.upstream, checkIn)], push.upstream);
      return at('clean', `On ${name}`, 'ok', `Everything here is on ${into} in the main folder: what your agent does next lands there too`, [archive, off, remove]);
    }
    const what = [changed && plural(changed, 'change'), ahead && plural(ahead, 'commit')].filter(Boolean).join(' and ');
    return at('unshipped', `Lands on ${name}`, 'info', `${what} land${changed + ahead === 1 ? 's' : ''} on ${into} in the main folder when your agent finishes`, [
      { id: 'land', label: `Land on ${name} Now`, hint: `${changed ? 'Commits what’s left and puts' : 'Puts'} it on ${into} in the main folder (no PR, not pushed yet)` },
      push && push.step,
      off,
    ]);
  }
  // Merged outside Beluga (on GitHub with no PR it knows of, squashed, or by hand), or by Merge into main
  // with no PR: all of it in main now (nothing ahead), and Beluga remembers merging it (BLG-1201).
  const mergedNoPr = Boolean(ws.mergedHead) && ws.prDone === undefined && (st?.ahead ?? 0) === 0;
  if ((st?.landed || mergedNoPr) && pr?.state !== 'OPEN' && !changed) {
    if (ws.plasticTask) return at('merged', 'Merged', 'merged', `Its changesets are in ${into} on Plastic, so this task is done: archive it`, planned ? [] : finish);
    // Merged into the main folder and not pushed yet (BLG-1390; on a Plastic project: not checked in): it isn't shipped, so it doesn't look done.
    // Blue, not merged purple; Push leads even over a pinned Delete; Delete's hint and confirm say the remote lacks it.
    const checkIn = Boolean(project && onPlastic(project));
    // Nothing ahead of a remote base ("origin/main"): its work is there already (merged and pushed, BLG-1428),
    // whatever else main here has to push. Not on Plastic: there the check-in is what ships it.
    const onRemoteBase = !checkIn && (st?.ahead ?? 0) === 0 && (ws.base ?? project?.base ?? 'origin/main').includes('/');
    const push = planned || onRemoteBase ? undefined : pushMainStep(project?.sync, into, project?.plastic);
    if (push) return at('merged', checkIn ? 'Merged, not checked in' : `Not on ${push.upstream} yet`, 'info', `Merged into ${into} on ${THIS_COMPUTER} only: ${plural(push.count, 'commit')} on ${into} ${push.count === 1 ? 'isn’t' : 'aren’t'} on ${push.upstream} yet. ${checkIn ? 'Check in' : 'Push'} to ship it`, [push.step, archive, carryOn, removeUnpushed(push.upstream, checkIn)], push.upstream);
    // Merged on GitHub (Merge into main, or a PR Beluga didn't see) and main here is behind: updating it leads.
    const update = planned ? undefined : updateMainStep(project?.sync, into);
    if (update) return at('merged', 'Merged on GitHub', 'merged', `Its commits are in ${project?.sync?.upstream ?? into}, and ${into} on ${THIS_COMPUTER} doesn’t have them yet: update it, or archive this worktree as it is`, [update, ...finish]);
    return at('merged', 'Merged', 'merged', `Its commits are already in ${into}, so this worktree is done: archive it, or continue here`, planned ? [] : finish);
  }

  if (pr?.state === 'OPEN') {
    const n = `PR #${pr.number}`;
    const blocker = prBlocker(pr, ws);
    const fixChecks: BranchStep = { id: 'fix_checks', label: 'Fix Checks…', hint: 'Your agent reads the failing logs, fixes them and pushes', claude: true };
    // Work committed here and not pushed yet (BLG-840): merging on GitHub would leave it out, and what
    // GitHub says (failing, conflicts) is about an older commit. Pushing leads; merging waits for it.
    if (blocker === 'push') {
      const was = pr.conflicts ? `says it conflicts with ${into}` : pr.checks === 'failing' ? 'says its checks failed' : pr.checks === 'pending' ? 'is running checks' : 'shows';
      const them = unpushed === 1 ? 'it' : 'them';
      // Someone's fork's pull request (BLG-948): pushed to the fork when its author lets maintainers
      // edit it; otherwise a pull request of your own carries the fork's commits and these.
      const fork = pr.fork;
      if (fork && !fork.canPush) {
        return at('not_pushed', `${plural(unpushed, 'commit')} not on PR`, 'info', `${plural(unpushed, 'commit')} here ${unpushed === 1 ? 'isn’t' : 'aren’t'} on ${n}, and ${fork.owner}’s fork doesn’t let maintainers push to it`, [
          { id: 'pr_own', label: 'Open Your Own PR', hint: `A new pull request into ${into} with ${n}’s commits and your ${plural(unpushed, 'commit')}, on a branch of its own${changed ? ` (the ${plural(changed, 'uncommitted change')} get committed first)` : ''}` },
          commit,
          openPr,
        ]);
      }
      if (fork) {
        return at('not_pushed', `${plural(unpushed, 'commit')} not on PR`, 'info', `${plural(unpushed, 'commit')} here ${unpushed === 1 ? 'isn’t' : 'aren’t'} on ${n} yet: ${fork.owner}’s fork lets maintainers push to it`, [
          { id: 'push', label: `Push ${plural(unpushed, 'Commit')} to ${n}`, hint: `Pushes to ${fork.branch} on ${fork.owner}’s fork, which updates ${n}: GitHub runs its checks again` },
          { id: 'pr_own', label: 'Open Your Own PR', hint: `A new pull request into ${into} with ${n}’s commits and yours, instead` },
          commit,
          openPr,
        ]);
      }
      // The pill reads "3 commits not on PR #398" (its number is drawn beside it).
      return at('not_pushed', `${plural(unpushed, 'commit')} not on PR`, 'info', `${plural(unpushed, 'commit')} here ${unpushed === 1 ? 'isn’t' : 'aren’t'} on ${n} yet: merging it now would leave ${them} out, and what GitHub ${was} is for an older commit`, [
        { id: 'push', label: `Push ${plural(unpushed, 'Commit')} to ${n}`, hint: `Pushes ${ws.branch} to ${n}: GitHub runs its checks again and looks for conflicts with ${into}${changed ? ` (the ${plural(changed, 'uncommitted change')} stay here)` : ''}` },
        !original && !pr.draft && { id: 'merge_auto', label: 'Push and Merge When Ready', hint: `Pushes the ${plural(unpushed, 'commit')} to ${n}, then Beluga merges it once their checks pass` },
        commit,
        openPr,
      ]);
    }
    if (blocker === 'resolve_pr') {
      return at('conflicts', `Conflicts with ${name}`, 'error', `${n} conflicts with ${into}, which moved on since: GitHub can’t merge it until they’re resolved`, [
        { id: 'resolve_pr', label: 'Resolve Conflicts…', hint: `Your agent merges the latest ${into} in here, resolves the conflicts and pushes`, claude: true },
        openPr,
      ]);
    }
    const runs = pr.checkRuns ?? [];
    // One already failed while others still run: calm until they're done (a red Fix now would be early).
    if (blocker === 'checks_running') {
      const failed = runs.filter(checkFailed).length;
      const running = runs.filter((c) => c.state !== 'completed').length;
      return at('checks_running', 'Checks running', 'wait', `${n}’s checks are running: ${plural(running, 'check')} still going, ${failed} failed so far`, [openPr, fixChecks, admin, commit]);
    }
    if (blocker === 'fix_checks') {
      // Nothing changed here since they ran: a flaky test may just need another go.
      // An Azure DevOps build policy that failed is queued again the same way (Azure Pipelines, not Actions).
      const azureBuild = runs.some((c) => checkFailed(c) && c.workflow === AZURE_PIPELINES);
      const rerun: BranchStep | false = (failedRunIds(pr).length > 0 || azureBuild) && { id: 'rerun_checks', label: 'Re-run Failed Checks', hint: `${azureBuild ? 'Azure Pipelines' : 'GitHub'} runs ${n}’s failed ${azureBuild ? 'builds' : 'jobs'} again on the same commit: for a flaky test, nothing to fix` };
      const failed = runs.filter(checkFailed).map((c) => c.name);
      return at('checks_failing', 'Checks failed', 'error', `${n}’s checks failed on its latest commit${failed.length ? ` (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''})` : ''}`, [fixChecks, rerun, openPr, admin]);
    }
    if (pr.draft) {
      return at('draft', 'Draft', 'muted', `${n} is a draft: mark it ready for review to merge it`, [{ id: 'mark_ready', label: 'Mark Ready for Review', hint: `${n} leaves draft on GitHub` }, openPr, commit]);
    }
    // Merge When Ready: Beluga (or GitHub's auto-merge) merges it once its checks pass; it can be called off.
    if (ws.mergeWhenReady?.number === pr.number || pr.autoMerge) {
      const waitingFor = pr.checks === 'pending' || pr.checks === 'none' ? 'its checks pass' : pr.review === 'REVIEW_REQUIRED' ? 'it’s approved' : pr.mergeState === 'behind' ? `it has the latest ${into}` : `${into}’s rules let it`;
      return at('auto_merge', 'Merging when ready', 'wait', `${n} merges as soon as ${waitingFor}`, [
        { id: 'cancel_auto', label: 'Cancel Auto-Merge', hint: `${n} stays open: nothing merges by itself` },
        pr.mergeState === 'behind' && { id: 'update_branch', label: 'Update Branch', hint: `GitHub merges the latest ${into} into ${ws.branch}` },
        openPr,
        commit,
      ]);
    }
    if (pr.mergeState === 'behind') {
      return at('behind', `Behind ${name}`, 'warn', `${n} needs the latest ${into} before it can merge`, [
        { id: 'update_branch', label: 'Update Branch', hint: `GitHub merges the latest ${into} into ${ws.branch}` },
        { id: 'resolve_pr', label: 'Update with Your Agent…', hint: `Your agent merges ${into} in here, resolving anything in the way, and pushes`, claude: true },
        openPr,
      ]);
    }
    if (pr.review === 'CHANGES_REQUESTED') {
      return at('changes_requested', 'Changes requested', 'warn', `A reviewer asked for changes on ${n}`, [openPr, { id: 'review_claude', label: 'Ask Your Agent to Review…', hint: 'Your agent reviews the branch and suggests what to change', claude: true }, commit, admin]);
    }
    // On the original, its maintainers review and merge: open it there first; merging stays in the menu for those who can.
    if (original) {
      return at('review', `On ${originalName}`, 'wait', `${n} is on ${originalName}: its maintainers review and merge it${pr.checks === 'pending' ? ' (its checks are running)' : ''}`, [
        openPr,
        { id: 'merge_pr', label: 'Squash and Merge', hint: `On ${originalName}, if you can merge there` },
        commit,
      ]);
    }
    if (pr.checks === 'pending') return at('checks_running', 'Checks running', 'wait', `${n}’s checks are running`, [auto, admin, openPr, commit]);
    if (pr.review === 'REVIEW_REQUIRED') return at('review', 'Waiting for review', 'wait', `${n} needs an approving review`, [auto, admin, openPr, commit]);
    // Just opened or pushed: GitHub hasn't said yet whether it conflicts. A calm Checking, never a
    // green Squash and Merge that turns into Resolve Conflicts a moment later.
    if (pr.mergeState === 'checking') return at('checking', 'Checking', 'wait', `GitHub is checking whether ${n} merges cleanly into ${into}`, [auto, openPr, commit]);
    if (pr.mergeState === 'blocked') return at('blocked', 'Blocked', 'warn', `${into}’s rules don’t let ${n} merge yet`, [auto, admin, openPr, commit]);
    const mergePr: BranchStep = { id: 'merge_pr', label: 'Squash and Merge', hint: `One commit on ${into}, on GitHub` };
    // Uncommitted changes aren't in the PR: a green Merge would leave them out, so Commit leads.
    return at('ready', 'Ready to merge', 'ok', `${n} can merge into ${into}${changed ? ` · ${plural(changed, 'uncommitted change')} aren’t in it` : ''}`, [
      ...(commit ? [commit, mergePr] : [mergePr]),
      openPr,
      { id: 'review_claude', label: 'Ask Your Agent to Review…', hint: 'Your agent reviews the branch before you merge', claude: true },
    ]);
  }

  const ahead = st?.ahead ?? 0;
  const ship: BranchStep | false = !planned && (github
    ? { id: 'pr', label: 'Create PR', hint: `${changed ? 'Commits what’s left and opens' : 'Opens'} a pull request into ${into} on GitHub` }
    : { id: 'merge', label: `Merge into ${name}…`, hint: `Its commits become one commit on ${into} on ${THIS_COMPUTER}: shows what would merge and checks it first` });
  // The same merge, then main goes to its remote at once (never forced): the merge sheet asks first.
  const mergePush = planned ? [] : mergePushStep(project?.sync, into);
  // Create PR's other ways, under its chevron.
  const prWays: BranchStep[] =
    !planned && github
      ? [
          // One agent way: the Mac opens its sheet (instructions optional), the phone runs it at once.
          { id: 'pr_claude', label: 'Create PR with Your Agent…', hint: 'Your agent writes the PR for you', claude: true },
          { id: 'pr_draft', label: 'Create Draft PR', hint: 'A PR that can’t merge until you mark it ready' },
          ...(project?.fork ? [{ id: 'pr_original' as const, label: `Create PR on ${originalName}`, hint: `Opens a PR into ${originalName}’s ${project.fork.branch} for its maintainers` }] : []),
          // No pull request: one merge, checked in the main folder first; Push main leads after it (BLG-1201, BLG-1234).
          { id: 'merge', label: `Squash and Merge into ${name}…`, hint: `Merges into ${into} on ${THIS_COMPUTER}. You push it later` },
          ...mergePush,
        ]
      : [];
  // The project's "When a plan is ready" (beluga.json planDone) picks the lead button; the other ways stay in its menu.
  const done = project?.scripts?.planDone;
  // Only on a Plastic project: a git project's buttons stay as they were.
  const lead: BranchStep | false =
    !planned &&
    project !== undefined &&
    onPlastic(project) &&
    (done?.do === 'merge' && github
      ? { id: 'merge', label: `Merge into ${name} Here…`, hint: `No pull request: shows what would merge into ${into} on ${THIS_COMPUTER} and checks it first` }
      : done?.do === 'status' && opts.task
        ? { id: 'finish', label: `Move Task to ${done.status === 'done' ? 'Done' : 'In Review'}`, hint: `Its task goes to ${done.status === 'done' ? 'Done' : 'In Review'} on the board (a synced tracker such as Jira follows); nothing is merged` }
        : done?.do === 'agent'
          ? { id: 'finish', label: 'Ask Your Agent to Finish…', hint: `Your agent does this project’s steps: ${clipped(done.prompt)}`, claude: true }
          : false);
  // The small-change path (core/land-on-base.ts), last in the menu: on from now, and what's here lands at once.
  const landOn: BranchStep | false = !planned && { id: 'land_on', label: `Straight to ${name} on ${THIS_COMPUTER}`, hint: `From now on, each time your agent finishes, its work is committed to ${into} on ${THIS_COMPUTER}. No PR. You push later` };
  // A Plastic-mode task (no git): Merge runs on the Plastic server, or its own branch goes to a Plastic
  // code review when its board says so. Its agent checks in every turn, so its changesets are what's "ahead".
  if (ws.plasticTask && !planned) {
    const merge: BranchStep = { id: 'merge', label: `Merge into ${name}…`, hint: `Shows what would merge into ${into} on Plastic and checks it first` };
    const checkIn: BranchStep | false = changed > 0 && { id: 'commit', label: 'Check In…', hint: `Your agent checks in the ${plural(changed, 'pending change')} to ${ws.branch} with a comment`, claude: true };
    const land: BranchStep = { id: 'land_on', label: `Straight to ${name}`, hint: `Checks in its work and merges it into ${into} on Plastic now and each time your agent finishes` };
    const review = ws.plasticReview;
    if (!review) {
      const ask: BranchStep = { id: 'plastic_review', label: 'Request Plastic Review', hint: `Opens a Plastic code review on ${ws.branch}: every check-in there is in it, now and later` };
      const ways = opts.review ? [ask, merge] : [merge, ask];
      if (changed) return at('uncommitted', plural(changed, 'change'), 'muted', `${plural(changed, 'pending change')}${ahead ? ` and ${plural(ahead, 'changeset')}` : ''} not in ${into} yet`, [checkIn, lead, ...ways, land]);
      if (ahead) return at('unshipped', 'Ready to merge', 'ok', `${plural(ahead, 'changeset')} on ${ws.branch} not in ${into} yet`, [lead, ...ways, land]);
      return at('clean', 'No changes', 'muted', `Nothing on ${ws.branch} that isn’t in ${into}`, []);
    }
    const said = review.status ?? 'Under review';
    const why = `Plastic review #${review.id} on ${ws.branch}: ${said}${review.error ? ` (couldn’t check it just now: ${review.error})` : ''}`;
    // Rewound to its start (or nothing checked in since): the review stays on Plastic, and there is nothing to merge.
    if (!ahead && !changed) return at('clean', 'No changes', 'muted', `Nothing on ${ws.branch} that isn’t in ${into}. ${why}`, []);
    // What's pending is checked in before a merge is offered first, and a branch with no changeset has nothing to merge.
    const next = changed ? [checkIn, ahead > 0 && merge] : [merge];
    if (/rework/i.test(said)) return at('changes_requested', 'Rework required', 'warn', why, [checkIn, { id: 'review_claude', label: 'Ask Your Agent to Review…', hint: 'Your agent reviews the branch and suggests what to change', claude: true }, ahead > 0 && merge]);
    if (/^reviewed$/i.test(said.trim())) return at('ready', 'Reviewed', 'ok', `${why}: merge it into ${into} (here, or in Plastic)`, next);
    return at('review', 'In review', 'wait', why, next);
  }
  // A Plastic project: a Plastic code review on its own child branch is its pull request.
  if (project && onPlastic(project) && !planned && ahead > 0) {
    const review = ws.plasticReview;
    const reviewStep: BranchStep = review
      ? { id: 'plastic_review', label: 'Update Plastic Review', hint: `Checks in the commits here that review #${review.id} doesn’t have yet to ${review.branch}${changed ? ` (the ${plural(changed, 'uncommitted change')} stay here)` : ''}` }
      : { id: 'plastic_review', label: 'Request Plastic Review', hint: `Checks in what ${ws.branch}’s commits changed to a Plastic child branch of its own and opens a code review on it${changed ? ` (the ${plural(changed, 'uncommitted change')} stay here)` : ''}` };
    if (!review) {
      if (changed) return at('uncommitted', plural(changed, 'change'), 'muted', `${plural(changed, 'uncommitted change')} and ${plural(ahead, 'commit')} not in ${into} yet`, [commit, lead, ship, reviewStep, landOn]);
      return at('unshipped', 'Ready to merge', 'ok', `${plural(ahead, 'commit')} on ${ws.branch} not in ${into} yet`, [lead, ship, reviewStep, landOn]);
    }
    const n = `Plastic review #${review.id}`;
    if (unpushed > 0) return at('not_pushed', `${plural(unpushed, 'commit')} not in review`, 'info', `${plural(unpushed, 'commit')} here ${unpushed === 1 ? 'isn’t' : 'aren’t'} in ${n} on ${review.branch} yet`, [reviewStep, ship, commit]);
    const said = review.status ?? 'Under review';
    const why = `${n} on ${review.branch}: ${said}${review.error ? ` (couldn’t check it just now: ${review.error})` : ''}`;
    if (/rework/i.test(said)) return at('changes_requested', 'Rework required', 'warn', why, [commit, { id: 'review_claude', label: 'Ask Your Agent to Review…', hint: 'Your agent reviews the branch and suggests what to change', claude: true }, ship]);
    if (/^reviewed$/i.test(said.trim())) return at('ready', 'Reviewed', 'ok', `${why}: merge it into ${into}, then check ${into} in`, [ship, commit]);
    return at('review', 'In review', 'wait', why, [ship, commit]);
  }
  if (pr?.state === 'CLOSED' && !changed && !ahead) return at('closed', 'PR closed', 'muted', `PR #${pr.number} was closed without merging`, planned ? [] : [archive, remove]);
  // Uncommitted work: committing (or Create PR) leads; the project's own way comes right after.
  // Work in progress, not a problem: a quiet grey pill, never a warning (Kayra: a small thing stays small).
  if (changed) return at('uncommitted', plural(changed, 'change'), 'muted', `${plural(changed, 'uncommitted change')}${ahead ? ` and ${plural(ahead, 'commit')}` : ''} not in ${into} yet`, github ? [ship, lead, ...prWays, commit, landOn] : [commit, lead, ship, ...mergePush, landOn]);
  if (ahead) return at('unshipped', github ? `${plural(ahead, 'commit')} · no PR` : 'Ready to merge', github ? 'info' : 'ok', `${plural(ahead, 'commit')} on ${ws.branch} not in ${into} yet`, github ? [lead, ship, ...prWays, landOn] : [lead, ship, ...mergePush, landOn]);
  return at('clean', 'No changes', 'muted', `Nothing on ${ws.branch} that isn’t in ${into}`, []);
}
