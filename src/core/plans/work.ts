import { type PlanChoices, type PlanDefaults, planStartWith } from '../../shared/plan-defaults.js';
import type { ChatChain, PlanTools } from '../../agent/types.js';
import type { AgentRef } from '../../protocol.js';
import { chosenAgent } from '../settings.js';
import { agentName } from '../../shared/agent-label.js';
import type { RuntimeChoice } from '../../shared/agent-runtimes.js';
import type { Workspace } from '../../workspaces/types.js';
import type { Actor, ExternalActor, Issue } from '../board/model.js';
import type { BoardWork } from '../board/work.js';
import type { CombineResult } from '../../workspaces/git.js';
import type { Intent } from '../intents.js';
import { type LogItem, type Store, isRunning } from '../store.js';
import type { WorkspaceController } from '../workspace-controller.js';
import { ApplyError, applyDraft, planBoard, unplaced } from './apply.js';
import { coherenceWarnings, warningsText } from './coherence.js';
import { DraftReviewer } from './draft-review.js';
import { dropEpics, syncEpics } from './epics.js';
import { type BodyInput, type PlanOp, PlanError, type TaskInput } from './edit.js';
import { type Autonomy, type Plan, type PlanRole, type TestsAt, activeDecisions, allTasks, autonomyOf, checkerOf, filedUnder, findMilestone, planAutonomy, planForHome, planTaskOfIssue, planTitle, plansOfHome, reviewerOf, milestoneAgent, roleAgent } from './model.js';
import { PlanMover } from './move-work.js';
import { PlanCarry, landCarried } from './carry.js';
import { answersTo, issueForWorkspace } from '../board/model.js';
import { type PilotDeps, PlanPilot } from './pilot.js';
import { type MilestoneView, liveFrom } from './progress.js';
import { type PlanGit, planGitOf } from './plan-git.js';
import { ARCHIVED, type Plans, UNTITLED } from './plans.js';
import { type AlongPlace, type PlanProject, WRITE_CHAT_PLAN_PROMPT, chatPlanBrief, checkFailedPrompt, checkerBrief, describePlan, earlierPlansText, headBrief, milestoneNote, planningBrief, proposedPrompt, reviewerBrief, sizeWords, workerNote } from './prompt.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';
import { currentAsker } from '../client-context.js';
import { NO_PROJECT, folderNameFor, isProjectless } from './own-folder.js';
import { openAsks } from '../triage/facts.js';

/**
 * Plans at work: making a plan (its own conversation, in a project's main folder where Claude only
 * reads, or in no project), approving it onto the board, running it (the pilot), and what Claude gets: the
 * plan's tools in its home conversation, and the plan a task belongs to in that task's worktree.
 */

export interface PlansWorkDeps {
  readonly store: Store;
  readonly plans: Plans;
  readonly board: BoardWork;
  readonly controller?: WorkspaceController;
  /** Ask your Claude in a conversation; returns the request's id, when it can (to follow a steered message). `chain`: the chain it goes on in (BLG-303). */
  readonly askClaude: (prompt: string, channel: string, echo: boolean, chain?: ChatChain) => string | void;
  /** Steer a waiting message in now: the agent host's Steer Now (AgentHost.promote). */
  readonly promote?: (requestId: string) => boolean;
  /**
   * A message the plan's agent sends on to a task, in the chain of its run: the chain it goes on
   * in (one hop on), or why the chat-links guard refuses it (ChatSendService.sendOn). Default: one hop on.
   */
  readonly sendOn?: (chain: ChatChain) => { readonly chain: ChatChain } | { readonly refused: string };
  /** Stop your Claude in one conversation (its queued messages too): the agent host's Stop. */
  readonly stopRun?: (channel: string) => void;
  readonly intend: (intent: Intent) => void;
  /** Combining a task's start from several branches (default: the project's folder, through the controller). */
  readonly combine?: (projectId: string, key: string, branches: readonly string[], into?: string) => Promise<CombineResult>;
  /** The plan's branch and pull request (default: the project's folder, through the controller; null: none). */
  readonly git?: PlanGit | null;
  /** The agent runner's run state, and taking over a stalled conversation (see watchdog.ts). */
  readonly alive?: (channel: string) => boolean;
  readonly takeOver?: (channel: string) => Promise<readonly string[]>;
  readonly now?: () => number;
  /** A short name for a new plan from its goal (a quick model call; undefined when there's none). */
  readonly titlePlan?: (goal: string, project?: string) => Promise<string | undefined>;
  readonly delayMs?: number;
  /** One Claude per milestone (default), or a worktree per task: see PlanPilot. */
  readonly workers?: 'milestone' | 'task';
  /** Stop a request of Beluga's that's no longer needed (AgentHost.cancelRun). */
  readonly cancel?: (requestId: string) => void;
  /** Tasks only you can do came up: see PilotDeps.forYou. */
  readonly forYou?: PilotDeps['forYou'];
  /** How long a plan may sit quiet before Beluga moves it along: see PilotDeps.rescueMs. */
  readonly rescueMs?: number;
  /**
   * Put the plan's own conversation on `agent` (undefined: your default), as its own picker does:
   * another runtime gets the recent conversation with the next message (a quiet switch, BLG-592).
   */
  readonly followAgent?: (channel: string, agent: AgentRef | undefined) => void;
  /** Milestones built on another computer or a factory (BLG-1559; see remote-milestone.ts). */
  readonly away?: PilotDeps['away'];
  /**
   * A new git project for a plan's work (BLG-37), when you or the planning agent ask for one: made from
   * `name` (a folder name) and added to your projects → its project id. None: it can't be made here.
   */
  readonly newProject?: (name: string) => Promise<string>;
  /** Whether a runtime can be given Beluga's tools (a chat whose agent can't isn't offered a plan of its own). None: every one can. */
  readonly takesTools?: (runtime: string) => boolean;
  /** Clear Requests (BLG-75): decline an approval waiting in one of the plan's conversations. */
  readonly declineApproval?: (id: string) => void;
  /** Clear Requests (BLG-75): take a question off without an answer (your agent carries on without it). */
  readonly dismissQuestion?: (qid: string) => void;
}

/** One plan of a chat, as its list shows it (plans.ofHome). `current`: the chat's plan now (planForHome). */
export interface HomePlan {
  readonly id: string;
  readonly title: string;
  readonly status: Plan['status'];
  readonly createdAt: number;
  readonly closedAt?: number;
  readonly current: boolean;
}

const WS = 'ws:';

/**
 * What a new plan starts from: its goal, how it runs, and who plays each part (BLG-982: `agent`
 * builds, `planner` and `checker` when another agent plans or checks). Full Autopilot: BLG-981.
 */
export interface PlanStart {
  /** The project its conversation is in, the default one for its tasks. None (or `chats`): a conversation in no project. */
  readonly projectId?: string;
  /** The goal is a brand new project: Beluga makes its folder, named from the goal, and the plan is in it (BLG-37). */
  readonly newProject?: boolean;
  readonly goal: string;
  readonly autonomy?: Autonomy;
  readonly testsAt?: TestsAt;
  /** Milestones (or tasks) at work at once. */
  readonly maxParallel?: number;
  readonly agent?: AgentRef;
  readonly planner?: AgentRef;
  readonly checker?: AgentRef;
  readonly fullAuto?: boolean;
}

/** What an external agent picks for a plan it starts: the sheet's picks, without Full Autopilot (only a person turns it on). */
export type AgentPlanOptions = Omit<PlanStart, 'projectId' | 'goal' | 'fullAuto'>;

/**
 * Whether a conversation already runs on `pick` (undefined: your default): its runtime, and its
 * model when the pick names one. A pick naming no model leaves the conversation's own model alone,
 * unless that model is what the plan's last pick (`was`) put there.
 */
export function chatRunsOn(chat: Pick<Workspace, 'agent' | 'model'>, pick: AgentRef | undefined, was: AgentRef | undefined): boolean {
  if (chat.agent?.runtime !== pick?.runtime) return false;
  if (pick?.model) return chat.model === pick.model;
  return !(chat.model && was?.runtime === pick?.runtime && was?.model === chat.model);
}

/** How long a send-back's answer is watched for. */
const SEND_BACK_WATCH_MS = 6 * 60 * 60_000;

/** Whether this Mac runs `agent`'s runtime, as the agent pickers know it (none listed yet: assumed). */
function runsHere(runtimes: readonly RuntimeChoice[], agent: AgentRef): boolean {
  return !runtimes.length || Boolean(runtimes.find((r) => r.id === agent.runtime)?.available);
}

export class PlansWork {
  readonly plans: Plans;
  readonly pilot: PlanPilot;
  /** Moving a plan to another computer of yours (BLG-806): this daemon's part. */
  readonly mover: PlanMover;
  /** A fresh agent's read of each first draft, before Approve Plan (see draft-review.ts). */
  readonly reviewer: DraftReviewer;

  constructor(private readonly deps: PlansWorkDeps) {
    this.plans = deps.plans;
    this.carry = new PlanCarry(deps.plans.dir);
    this.reviewer = new DraftReviewer({
      store: deps.store,
      plans: deps.plans,
      askClaude: deps.askClaude,
      // On the plan's agent, like its checkers; a conversation of its own, folded into the plan.
      ...(deps.controller
        ? {
            reviewChat: async (plan: Plan) => {
              const ws = await deps.controller!.newChat(filedUnder(plan) ?? NO_PROJECT, `Review: ${planTitle(plan)}`.slice(0, 40), undefined, { quiet: true });
              const checker = roleAgent(plan, 'checker');
              if (ws && checker) deps.controller!.manager.setAgent(ws.id, checker);
              return ws?.id;
            },
            chatAgent: (chat: string, plan: Plan) => {
              const checker = roleAgent(plan, 'checker');
              if (checker) deps.controller!.manager.setAgent(chat, checker);
            },
          }
        : {}),
      // Verify, Then Approve: you asked for it, so it's approved as you.
      approve: (id: string) => void this.approve(id),
      ...(deps.alive ? { alive: deps.alive } : {}),
      ...(deps.cancel ? { cancel: deps.cancel } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.delayMs !== undefined ? { delayMs: deps.delayMs } : {}),
    });
    const git = deps.git === null ? undefined : (deps.git ?? (deps.controller?.manager ? planGitOf(deps.controller) : undefined));
    this.pilot = new PlanPilot({
      store: deps.store,
      plans: deps.plans,
      work: deps.board,
      askClaude: deps.askClaude,
      system: (channel, text) => deps.store.dispatch({ type: 'system', channel, text, level: 'info' }),
      ...(deps.combine ? { combine: deps.combine } : deps.controller ? { combine: (projectId, key, branches, into) => deps.controller!.manager.combineBase(projectId, key, branches, into) } : {}),
      ...(git ? { git } : {}),
      ...(deps.away ? { away: deps.away } : {}),
      ...(deps.controller ? { allowFixup: (channel, dir) => deps.controller!.allowFixup?.(channel, dir) } : {}),
      // Each milestone's check: a conversation of its own in the project (folded into the plan), archived once it passed.
      ...(deps.controller
        ? {
            // On the plan's checker (BLG-982), else its builder (BLG-503); none picked: the project's.
            checkerChat: async (plan, milestone) => {
              // In a repo the milestone is worked in (its agent's own, when it has one).
              const at = milestone.tasks.find((t) => t.id === plan.runs[milestone.id]?.agent?.tasks[0])?.project ?? milestone.tasks.find((t) => t.project)?.project;
              const ws = await deps.controller!.newChat(at ?? filedUnder(plan) ?? NO_PROJECT, `Check: ${milestone.title}`.slice(0, 40), undefined, { quiet: true });
              const checker = roleAgent(plan, 'checker');
              if (ws && checker) deps.controller!.manager.setAgent(ws.id, checker);
              return ws?.id;
            },
            retireChat: (id) => void deps.controller!.retire(id).catch(() => undefined),
          }
        : {}),
      ...(deps.alive ? { alive: deps.alive } : {}),
      ...(deps.takeOver ? { takeOver: deps.takeOver } : {}),
      ...(deps.promote ? { promote: deps.promote } : {}),
      ...(deps.controller ? { load: (channel: string) => void (channel.startsWith('ws:') && deps.controller!.ensureLoaded?.(channel.slice(3))) } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.delayMs !== undefined ? { delayMs: deps.delayMs } : {}),
      ...(deps.workers ? { workers: deps.workers } : {}),
      ...(deps.cancel ? { cancel: deps.cancel } : {}),
      ...(deps.forYou ? { forYou: deps.forYou } : {}),
      ...(deps.rescueMs !== undefined ? { rescueMs: deps.rescueMs } : {}),
      structure: (plan) => this.structure(plan.id),
      carried: (planId, milestone, project, dir) => this.landCarried(planId, milestone, project, dir),
    });
    this.mover = new PlanMover({
      store: deps.store,
      plans: deps.plans,
      board: deps.board.board,
      ...(deps.controller ? { controller: deps.controller } : {}),
      view: (plan) => this.pilot.view(plan),
      busy: (channel) => liveFrom(deps.store.getState()).busy(channel),
      settle: (id) => {
        this.structure(id);
        this.pilot.schedule();
      },
      me: () => this.me(),
      carry: this.carry,
      ...(deps.now ? { now: deps.now } : {}),
    });
    // A task of a plan: its worktree's Claude knows the plan and what runs beside it.
    deps.board.setBriefExtra((issue) => this.workerBrief(issue));
    // A milestone's worktree: its one Claude gets the milestone (its tasks in order, where each stands).
    deps.board.setRunBrief((channel) => this.milestoneBrief(channel));
    // A milestone across projects (BLG-1184): its one agent edits its worktrees there too.
    deps.board.setAlsoIn((id) => this.alongOf(id));
    // A task a plan's task agent opened (B2-127): the plan's chat hears of it at once.
    deps.board.setProposed((issue) => this.proposed(issue));
    // A done plan whose chat was deleted (not archived) has nowhere to be closed from: it closes (BLG-1383).
    this.offWorktree = deps.controller?.onWorktree?.((e) => {
      if (e.kind === 'removed') this.homeGone(`${WS}${e.id}`);
    });
  }

  private readonly offWorktree: (() => void) | undefined;

  /** What a moved plan's milestones carried, kept until their next agents start (BLG-1447). */
  private readonly carry: PlanCarry;

  /** A moved milestone's new worktree gets what its worktree on the other computer carried. → words, or none. */
  private async landCarried(planId: string, milestone: string, project: string, dir: string): Promise<string | undefined> {
    const item = this.carry.take(planId, milestone, project);
    if (!item) return undefined;
    return landCarried(dir, item, this.plans.get(planId)?.movedFrom?.name ?? 'the other computer');
  }

  private homeGone(home: string): void {
    for (const plan of this.plans.list()) {
      if (plan.home !== home || plan.status !== 'done' || plan.closedAt) continue;
      this.plans.close(plan.id, { kind: 'beluga' });
    }
  }

  /**
   * An agent working a plan's task opened a task for something it found (B2-127): the plan's chat is
   * woken with it once, to add it to the plan with plan_update (applied at once on Autopilot, else the
   * user approves it) or say why not. Until then its milestone counts it as open (see planView).
   */
  private proposed(issue: Issue): void {
    const from = issue.proposedBy;
    const plan = from && this.plans.get(from.id);
    if (!from || !plan?.body || plan.closedAt || plan.movedTo || plan.status === 'done') return;
    const m = plan.body.milestones.find((x) => x.id === from.milestone);
    const proposer = allTasks(plan.body).find((t) => t.task.id === from.task)?.task;
    const by = (proposer?.issueId && this.deps.board.board.get(proposer.issueId)?.key) ?? proposer?.title ?? from.task;
    this.deps.store.dispatch({ type: 'system', channel: plan.home, text: `${by} proposed ${issue.key} “${issue.title}”${m ? ` for “${m.title}”` : ''}.`, level: 'info' });
    this.deps.askClaude(proposedPrompt({ key: issue.key, title: issue.title, brief: issue.brief, by, ...(m ? { milestone: { id: m.id, title: m.title } } : {}), autopilot: planAutonomy(plan) === 'autopilot' }), plan.home, false);
  }

  stop(): void {
    this.offWorktree?.();
    this.pilot.stop();
    this.reviewer.stop();
    this.plans.flush();
  }

  private me = (): Actor => this.deps.board.me();
  private claude = (): Actor => this.deps.board.myClaude();

  // ------------------------------------------------------------------ for you (the API)

  /**
   * A new plan with Claude: a conversation of its own in the project's main folder (Claude reads
   * the code there and changes nothing) or in no project, and the plan's page. Claude starts planning from `goal`.
   */
  /** `quiet`: started from elsewhere (Your Mac), so the Mac's window stays where it is. */
  async create(input: PlanStart, opts: { readonly quiet?: boolean } = {}): Promise<Plan> {
    const controller = this.deps.controller;
    if (!controller) throw new Error('Plans need the Beluga app');
    const goal = input.goal.trim();
    if (!goal) throw new Error('Say what the plan is for');
    const projectId = input.newProject ? await this.makeProject(goal) : isProjectless(input.projectId) ? undefined : input.projectId;
    const chat = await controller.newChat(projectId ?? NO_PROJECT, UNTITLED, undefined, { quiet: true });
    if (!chat) throw new Error('Couldn’t start the plan’s conversation');
    const home = `${WS}${chat.id}`;
    const { goal: _g, projectId: _p, newProject: _n, ...rest } = input;
    // Asked over a device link: the plan is that device's, as its conversation is (BLG-1340).
    const askedBy = currentAsker();
    const plan = this.plans.create({ ...this.withDefaults({ ...(projectId ? { projectId } : {}), home, goal, ...rest }), ...(askedBy ? { askedBy } : {}) }, this.me());
    this.setPlanner(plan, chat.id);
    if (!opts.quiet) this.deps.intend({ type: 'navigate', view: { kind: 'plan', id: plan.id } });
    this.deps.askClaude(goal, home, true);
    // Named in a moment by a quick model (your message is never its name); Claude's plan_write names it after that.
    void this.deps
      .titlePlan?.(goal, projectId)
      .then((title) => {
        const named = title ? this.plans.autoTitle(plan.id, title) : undefined;
        if (named) this.nameHome(named, UNTITLED);
      })
      .catch(() => undefined);
    return plan;
  }

  /** A new project for a plan's work: a folder named from `words` (its goal, or the name the agent gave), added to your projects (BLG-37). */
  private async makeProject(words: string): Promise<string> {
    const make = this.deps.newProject;
    if (!make) throw new Error('A new project needs the Beluga app: pick one you have');
    return make(folderNameFor(words));
  }

  /**
   * Its conversation plans on the planner picked, else the agent picked for its work (a new conversation: nothing to hand off).
   * One this Mac can't run would fail the first turn, so your default plans it and the plan keeps the pick.
   */
  private setPlanner(plan: Plan, chatId: string): void {
    const planner = roleAgent(plan, 'planner');
    if (planner && runsHere(this.deps.store.getState().runtimes, planner)) this.deps.controller?.manager.setAgent(chatId, planner);
    else if (planner) this.deps.store.dispatch({ type: 'system', channel: plan.home, text: `${agentName(planner)} isn’t set up on ${THIS_COMPUTER}, so your default agent plans this.`, level: 'warn' });
  }

  /**
   * A plan an external agent starts: a draft and its own conversation, and no run of your agent. The
   * agent writes the draft with plan_write, or sends the goal to the conversation (as itself) for the
   * planner to cut, and you approve it. `options`: the New Plan sheet's picks, except Full Autopilot (a person's).
   */
  async createForAgent(projectId: string, goal: string, agent: ExternalActor, options: AgentPlanOptions = {}): Promise<Plan> {
    const chat = await this.deps.controller?.newChat(projectId, UNTITLED, undefined, { quiet: true });
    if (!chat) throw new Error('Couldn’t start the plan’s conversation');
    this.deps.controller?.manager.setStartedBy(chat.id, agent);
    // Named one by one: nothing else (Full Autopilot) rides in on the object.
    const { autonomy, testsAt, agent: builder, planner, checker } = options;
    const picks = { ...(autonomy ? { autonomy } : {}), ...(testsAt ? { testsAt } : {}), ...(builder ? { agent: builder } : {}), ...(planner ? { planner } : {}), ...(checker ? { checker } : {}) };
    const plan = this.plans.create(this.withDefaults({ projectId, home: `${WS}${chat.id}`, goal: goal.trim(), ...picks }), this.deps.board.agentActor(agent));
    this.setPlanner(plan, chat.id);
    return plan;
  }

  /** A plan's own conversation goes by the plan's name (in the sidebar too), unless you renamed it. */
  private nameHome(plan: Plan, was: string): void {
    const title = planTitle(plan);
    if (title === was || !plan.home.startsWith(WS)) return;
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === plan.home.slice(WS.length));
    if (ws?.kind === 'chat' && (ws.name === UNTITLED || ws.name === was.slice(0, 40))) void this.deps.controller?.renameChat(ws.id, title);
  }

  /** A plan's own conversation, made quietly (the demo's plan), with what was said there saved (as after a restart: it loads when it's opened). */
  async homeFor(projectId: string, title: string, said?: (channel: string) => readonly LogItem[]): Promise<string | undefined> {
    return this.savedChat(projectId, `Plan: ${title}`, said);
  }

  /** A milestone's checker conversation with what it said (the demo's passed milestone): its workspace id. */
  async checkerFor(projectId: string, title: string, said: (channel: string) => readonly LogItem[]): Promise<string | undefined> {
    return (await this.savedChat(projectId, `Check: ${title}`.slice(0, 40), said))?.slice(WS.length);
  }

  private async savedChat(projectId: string, name: string, said?: (channel: string) => readonly LogItem[]): Promise<string | undefined> {
    const chat = await this.deps.controller?.newChat(projectId, name, undefined, { quiet: true });
    if (!chat) return undefined;
    if (said) this.deps.controller?.manager.saveHistory(chat.id, said(`${WS}${chat.id}`));
    return `${WS}${chat.id}`;
  }

  /** Plan in the conversation you're in (the composer's Plan with Tasks): an empty draft, written from what you say next. */
  here(channel: string, autonomy?: Autonomy): Plan {
    // A closed plan is skipped (planForHome): the conversation gets a new draft.
    const existing = planForHome(this.plans.state(), channel);
    if (existing && existing.status !== 'done') return existing;
    const ws = channel.startsWith(WS) ? this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(WS.length)) : undefined;
    if (!ws) throw new Error('A plan belongs to one of your chats: start it from one');
    // The chat's project is where its tasks run unless they say otherwise; a chat in none leaves it to each task.
    const project = this.deps.store.getState().projects.find((p) => p.id === ws.projectId && p.root);
    // Picked in the mode menu (BLG-982): another agent builds it; the one in this chat plans it, as it is.
    const st = this.deps.store.getState();
    const buildWith = st.buildWith[channel];
    if (buildWith) this.deps.store.dispatch({ type: 'build_with', channel });
    // A chat on another agent or model than your default: that one plans it, and builds and checks it
    // unless the chat picked a builder (BLG-1593). On your default, every part stays on your default.
    const mine = this.deps.board.myClaude(channel).agent;
    const picked = mine ? chatPick(mine, ws.model, chosenAgent(st.prefs, project?.name), st.prefs.model) : undefined;
    const planner = buildWith ? (picked ?? mine) : picked;
    const builder = buildWith ?? picked;
    const checker = buildWith ? undefined : picked;
    return this.plans.create(
      this.withDefaults({ ...(project ? { projectId: project.id } : {}), home: channel, ...(autonomy ? { autonomy } : {}), ...(builder ? { agent: builder } : {}), ...(planner ? { planner } : {}), ...(checker ? { checker } : {}) }),
      this.me(),
    );
  }

  /** A new plan's settings: what it was given, else how you plan (Settings › Plans, BLG-1366), so a plan made anywhere starts the same way. */
  private withDefaults<T extends object>(input: T & PlanChoices): T & PlanDefaults {
    return planStartWith(input, this.deps.store.getState().prefs.planDefaults);
  }

  /** Approve the draft: its tasks go on the board, and the plan runs (or carries on with the changes). */
  approve(id: string, by: Actor = this.me()): Plan {
    // Its tasks go on the board in one burst: what watches the state looks once, at the end (BLG-1362).
    return this.deps.store.batch(() => this.approveNow(id, by));
  }

  private approveNow(id: string, by: Actor): Plan {
    // Closed or archived (BLG-75): refused before anything reaches the board.
    const plan = this.plans.open(id);
    if (plan.archivedAt) throw new PlanError(ARCHIVED);
    // Before a board is picked (or made) for it: each task has its repo.
    const missing = unplaced(plan.draft);
    if (missing) throw new Error(missing);
    const board = planBoard(plan, this.deps.board.board);
    let applied: ReturnType<typeof applyDraft>;
    try {
      applied = applyDraft(plan, this.deps.board.board, { by, me: this.deps.board.me() }, board);
    } catch (err) {
      // What was made stays linked to the draft, so approving again doesn't make it twice.
      if (err instanceof ApplyError) this.plans.linkDraft(id, err.linked);
      throw err;
    }
    const { body, summary } = applied;
    const done = this.structure(this.plans.approved(id, body, by, summary, board).id);
    this.retireReview(done);
    this.syncHomeTask(done);
    this.deps.store.dispatch({ type: 'system', channel: plan.home, text: plan.body ? `Changes applied: ${summary}.` : `Plan approved: ${summary} are on the board now.`, level: 'info' });
    this.pilot.schedule();
    return done;
  }

  discard(id: string): Plan | undefined {
    const plan = this.plans.need(id);
    const next = this.plans.discard(id, this.me());
    if (!next) this.retireReview(plan);
    return next;
  }

  /** Fix: the draft's review findings go to the plan's agent (see draft-review.ts). */
  fixReview(id: string): Plan {
    this.plans.open(id);
    return this.reviewer.fix(id);
  }

  /** Verify the draft with a fresh agent (`thenApprove`: approve it once it reads well). */
  async verify(id: string, thenApprove = false): Promise<Plan> {
    this.plans.open(id);
    return this.reviewer.verify(id, thenApprove);
  }

  /** A draft's reviewer is done with (the plan was approved, or thrown away): its conversation archived. */
  private retireReview(plan: Plan): void {
    const chat = plan.review?.chat;
    if (!chat) return;
    if (this.plans.get(plan.id)) this.plans.setReview(plan.id, undefined);
    void this.deps.controller?.retire(chat).catch(() => undefined);
  }

  /**
   * The plan home's own board task (a worktree doing a task, planning there): its goal and decisions
   * follow the plan's, so it never goes on describing a first draft (BLG-772). What its brief said
   * before stays in the brief's history.
   */
  private syncHomeTask(plan: Plan): void {
    if (!plan.home.startsWith(WS) || plan.status === 'done') return;
    const body = plan.body ?? plan.draft;
    if (!body) return;
    const board = this.deps.board.board;
    const issue = issueForWorkspace(board.state(), plan.home.slice(WS.length));
    if (!issue || issue.plan?.id === plan.id || issue.status === 'canceled' || issue.status === 'done') return;
    const by: Actor = { kind: 'beluga' };
    const reason = `kept in step with the plan “${body.title}”`;
    try {
      if (body.goal.trim()) board.editBrief(issue.id, 'goal', body.goal, by, { reason });
      const decided = activeDecisions(body);
      if (decided.length) board.editBrief(issue.id, 'decisions', [`From the plan “${body.title}” (its decisions live there; Beluga keeps this in step):`, ...decided.map((d) => `- ${d.text}`)].join('\n'), by, { reason });
    } catch {
      // The task went: nothing to keep in step.
    }
  }

  /** Close a plan (you, or its chat's agent): kept, read-only; its chat can open a new one. */
  close(id: string, by: Actor = this.me()): Plan {
    // Closing belongs to chat plans: with the pref off, a plan stays open (the phone and the Mac too).
    if (!this.deps.store.getState().prefs.chatPlans) throw new Error('Turn on Chat plans in Settings › Agent to close a plan');
    const plan = this.plans.close(id, by);
    this.pilot.schedule();
    return plan;
  }

  /** Every plan of a chat, closed and done ones too, newest first: what a list of them shows (a screen opens one by id). */
  ofHome(channel: string): readonly HomePlan[] {
    const current = planForHome(this.plans.state(), channel)?.id;
    return plansOfHome(this.plans.state(), channel).map((p) => ({ id: p.id, title: planTitle(p), status: p.status, createdAt: p.createdAt, current: p.id === current, ...(p.closedAt ? { closedAt: p.closedAt } : {}) }));
  }

  /** Your changes: an approved plan without waiting changes takes them at once (you're the one approving). */
  edit(id: string, ops: readonly PlanOp[]): Plan {
    const plan = this.plans.need(id);
    const retitle = ops.length === 1 && ops[0]!.op === 'retitle' && ops[0]!.goal === undefined && ops[0]!.title !== undefined;
    if (retitle) {
      const named = this.plans.retitle(id, ops[0]!.op === 'retitle' ? ops[0]!.title! : '', this.me());
      this.nameHome(named, planTitle(plan));
      return this.structure(named.id);
    }
    const direct = Boolean(plan.body) && !plan.draft;
    // A task's project by name or id (BLG-1183), as Claude's tools take it.
    const named = ops.map((o) => (o.op === 'add_task' ? { ...o, task: this.withProject(o.task) } : o.op === 'update_task' ? { ...o, patch: this.withProject(o.patch) } : o.op === 'add_milestone' ? { ...o, milestone: { ...o.milestone, tasks: (o.milestone.tasks ?? []).map((t) => this.withProject(t)) } } : o));
    const next = this.plans.editDraft(id, named, this.me());
    this.syncHomeTask(next);
    // One with no project yet waits for it, as a draft does.
    return direct && next.draft && !unplaced(next.draft) ? this.approve(id) : next;
  }

  setAutonomy(id: string, autonomy: Autonomy, milestone?: string): Plan {
    const plan = this.plans.setAutonomy(id, autonomy, this.me(), milestone);
    this.pilot.schedule();
    return plan;
  }

  setPaused(id: string, paused: boolean): Plan {
    const plan = this.plans.setPaused(id, paused, this.me());
    this.pilot.schedule();
    return plan;
  }

  /** Archive (BLG-75): off the lists, paused, never asking for you. */
  archive(id: string): Plan {
    const plan = this.plans.archive(id, this.me());
    this.pilot.schedule();
    return plan;
  }

  /** Restore an archived plan: back on the lists, running again if archiving paused it. */
  restore(id: string): Plan {
    const plan = this.plans.restore(id, this.me());
    this.pilot.schedule();
    return plan;
  }

  /**
   * Clear Requests (BLG-75): every approval in the plan's conversations declined, every question taken
   * off unanswered, and what it gave up on cleared, so it no longer needs you → how many asks went.
   */
  clearRequests(id: string): { readonly plan: Plan; readonly cleared: number } {
    this.plans.need(id);
    const asks = openAsks(this.deps.store.getState(), `plan:${id}`);
    for (const ask of asks) {
      if (ask.kind === 'approval') this.deps.declineApproval?.(ask.id);
      else this.deps.dismissQuestion?.(ask.id);
    }
    const plan = this.plans.clearRequests(id, this.me());
    this.pilot.schedule();
    return { plan, cleared: asks.length };
  }

  setParallel(id: string, n: number): Plan {
    const plan = this.plans.setMaxParallel(id, n, this.me());
    this.pilot.schedule();
    return plan;
  }

  /** When the plan runs its test suites: each milestone's check, or only the final step. */
  setTestsAt(id: string, testsAt: TestsAt): Plan {
    return this.plans.setTestsAt(id, testsAt, this.me());
  }

  /**
   * Who works the plan's milestones and tasks (BLG-498): `agent`, or your default (null). Work that
   * starts from now on gets it; milestones and tasks already at work keep the agent they opened with
   * (switching mid-run would lose their sessions). A task's own agent still beats it. The plan's own
   * conversation moves to it too. → in words.
   */
  setWorkAgent(id: string, agent: AgentRef | null): string {
    const was = this.plans.open(id).agent;
    const plan = this.plans.setWorkAgent(id, agent ?? undefined, this.me());
    // The plan's own conversation follows it, so the one you plan with is the one you picked (even when the pick didn't change: it brings a drifted conversation back).
    // One already on it isn't moved: a move clears the conversation's own effort and model.
    // A planner of its own (BLG-982) keeps the conversation.
    const chat = plan.status !== 'done' && !plan.planner && plan.home.startsWith(WS) ? this.deps.controller?.manager?.find(plan.home.slice(WS.length)) : undefined;
    if (chat && !chatRunsOn(chat, agent ?? undefined, was)) this.deps.followAgent?.(plan.home, agent ?? undefined);
    const who = agent ? agentName(agent, { model: true }) : 'your default agent';
    const busy = Object.values(plan.runs).filter((r) => r?.agent && !r.passedAt).length;
    return busy ? `${who} works what starts next; the ${busy === 1 ? 'milestone' : `${busy} milestones`} already at work keep${busy === 1 ? 's' : ''} ${busy === 1 ? 'its' : 'their'} agent (to switch ${busy === 1 ? 'it' : 'one'} now, pick an agent in its conversation)` : `${who} works this plan’s milestones and tasks`;
  }

  /** For plan_get (BLG-1559): the names runs_on takes, when milestones can run elsewhere. */
  private runsOnNames(): string {
    const names = this.deps.away?.places.names() ?? [];
    return names.length > 2 ? `\n\nA milestone's runs_on can be: ${names.join(', ')}.` : '';
  }

  /**
   * One milestone's own builder (BLG-1558): its worktree starts on `agent`; null: back to the plan's
   * builder. One already at work keeps the agent it opened with. → in words.
   */
  setMilestoneAgent(id: string, milestone: string, agent: AgentRef | null): string {
    const before = this.plans.open(id);
    const plan = this.plans.setMilestoneAgent(id, milestone, agent ?? undefined, this.me());
    const now = milestoneAgent(plan, milestone);
    const who = now ? agentName(now, { model: true }) : 'your default agent';
    const name = `“${(plan.body ?? plan.draft)?.milestones.find((m) => m.id === milestone)?.title ?? milestone}”`;
    const busy = Boolean(before.runs[milestone]?.agent && !before.runs[milestone]?.passedAt);
    return busy ? `${who} builds ${name} when it starts again; the agent at work on it now keeps going (to switch it now, pick an agent in its conversation)` : `${who} builds ${name}`;
  }

  /**
   * Who plays a part of the plan (BLG-982): the builder is setWorkAgent; the planner moves the plan's
   * own conversation to its agent (null: back to the builder's); the checker takes the checks and
   * draft reviews that start from now on. → in words.
   */
  setRoleAgent(id: string, role: PlanRole, agent: AgentRef | null, milestone?: string): string {
    if (role === 'builder' && milestone) return this.setMilestoneAgent(id, milestone, agent);
    if (role === 'builder') return this.setWorkAgent(id, agent);
    const before = this.plans.open(id);
    const was = roleAgent(before, role);
    const plan = this.plans.setRoleAgent(id, role, agent ?? undefined, this.me());
    const now = roleAgent(plan, role);
    const who = now ? agentName(now, { model: true }) : 'your default agent';
    if (role === 'planner') {
      const chat = plan.status !== 'done' && plan.home.startsWith(WS) ? this.deps.controller?.manager?.find(plan.home.slice(WS.length)) : undefined;
      if (chat && !chatRunsOn(chat, now, was)) this.deps.followAgent?.(plan.home, now);
      return `${who} plans with you here from now on`;
    }
    return `${who} checks this plan’s milestones from the next check on`;
  }

  /** Full Autopilot on or off (BLG-981): see Plans.setFullAuto. */
  setFullAuto(id: string, on: boolean): Plan {
    const plan = this.plans.setFullAuto(id, on, this.me());
    this.pilot.schedule();
    return plan;
  }

  pass(id: string, milestone: string): Plan {
    return this.pilot.pass(id, milestone, this.me());
  }

  /** “Tidy up N merged task worktrees?”: only Yes merges and clears them away (see PlanPilot.tidyUp). */
  tidyUp(id: string, yes: boolean): Plan {
    return this.pilot.tidyUp(id, yes, this.me());
  }

  /** Not yet: what's missing goes to the head Claude, which adds the work to the plan. */
  sendBack(id: string, milestone: string, note: string): Plan {
    const plan = this.plans.open(id);
    const m = plan.body?.milestones.find((x) => x.id === milestone);
    if (!m) throw new Error('That milestone isn’t in the approved plan');
    const text = note.trim();
    if (!text) throw new Error('Say what’s missing');
    this.plans.note(id, 'failed', `sent “${m.title}” back: ${text}`, this.me());
    const requestId = this.deps.askClaude(`Milestone “${m.title}” isn't done yet: ${text}\n\nAdd the tasks that fix it to this milestone with plan_update (the user approves them), or tell me what you need.`, plan.home, true);
    // Whether the plan's agent took it is in the plan's activity, so a send-back never sits unanswered unseen.
    if (typeof requestId === 'string') this.followSendBack(id, m.title, requestId);
    else this.plans.note(id, 'problem', `Couldn’t send “${m.title}” back to the plan’s agent: tell it in the plan’s conversation`, this.me());
    return this.plans.need(id);
  }

  /** Notes in the plan's activity how the plan's agent took a send-back: its run answered, or why it didn't. */
  private followSendBack(id: string, title: string, requestId: string): void {
    const store = this.deps.store;
    let stop = (): void => undefined;
    const look = (): void => {
      const card = store.getState().log.find((i): i is Extract<LogItem, { type: 'agent' }> => i.type === 'agent' && i.requestId === requestId);
      if (!card || isRunning(card.status)) return;
      stop();
      if (card.status === 'error' || card.status === 'interrupted') this.plans.note(id, 'problem', `The plan’s agent didn’t take “${title}” back: ${(card.text || 'its run stopped').replace(/\s+/g, ' ').trim().slice(0, 300)}. Send it back again, or tell it in the plan’s conversation`, this.me());
      else this.plans.note(id, 'note', `The plan’s agent took “${title}” back`, this.me());
    };
    const unsubscribe = store.subscribe(look);
    // A run that never ends (a stopped Beluga) doesn't keep this alive for good.
    const timer = setTimeout(() => stop(), SEND_BACK_WATCH_MS);
    timer.unref?.();
    stop = () => {
      unsubscribe();
      clearTimeout(timer);
      stop = () => undefined;
    };
    look();
  }

  /** Ask the head Claude to check a milestone again. */
  recheck(id: string, milestone: string): Plan {
    this.pilot.recheck(id, milestone);
    return this.plans.need(id);
  }

  /** The plan's pull request (its branch → main), merging it on GitHub, or merging the branch here. */
  openPr(id: string): Promise<Plan> {
    return this.pilot.openPr(id);
  }

  mergePr(id: string, opts: { readonly auto?: boolean } = {}): Promise<Plan> {
    return this.pilot.mergePr(id, opts);
  }

  mergeLocal(id: string): Promise<Plan> {
    return this.pilot.mergeLocal(id);
  }

  /** The project's own last step (beluga.json "planDone"): tasks to a status, or the plan's agent asked. */
  finish(id: string): Plan {
    return this.pilot.finish(id);
  }

  /** A conflict Claude couldn't fix: asked again now. */
  retryConflicts(id: string): Plan {
    return this.pilot.retryConflicts(id);
  }

  /** Where its conflict waits to be fixed (undefined: none). */
  conflictDir(id: string): string | undefined {
    return this.pilot.conflictDir(id);
  }

  /** Its pull request conflicts with main: main merged into the plan's branch (a conflict goes to its Claude). */
  bringInMain(id: string): Promise<Plan> {
    return this.pilot.bringInMain(id);
  }

  /** `agent` (Start with…, BLG-506): who works it this once; none: the task's own, the plan's, or your default. */
  startTask(id: string, task: string, agent?: AgentRef): Promise<string> {
    return this.pilot.startNow(id, task, this.me(), agent);
  }

  /** Wake a task whose Claude stopped without finishing (Resume on its card). */
  resumeTask(id: string, task: string): string {
    return this.pilot.resume(id, task);
  }

  remove(id: string): void {
    const plan = this.plans.get(id);
    if (plan?.epics) dropEpics(plan, this.deps.board.board, { kind: 'beluga' });
    this.plans.remove(id);
    // Its checkers' and its reviewer's conversations go with it, and the worktrees they made by hand with them (BLG-1377).
    const helpers = plan ? [...Object.values(plan.runs ?? {}).map((r) => r?.checker), plan.review?.chat] : [];
    for (const chat of helpers) if (chat) void this.deps.controller?.retire(chat).catch(() => undefined);
  }

  /**
   * The plan's shape on the board (an epic for it, one per milestone, its tasks under them): made or
   * brought up to date. Never in the way: a board that can't take it leaves the plan as it is.
   */
  private structure(id: string): Plan {
    const plan = this.plans.need(id);
    if (!plan.body || plan.status === 'draft') return plan;
    try {
      const epics = syncEpics(plan, this.deps.board.board, { kind: 'beluga' });
      return epics ? this.plans.setEpics(id, epics) : plan;
    } catch (err) {
      this.plans.note(id, 'problem', `couldn’t show the plan as epics on the board: ${err instanceof Error ? err.message : String(err)}`, { kind: 'beluga' });
      return this.plans.need(id);
    }
  }

  setStyle(text: string): void {
    this.plans.setStyle(text);
  }

  // ------------------------------------------------------------------ for Claude

  /**
   * A run in a plan's home conversation (yours): the plan's tools, and how to plan or run it. With
   * the chatPlans pref, a chat of yours that is no plan home gets plan_open (`opener`: nothing else
   * of the plan's, so the chat stays as it is), and a plan home also gets plan_close and plan_open.
   */
  forRun(channel: string, from: string, chain?: () => ChatChain): { readonly tools?: PlanTools; readonly brief?: string; readonly checker?: boolean; readonly opener?: boolean } | undefined {
    const me = this.deps.board.me();
    if (me.kind !== 'person' || from !== me.id) return undefined;
    // A milestone's checker: its brief, and only plan_get and plan_gate.
    // A draft's reviewer: its brief, and only plan_get and plan_review.
    const reviewing = reviewerOf(this.plans.state(), channel);
    if (reviewing) return reviewing.status === 'draft' && reviewing.draft ? { tools: this.reviewerTools(reviewing.id), brief: reviewerBrief(reviewing), checker: true } : undefined;
    const checking = checkerOf(this.plans.state(), channel);
    if (checking) {
      if (checking.plan.status !== 'active' || !checking.plan.body || checking.plan.movedTo) return undefined;
      const view = this.pilot.view(checking.plan);
      const m = view.milestones.find((x) => x.milestone.id === checking.milestone);
      return m ? { tools: this.checkerTools(checking.plan.id, m.milestone.id, this.deps.board.myClaude(channel)), brief: checkerBrief(view, m, this.alongPlaces(m)), checker: true } : undefined;
    }
    const chatPlans = this.deps.store.getState().prefs.chatPlans && this.isOwnChat(channel);
    const plan = planForHome(this.plans.state(), channel);
    if (!plan) return chatPlans ? this.openerRun(channel) : undefined;
    const board = this.deps.store.getState().board;
    const view = this.pilot.view(plan);
    const planning = planningBrief(plan, board, this.plans.planningStyle, this.projects(), Boolean(this.deps.newProject));
    const brief = plan.body ? headBrief(view) + planning : planning;
    const tools = this.toolsFor(plan.id, undefined, chain);
    return { tools: chatPlans ? { ...tools, open: () => this.openHere(channel), close: () => this.closeHere(plan.id) } : tools, brief };
  }

  /** Your projects as a plan's agent is told them: their names and main folders. */
  private projects(): readonly PlanProject[] {
    return this.deps.store.getState().projects.filter((p) => p.root && !p.error);
  }

  /** chatPlans: a chat of yours, in a project or in none, whose agent takes Beluga's tools (not a worktree, nor a thread). */
  private isOwnChat(channel: string): boolean {
    if (!channel.startsWith(WS)) return false;
    const id = channel.slice(WS.length);
    const ws = this.deps.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    return Boolean(ws && ws.kind === 'chat' && !ws.thread && !ws.archived && !ws.purpose && (this.deps.takesTools?.(this.deps.board.myClaude(channel).agent?.runtime ?? 'claude') ?? true));
  }

  /** chatPlans, in a chat that is no plan home: plan_open, and plan_get for its earlier plans (read-only). */
  private openerRun(channel: string): { readonly tools: PlanTools; readonly brief: string; readonly opener: true } {
    const earlier = (): readonly Plan[] => plansOfHome(this.plans.state(), channel);
    const refuse = (): never => {
      throw new Error('This chat has no current plan: plan_open starts one');
    };
    return {
      opener: true,
      brief: chatPlanBrief(earlier().length),
      tools: {
        only: ['plan_get', 'plan_open'],
        get: () => earlierPlansText(earlier().map((p) => this.pilot.view(p)), this.projects()),
        write: refuse,
        update: refuse,
        gate: refuse,
        start: async () => refuse(),
        message: refuse,
        open: () => this.openHere(channel),
      },
    };
  }

  /** plan_open: a new draft with this chat as its home, then one turn here that writes it (with the full plan tools). */
  private openHere(channel: string): string {
    const live = planForHome(this.plans.state(), channel);
    if (live && live.status !== 'done') throw new Error(`This chat already has a current plan (“${planTitle(live)}”). Close it with plan_close first`);
    const plan = this.here(channel);
    this.deps.askClaude(WRITE_CHAT_PLAN_PROMPT, channel, false);
    return `Opened a new draft plan (${plan.id}) in this chat. End your turn now. Beluga starts a new turn here with the plan tools, and in that turn you write the plan with plan_write.`;
  }

  /** plan_close: the chat's current plan is closed (kept, read-only). */
  private closeHere(planId: string): string {
    const plan = this.close(planId, this.claude());
    return `Closed the plan “${planTitle(plan)}”. It stays in this chat as a record that you can read but not change. plan_open starts a new plan in this chat.`;
  }

  /** In a task's worktree: the plan it's part of. */
  private workerBrief(issue: Issue): string {
    const hit = planTaskOfIssue(this.plans.state(), issue.id);
    if (!hit || hit.plan.status !== 'active') return '';
    return workerNote(this.pilot.view(hit.plan), hit.task.id);
  }

  /** In a milestone's worktree (its one Claude): the milestone, and the task it's on (for the task tools). */
  private milestoneBrief(channel: string): { readonly brief: string; readonly current?: Issue } | undefined {
    if (!channel.startsWith(WS)) return undefined;
    const wsId = channel.slice(WS.length);
    for (const plan of this.plans.list()) {
      if (plan.status !== 'active' || !plan.body || plan.movedTo) continue;
      const id = Object.keys(plan.runs).find((k) => plan.runs[k]?.agent?.worktree === wsId);
      if (!id) continue;
      const view = this.pilot.view(plan);
      const m = view.milestones.find((x) => x.milestone.id === id);
      if (!m) return undefined;
      const mine = m.tasks.filter((t) => t.issue?.worktrees.includes(wsId));
      const current = mine.find((t) => t.state === 'running' || t.state === 'idle' || t.state === 'asking' || t.state === 'stalled') ?? mine.find((t) => t.state === 'ready');
      return { brief: milestoneNote(view, m, current, this.alongPlaces(m)), ...(current?.issue ? { current: current.issue } : {}) };
    }
    return undefined;
  }

  /** A milestone's worktrees in its other repos (BLG-1184): where they are and its tasks there. */
  private alongPlaces(m: MilestoneView): AlongPlace[] {
    const state = this.deps.store.getState();
    return (m.agent?.along ?? []).flatMap((a) => {
      const ws = state.projects.flatMap((p) => p.workspaces).find((w) => w.id === a.worktree && !w.archived);
      if (!ws) return [];
      const keys = m.tasks.filter((t) => t.issue?.worktrees.includes(a.worktree)).map((t) => t.issue!.key);
      return [{ project: state.projects.find((p) => p.id === a.project)?.name ?? a.project, path: ws.path, ...(a.branch ? { branch: a.branch } : {}), keys }];
    });
  }

  /** A milestone's worktrees elsewhere, by its own worktree (for BoardWork.alsoIn: its agent edits them too). */
  private alongOf(workspaceId: string): readonly string[] {
    for (const plan of this.plans.list()) {
      if (plan.status !== 'active' || plan.movedTo) continue;
      for (const run of Object.values(plan.runs)) if (run?.agent?.worktree === workspaceId && run.agent.along?.length) return run.agent.along.map((a) => a.worktree);
    }
    return [];
  }

  /** A task Claude says is an existing board task (its key): that task, adopted into the plan. */
  private adopt<T extends Partial<TaskInput> & { readonly issue?: string }>(input: T, planId: string): T {
    const t = this.withProject(input);
    if (!t.issue) return t;
    const { issue: key, ...rest } = t;
    const issue = this.deps.board.board.get(key);
    if (!issue) throw new Error(`There's no task ${key} on the board`);
    if (t.project && issue.projectId !== t.project) throw new Error(`${issue.key} runs in another project: give the task that project`);
    if (issue.plan && issue.plan.id !== planId) throw new Error(`${issue.key} is already part of another plan`);
    return { ...rest, project: issue.projectId, issueId: issue.id } as T;
  }

  /** A task's project as given (a name or an id) → its id (BLG-1183); one that isn't here is refused, naming the ones that are. */
  private withProject<T extends Partial<TaskInput>>(t: T): T {
    if (t.project === undefined || t.project === null) return t;
    const ref = t.project.trim().toLowerCase();
    const projects = this.deps.store.getState().projects.filter((p) => p.root);
    const hit = projects.find((p) => p.id.toLowerCase() === ref) ?? projects.find((p) => p.name.toLowerCase() === ref);
    if (!hit) throw new Error(`There's no project “${t.project.slice(0, 80)}” here. Projects: ${projects.map((p) => p.name).join(', ') || 'none'}`);
    return { ...t, project: hit.id };
  }

  /**
   * A milestone's checker: it reads the plan and records its verdict on that milestone, nothing more.
   * The verdict reaches the head Claude as one line; a failed one with the notes, to add the fix tasks.
   */
  private checkerTools(planId: string, milestoneId: string, actor?: Actor): PlanTools {
    const full = this.toolsFor(planId, undefined, undefined, actor);
    const refuse = (): never => {
      throw new Error('You check this milestone: only plan_get and plan_gate are yours here');
    };
    return {
      only: ['plan_get', 'plan_gate'],
      get: full.get,
      write: refuse,
      update: refuse,
      start: async () => refuse(),
      message: refuse,
      gate: (milestone, verdict, notes, checked) => {
        const plan = this.plans.need(planId);
        const m = plan.body?.milestones.find((x) => x.id === milestoneId);
        if (!m) throw new Error('That milestone isn’t in the approved plan any more: nothing to record');
        if (findMilestone([m], milestone) !== m) throw new Error(`milestone: you check “${m.title}” only: call plan_gate again with milestone "${m.id}"`);
        const said = full.gate(m.id, verdict, notes, checked);
        if (!said.startsWith('Recorded')) return said;
        const first = notes.trim().split('\n')[0]!.slice(0, 200);
        const auto = autonomyOf(plan, m) === 'autopilot';
        if (verdict === 'pass') {
          this.deps.store.dispatch({ type: 'system', channel: plan.home, text: `“${m.title}” checked: it passes${auto ? ', and the plan moves on' : '. It’s yours to pass'}. ${first}`, level: 'info' });
          return `${said} Your check is done: end your turn.`;
        }
        this.deps.store.dispatch({ type: 'system', channel: plan.home, text: `“${m.title}” didn’t pass its check: ${first}`, level: 'info' });
        this.deps.askClaude(checkFailedPrompt(m.title, notes, auto), plan.home, false);
        return 'Recorded as failed. The plan’s Claude adds the fix tasks from your notes. Your check is done: end your turn.';
      },
    };
  }

  /**
   * An external agent's tools on one plan. Its changes stay a draft for you, also on autopilot: an
   * agent never gets a plan approved. Its name goes in the plan's history.
   */
  toolsForAgent(planId: string, agent: ExternalActor): PlanTools {
    return { ...this.toolsFor(planId, this.deps.board.agentActor(agent)), only: ['plan_get', 'plan_write', 'plan_update', 'plan_start_task', 'plan_pause'] };
  }

  /** The chat of a plan's started task (its id, or its board key): the worktree it works in. */
  taskChat(planId: string, task: string): string | undefined {
    const hit = allTasks(this.plans.need(planId).body).find((t) => t.task.id === task || (t.task.issueId && answersTo(this.deps.board.board.get(t.task.issueId), task)));
    const issue = hit?.task.issueId ? this.deps.board.board.get(hit.task.issueId) : undefined;
    return issue && !issue.worktreeGone ? issue.worktrees.at(-1) : undefined;
  }

  /** A draft's reviewer: it reads the draft and records what it found, nothing more. */
  private reviewerTools(planId: string): PlanTools {
    const full = this.toolsFor(planId);
    const refuse = (): never => {
      throw new Error('You review this draft: only plan_get and plan_review are yours here');
    };
    return {
      only: ['plan_get', 'plan_review'],
      get: full.get,
      write: refuse,
      update: refuse,
      gate: refuse,
      start: async () => refuse(),
      message: refuse,
      review: (findings) => this.reviewer.record(planId, findings),
    };
  }

  /** `chain`: the chain of the run that has the tools; a message to a task goes on in it, one hop on (BLG-303). */
  /** `actor`: who records a check (a checker's own agent, BLG-982); else your agent. */
  private toolsFor(planId: string, external?: Actor, chain?: () => ChatChain, actor?: Actor): PlanTools {
    const by = (): Actor => external ?? this.claude();
    const plans = this.plans;
    const after = (change: () => Plan): string => {
      const before = plans.need(planId);
      const was = planTitle(before);
      const plan = change();
      this.nameHome(plan, was);
      this.syncHomeTask(plan);
      if (!plan.draft) return 'The plan is unchanged.';
      // What this change left behind, said next to "Saved" (BLG-772).
      const warn = (body: Plan['draft']): string => (body ? warningsText(coherenceWarnings(body, before.draft ?? before.body)) : '');
      // On autopilot, the head Claude's changes to a running plan apply at once (once each task has a project to run in).
      if (!external && plan.body && planAutonomy(plan) === 'autopilot' && !unplaced(plan.draft)) {
        const applied = this.approve(plan.id, this.claude());
        return `Applied at once (the plan runs on autopilot): ${sizeWords(applied.body)}.${warn(applied.body)}`;
      }
      return (plan.body ? `Proposed (${sizeWords(plan.draft)}): the user reviews the changes and applies them.` : `Saved the draft (${sizeWords(plan.draft)}). The user reviews it and clicks Approve; nothing is on the board until then.`) + warn(plan.draft);
    };
    return {
      get: () => describePlan(this.pilot.view(plans.need(planId)), Date.now(), this.projects()) + this.runsOnNames(),
      write: (body: BodyInput) => after(() => plans.writeDraft(planId, { ...body, milestones: body.milestones.map((m) => ({ ...m, tasks: (m.tasks ?? []).map((t) => this.adopt(t, planId)) })) }, by())),
      update: (ops: readonly PlanOp[], reason?: string) =>
        after(() =>
          plans.editDraft(
            planId,
            ops.map((o) => (o.op === 'add_task' ? { ...o, task: this.adopt(o.task, planId) } : o.op === 'update_task' ? { ...o, patch: this.adopt(o.patch, planId) } : o.op === 'add_milestone' ? { ...o, milestone: { ...o.milestone, tasks: (o.milestone.tasks ?? []).map((t) => this.adopt(t, planId)) } } : o)),
            by(),
            reason,
          ),
        ),
      gate: (milestone, verdict, notes, checked) => {
        const plan = plans.need(planId);
        const m = findMilestone(plan.body?.milestones ?? [], milestone);
        if (!m) throw new Error(`milestone: there's no milestone "${milestone.slice(0, 80)}" in the approved plan: use one of its ids (${(plan.body?.milestones ?? []).map((x) => x.id).join(', ')})`);
        // The user passed it while you checked: your verdict isn't needed any more.
        if (plan.runs[m.id]?.passedAt || (plan.merging?.[m.id] && !plan.merging[m.id]!.catchUp)) return 'The user already passed this milestone: nothing to record. Stop checking it and end your turn.';
        plans.recordCheck(planId, m.id, { by: actor ?? this.claude(), verdict, notes, ...(checked?.commit ? { commit: checked.commit } : {}), ...(checked?.worktree ? { worktree: checked.worktree } : {}) });
        this.pilot.schedule();
        const auto = autonomyOf(plan, m) === 'autopilot';
        return verdict === 'pass' ? (auto ? 'Recorded: the milestone passes and the plan moves on.' : 'Recorded: the user passes the milestone.') : 'Recorded as failed. Add the fix tasks with plan_update.';
      },
      // An agent's call: what changes nothing (started already, or Beluga starts it by itself) is said, not refused.
      start: (task) => this.pilot.startForAgent(planId, task, by()),
      message: (task, text, mode = 'queue') => {
        const plan = plans.need(planId);
        const hit = allTasks(plan.body).find((t) => t.task.id === task || (t.task.issueId && answersTo(this.deps.board.board.get(t.task.issueId), task)));
        if (!hit?.task.issueId) throw new Error(`There's no task "${task}" on the board from this plan`);
        const issue = this.deps.board.board.need(hit.task.issueId);
        const w = issue.worktrees.at(-1);
        if (!w || issue.worktreeGone) throw new Error(`${issue.key} hasn't started: nothing to tell yet (start it, or change its brief)`);
        const steer = mode === 'steer';
        const now = chain?.();
        const on = now && (this.deps.sendOn?.(now) ?? { chain: { chainId: now.chainId, hop: now.hop + 1 } });
        if (on && 'refused' in on) throw new Error(`Not sent to ${issue.key}: ${on.refused}`);
        // Shown there as the plan's message, not as yours.
        this.deps.store.dispatch({ type: 'system', channel: `${WS}${w}`, text: `${steer ? 'Urgent, from' : 'From'} the plan’s agent: ${text.trim().slice(0, 2000)}`, level: 'info' });
        const prompt = `${steer ? 'An urgent message' : 'A message'} from the head of the plan “${plan.body?.title ?? ''}” (another agent coordinating the plan, not the user):\n\n${text.trim()}`;
        const id = this.deps.askClaude(prompt, `${WS}${w}`, false, on?.chain);
        if (!steer) return `Queued for the agent working on ${issue.key}: it reads it when its current turn ends (its card shows it waiting; use mode "steer" if it can't wait)`;
        // Steered: in now (interrupting a long command or a dead run), and followed until it's read.
        if (id) this.pilot.steer(planId, hit.task.id, id, prompt);
        return `Steered into ${issue.key}: its agent gets it now (a long command or a stuck turn is interrupted). If it isn't read within 2 minutes, Beluga delivers it again`;
      },
      stop: (task) => {
        const plan = plans.need(planId);
        const hit = allTasks(plan.body).find((t) => t.task.id === task || (t.task.issueId && answersTo(this.deps.board.board.get(t.task.issueId), task)));
        const issue = hit?.task.issueId ? this.deps.board.board.get(hit.task.issueId) : undefined;
        const w = issue?.worktrees.at(-1);
        if (!issue || !w || issue.worktreeGone) throw new Error(`There's no started task "${task}" in this plan`);
        if (!this.deps.stopRun) throw new Error('Stopping isn’t available here');
        this.deps.stopRun(`${WS}${w}`);
        this.deps.store.dispatch({ type: 'system', channel: `${WS}${w}`, text: 'Stopped by the plan’s agent.', level: 'info' });
        return `Stopped the agent working on ${issue.key}. It waits: tell it what to do with plan_message_task, or start it again from the plan`;
      },
      pause: (paused) => {
        plans.setPaused(planId, paused, external ?? this.me());
        this.pilot.schedule();
        return paused ? 'Paused: nothing new starts until the user (or you, when they ask) resumes it' : 'Resumed: ready tasks start again';
      },
      ...(this.deps.newProject && !external
        ? {
            newProject: async (name: string) => {
              plans.open(planId);
              const id = await this.makeProject(name);
              const made = this.projects().find((p) => p.id === id);
              return `Made the project “${made?.name ?? name}”${made ? ` (${made.root})` : ''}: an empty git project, among the user's projects now. Name it in the \`project\` of each task that runs there.`;
            },
          }
        : {}),
    };
  }
}

/**
 * The agent a chat runs on, with its own model, when that isn't your default (agent and model):
 * what a plan made from the chat keeps for its parts. Undefined: the chat is on your default.
 */
export function chatPick(agent: AgentRef, chatModel: string | undefined, yours: AgentRef, yourModel: string | undefined): AgentRef | undefined {
  const model = chatModel ?? agent.model ?? (agent.runtime === yours.runtime ? (yours.model ?? yourModel) : undefined);
  const theirs = yours.model ?? yourModel;
  if (agent.runtime === yours.runtime && agent.label === yours.label && (model ?? '') === (theirs ?? '')) return undefined;
  return { runtime: agent.runtime, label: agent.label, ...(model ? { model } : {}) };
}
