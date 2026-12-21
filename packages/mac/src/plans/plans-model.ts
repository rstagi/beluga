import { planInto } from '../../../../src/shared/plan-done.js';
import type { BoardState } from '../../../../src/core/board/model.js';
import type { Actor } from '../../../../src/core/board/model.js';
import { AUTONOMY_INFO, type Autonomy, type Plan, type PlanBody, type PlanEvent, type PlanPr, type PlansState, allTasks, diffBodies, milestoneDeps, planPlaces, planProjects, planPrs, planTitle, reviewState, shownBody, startsByItself, stuckLine, tasksWithoutProject } from '../../../../src/core/plans/model.js';
import { type MilestoneState, type MilestoneView, type NextStep, type PlanView, type TaskState, type TaskView, agentNowWords } from '../../../../src/core/plans/progress.js';
import { pulseWords } from '../../../../src/core/plans/watchdog.js';
import { taskTimes } from '../../../../src/core/plans/times.js';
import { type ShipAction, type ShipRepo, shipLead, shipRepos } from '../../../../src/core/plans/ship.js';
import type { PlanDone } from '../../../../src/shared/plan-done.js';
import { t as tr } from '../i18n/index.js';
import { ago } from '../tasks/tasks-model.js';

/**
 * The Plans screens' pure parts (no DOM): words and tones for states, what a plan waits for as a
 * button, the plans of a project in the order they're shown, and the plan graph's structure (what
 * the layout depends on, kept apart from the live state so a task moving on never re-lays it out).
 */

export type Tone = 'muted' | 'neutral' | 'claude' | 'info' | 'ok' | 'warn' | 'error' | 'accent';

export const TASK_STATE: Readonly<Record<TaskState, { readonly label: string; readonly tone: Tone }>> = {
  draft: { label: 'Draft', tone: 'muted' },
  later: { label: 'Later', tone: 'muted' },
  blocked: { label: 'Waiting', tone: 'muted' },
  ready: { label: 'Ready', tone: 'accent' },
  running: { label: 'Working', tone: 'claude' },
  asking: { label: 'Waiting for your answer', tone: 'warn' },
  idle: { label: 'Stopped without finishing', tone: 'warn' },
  stalled: { label: 'Needs you', tone: 'warn' },
  review: { label: 'In review', tone: 'info' },
  planned: { label: 'Merged into plan', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
  canceled: { label: 'Canceled', tone: 'muted' },
  missing: { label: 'Deleted', tone: 'muted' },
};

export const MILESTONE_STATE: Readonly<Record<MilestoneState, { readonly label: string; readonly tone: Tone }>> = {
  draft: { label: 'Draft', tone: 'muted' },
  later: { label: 'Up next', tone: 'muted' },
  running: { label: 'In progress', tone: 'claude' },
  checking: { label: 'Agent is checking', tone: 'claude' },
  gate: { label: 'Ready to pass', tone: 'accent' },
  failed: { label: 'Check failed', tone: 'error' },
  merging: { label: 'Merging into the plan', tone: 'claude' },
  passed: { label: 'Passed', tone: 'ok' },
};

/**
 * A milestone's status text in the plan's list: its state, plus when it runs. Open milestones say
 * they run side by side with the others open now; a waiting one says what it waits on.
 */
export function milestoneLabel(view: Pick<PlanView, 'milestones' | 'open'>, m: MilestoneView): string {
  const base = MILESTONE_STATE[m.state].label;
  const title = (id: string): string => `“${view.milestones.find((x) => x.milestone.id === id)?.milestone.title ?? id}”`;
  if (m.state === 'later') {
    const waits = m.dependsOn.filter((d) => view.milestones.find((x) => x.milestone.id === d)?.state !== 'passed');
    return waits.length ? `After ${waits.map(title).join(' and ')}` : base;
  }
  const beside = view.open.filter((x) => x.milestone.id !== m.milestone.id);
  if (!view.open.some((x) => x.milestone.id === m.milestone.id) || !beside.length) return base;
  return `${base} · alongside ${beside.length > 2 ? `${beside.length} others` : beside.map((x) => title(x.milestone.id)).join(' and ')}`;
}

/** How a plan is, in one word, for lists and the page's header. */
export function planStatus(view: Pick<PlanView, 'plan' | 'next'>): { readonly label: string; readonly tone: Tone } {
  const { plan, next } = view;
  if (plan.closedAt) return { label: 'Closed', tone: 'muted' };
  if (plan.archivedAt) return { label: 'Archived', tone: 'muted' };
  if (!plan.body) return { label: 'Draft', tone: 'muted' };
  if (plan.status === 'done' && !plan.draft) {
    if (next.kind !== 'ship') return { label: 'Done', tone: 'ok' };
    const prs = planPrs(plan);
    if (prs.some(({ pr }) => pr.state === 'CLOSED')) return { label: prs.length > 1 ? 'A PR was closed' : 'PR closed', tone: 'warn' };
    // An open PR waits on GitHub (checks, review), not on you here: no dot. Nothing opened yet: Ship is yours.
    if (prs.length) return { label: prs.length > 1 ? 'PRs open' : 'PR open', tone: 'info' };
    return { label: 'Ready to ship', tone: 'accent' };
  }
  // Paused (BLG-75): it never says it needs you, proposed changes included.
  if (plan.paused) return { label: plan.draft ? 'Paused · changes proposed' : 'Paused', tone: 'muted' };
  if (plan.draft) return { label: 'Changes proposed', tone: 'accent' };
  switch (next.kind) {
    case 'pass':
    case 'start':
    case 'answer':
    case 'stalled':
      return { label: 'Waiting for you', tone: 'accent' };
    case 'failed':
      return { label: 'Needs a fix', tone: 'error' };
    case 'checking':
      return { label: 'Checking', tone: 'claude' };
    case 'merging':
      return next.milestone.merging?.conflict?.stuck ? { label: 'Waiting for you', tone: 'accent' } : { label: 'Merging', tone: 'claude' };
    case 'working':
      return { label: 'Running', tone: 'claude' };
    default:
      return { label: 'Waiting', tone: 'muted' };
  }
}

/**
 * A task's state in words for its card: a started task says how it's doing right now (“Working”
 * with its step and how long, “Running a long command · 12m”, “Stopped without finishing”), never
 * “working” when no turn runs.
 */
export function taskWords(t: TaskView, now: number): { readonly label: string; readonly tone: Tone; readonly sub?: string } {
  const base = TASK_STATE[t.state];
  if (!t.pulse || t.combining) {
    const said = t.state === 'running' && t.step ? t.step : t.state === 'blocked' || t.state === 'later' ? t.why : undefined;
    // Every task on the board says when it last changed, not only the ones at work now.
    // `now` 0: the caller has no clock (a label only): no time rather than a wrong "just now".
    const at = t.issue && t.state !== 'later' && now > 0 ? taskTimes(t.issue) : undefined;
    const when = at ? `Updated ${ago(at.updated, now)}` : undefined;
    const sub = [said, when].filter(Boolean).join(' · ');
    return { ...base, ...(sub ? { sub } : {}) };
  }
  const w = pulseWords(t.pulse, now);
  // Woken: the card says so while it works again.
  const sub = t.watch && !t.watch.needsYou && t.pulse.kind !== 'stopped' && t.pulse.kind !== 'waiting' ? `${w.sub ?? ''}${w.sub ? ' · ' : ''}${t.watch.line}` : w.sub;
  return { label: w.label, tone: w.tone, ...(sub ? { sub } : {}) };
}

/** A milestone's Claude right now, for its header and details (see agentNowWords): nothing while it isn't at work. */
export function milestoneNowWords(m: Pick<MilestoneView, 'agentNow' | 'agent' | 'tasks'>, now: number): { readonly label: string; readonly tone: Tone; readonly sub?: string; readonly onCard: boolean } | undefined {
  const w = agentNowWords(m, now);
  return w ? { label: w.label, tone: w.asking ? 'warn' : 'claude', ...(w.sub ? { sub: w.sub } : {}), onCard: w.onCard } : undefined;
}

/** The milestones that wait for you (a question, a task of yours or with no project yet, a gate to pass), first to last: what the canvas opens on. */
export function waitingMilestones({ next, plan }: Pick<PlanView, 'next' | 'plan'>): string[] {
  switch (next.kind) {
    case 'approve':
    case 'review_changes':
      return (plan.draft?.milestones ?? []).filter((m) => m.tasks.some((t) => !t.project)).map((m) => m.id);
    case 'answer':
    case 'stalled':
    case 'start':
      return [...new Set(next.tasks.map((t) => t.milestoneId))];
    case 'pass':
    case 'failed':
      return [next.milestone.milestone.id];
    case 'merging':
      return next.milestone.merging?.conflict?.stuck ? [next.milestone.milestone.id] : [];
    default:
      return [];
  }
}

/** The one thing to do next, in words (the page's main button and its line). `plan`: the step to main names its pull requests. */
export function nextWords(next: NextStep, plan?: Pick<Plan, 'along'>): { readonly title: string; readonly detail?: string } {
  switch (next.kind) {
    case 'approve':
      return { title: 'Approve Plan', detail: 'Its tasks go on the board and the plan starts' };
    case 'review_changes':
      return { title: 'Apply Changes', detail: 'Your agent proposed changes to the plan' };
    case 'resume':
      return { title: 'Resume', detail: 'Paused: nothing starts until you resume it' };
    case 'start': {
      // Yours: no worktree, you answer it in the plan's conversation (see core/plans/decisions.ts).
      const yours = next.tasks.filter((t) => t.forYou);
      if (yours.length === next.tasks.length) return { title: yours.length === 1 ? `Answer “${yours[0]!.task.title}”` : `Answer ${yours.length} Decisions`, detail: 'Yours: answer in the plan’s conversation, and it carries on' };
      const claude = next.tasks.length - yours.length;
      return { title: claude === 1 ? `Start “${next.tasks.find((t) => !t.forYou)!.task.title}”` : `Start ${claude} Tasks`, detail: claude === 1 ? 'Ready to go' : 'Ready to go, side by side' };
    }
    case 'pass':
      return { title: `Pass “${next.milestone.milestone.title}”`, detail: next.milestone.run.check ? (next.milestone.run.check.verdict === 'pass' ? 'The agent checked it: every criterion holds' : 'The agent’s check found problems') : 'Every task is finished' };
    case 'checking':
      return { title: 'Agent is checking', detail: `The pass criteria of “${next.milestone.milestone.title}”` };
    case 'failed':
      return { title: 'Needs a fix', detail: `“${next.milestone.milestone.title}” didn’t pass the agent’s check` };
    case 'answer':
      return { title: 'Your agent asked something', detail: next.tasks.map((t) => t.issue?.key ?? t.task.title).join(', ') };
    case 'stalled': {
      // The title is the button, so it says what pressing it does (Resume). One task that said what
      // it waits on you for: that's the detail, instead of the bare stall.
      const one = next.tasks.length === 1 ? next.tasks[0]! : undefined;
      const name = one ? (one.issue?.key ?? `“${one.task.title}”`) : '';
      const title = one ? `Resume ${name}` : `Resume ${next.tasks.length} Tasks`;
      if (one?.watch?.said) return { title, detail: `It says: “${one.watch.said}”` };
      return { title, detail: next.tasks.map((t) => t.watch?.line ?? `${t.issue?.key ?? t.task.title} stopped again`).join(' · ') };
    }
    case 'working':
      return { title: next.tasks.length ? `${next.tasks.length} ${next.tasks.length === 1 ? 'task' : 'tasks'} in progress` : 'Starting…', ...(next.note ? { detail: next.note } : {}) };
    case 'waiting':
      return { title: 'Waiting', detail: next.why };
    case 'merging':
      return { title: next.text, detail: `“${next.milestone.milestone.title}” passes once its work is merged into the plan’s branch` };
    case 'ship': {
      const prs = plan ? planPrs(plan).map((x) => x.pr) : [];
      const closed = prs.find((pr) => pr.state === 'CLOSED');
      const open = prs.filter((pr) => pr.state === 'OPEN');
      if (closed) return { title: `Pull request #${closed.number} was closed`, detail: 'Closed without merging: the plan’s tasks stay merged into the plan' };
      if (open.length > 1) return { title: `${open.length} pull requests are open`, detail: `${next.branch} → main in each repo` };
      if (open[0]) return { title: `Pull request #${open[0].number} is open`, detail: `${next.branch} → main: ${prWords(open[0])}` };
      return { title: 'Ready for Main', detail: `Every milestone passed: ${next.branch} has all the plan’s work` };
    }
    case 'done':
      return { title: 'Done', detail: 'Every milestone passed' };
  }
}

/** The projects a plan's tasks run in, as shown (a draft's as proposed); none named yet: the one its chat is in. */
export function projectsOf(plan: Plan): readonly string[] {
  const named = [...new Set(allTasks(shownBody(plan)).flatMap(({ task }) => (task.project ? [task.project] : [])))];
  return named.length ? named : plan.defaultProject ? [plan.defaultProject] : [];
}

/** Whether each task says which project it runs in: the plan is in several, or a task has none yet. In one repo, nothing to say. */
export const tasksSayProject = (plan: Plan): boolean => projectsOf(plan).length > 1 || tasksWithoutProject(shownBody(plan)).length > 0;

/** The plans with work in a project (undefined: those with no project yet): running first, then drafts, then finished; newest first in each. */
export function plansOf(state: PlansState, projectId: string | undefined): Plan[] {
  const rank = (p: Plan): number => (p.archivedAt ? 3 : p.closedAt ? 2 : p.status === 'active' ? 0 : p.status === 'draft' ? 1 : 2);
  // One that moved to another computer runs there: its record here stays off the lists (its page still opens).
  return state.plans.filter((p) => (projectId ? planPlaces(p).includes(projectId) : !planPlaces(p).length) && !p.movedTo).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

export const titleOf = planTitle;

/** How far along each milestone is, for a plan's progress bar (finished share per milestone). */
export function bars(view: PlanView): ReadonlyArray<{ readonly id: string; readonly title: string; readonly state: MilestoneState; readonly share: number }> {
  return view.milestones.map((m) => ({ id: m.milestone.id, title: m.milestone.title, state: m.state, share: m.state === 'passed' ? 1 : m.total ? m.finished / m.total : 0 }));
}

/**
 * Milestones in rows by what they wait on: the first row waits on nothing, each next row on the
 * rows before it. Milestones in one row run side by side (ids, in the plan's order).
 */
export function milestoneRows(body: PlanBody | undefined): ReadonlyArray<readonly string[]> {
  const ms = body?.milestones ?? [];
  const depth = new Map<string, number>();
  const of = (id: string, seen: ReadonlySet<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const m = ms.find((x) => x.id === id);
    if (!m || seen.has(id)) return 0;
    const d = Math.max(-1, ...milestoneDeps(body, m).map((x) => of(x, new Set([...seen, id])))) + 1;
    depth.set(id, d);
    return d;
  };
  const rows: string[][] = [];
  for (const m of ms) (rows[of(m.id, new Set())] ??= []).push(m.id);
  return rows.filter(Boolean);
}

/** The plan's progress bar: one column per row of milestones, the milestones of a row stacked in it (side by side in time). */
export function barColumns(view: PlanView): ReadonlyArray<ReturnType<typeof bars>> {
  const all = new Map(bars(view).map((b) => [b.id, b]));
  return milestoneRows(view.body ?? shownBody(view.plan)).map((row) => row.flatMap((id) => all.get(id) ?? []));
}

// ---- the plan's one sentence

/** Who a sentence is about: you (something waits for you), Claude (it's at work), Beluga (the plan itself). */
export type Who = 'you' | 'claude' | 'beluga';

export interface Headline {
  readonly who: Who;
  readonly text: string;
}

/** The plan's branch bits, when the plan carries them (plan-branch-flow): read loosely. */
interface BranchBits {
  readonly branch?: string;
  readonly merging?: Readonly<Record<string, { readonly catchUp?: boolean; readonly conflict?: { readonly key?: string; readonly merging?: string; readonly files?: readonly string[]; readonly stuck?: boolean } }>>;
}
const branchBits = (plan: Plan): BranchBits => plan as Plan & BranchBits;

const quoted = (m: MilestoneView): string => `“${m.milestone.title}”`;
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What's merging into the plan's branch now, when the plan carries that (a conflict first). */
function mergingLine(view: PlanView): Headline | undefined {
  const merging = branchBits(view.plan).merging ?? {};
  const entries = Object.entries(merging).filter(([, m]) => !m.catchUp);
  const conflict = entries.find(([, m]) => m.conflict);
  if (conflict) {
    const c = conflict[1].conflict!;
    const what = c.key ?? c.merging ?? 'the plan’s branch';
    return c.stuck ? { who: 'you', text: `Fix the merge conflict in ${what}${c.files?.length ? ` (${c.files.slice(0, 2).join(', ')})` : ''}` } : { who: 'claude', text: `Fixing a merge conflict in ${what}` };
  }
  const first = entries[0];
  if (!first) return undefined;
  const m = view.milestones.find((x) => x.milestone.id === first[0]);
  return { who: 'beluga', text: `Merging ${m ? quoted(m) : 'a milestone'} into ${branchBits(view.plan).branch ?? 'the plan’s branch'}` };
}

/**
 * The plan in one sentence, with who it's about: what waits for you (“You: pass “API” — Claude
 * checked all 4 criteria”), else what Claude or Beluga is doing (“Claude is checking “API””, “3
 * tasks running in 2 milestones”). `doneIn`: what each repo's plans do at the end (see usePlanDone).
 */
export function headline(view: PlanView, doneIn?: (project: string) => PlanDone, projectName: ProjectName = () => undefined): Headline {
  const { plan, next } = view;
  const running = view.active.filter((t) => t.state === 'running' || t.state === 'idle');
  const inMilestones = new Set(running.map((t) => t.milestoneId)).size;
  const alsoRunning = running.length ? ` · ${count(running.length, 'task')} running` : '';
  // Closed in its chat: a record (a merge that was under way still finishes).
  if (plan.closedAt) return mergingLine(view) ?? { who: 'beluga', text: 'Closed: you can read it, but it no longer runs or changes' };
  // Archived (BLG-75): off the lists and paused until you restore it.
  if (plan.archivedAt) return { who: 'beluga', text: 'Archived: off the sidebar and the Inbox. Restore it from ••• to bring it back' };
  if (!plan.body && view.milestones.length) {
    // The draft's review before approval (BLG-772).
    const review = reviewState(plan);
    if (review === 'reviewing') return { who: 'claude', text: plan.review?.thenApprove ? 'A fresh agent is verifying the plan; it’s approved once nothing needs fixing' : 'A fresh agent is verifying the plan' };
    if (review === 'findings' && !plan.review?.fixAsked) return { who: 'you', text: `Verifying found ${count(plan.review!.findings.length, 'thing')} to fix in the plan: Fix, or approve anyway` };
  }
  const unplaced = tasksWithoutProject(plan.draft);
  if (unplaced.length) return { who: 'you', text: `Pick a project for ${unplaced.length === 1 ? `“${unplaced[0]!.title}”` : count(unplaced.length, 'task')}, then approve the ${plan.body ? 'changes' : 'plan'}` };
  if (!plan.body) return view.milestones.length ? { who: 'you', text: `Approve the plan: ${count(view.milestones.length, 'milestone')} · ${count(view.total, 'task')} · a draft, not on the board yet` } : { who: 'claude', text: 'Your agent is writing the plan' };
  if (plan.draft) return { who: 'you', text: `Review your agent’s changes: ${changeWords(plan)}` };
  if (next.kind !== 'done' && next.kind !== 'answer' && next.kind !== 'failed') {
    const merging = mergingLine(view);
    if (merging) return merging;
  }
  // Beluga climbed its whole rescue ladder (BLG-1598): what it's stuck on, and what to click, never "checking" over nothing.
  const stuck = next.kind !== 'answer' && next.kind !== 'done' ? stuckLine(plan) : undefined;
  if (stuck) return { who: 'you', text: `${stuck.text}: ${stuck.todo}` };
  switch (next.kind) {
    case 'approve':
    case 'review_changes':
      return { who: 'you', text: `Review your agent’s changes: ${changeWords(plan)}` };
    case 'resume':
      return { who: 'you', text: 'Resume the plan: it’s paused, nothing starts' };
    case 'answer':
      return { who: 'you', text: `Answer your agent in ${next.tasks.map((t) => t.issue?.key ?? `“${t.task.title}”`).join(', ')}` };
    case 'failed':
      return { who: 'you', text: `${quoted(next.milestone)} didn’t pass the agent’s check: send it back or pass it anyway` };
    case 'pass': {
      const m = next.milestone;
      const failed = m.run.mergeFailed;
      if (failed) return { who: 'you', text: `${quoted(m)} couldn’t merge into ${plan.branch ?? 'the plan’s branch'}: ${failed.reason} — fix that, then pass it again` };
      const n = m.milestone.criteria.length;
      const why = m.run.check?.verdict === 'pass' ? `The agent checked ${n === 1 ? 'its criterion' : n === 2 ? 'both criteria' : `all ${n} criteria`}` : 'every task is finished';
      return { who: 'you', text: `Pass ${quoted(m)} — ${why}` };
    }
    case 'start':
      return { who: 'you', text: next.tasks.length === 1 ? `Start “${next.tasks[0]!.task.title}”` : `Start ${count(next.tasks.length, 'task')}` };
    case 'checking':
      return { who: 'claude', text: `The agent is checking ${quoted(next.milestone)}${alsoRunning}` };
    case 'working': {
      if (running.length) return { who: 'claude', text: `${count(running.length, 'task')} running${inMilestones > 1 ? ` in ${inMilestones} milestones` : ''}` };
      const starting = startingMilestones(view);
      return { who: 'beluga', text: starting.length ? settingUp(view, starting) : 'Starting the next tasks' };
    }
    case 'waiting':
      return { who: 'beluga', text: next.why };
    case 'merging':
      return { who: next.milestone.merging?.conflict?.stuck ? 'you' : 'beluga', text: next.text };
    case 'stalled': {
      // What it said last is usually what it waits on you for: the plan's sentence says it (the feed has it whole).
      const said = next.tasks.length === 1 ? next.tasks[0]!.watch?.said : undefined;
      const keys = next.tasks.map((t) => t.issue?.key ?? `“${t.task.title}”`).join(', ');
      return { who: 'you', text: said ? `Resume ${keys} once you’ve done what it asks: “${said}”` : `Resume ${keys}: its agent stopped again without finishing` };
    }
    case 'ship':
      return shipHeadline(plan, next.branch, doneIn, projectName);
    case 'done':
      return { who: 'beluga', text: 'Done: every milestone passed' };
  }
}

/** From a task's worktree: where it stands in its plan, in the same voice as the plan's sentence. */
export function taskHeadline(view: PlanView, taskId: string): Headline | undefined {
  const t = view.milestones.flatMap((m) => m.tasks).find((x) => x.task.id === taskId);
  const m = t && view.milestones.find((x) => x.milestone.id === t.milestoneId);
  if (!t || !m) return undefined;
  const into = 'Beluga merges this into the plan';
  const state = t.state as string;
  if (state === 'planned') return { who: 'beluga', text: 'Merged into the plan; done when the plan’s pull request merges' };
  switch (t.state) {
    case 'running':
      return { who: 'claude', text: t.step ? `The agent is working on this: ${t.step}` : 'The agent is working on this' };
    case 'asking':
      return { who: 'you', text: 'The agent asked you something here' };
    case 'idle':
      return { who: 'beluga', text: 'In progress; nobody is working on it right now' };
    case 'ready':
      if (t.forYou) return { who: 'you', text: 'Yours: answer it in the plan’s conversation (no worktree)' };
      if (t.queued) return { who: 'claude', text: 'Next for this milestone’s agent, in its worktree' };
      if (m.autonomy !== 'step' && view.plan.held) return { who: 'you', text: 'Ready: press Start, then the plan runs by itself' };
      return m.autonomy === 'step' ? { who: 'you', text: 'Ready: start it from the plan' } : { who: 'beluga', text: 'Ready: it starts by itself' };
    case 'blocked':
    case 'later':
      return { who: 'beluga', text: t.why ?? 'Waiting' };
    case 'done':
      return { who: 'beluga', text: m.state === 'passed' ? 'Done and in the plan' : `Done. Waiting for ${quoted(m)} to pass` };
    case 'canceled':
    case 'missing':
      return { who: 'beluga', text: 'Taken out of the plan' };
    case 'draft':
      return { who: 'you', text: 'A draft: approve the plan first' };
    case 'review':
      break;
  }
  // Done here: what's left is the milestone's.
  const others = m.tasks.filter((x) => x !== t && !['review', 'done', 'canceled', 'missing', 'planned'].includes(x.state)).length;
  if (m.state === 'running') return { who: 'beluga', text: `Done. Waiting for ${count(others, 'other task')} of ${quoted(m)}, then the milestone check; ${into}` };
  if (m.state === 'checking' || (m.state === 'gate' && m.milestone.criteria.length && !m.run.check)) return { who: 'claude', text: `Done. The agent is checking ${quoted(m)}; ${into}` };
  if (m.state === 'gate') return m.autonomy === 'autopilot' && !view.plan.held ? { who: 'beluga', text: `Done. ${quoted(m)} passes by itself; ${into}` } : { who: 'you', text: `Done. Pass ${quoted(m)} in the plan; ${into}` };
  if (m.state === 'failed') return { who: 'you', text: `Done, but ${quoted(m)} didn’t pass the agent’s check` };
  return { who: 'beluga', text: `Done. Waiting for the milestone check; ${into}` };
}

// ---- changing how a plan runs

/** What switching a plan to `to` changes from now on, in plain words (and what happens at once). */
export function modeChange(view: PlanView, to: Autonomy): { readonly title: string; readonly from: string; readonly now?: string } {
  const branch = branchBits(view.plan).branch;
  const label = AUTONOMY_INFO[to].label;
  const from = {
    step: 'From now on nothing starts by itself: you start each task. Tasks already running go on.',
    gated: 'From now on tasks start by themselves, and each milestone waits for you to pass it once the agent has checked it.',
    autopilot: `From now on the agent passes milestones itself${branch ? ` and merges them into ${branch}` : ''}. It stops only if a check fails.`,
  }[to];
  const open = view.open;
  const nowBits: string[] = [];
  // Leaving Step by Step only changes how it runs: nothing starts (or passes) until you press Start.
  const held = to !== 'step' && (view.plan.held || view.milestones.some((m) => m.autonomy === 'step'));
  if (to === 'autopilot' && !held) {
    const passing = open.filter((m) => m.state === 'gate' && (m.run.check?.verdict === 'pass' || !m.milestone.criteria.length));
    if (passing.length) nowBits.push(`${passing.map(quoted).join(' and ')} ${passing.length === 1 ? 'passes' : 'pass'} now`);
  }
  if (held) nowBits.push('nothing starts until you press Start');
  else if (to !== 'step') {
    const ready = view.ready.filter((t) => !t.forYou).length;
    const room = Math.max(0, view.plan.maxParallel - view.active.length);
    const starts = Math.min(ready, room);
    if (starts) nowBits.push(`${count(starts, 'ready task')} ${starts === 1 ? 'starts' : 'start'} now`);
  }
  if (view.plan.body?.milestones.some((m) => m.autonomy && m.autonomy !== to)) nowBits.push('milestones you set their own way follow this too');
  // Each part in the window's language on its own: the catalog reads a sentence, not several joined with "; ".
  const now = nowBits.length ? `${nowBits.map(tr).join('; ')}.` : undefined;
  return { title: `Switch to ${label}`, from, ...(now ? { now: now[0]!.toUpperCase() + now.slice(1) } : {}) };
}

// ---- what happened

export type FeedKind = 'started' | 'finished' | 'checking' | 'checked' | 'failed' | 'merged' | 'passed' | 'mode' | 'approved' | 'changed' | 'paused' | 'resumed' | 'done' | 'problem' | 'branch' | 'pr';

export interface FeedItem {
  readonly id: string;
  readonly at: number;
  readonly by: Actor;
  readonly kind: FeedKind;
  /** What happened (the newest of a run of repeats), after the actor's name. */
  readonly text: string;
  /** Repeats folded into it (1: none). */
  readonly count: number;
  /** Every text folded in, newest first. */
  readonly texts: readonly string[];
}

function feedKind(e: PlanEvent): FeedKind | undefined {
  switch (e.kind) {
    case 'started':
    case 'finished':
    case 'checked':
    case 'failed':
    case 'merged':
    case 'approved':
    case 'changed':
    case 'paused':
    case 'resumed':
    case 'done':
    case 'problem':
      return e.kind;
    case 'ran':
      return 'done';
    case 'passed':
      return /^merged\b/.test(e.text) ? 'merged' : 'passed';
    case 'gate':
      return /^checked\b/.test(e.text) ? 'checked' : 'checking';
    case 'autonomy':
      return 'mode';
    // Where the work goes: the plan's branch made, its pull request opened (other notes stay out).
    case 'note':
      return /^(made the plan’s branch|collects the plan’s work on)\b/.test(e.text) ? 'branch' : /^opened pull request #\d+/.test(e.text) ? 'pr' : undefined;
    default:
      return undefined;
  }
}

/** Repeats this close together are one line. */
const FOLD_MS = 30 * 60 * 1000;

/**
 * What the plan did, newest first: started / finished / checked / merged / passed / the mode
 * changed (and the few other things worth seeing). A run of the same thing by the same one is one
 * line (“Beluga started 3 tasks”); the same line again and again says ×3.
 */
export function feedOf(activity: readonly PlanEvent[]): readonly FeedItem[] {
  const out: FeedItem[] = [];
  for (const e of [...activity].reverse()) {
    const kind = feedKind(e);
    if (!kind) continue;
    const last = out.at(-1);
    const fold = last && last.kind === kind && sameBy(last.by, e.by) && last.at - e.at < FOLD_MS && (last.texts[0] === e.text || kind === 'started' || kind === 'finished');
    if (!fold) {
      out.push({ id: e.id, at: e.at, by: e.by, kind, text: e.text, count: 1, texts: [e.text] });
      continue;
    }
    const texts = [...last.texts, e.text];
    const same = texts.every((x) => x === texts[0]);
    out[out.length - 1] = { ...last, count: texts.length, texts, text: same ? last.texts[0]! : `${kind} ${count(texts.length, 'task')}: ${texts.map((x) => /\b[A-Z][A-Z0-9]*-\d+\b/.exec(x)?.[0] ?? x.replace(/^\w+\s+/, '')).reverse().join(', ')}` };
  }
  return out;
}

const sameBy = (a: Actor, b: Actor): boolean => a.kind === b.kind && (a.kind === 'person' ? a.id === (b as typeof a).id : a.kind === 'claude' ? a.owner === (b as typeof a).owner : true);

/** What a draft changes in an approved plan, per task id (for marks on the graph and outline). */
export function changeMarks(plan: Plan): ReadonlyMap<string, 'added' | 'changed'> {
  if (!plan.body || !plan.draft) return new Map();
  const d = diffBodies(plan.body, plan.draft);
  return new Map([...d.added.map((id) => [id, 'added'] as const), ...d.changed.map((id) => [id, 'changed'] as const)]);
}

export function changeWords(plan: Plan): string {
  const d = diffBodies(plan.body, plan.draft);
  const parts = [d.added.length ? `${d.added.length} new` : '', d.changed.length ? `${d.changed.length} changed` : '', d.removed.length ? `${d.removed.length} taken out` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Milestones changed';
}

// ---- the graph's structure

export interface PlanGraphShape {
  /** Milestones as boxes (in order), each with its tasks and a gate at its end listing its criteria (they size it). */
  readonly milestones: ReadonlyArray<{ readonly id: string; readonly tasks: readonly string[]; readonly criteria: readonly string[] }>;
  /** Milestones by row: those in a row run side by side (milestoneRows). */
  readonly rows: ReadonlyArray<readonly string[]>;
  /** Lines: task → task (waits on), task → gate (finishes the milestone), gate → a milestone that waits on it. */
  readonly edges: ReadonlyArray<{ readonly id: string; readonly from: string; readonly to: string; readonly kind: 'blocks' | 'finish' | 'next' }>;
  /** Changes when (and only when) the layout must: its JSON. */
  readonly key: string;
}

export const gateId = (milestoneId: string): string => `gate:${milestoneId}`;
export const groupId = (milestoneId: string): string => `m:${milestoneId}`;
export const taskNodeId = (taskId: string): string => `t:${taskId}`;

/** The plan graph's structure from what's shown (the draft while there is one). */
export function graphShape(plan: Plan): PlanGraphShape {
  const body = shownBody(plan);
  const milestones = (body?.milestones ?? []).map((m) => ({ id: m.id, tasks: m.tasks.map((t) => t.id), criteria: m.criteria }));
  const edges: Array<PlanGraphShape['edges'][number]> = [];
  for (const m of body?.milestones ?? []) {
    const inside = new Set(m.tasks.map((t) => t.id));
    const needed = new Set(m.tasks.flatMap((t) => t.blockedBy.filter((b) => inside.has(b))));
    for (const t of m.tasks) {
      for (const b of t.blockedBy) edges.push({ id: `${b}->${t.id}`, from: taskNodeId(b), to: taskNodeId(t.id), kind: 'blocks' });
      // The last tasks of a milestone lead to its gate.
      if (!needed.has(t.id)) edges.push({ id: `${t.id}->gate`, from: taskNodeId(t.id), to: gateId(m.id), kind: 'finish' });
    }
  }
  // A milestone's gate opens the milestones that wait on it (only those: the others run alongside),
  // and only the nearest: one that waits on A and on B (which waits on A) gets its line from B alone.
  const deps = new Map((body?.milestones ?? []).map((m) => [m.id, milestoneDeps(body, m)] as const));
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    (deps.get(from) ?? []).some((d) => d === to || (!seen.has(d) && (seen.add(d), reaches(d, to, seen))));
  for (const m of body?.milestones ?? []) {
    const mine = deps.get(m.id) ?? [];
    for (const d of mine) if (!mine.some((o) => o !== d && reaches(o, d))) edges.push({ id: `ms:${d}->${m.id}`, from: gateId(d), to: groupId(m.id), kind: 'next' });
  }
  const rows = milestoneRows(body);
  return { milestones, rows, edges, key: JSON.stringify({ milestones, rows, edges: edges.map((e) => e.id) }) };
}

/** A board task's key, if the plan's task is on the board. */
export function keyOf(board: BoardState, issueId: string | undefined): string | undefined {
  return issueId ? board.issues.find((i) => i.id === issueId)?.key : undefined;
}

export type { MilestoneView };

// ---------------------------------------------------------------- between milestones

/** A milestone's line into one that waits on it, from how it stands: passed (merged in), merging, at its gate, or not yet. */
export interface MilestoneLink {
  readonly state: 'done' | 'ready' | 'waiting';
  /** What the line says just below the gate it leaves. */
  readonly label: string;
}

/**
 * How a milestone's line reads. Passing it merges its work into the plan's branch first (by
 * itself; a conflict goes to Claude), and what waits on it unlocks only once that's in: so the line
 * says Merging, Fixing a conflict or Conflict while that runs, never a silent "Passed".
 */
export function milestoneLink(m: MilestoneView | undefined): MilestoneLink {
  if (!m) return { state: 'waiting', label: 'Unlocks' };
  if (m.state === 'merging') {
    const c = m.merging?.conflict;
    return { state: 'ready', label: c ? (c.stuck ? 'Conflict: needs you' : 'Fixing a conflict') : 'Merging' };
  }
  if (m.state === 'passed' || m.run.passedAt) return { state: 'done', label: 'Unlocked' };
  return { state: m.state === 'gate' || m.state === 'checking' ? 'ready' : 'waiting', label: 'Unlocks' };
}

/**
 * Where the lines from several milestones meet before the one that waits on all of them: how many
 * are in, and what it says. One line in has no join (it simply leads there).
 */
export interface MilestoneJoin {
  readonly passed: number;
  readonly total: number;
  readonly state: MilestoneLink['state'];
  /** Its tooltip: which are in, which it still waits on, and the branch it starts from. */
  readonly tip: string;
}

export function milestoneJoin(parents: readonly (MilestoneView | undefined)[], branch: string | undefined): MilestoneJoin | undefined {
  if (parents.length < 2) return undefined;
  const links = parents.map(milestoneLink);
  const passed = links.filter((l) => l.state === 'done').length;
  const total = parents.length;
  const state: MilestoneLink['state'] = passed === total ? 'done' : links.some((l) => l.state === 'ready') ? 'ready' : 'waiting';
  const left = parents.filter((m, i) => m && links[i]!.state !== 'done').map((m) => `“${m!.milestone.title}”`);
  const into = branch ? ` and merged into ${branch}` : '';
  const tip = passed === total ? `All ${total} passed${into}: it starts from ${branch ?? 'their work'}` : `Unlocks when all ${total} have passed${into} · waiting on ${left.join(', ')}`;
  return { passed, total, state, tip };
}

/** What a gated milestone's lock says: what it waits on, or the branch it starts from once they're in. */
export function lockWords(waitsOn: readonly string[], dependsOn: number, branch: string | undefined): string {
  const names = waitsOn.map((t) => `“${t}”`).join(' and ');
  if (waitsOn.length) return `Unlocks when ${names} ${waitsOn.length === 1 ? 'passes' : 'pass'}${branch ? ` and ${waitsOn.length === 1 ? 'is' : 'are'} merged into ${branch}` : ''}`;
  if (!branch) return 'Unlocked';
  return `Unlocked: starts from ${branch}, with ${dependsOn === 1 ? 'the milestone before it' : `all ${dependsOn} before it`} merged in`;
}

// ---------------------------------------------------------------- setting up

/**
 * Open milestones whose Claude Beluga is starting right now: on their way (not Step by Step, where
 * you start each task), with a task of Claude's ready and nothing of theirs begun or handed to a
 * Claude yet. Between approving and the first step this is everything there is to see, so it's
 * said, never left looking frozen.
 */
export function startingMilestones(view: Pick<PlanView, 'plan' | 'open'>): readonly MilestoneView[] {
  if (view.plan.status !== 'active' || view.plan.paused) return [];
  return view.open.filter(
    (m) =>
      m.state === 'running' &&
      startsByItself(view.plan, m.autonomy) &&
      !m.run.agent &&
      m.tasks.some((t) => t.state === 'ready' && !t.forYou && !t.queued) &&
      !m.tasks.some((t) => t.worktree || t.state === 'running' || t.state === 'asking' || t.state === 'idle' || t.state === 'review'),
  );
}

/** “Setting up: making the plan's branch, then starting an agent for “API” and “UI”” */
export function settingUp(view: Pick<PlanView, 'plan'>, starting: readonly MilestoneView[]): string {
  const names = starting.map((m) => `“${m.milestone.title}”`);
  const list = names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ');
  return `Setting up: ${view.plan.branch ? '' : 'making the plan’s branch, then '}starting an agent for ${list}`;
}

// ---- the plan's branch and pull request

/** What stands in the way of the plan's pull request, in a few words (“checks pending · needs a review”). */
export function prWords(pr: PlanPr): string {
  if (pr.state === 'MERGED') return 'merged into main';
  if (pr.state === 'CLOSED') return 'closed without merging';
  const bits: string[] = [];
  if (pr.draft) bits.push('a draft');
  if (pr.conflicts) bits.push('conflicts with main');
  else if (pr.mergeState === 'behind') bits.push('behind main');
  else if (pr.mergeState === 'checking') bits.push('checking for conflicts');
  if (pr.checks === 'failing') bits.push('checks failing');
  else if (pr.checks === 'pending') bits.push('checks running');
  else if (pr.checks === 'passing') bits.push('checks pass');
  if (pr.review === 'CHANGES_REQUESTED') bits.push('changes requested');
  else if (pr.review === 'REVIEW_REQUIRED') bits.push('needs a review');
  else if (pr.review === 'APPROVED') bits.push('approved');
  if (pr.autoMerge) bits.push('merges when checks pass');
  return bits.length ? bits.join(' · ') : 'ready to merge';
}

const fileList = (files: readonly string[]): string => files.slice(0, 2).join(', ') + (files.length > 2 ? ` and ${files.length - 2} more` : '');

/** A project's name, for a plan's words (undefined: one that isn't here). */
type ProjectName = (id: string) => string | undefined;
const named = (projectName: ProjectName, id: string): string => projectName(id) ?? 'another project';
const listed = (names: readonly string[]): string => (names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and '));

/** The plan's way to main: the step for every repo that's at it. A plan in one repo never says which. */
function shipHeadline(plan: Plan, branch: string, doneIn: ((project: string) => PlanDone) | undefined, projectName: ProjectName): Headline {
  const lead = shipLead(shipRepos(plan, doneIn));
  if (!lead) return { who: 'beluga', text: 'Done: every milestone passed' };
  const a: ShipAction = lead.action;
  const pr = lead.at[0]!.pr;
  const several = planProjects(plan).length > 1;
  const at = (r: ShipRepo): string => (several ? ` in ${named(projectName, r.project)}` : '');
  const where = several ? ` in ${listed(lead.at.map((r) => named(projectName, r.project)))}` : '';
  const n = pr ? listed(lead.at.map((r) => `#${r.pr?.number}${at(r)}`)) : 'the pull request';
  const more = lead.at.length > 1;
  switch (a.kind) {
    case 'local':
      return { who: 'you', text: `Every milestone passed: merge ${branch} ${planInto(branch)}${where}` };
    case 'status':
      return { who: 'you', text: `Every milestone passed: move the plan’s tasks${where} to ${a.status === 'done' ? 'Done' : 'In Review'}` };
    case 'agent':
      return { who: 'you', text: several ? `Every milestone passed: ask your agent to do the next steps for ${branch}${where}` : `Every milestone passed: ask your agent to do this project’s next steps for ${branch}` };
    case 'ran': {
      const said = [...plan.activity].reverse().find((e) => e.kind === 'ran')?.text;
      return { who: 'beluga', text: said ? `T${said.slice(1)}` : 'The project’s last step ran' };
    }
    case 'open':
      if (a.again) return { who: 'you', text: `${n} was closed without merging: open it again, or merge locally` };
      return { who: 'you', text: more ? `Open the plan’s pull requests${where}: ${branch} → main` : `Open the plan’s pull request${where}: ${branch} → main` };
    case 'catching_up':
      return { who: 'beluga', text: `Merging ${a.main} into ${branch}${where}, so ${pr ? `#${pr.number}` : 'the pull request'} merges cleanly` };
    case 'fixing':
      return { who: 'claude', text: `Your agent is fixing the conflict with main in ${fileList(a.files)}${several ? ` (${named(projectName, lead.at[0]!.project)})` : ''}` };
    case 'stuck':
      return { who: 'you', text: `The conflict with main in ${fileList(a.files)}${several ? ` (${named(projectName, lead.at[0]!.project)})` : ''} is still there: ask your agent again, or fix it in its folder` };
    case 'resolve':
      return { who: 'you', text: `${n} ${more ? 'conflict' : 'conflicts'} with main: Resolve Conflicts brings main into ${branch}` };
    case 'draft':
      return { who: 'you', text: more ? `${n} are drafts: mark them ready and merge them here` : `${n} is a draft: mark it ready and merge it here` };
    case 'queued':
      return { who: 'beluga', text: more ? `${n} merge by themselves once their checks pass` : `${n} merges by itself once its checks pass` };
    case 'wait':
      return { who: 'you', text: more ? `${n} aren’t ready to merge yet — merge them once their checks pass` : `${n}: ${prWords(pr!)} — merge it once they pass` };
    case 'merge':
      return { who: 'you', text: more ? `Merge ${n} on GitHub: every milestone passed` : `Merge ${n} on GitHub: every milestone passed, ${prWords(pr!)}` };
    case 'merged':
      return { who: 'beluga', text: `${n} merged into main` };
  }
}

/** One step on the way from the plan's milestones to main, for the branch view. */
export interface FlowStep {
  readonly id: string;
  readonly kind: 'main' | 'pr' | 'branch' | 'milestone';
  readonly label: string;
  readonly detail: string;
  readonly state: 'done' | 'active' | 'waiting' | 'problem' | 'later';
}

/**
 * Where the plan's work goes, from main back: main, the pull request into it (one in each of its
 * repos), the plan's branch, and each milestone merged into that branch (or merging, stopped at a
 * conflict, couldn't, not yet).
 */
export function branchFlow(view: PlanView, projectName: ProjectName = () => undefined, doneIn: (project: string) => PlanDone = () => ({ do: 'pr' })): readonly FlowStep[] {
  const { plan } = view;
  const branch = plan.branch;
  const steps: FlowStep[] = [];
  const shipped = plan.shipped;
  steps.push({ id: 'main', kind: 'main', label: 'main', detail: shipped ? (shipped.how === 'pr' ? `the plan’s work is in, via #${shipped.number}` : 'the plan’s work is in, merged here') : 'the plan’s work goes here at the end', state: shipped ? 'done' : 'waiting' });
  if (branch) {
    const repos = planProjects(plan);
    const todo = new Map(shipRepos(plan, doneIn).map((r) => [r.project, r.action.kind]));
    for (const id of repos) {
      const there = plan.along?.[id];
      const pr = there?.pr;
      // Plans of this project don't open one (beluga.json "planDone"): no pull request step.
      if (doneIn(id).do !== 'pr' && !pr) continue;
      const step = todo.get(id);
      const conflict = there?.mainMerge?.conflict;
      const shippedHere = there?.shipped ?? (repos.length === 1 ? shipped : undefined);
      const state: FlowStep['state'] = shippedHere || pr?.state === 'MERGED' ? 'done' : step === 'stuck' || step === 'resolve' || pr?.state === 'CLOSED' || pr?.checks === 'failing' ? 'problem' : pr ? 'active' : 'waiting';
      const detail = conflict ? `conflicts with main in ${fileList(conflict.files)}${conflict.stuck ? ': needs you' : ': your agent is fixing it'}` : pr ? prWords(pr) : shippedHere?.how === 'local' ? 'merged here instead' : 'opened once every milestone passed';
      steps.push({ id: `pr:${id}`, kind: 'pr', label: `${pr ? `Pull request #${pr.number}` : 'Pull request'}${repos.length > 1 ? ` in ${named(projectName, id)}` : ''}`, detail: `${branch} → main · ${detail}`, state });
    }
    steps.push({ id: 'branch', kind: 'branch', label: branch, detail: 'made from main: every task starts from it, each milestone merges into it', state: shipped ? 'done' : 'active' });
  } else if (plan.body && plan.status !== 'done') {
    const failed = [...plan.activity].reverse().find((e) => e.kind === 'problem' && /^couldn’t make the plan’s branch/.test(e.text));
    steps.push({ id: 'branch', kind: 'branch', label: 'No plan branch', detail: failed ? `${failed.text.replace(/^couldn’t make the plan’s branch /, 'couldn’t make ')}` : 'not made yet: tasks start from main', state: failed ? 'problem' : 'waiting' });
  }
  for (const m of view.milestones) {
    const c = m.merging?.conflict;
    const failed = m.run.mergeFailed;
    const state: FlowStep['state'] = m.state === 'merging' ? (c?.stuck ? 'problem' : 'active') : failed ? 'problem' : m.state === 'passed' ? 'done' : m.state === 'later' || m.state === 'draft' ? 'later' : 'waiting';
    const detail =
      m.state === 'merging'
        ? c
          ? `merging into ${branch ?? 'the branch'}: ${c.key ?? c.merging} conflicts in ${fileList(c.files)}${c.stuck ? ' — needs you' : ' — your agent is fixing it'}`
          : `merging into ${branch ?? 'the branch'} now`
        : failed
          ? `couldn’t merge: ${failed.reason}`
          : m.state === 'passed'
            ? branch
              ? `merged into ${branch}`
              : 'passed'
            : `merges into ${branch ?? 'the plan’s branch'} when it passes · ${m.finished}/${m.total} tasks finished`;
    steps.push({ id: m.milestone.id, kind: 'milestone', label: m.milestone.title, detail, state });
  }
  return steps;
}
