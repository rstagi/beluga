import { planInto } from '../../shared/plan-done.js';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AgentRef } from '../../protocol.js';
import { agentName } from '../../shared/agent-label.js';
import type { AskedBy } from '../../shared/asked-by.js';
import { JsonFile, readJson, writeJson } from '../../net/mesh/files.js';
import { type Actor, renamedActors } from '../board/model.js';
import type { Store } from '../store.js';
import { type BodyInput, type PlanOp, PlanError, applyOps, builderOf, normalizeBody } from './edit.js';
import { fromLegacy, withLegacy } from './legacy.js';
import {
  AUTONOMIES,
  AUTONOMY_INFO,
  type Autonomy,
  type Combining,
  DEFAULT_AUTONOMY,
  type DraftReview,
  DEFAULT_PARALLEL,
  FULL_AUTOPILOT_INFO,
  type GateCheck,
  KEEP_PLAN_ACTIVITY,
  MAX_PARALLEL,
  type MilestoneAgent,
  type MilestoneRun,
  type PlanEpics,
  type PlanRescue,
  type Plan,
  type PlanBody,
  type PlanMilestone,
  type MilestoneAway,
  type PlanEvent,
  type PlanEventKind,
  type PlanMainMerge,
  type PlanMerge,
  type PlanMove,
  type PlanAlong,
  type PlanPr,
  type PlanShipped,
  type PlansState,
  type TaskWatch,
  TESTS_AT,
  type TestsAt,
  autonomyOf,
  diffBodies,
  NOTE_MAX,
  isEmptyDiff,
  planById,
} from './model.js';

/**
 * Plans, kept in ~/.beluga/plans.json (readable only by you) and mirrored into the shared state.
 * A draft stays here, with its conversation: nothing reaches the board until it's approved (see
 * apply.ts). Your planning style is ~/.beluga/planning.md. Without a folder (tests) it's memory only.
 */

export interface PlansDeps {
  readonly store: Store;
  readonly dir: string | null;
  readonly now?: () => number;
  readonly saveDelayMs?: number;
}

const MAX_STYLE = 8000;
/** A plan's name until it has one. */
export const UNTITLED = 'New plan';
/** A run of drafting by one author this close together is one line in the activity. */
const DRAFT_NOTE_MS = 3 * 60 * 1000;
/**
 * What still changes on a closed plan: its close, and the tend of what was under way (its branch,
 * merges, pull request in each project, stalls, notes). All else is its course, and a closed plan's course is kept.
 */
const CLOSED_KEEPS: ReadonlySet<string> = new Set(['closedAt', 'closedBy', 'merging', 'shipped', 'along', 'caughtUp', 'rescue', 'watch', 'combining', 'review', 'epics', 'branch', 'movedTo', 'archivedAt', 'archivedBy', 'archivePaused']);
/** A milestone's run on a closed plan: its agent and checker go, and a merge says how it went. Nothing passes or is checked. */
const CLOSED_RUN_KEEPS: ReadonlySet<string> = new Set(['agent', 'checker', 'mergeFailed', 'resumeFrom']);
export const CLOSED = 'This plan is closed: it can’t change. Open a new plan in its chat';
export const ARCHIVED = 'This plan is archived: restore it first';

const PlansFile = z.object({ version: z.literal(1), plans: z.array(z.unknown()).default([]) });

/** What a plan says, checked enough that screens can draw it (the rest kept as it was). */
const Body = z
  .object({
    title: z.string(),
    goal: z.string().default(''),
    milestones: z.array(
      z
        .object({
          id: z.string(),
          title: z.string(),
          criteria: z.array(z.string()).default([]),
          tasks: z.array(z.object({ id: z.string(), title: z.string(), acceptance: z.array(z.string()).default([]), blockedBy: z.array(z.string()).default([]) }).passthrough()),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/** A plan as saved, by this Beluga or an older one (legacy.ts): loosely checked (it's our own file), the rest filled in. */
const SavedPlan = z
  .object({
    id: z.string(),
    projectId: z.string().optional(),
    home: z.string(),
    status: z.enum(['draft', 'active', 'done']),
    draftRev: z.number().default(0),
    autonomy: z.enum(AUTONOMIES).default('gated'),
    maxParallel: z.number().int().min(1).max(MAX_PARALLEL).catch(DEFAULT_PARALLEL),
    testsAt: z.enum(TESTS_AT).catch('milestone'),
    // Who works it (BLG-497): one that doesn't read is let go (your default works it).
    agent: AgentRef.optional().catch(undefined),
    // Its planner and checker when not the builder (BLG-982), and Full Autopilot (BLG-981).
    planner: AgentRef.optional().catch(undefined),
    checker: AgentRef.optional().catch(undefined),
    fullAuto: z.boolean().optional().catch(undefined),
    held: z.boolean().optional().catch(undefined),
    body: Body.optional().catch(undefined),
    draft: Body.optional().catch(undefined),
    paused: z.boolean().default(false),
    runs: z.record(z.string(), z.unknown()).default({}),
    activity: z.array(z.unknown()).default([]),
    createdAt: z.number(),
    updatedAt: z.number(),
    closedAt: z.number().optional().catch(undefined),
    archivedAt: z.number().optional().catch(undefined),
  })
  .passthrough();

const short = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

export class Plans {
  private plans: Plan[] = [];
  private style = '';
  /** plans.json: large with many plans, so written in the background (BLG-942). */
  private readonly file: JsonFile | undefined;
  private readOnly = false;
  private readonly now: () => number;

  /** The folder plans.json is in (none: plans aren't saved). */
  get dir(): string | null {
    return this.deps.dir;
  }

  constructor(private readonly deps: PlansDeps) {
    this.now = deps.now ?? Date.now;
    this.file = deps.dir ? new JsonFile(path.join(deps.dir, 'plans.json'), () => ({ version: 1, plans: this.plans }), deps.saveDelayMs ?? 300) : undefined;
    this.load();
    deps.store.dispatch({ type: 'plans_init', state: this.state() });
  }

  state(): PlansState {
    return { enabled: true, plans: this.plans, style: this.style };
  }

  list = (): readonly Plan[] => this.plans;

  get = (id: string): Plan | undefined => planById(this.state(), id);

  need(id: string): Plan {
    const plan = this.get(id);
    if (!plan) throw new Error('That plan isn’t here any more');
    return plan;
  }

  /** A plan that can still change: here, and not closed (a closed plan is read-only). */
  open(id: string): Plan {
    const plan = this.need(id);
    if (plan.closedAt) throw new PlanError(CLOSED);
    return plan;
  }

  get planningStyle(): string {
    return this.style;
  }

  // ------------------------------------------------------------------ drafting

  /** `projectId`: the project its conversation is in (none: a chat in no project), only the default for its tasks. A new plan: an empty draft in its conversation (Claude writes it there). Your goal is never its title: a quick model names it (autoTitle), and Claude's plan_write after that. */
  create(input: { readonly projectId?: string; readonly home: string; readonly title?: string; readonly goal?: string; readonly autonomy?: Autonomy; readonly testsAt?: TestsAt; readonly maxParallel?: number; readonly agent?: AgentRef; readonly planner?: AgentRef; readonly checker?: AgentRef; readonly fullAuto?: boolean; readonly askedBy?: AskedBy }, by: Actor): Plan {
    const at = this.now();
    const title = (input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || UNTITLED;
    const plan = withLegacy({
      id: short('pl'),
      home: input.home,
      ...(input.projectId ? { defaultProject: input.projectId } : {}),
      ...(input.askedBy ? { askedBy: input.askedBy } : {}),
      perRepo: true,
      status: 'draft',
      draft: { title, goal: input.goal?.trim().slice(0, 4000) ?? '', milestones: [] },
      draftRev: 1,
      autonomy: input.autonomy ?? DEFAULT_AUTONOMY,
      maxParallel: input.maxParallel ? Math.max(1, Math.min(MAX_PARALLEL, Math.round(input.maxParallel))) : DEFAULT_PARALLEL,
      testsAt: input.testsAt ?? 'milestone',
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.planner ? { planner: input.planner } : {}),
      ...(input.checker ? { checker: input.checker } : {}),
      ...(input.fullAuto ? { fullAuto: true, autonomy: 'autopilot' as const } : {}),
      paused: false,
      runs: {},
      activity: [event(by, 'created', 'started this plan', at)],
      createdAt: at,
      updatedAt: at,
    });
    this.plans = [...this.plans, plan];
    this.publish(plan);
    return plan;
  }

  /** Claude's whole plan (the draft). Tasks it named before keep their board tasks. */
  writeDraft(id: string, input: BodyInput, by: Actor): Plan {
    const plan = this.open(id);
    const draft = normalizeBody(input, [plan.draft, plan.body], plan.defaultProject);
    return this.setDraft(plan, draft, by, plan.body ? 'proposed changes to the plan' : 'wrote the plan');
  }

  /** Changes to the draft (one is made from what was approved when there's none). */
  editDraft(id: string, ops: readonly PlanOp[], by: Actor, reason?: string): Plan {
    const plan = this.open(id);
    const base = plan.draft ?? plan.body;
    if (!base) throw new PlanError('This plan has nothing in it yet: write it whole first (plan_write)');
    const draft = applyOps(base, ops, plan.defaultProject);
    const why = reason?.replace(/\s+/g, ' ').trim().slice(0, 200);
    return this.setDraft(plan, draft, by, why ? `changed the plan — ${why}` : plan.body ? 'proposed changes to the plan' : 'changed the plan');
  }

  private setDraft(plan: Plan, draft: PlanBody, by: Actor, text: string): Plan {
    // Back to exactly what was approved: no changes are waiting.
    const same = plan.body && isEmptyDiff(diffBodies(plan.body, draft)) && plan.body.title === draft.title && plan.body.goal === draft.goal && JSON.stringify(plan.body.decisions ?? []) === JSON.stringify(draft.decisions ?? []);
    const last = plan.activity.at(-1);
    const quick = last && last.kind === 'drafted' && sameActor(last.by, by) && this.now() - last.at < DRAFT_NOTE_MS;
    const activity = same ? [] : [event(by, 'drafted', text, this.now())];
    return this.change(plan, same ? { draft: undefined, draftRev: plan.draftRev + 1 } : { draft, draftRev: plan.draftRev + 1 }, activity, Boolean(quick && !same));
  }

  /** The title (and goal) change at once, approved plan or not (nothing to approve in a name). */
  retitle(id: string, title: string, by: Actor): Plan {
    const plan = this.open(id);
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) throw new PlanError('A plan needs a title');
    return this.change(plan, { ...(plan.draft ? { draft: { ...plan.draft, title: clean } } : {}), ...(plan.body ? { body: { ...plan.body, title: clean } } : {}) }, [event(by, 'note', `renamed the plan to “${clean}”`, this.now())]);
  }

  /** The quick name for a new plan: only while it has none (Claude's plan_write, or you, named it first otherwise). */
  autoTitle(id: string, title: string): Plan | undefined {
    const plan = this.get(id);
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!plan || !clean || plan.body || plan.draft?.title !== UNTITLED) return undefined;
    return this.change(plan, { draft: { ...plan.draft, title: clean } }, []);
  }

  /** Throw the draft away (a plan never approved goes with it). */
  discard(id: string, by: Actor): Plan | undefined {
    const plan = this.open(id);
    if (!plan.body) {
      this.remove(id);
      return undefined;
    }
    return this.change(plan, { draft: undefined, draftRev: plan.draftRev + 1 }, [event(by, 'note', 'threw away the proposed changes', this.now())]);
  }

  /** Board tasks made for draft tasks by an approval that failed partway: kept, so trying again uses them. */
  linkDraft(id: string, linked: ReadonlyMap<string, string>): Plan {
    const plan = this.need(id);
    if (!plan.draft || !linked.size) return plan;
    const draft = { ...plan.draft, milestones: plan.draft.milestones.map((m) => ({ ...m, tasks: m.tasks.map((t) => (linked.has(t.id) ? { ...t, issueId: linked.get(t.id)! } : t)) })) };
    return this.change(plan, { draft }, []);
  }

  /** The draft is on the board now (`body`: it, with each task's board task; `board`: the one they're on). */
  approved(id: string, body: PlanBody, by: Actor, summary: string, board?: string): Plan {
    const plan = this.open(id);
    // Archived (BLG-75): hidden and quiet, so nothing of it goes on the board until it's restored.
    if (plan.archivedAt) throw new PlanError(ARCHIVED);
    const first = !plan.body;
    const at = this.now();
    const open = body.milestones.some((m) => !plan.runs[m.id]?.passedAt);
    return this.change(plan, { body, draft: undefined, ...(board ? { board } : {}), draftRev: plan.draftRev + 1, status: open ? 'active' : 'done', ...(first ? { approvedAt: at } : {}), ...(open ? { doneAt: undefined } : {}) }, [event(by, first ? 'approved' : 'changed', first ? `approved the plan: ${summary}` : `applied changes: ${summary}`, at)]);
  }

  // ------------------------------------------------------------------ running

  setAutonomy(id: string, autonomy: Autonomy, by: Actor, milestone?: string): Plan {
    const plan = this.need(id);
    if (milestone) {
      const patchBody = (b: PlanBody | undefined): PlanBody | undefined => (b ? { ...b, milestones: b.milestones.map((m) => (m.id === milestone ? { ...m, autonomy } : m)) } : b);
      const was = autonomyOf(plan, (plan.body ?? plan.draft)?.milestones.find((m) => m.id === milestone));
      const held = plan.held || (was === 'step' && autonomy !== 'step' && runsNow(plan)) || undefined;
      return this.change(plan, { held, body: patchBody(plan.body), draft: patchBody(plan.draft) }, [event(by, 'autonomy', `set ${milestoneName(plan, milestone)} to ${AUTONOMY_INFO[autonomy].label}${held && !plan.held ? HELD_WORDS : ''}`, this.now())]);
    }
    if (autonomy === plan.autonomy && !plan.fullAuto && !(plan.body ?? plan.draft)?.milestones.some((m) => m.autonomy)) return plan;
    // A plan-wide choice wins over every milestone's own, and ends Full Autopilot.
    const clear = (b: PlanBody | undefined): PlanBody | undefined => (b ? { ...b, milestones: b.milestones.map(({ autonomy: _a, ...m }) => m) } : b);
    const held = holdsAfter(plan, autonomy);
    return this.change(plan, { autonomy, fullAuto: undefined, held, body: clear(plan.body), draft: clear(plan.draft) }, [event(by, 'autonomy', `switched the plan to ${AUTONOMY_INFO[autonomy].label}${held && !plan.held ? HELD_WORDS : ''}`, this.now())]);
  }

  /**
   * Full Autopilot on or off (BLG-981): on, the plan runs on Autopilot (every milestone's own choice
   * cleared) and a stand-in agent answers what would wait on you; off, it stays on Autopilot.
   */
  setFullAuto(id: string, on: boolean, by: Actor): Plan {
    const plan = this.need(id);
    if (Boolean(plan.fullAuto) === on) return plan;
    if (!on) return this.change(plan, { fullAuto: undefined }, [event(by, 'autonomy', `switched the plan to ${AUTONOMY_INFO.autopilot.label}: questions go to the user again, and are skipped after the wait set in Settings`, this.now())]);
    const clear = (b: PlanBody | undefined): PlanBody | undefined => (b ? { ...b, milestones: b.milestones.map(({ autonomy: _a, ...m }) => m) } : b);
    const held = holdsAfter(plan, 'autopilot');
    return this.change(plan, { fullAuto: true, autonomy: 'autopilot', held, body: clear(plan.body), draft: clear(plan.draft) }, [event(by, 'autonomy', `switched the plan to ${FULL_AUTOPILOT_INFO.label}: a stand-in agent answers what would wait on the user${held && !plan.held ? HELD_WORDS : ''}`, this.now())]);
  }

  /** You pressed Start on a plan switched off Step by Step: it runs its new way from here on. */
  release(id: string, by: Actor): Plan {
    const plan = this.need(id);
    if (!plan.held) return plan;
    return this.change(plan, { held: undefined }, [event(by, 'started', `started the plan on ${plan.fullAuto ? FULL_AUTOPILOT_INFO.label : AUTONOMY_INFO[plan.autonomy].label}`, this.now())]);
  }

  /** Who plans or checks it from here on (BLG-982); undefined: the builder does. */
  setRoleAgent(id: string, role: 'planner' | 'checker', agent: AgentRef | undefined, by: Actor): Plan {
    const plan = this.need(id);
    const was = plan[role];
    if (was?.runtime === agent?.runtime && was?.model === agent?.model && was?.label === agent?.label) return plan;
    const part = role === 'planner' ? 'its planning' : 'its checks';
    const text = agent ? `gave ${part} to ${agentName(agent, { model: true })} from here on` : `gave ${part} back to the agent that builds it`;
    return this.change(plan, { [role]: agent ? { runtime: agent.runtime, label: agent.label, ...(agent.model ? { model: agent.model } : {}) } : undefined }, [event(by, 'note', text, this.now())]);
  }

  setPaused(id: string, paused: boolean, by: Actor, why?: string): Plan {
    const plan = paused ? this.need(id) : this.open(id);
    if (!paused && plan.archivedAt) throw new PlanError(ARCHIVED);
    if (plan.paused === paused) return plan;
    return this.change(plan, { paused }, [event(by, paused ? 'paused' : 'resumed', paused ? `paused the plan${why ? ` — ${why}` : ''}` : 'resumed the plan', this.now())]);
  }

  /**
   * Close the plan: its record stays (read-only) and its chat can open a new one. An active plan is
   * paused first, so nothing new starts; tasks at work finish their turn, and board tasks stay.
   */
  close(id: string, by: Actor): Plan {
    const plan = this.need(id);
    if (plan.closedAt) throw new PlanError('This plan is already closed');
    const at = this.now();
    const pause = plan.status === 'active' && !plan.paused;
    return this.change(plan, { closedAt: at, closedBy: by, ...(pause ? { paused: true } : {}) }, [event(by, 'closed', 'closed the plan', at)]);
  }

  /**
   * Archive the plan (BLG-75): it leaves the sidebar, the Inbox and search, and stops asking for you.
   * An active plan is paused, so nothing new starts; Restore resumes it. Closed or done plans archive too.
   */
  archive(id: string, by: Actor): Plan {
    const plan = this.need(id);
    if (plan.archivedAt) throw new PlanError('This plan is already archived');
    const at = this.now();
    const pause = plan.status === 'active' && !plan.paused && !plan.closedAt;
    return this.change(plan, { archivedAt: at, archivedBy: by, ...(pause ? { paused: true, archivePaused: true } : {}) }, [event(by, 'archived', 'archived the plan', at)]);
  }

  /** Bring an archived plan back to the lists, running again if archiving paused it. */
  restore(id: string, by: Actor): Plan {
    const plan = this.need(id);
    if (!plan.archivedAt) throw new PlanError('This plan isn’t archived');
    const resume = plan.archivePaused === true && !plan.closedAt;
    return this.change(plan, { archivedAt: undefined, archivedBy: undefined, archivePaused: undefined, ...(resume ? { paused: false } : {}) }, [event(by, 'restored', resume ? 'restored the plan: it runs again' : 'restored the plan', this.now())]);
  }

  /**
   * Clear Requests (BLG-75), the plan's own part: tasks that stopped and wait for you, and milestones
   * Beluga gave up on, no longer do (a new stop raises them again). The questions and approvals in its
   * conversations are answered by PlansWork.clearRequests.
   */
  clearRequests(id: string, by: Actor): Plan {
    const plan = this.need(id);
    const watch = Object.fromEntries(Object.entries(plan.watch ?? {}).map(([task, w]) => [task, w.needsYou ? { ...withoutNeedsYou(w), cleared: true } : w]));
    const rescue = Object.fromEntries(Object.entries(plan.rescue ?? {}).filter(([, r]) => !r.yours));
    const patch = { ...(plan.watch ? { watch } : {}), ...(plan.rescue ? { rescue: Object.keys(rescue).length ? rescue : undefined } : {}) };
    return this.change(plan, patch, [event(by, 'cleared', 'cleared what the plan asked of you', this.now())], false, true);
  }

  setMaxParallel(id: string, n: number, by: Actor): Plan {
    const plan = this.need(id);
    const max = Math.max(1, Math.min(MAX_PARALLEL, Math.round(n)));
    if (max === plan.maxParallel) return plan;
    return this.change(plan, { maxParallel: max }, [event(by, 'note', `lets ${max} ${max === 1 ? 'task' : 'tasks'} run at once`, this.now())]);
  }

  setTestsAt(id: string, testsAt: TestsAt, by: Actor): Plan {
    const plan = this.need(id);
    if (plan.testsAt === testsAt) return plan;
    return this.change(plan, { testsAt }, [event(by, 'note', testsAt === 'end' ? 'runs the test suites only at the end, in the final step' : 'runs the test suites once per milestone, at its check', this.now())]);
  }

  /**
   * The agent (and model) its milestones and tasks are worked on by from here on (BLG-498);
   * undefined: your default. Milestones and tasks already at work keep the agent they opened with.
   */
  setWorkAgent(id: string, agent: AgentRef | undefined, by: Actor): Plan {
    const plan = this.need(id);
    const was = plan.agent;
    if (was?.runtime === agent?.runtime && was?.model === agent?.model && was?.label === agent?.label) return plan;
    const text = agent ? `gave its work to ${agentName(agent, { model: true })} from here on` : 'gave its work to the default agent from here on';
    return this.change(plan, { agent: agent ? { runtime: agent.runtime, label: agent.label, ...(agent.model ? { model: agent.model } : {}) } : undefined }, [event(by, 'note', text, this.now())]);
  }

  /**
   * One milestone's own builder (BLG-1558): the agent and model its worktree starts on from now on;
   * undefined: back to the plan's builder. A milestone already at work keeps the agent it opened with.
   */
  setMilestoneAgent(id: string, milestone: string, agent: AgentRef | undefined, by: Actor): Plan {
    const plan = this.need(id);
    const found = (plan.body ?? plan.draft)?.milestones.find((m) => m.id === milestone);
    if (!found) throw new PlanError(`There's no milestone “${milestone}” in this plan`);
    const was = found.agent;
    if (was?.runtime === agent?.runtime && was?.model === agent?.model && was?.label === agent?.label) return plan;
    const own = agent ? builderOf(agent) : undefined;
    const withAgent = ({ agent: _was, ...m }: PlanMilestone): PlanMilestone => (own ? { ...m, agent: own } : m);
    const patchBody = (b: PlanBody | undefined): PlanBody | undefined => (b ? { ...b, milestones: b.milestones.map((m) => (m.id === milestone ? withAgent(m) : m)) } : b);
    const text = own ? `gave ${milestoneName(plan, milestone)} to ${agentName(own, { model: true })} from here on` : `gave ${milestoneName(plan, milestone)} back to the plan’s builder`;
    return this.change(plan, { body: patchBody(plan.body), draft: patchBody(plan.draft) }, [event(by, 'note', text, this.now())]);
  }

  /** The head Claude was asked to check a milestone (a new round of checking). */
  checkAsked(id: string, milestone: string): Plan {
    const plan = this.need(id);
    return this.change(plan, { runs: withRun(plan, milestone, { checkAsked: this.now() }) }, [event({ kind: 'beluga' }, 'gate', `${milestoneName(plan, milestone)}: every task is finished, the agent is checking its pass criteria`, this.now())]);
  }

  /**
   * Work came back to a milestone (a task reopened, fix tasks added, Check Again): its next check is
   * a new one. A merge that failed before goes too: the next pass (Autopilot's too) tries it afresh.
   */
  newRound(id: string, milestone: string): Plan {
    const plan = this.need(id);
    const run = plan.runs[milestone] ?? {};
    if (run.checkAsked === undefined && !run.mergeFailed) return plan;
    const { checkAsked: _c, check, mergeFailed: _f, ...rest } = run;
    // Its check is kept as the earlier one: the next check re-checks only what failed, wasn't checked, or changed since.
    return this.change(plan, { runs: { ...plan.runs, [milestone]: check ? { ...rest, earlier: check } : rest } }, [], false);
  }

  recordCheck(id: string, milestone: string, check: Omit<GateCheck, 'at'>): Plan {
    const plan = this.need(id);
    if (!(plan.body?.milestones ?? []).some((m) => m.id === milestone)) throw new PlanError(`There's no milestone "${milestone}" in the approved plan`);
    if (plan.runs[milestone]?.passedAt) throw new PlanError('That milestone has already passed');
    const at = this.now();
    // Checked without being asked (the user asked in the conversation): it's this round's check.
    const asked = plan.runs[milestone]?.checkAsked ?? at;
    const notes = check.notes.trim().slice(0, 8000);
    return this.change(plan, { runs: withRun(plan, milestone, { check: { ...check, notes, at }, checkAsked: asked }) }, [event(check.by, check.verdict === 'pass' ? 'checked' : 'failed', `${check.verdict === 'pass' ? 'checked' : 'didn’t pass'} ${milestoneName(plan, milestone)}${notes ? `: ${notes.split('\n')[0]!.slice(0, 160)}` : ''}`, at)]);
  }

  /** `merged`: its merge was under way when the plan closed, and it finishes (a closed plan is tended). */
  pass(id: string, milestone: string, by: Actor, opts: { readonly merged?: boolean } = {}): Plan {
    const plan = this.need(id);
    if (plan.runs[milestone]?.passedAt) return plan;
    const at = this.now();
    const { mergeFailed: _failed, ...run } = plan.runs[milestone] ?? {};
    const closedOk = Boolean(opts.merged);
    const next = this.change(plan, { runs: { ...plan.runs, [milestone]: { ...run, passedAt: at, passedBy: by } } }, [event(by, 'passed', `passed ${milestoneName(plan, milestone)}`, at)], false, closedOk);
    const left = (next.body?.milestones ?? []).filter((m) => !next.runs[m.id]?.passedAt);
    return left.length ? next : this.change(next, { status: 'done', doneAt: at }, [event({ kind: 'beluga' }, 'done', 'every milestone passed: the plan is done', at)], false, closedOk);
  }

  /** Back to a milestone that passed (more work turned up). */
  reopen(id: string, milestone: string, by: Actor): Plan {
    const plan = this.need(id);
    const run = plan.runs[milestone];
    if (!run?.passedAt) return plan;
    const { passedAt: _p, passedBy: _b, check: _c, checkAsked: _a, ...rest } = run;
    // Archived (BLG-75): it runs again only once restored.
    return this.change(plan, { runs: { ...plan.runs, [milestone]: rest }, status: 'active', doneAt: undefined, ...(plan.archivedAt && !plan.paused ? { paused: true, archivePaused: true } : {}) }, [event(by, 'note', `reopened ${milestoneName(plan, milestone)}`, this.now())]);
  }

  /** Passing a milestone couldn't merge it into the plan's branch (undefined: cleared, it's being passed again). */
  setMergeFailed(id: string, milestone: string, reason: string | undefined): Plan {
    const plan = this.need(id);
    const { mergeFailed: _was, ...rest } = plan.runs[milestone] ?? {};
    if (!reason && !_was) return plan;
    return this.change(plan, { runs: { ...plan.runs, [milestone]: reason ? { ...rest, mergeFailed: { at: this.now(), reason } } : rest } }, []);
  }

  /** A milestone's own Claude and the tasks handed to it (undefined: none, its worktree went). */
  setAgent(id: string, milestone: string, agent: MilestoneAgent | undefined): Plan {
    const plan = this.need(id);
    const { agent: _was, ...rest } = plan.runs[milestone] ?? {};
    return this.change(plan, { runs: { ...plan.runs, [milestone]: agent ? { ...rest, agent } : rest } }, []);
  }

  /** A milestone built on another computer (BLG-1559): where it is; undefined: here again. */
  setAway(id: string, milestone: string, away: MilestoneAway | undefined): Plan {
    const plan = this.need(id);
    const { away: _was, ...rest } = plan.runs[milestone] ?? {};
    return this.change(plan, { runs: { ...plan.runs, [milestone]: away ? { ...rest, away } : rest } }, []);
  }

  /** Beluga's rescue of a stalled plan (undefined: it's moving again). */
  setRescue(id: string, rescue: Readonly<Record<string, PlanRescue>> | undefined): Plan {
    const plan = this.need(id);
    if (JSON.stringify(plan.rescue) === JSON.stringify(rescue)) return plan;
    return this.change(plan, { rescue }, []);
  }

  /** The draft's review by a fresh agent (see draft-review.ts); undefined: none. */
  setReview(id: string, review: DraftReview | undefined): Plan {
    const plan = this.need(id);
    if (JSON.stringify(plan.review) === JSON.stringify(review)) return plan;
    return this.change(plan, { review }, []);
  }

  /** Its epics on the board (see epics.ts). */
  setEpics(id: string, epics: PlanEpics): Plan {
    const plan = this.need(id);
    if (JSON.stringify(plan.epics) === JSON.stringify(epics)) return plan;
    return this.change(plan, { epics }, []);
  }

  /** The conversation that checks a milestone (undefined: none, it was archived). */
  setChecker(id: string, milestone: string, checker: string | undefined): Plan {
    const plan = this.need(id);
    const { checker: _was, ...rest } = plan.runs[milestone] ?? {};
    return this.change(plan, { runs: { ...plan.runs, [milestone]: checker ? { ...rest, checker } : rest } }, []);
  }

  /** A task's start being combined from several branches (undefined: no longer). */
  setCombining(id: string, task: string, combining: Combining | undefined): Plan {
    const plan = this.need(id);
    const { [task]: _was, ...rest } = plan.combining ?? {};
    const next = combining ? { ...rest, [task]: combining } : rest;
    return this.change(plan, { combining: Object.keys(next).length ? next : undefined }, []);
  }

  /** A task's stall and what was done about it (undefined: it's fine again, or finished). */
  setWatch(id: string, task: string, watch: TaskWatch | undefined): Plan {
    const plan = this.need(id);
    const { [task]: was, ...rest } = plan.watch ?? {};
    if (!watch && !was) return plan;
    const next = watch ? { ...rest, [task]: watch } : rest;
    return this.change(plan, { watch: Object.keys(next).length ? next : undefined }, []);
  }

  /** The plan's branch is there (made from main, or one that was there already). `where`: in which repos, in words. */
  setBranch(id: string, branch: string, made: boolean, where = ''): Plan {
    const plan = this.need(id);
    if (plan.branch === branch) return plan;
    return this.change(plan, { branch }, [event({ kind: 'beluga' }, 'note', made ? `made the plan’s branch ${branch} from main${where}` : `collects the plan’s work on ${branch}${where}`, this.now())]);
  }

  /** A passed milestone being merged into the plan's branch (undefined: no longer). */
  setMerging(id: string, milestone: string, merge: PlanMerge | undefined): Plan {
    const plan = this.need(id);
    const { [milestone]: _was, ...rest } = plan.merging ?? {};
    const next = merge ? { ...rest, [milestone]: merge } : rest;
    return this.change(plan, { merging: Object.keys(next).length ? next : undefined }, []);
  }

  /**
   * How the plan's work stands in one of its repos (BLG-1184): what changed there, kept beside the rest
   * (undefined: gone). `notes` go in the plan's activity.
   */
  setAlong(id: string, project: string, patch: PlanAlong, notes: readonly PlanEvent[] = []): Plan {
    const plan = this.need(id);
    const was = plan.along?.[project];
    const next = Object.fromEntries(Object.entries({ ...was, ...patch }).filter(([, v]) => v !== undefined)) as PlanAlong;
    if (was && JSON.stringify(next) === JSON.stringify(was)) return plan;
    return this.change(plan, { along: { ...(plan.along ?? {}), [project]: next } }, notes);
  }

  /** Main being merged into the plan's branch in one repo (undefined: it's in, or nothing's under way). */
  setMainMerge(id: string, project: string, mainMerge: PlanMainMerge | undefined): Plan {
    const plan = this.need(id);
    return mainMerge || plan.along?.[project]?.mainMerge ? this.setAlong(id, project, { mainMerge }) : plan;
  }

  /** The branch's pull request in one repo, as last seen (what changed goes in the activity). `where`: " in bob-web", for a plan in several. */
  setPr(id: string, project: string, found: PlanPr, where = ''): Plan {
    const plan = this.need(id);
    const before = plan.along?.[project]?.pr;
    // Only what the plan shows (GitHub's answer carries more, like each check run).
    const { number, url, state, title, draft, checks, review, conflicts, autoMerge, mergeState } = found;
    const pr: PlanPr = { number, url, state, title, draft, checks, ...(review ? { review } : {}), ...(conflicts ? { conflicts } : {}), ...(autoMerge ? { autoMerge } : {}), ...(mergeState ? { mergeState } : {}) };
    const notes: PlanEvent[] = [];
    const at = this.now();
    if (!before || before.number !== pr.number) notes.push(event({ kind: 'beluga' }, 'note', `opened pull request #${pr.number}${where}: ${plan.branch ?? 'the plan’s branch'} → main`, at));
    if (pr.state === 'CLOSED' && before?.state !== 'CLOSED') notes.push(event({ kind: 'beluga' }, 'problem', `pull request #${pr.number}${where} was closed without merging: its tasks stay merged into the plan`, at));
    return this.setAlong(id, project, { pr }, notes);
  }

  /** Its branch pushed to a repo's origin that isn't GitHub: when, and where its merge request opens (quiet: no note each push). */
  setPublished(id: string, project: string, url: string | undefined, where = ''): Plan {
    const plan = this.need(id);
    const first = !plan.along?.[project]?.published;
    return this.setAlong(id, project, { published: { at: this.now(), ...(url ? { url } : {}) } }, first ? [event({ kind: 'beluga' }, 'note', `pushed ${plan.branch ?? 'the plan’s branch'} to origin${where}${url ? `: open its merge request at ${url}` : ''}`, this.now())] : []);
  }

  /**
   * The plan's work reached main in one repo (`where`: which, for a plan in several). `all`: in every
   * one of them now, so the plan is shipped.
   */
  setShipped(id: string, project: string, shipped: PlanShipped, opts: { readonly all: boolean; readonly where?: string }): Plan {
    const plan = this.need(id);
    const there = this.setAlong(id, project, { shipped }, [event({ kind: 'beluga' }, opts.all ? 'done' : 'note', `${shipped.how === 'pr' ? `merged into main via #${shipped.number}` : `merged ${planInto(plan.branch)}`}${opts.where ?? ''}`, shipped.at)]);
    return opts.all && !plan.shipped ? this.change(there, { shipped }, []) : there;
  }

  /**
   * Work was merged into its branch after the plan reached main (milestones added since): a new
   * round to main, in new pull requests. The merged ones are kept by number, so they ship nothing again.
   */
  shipAgain(id: string): Plan {
    const plan = this.need(id);
    if (!plan.shipped) return plan;
    const along = Object.fromEntries(
      Object.entries(plan.along ?? {}).map(([p, a]): [string, PlanAlong] => {
        const shippedBefore = [...new Set([...(a.shippedBefore ?? []), ...[a.shipped?.number, a.pr?.number].filter((n): n is number => n !== undefined)])];
        return [p, { ...(a.published ? { published: a.published } : {}), ...(shippedBefore.length ? { shippedBefore } : {}) }];
      }),
    );
    return this.change(plan, { shipped: undefined, along }, [event({ kind: 'beluga' }, 'note', `has work merged into ${plan.branch ?? 'its branch'} that isn’t in main yet: it goes in a new pull request`, this.now())]);
  }

  setCaughtUp(id: string): Plan {
    const plan = this.need(id);
    return plan.caughtUp ? plan : this.change(plan, { caughtUp: true }, []);
  }

  note(id: string, kind: PlanEventKind, text: string, by: Actor): Plan {
    const plan = this.need(id);
    return this.change(plan, {}, [event(by, kind, text.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX), this.now())]);
  }

  /** A plan that moved here from another computer (BLG-806), as move.ts made it ready: in place of the record of an earlier move away. */
  adopt(plan: Plan): Plan {
    const there = this.get(plan.id);
    if (there && !there.movedTo) throw new PlanError('A plan with that id is here already');
    const next = withLegacy({ ...plan, updatedAt: this.now() });
    this.plans = [...this.plans.filter((p) => p.id !== plan.id), next];
    this.publish(next);
    return next;
  }

  /** It moved to another computer: this copy is its record from now on, paused, off the lists. */
  movedAway(id: string, to: PlanMove, by: Actor): Plan {
    const plan = this.need(id);
    return this.change(plan, { movedTo: to, paused: true }, [event(by, 'note', `moved the plan to ${to.name}: it runs there now`, to.at)]);
  }

  /** A moved milestone's next agent started from its branch: it isn't resumed from there again. */
  resumed(id: string, milestone: string): Plan {
    const plan = this.need(id);
    const { resumeFrom, resumeIn, ...rest } = plan.runs[milestone] ?? {};
    return resumeFrom || resumeIn ? this.change(plan, { runs: { ...plan.runs, [milestone]: rest } }, []) : plan;
  }

  remove(id: string): void {
    this.plans = this.plans.filter((p) => p.id !== id);
    this.deps.store.dispatch({ type: 'plan_remove', id });
    this.save();
  }

  setStyle(text: string): void {
    this.style = text.trim().slice(0, MAX_STYLE);
    this.deps.store.dispatch({ type: 'plans_style', style: this.style });
    if (!this.deps.dir || this.readOnly) return;
    try {
      writeFileSync(path.join(this.deps.dir, 'planning.md'), this.style ? `${this.style}\n` : '', { mode: 0o600 });
    } catch {
      // Kept for this session.
    }
  }

  flush(): void {
    try {
      this.file?.flush();
    } catch {
      // The next change tries again.
    }
  }

  // ------------------------------------------------------------------ inside

  private change(plan: Plan, patch: Partial<{ -readonly [K in keyof Plan]: Plan[K] }>, activity: readonly PlanEvent[], replaceLast = false, closedOk = false): Plan {
    if (plan.closedAt && !closedOk && !keptWhenClosed(plan, patch)) throw new PlanError(CLOSED);
    const merged: Record<string, unknown> = { ...plan, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete merged[k];
    const kept = replaceLast ? plan.activity.slice(0, -1) : plan.activity;
    const next = withLegacy({ ...(merged as unknown as Plan), activity: [...kept, ...activity].slice(-KEEP_PLAN_ACTIVITY), updatedAt: this.now() });
    this.plans = this.plans.map((p) => (p.id === plan.id ? next : p));
    this.publish(next);
    return next;
  }

  private publish(plan: Plan): void {
    this.deps.store.dispatch({ type: 'plan_put', plan });
    this.save();
  }

  private load(): void {
    if (!this.deps.dir) return;
    const styleFile = path.join(this.deps.dir, 'planning.md');
    try {
      if (existsSync(styleFile)) this.style = readFileSync(styleFile, 'utf8').trim().slice(0, MAX_STYLE);
    } catch {
      // No style: Claude plans its own way.
    }
    const file = path.join(this.deps.dir, 'plans.json');
    if (!existsSync(file)) return;
    const parsed = PlansFile.safeParse(renamedActors(readJson(file)));
    if (!parsed.success) {
      try {
        renameSync(file, `${file}.unreadable-${this.now()}`);
      } catch {
        this.readOnly = true;
      }
      return;
    }
    const dropped: unknown[] = [];
    this.plans = parsed.data.plans.flatMap((item) => {
      const r = SavedPlan.safeParse(item);
      if (!r.success) dropped.push(item);
      return r.success ? [withLegacy(fromLegacy(r.data as unknown as Plan))] : [];
    });
    // Plans that don't read any more are kept beside it, not lost.
    if (dropped.length) {
      try {
        writeJson(path.join(this.deps.dir, `plans.dropped-${this.now()}.json`), dropped);
      } catch {
        // Nowhere to keep them.
      }
    }
  }

  private save(): void {
    if (!this.readOnly) this.file?.changed();
  }
}

function event(by: Actor, kind: PlanEventKind, text: string, at: number): PlanEvent {
  return { id: short('e'), at, by, kind, text };
}

function withoutNeedsYou(w: TaskWatch): TaskWatch {
  const { needsYou: _gone, ...rest } = w;
  return rest;
}

function withRun(plan: Plan, milestone: string, patch: MilestoneRun): Record<string, MilestoneRun> {
  return { ...plan.runs, [milestone]: { ...(plan.runs[milestone] ?? {}), ...patch } };
}

/** Said when a switch holds the plan for your Start. */
const HELD_WORDS = ': nothing starts until the user presses Start';

/** Approved and running: the plan a switch could set off. */
const runsNow = (plan: Plan): boolean => plan.status === 'active' && Boolean(plan.body);

/**
 * A plan-wide switch to `to`: whether the plan waits for your Start. Leaving Step by Step never sets
 * it off by itself (a switch changes how it runs; Start starts it); back to Step by Step, it's moot.
 */
function holdsAfter(plan: Plan, to: Autonomy): true | undefined {
  if (to === 'step') return undefined;
  if (plan.held) return true;
  return runsNow(plan) && plan.body!.milestones.some((m) => autonomyOf(plan, m) === 'step') ? true : undefined;
}

function milestoneName(plan: Plan, id: string): string {
  const m = (plan.body ?? plan.draft)?.milestones.find((x) => x.id === id);
  return m ? `“${m.title}”` : 'a milestone';
}

const sameActor = (a: Actor, b: Actor): boolean => a.kind === b.kind && (a.kind === 'person' ? a.id === (b as typeof a).id : a.kind === 'claude' ? a.owner === (b as typeof a).owner && a.external?.id === (b as typeof a).external?.id : true);

/** A change a closed plan takes: only its tend (CLOSED_KEEPS), a pause, and run fields in CLOSED_RUN_KEEPS. */
function keptWhenClosed(plan: Plan, patch: Partial<Plan>): boolean {
  for (const [key, value] of Object.entries(patch)) {
    if (CLOSED_KEEPS.has(key)) continue;
    if (key === 'paused' && value === true) continue;
    if (key === 'runs' && runsKeptWhenClosed(plan.runs, value as Plan['runs'])) continue;
    return false;
  }
  return true;
}

function runsKeptWhenClosed(was: Plan['runs'], now: Plan['runs']): boolean {
  for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const a = (was[id] ?? {}) as Readonly<Record<string, unknown>>;
    const b = (now[id] ?? {}) as Readonly<Record<string, unknown>>;
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) if (!CLOSED_RUN_KEEPS.has(field) && JSON.stringify(a[field]) !== JSON.stringify(b[field])) return false;
  }
  return true;
}
