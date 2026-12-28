import { memberOf, openChatBehind, sentinelBehind } from '../factory/sentinel-rule.js';
import { askedByOf } from '../shared/asked-by.js';
import { sentinelOfBotChannel } from './sentinel/bot.js';
import { isSentinelChat } from './sentinel/model.js';
import { asSentinel, markedTools } from './sentinel/acting.js';
import { HERE_ONLY, elsewhere } from './threads/away.js';
import { actingVia, asActingAgent } from './acting-agent.js';
import { writeLockGate } from '../workspaces/plastic-locks.js';
import { runCm } from '../workspaces/plastic.js';
import { type OrchestrateOpts, buildOrchestrateAppend, vetChatRun } from '../agent/orchestrate.js';
import { isWorkChat } from '../shared/chat-work.js';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { AgentBackend, AgentPlace, AgentRunInput, BoardTools, FollowUp, LiveStatus, MacTools, RunProcess, Steer, TerminalLaunch, TerminalSink } from '../agent/types.js';
import { readChatsOnly } from '../agent/ask-run.js';
import { SHARE_CHANGE_TOOLS } from '../agent/share-tools.js';
import { shareToolsFor } from './share-tools.js';
import { WRITE_TOOLS, credentialFileOf, insideFolder, mentionsOnlyDotenv, secretNameIn, writesCode } from '../agent/policy.js';
import { credentialCommandAsk, credentialFileAsk, dotenvAsk } from './secret-ask.js';
import { withAppContext } from '../mcp-apps/domain/app-requests.js';
import { CHROME_MISSING, type ChromeAccess, chromeCard, chromeOffByFlags, chromeStep, elsewhereCard } from '../agent/chrome.js';
import { ChromeAccessBook } from './chrome-access.js';
import { autopilotIn } from './autopilot/model.js';
import { outsideYourHand } from './by-hand.js';
import { type AgentRef, type BodyInput, type BodyOf, CLAUDE_AGENT, type ClaudeAnswer, type ClaudeQuestion, MAX_TEXT, type MessageVia } from '../protocol.js';
import { mcpSignInTools } from './mcp-sign-in.js';
import type { People } from './people.js';
import type { QuestionBroker } from './questions.js';
import { OutsideGrants, editFolderOf, outsideEditTitle } from './outside-edits.js';
import { CHATS_PROJECT } from '../workspaces/manager.js';
import { MOVE_NEW_PROJECT, moveConfirmQuestion, moveConfirmed, movePick, moveQuestion } from './move-question.js';
import { type ShareService, realOf } from './shares.js';
import type { DotenvAccess } from './env-vars.js';
import { confirmPhrase, typedConfirmOk } from '../shared/transfer-policy.js';
import { type Approval, type LogItem, type Store, type TransferAsk, peerName, viaName, viaRequester } from './store.js';
import { type ExternalLookup, externalRequester, isExternalRequester, requesterTrust, type RequesterTrust, trustOf, type TrustLevel } from './trust.js';
import type { NameTask, WorkspaceController } from './workspace-controller.js';
import type { WorkspaceSharing } from './workspace-sharing.js';
import { TurnMoves } from './turn-moves.js';
import { StepBook, importedKey, runKey } from './step-book.js';
import { BeforeRuns } from './before-run.js';
import { Compactor } from './compactor.js';
import { BtwDesk } from './btw.js';
import { SCRATCH_DIR, ensureScratch } from '../workspaces/scratch.js';
import { fixImagePaths } from './answer-images.js';
import { withSentFiles } from './sent-files.js';
import { pastesNamedIn } from './attachments.js';
import { sentFolder } from '../shared/scratch-dir.js';
import { isImportedItem } from '../agent/transcript.js';
import { PHONE_LOOK_TOOLS } from '../agent/phone-tools.js';
import type { StepPage, StepRecord } from '../shared/steps.js';
import type { CommandTimes } from './command-times.js';
import { READS_AFTER_STEP, STEERED_IN, STOPPING_FOR, TAKEN_BACK } from '../shared/claude-notices.js';
import { span } from '../shared/clock.js';
import { TERM_BUSY } from '../shared/terminal-keys.js';
import { RunFailedError, decodeFailure, midStepNote, midStepStop, ranOn } from '../shared/run-failure.js';
import type { RanOn } from '../shared/factory.js';
import { answeredBy } from '../shared/fable-limit.js';
import { e2eLockedIn, keepsRunning, mayLeaveProcesses } from '../workspaces/test-procs.js';
import { keysChangedNote, sameVars, varsChange } from './run-vars.js';
import { belugaEnvBoth } from './beluga-env.js';
import { planForHome } from './plans/model.js';
import { findIssue } from './board/model.js';
import { explainTaskMentions } from '../shared/task-refs.js';
import { HostChatLinks, type RunChain } from './chat-links/host.js';
import type { RunView, RunViews } from './chat-links/run-view.js';
import type { ChatSendService, Delivered } from './chat-links/service.js';
import { parseChatRef } from '../shared/chat-ref.js';
import { explainWorktreeRefs } from '../shared/worktree-refs.js';
import { ASSISTANT_TITLE, isAssistant, YOUR_COMPUTER } from '../shared/assistant.js';
import { type SlotWait, clampParallelRuns } from '../shared/run-slots.js';
import type { FactoryQueue } from '../factory/queue.js';
import type { NightRun } from '../factory/unattended.js';
import type { LocalRun } from '../factory/local-run.js';
import { LOCAL_AGENT_PREFIX, LOCAL_RUNTIME } from '../shared/local-endpoints.js';
import { localSpeaker } from '../shared/agent-label.js';
import { fallbackFor } from '../shared/runtime-fallbacks.js';
import { agentForAsk } from './gateway/serve.js';
import { type ActingRun, actingRun, asActingRun } from './acting-run.js';
import type { ActsKept } from '../factory/acts-book.js';
import { NOBODY, currentAsker, fromMachine, runAsAsker } from './client-context.js';
import type { AskCard } from '../machines/factory-asks.js';
import { goesOnFor, takeGoesOn } from '../factory/member-turn.js';
import { buildPreviewAppend } from '../agent/preview-prompt.js';
import type { PreviewTools } from '../agent/types.js';
import type { DrawRequest } from '../preview/check.js';
import { findWorkspace } from '../shared/preview/where.js';

/**
 * A run's preview check, in `root` (this conversation's folder), or in the worktree a block names
 * (`in: …`: a thread's, or one Your Mac started; `where` finds it among this Mac's projects). The
 * previews and the check load the first time it's used.
 */
function previewToolsFor(root: string, pictures: string | undefined, draw: ((frame: DrawRequest) => Promise<unknown>) | undefined, where: (name: string) => string | undefined): PreviewTools {
  return {
    check: async (block) => {
      const [{ checkPreview }, { previews }, { ensureScratch }, { problem }] = await Promise.all([import('../preview/check.js'), import('../preview/manager.js'), import('../workspaces/scratch.js'), import('../shared/preview/opened.js')]);
      // A folder's pictures: its run's scratch folder, else the folder's own (a main folder's chat,
      // a named worktree), as the chat's own preview pictures use (ipc/preview-handlers.ts).
      const scratchOf = (dir: string): Promise<string | undefined> => ensureScratch(dir).then((s) => (s ? path.join(s, 'previews') : undefined));
      const dir = pictures ?? (await scratchOf(root));
      return checkPreview(block, {
        open: (spec, within) => {
          const at = within ? where(within) : root;
          return at ? previews().open(at, spec) : Promise.resolve(problem('missing', `There’s no worktree called ${within}`, 'Name it by its thread’s id or its worktree’s name.'));
        },
        picturesIn: async (within) => {
          const at = where(within);
          return at ? scratchOf(at) : undefined;
        },
        ...(draw ? { draw } : {}),
        ...(dir ? { pictures: dir } : {}),
      });
    },
  };
}
import { buildWritingStyleAppend } from '../shared/writing-style.js';
import { experimentOn } from '../shared/experiments.js';
import { BELUGA_ASKER, oldTaskRunNotice } from '../shared/task-run-notice.js';
import { worktreeAddTargets } from '../agent/worktree-add.js';
import type { RunModel } from '../agent/runtime/reads-pictures.js';
import { SHELL_LIMIT_MS } from '../agent/runtime/types.js';

/** How an external agent's message goes in, and what happened to it. */
export type ExternalSendMode = 'auto' | 'queue' | 'steer' | 'restart';
export type ExternalDelivery = 'started' | 'queued' | 'steered' | 'restarted' | 'denied' | 'not_interruptible';
/** What an external agent's interrupt did. `not_yours`: the run is someone else's and goes on. */
export type ExternalInterrupt = 'stopped' | 'no_active_run' | 'not_yours';

export interface AgentHostDeps {
  readonly store: Store;
  readonly selfId: () => string;
  readonly send: (body: BodyInput, opts?: { to?: string; keep?: boolean }) => boolean;
  readonly agent?: () => AgentBackend | undefined;
  /** Which agent this Mac runs (named on its run events; default: Claude). */
  /** The agent that runs in `channel` (its place's pick, else your default; BLG-448). */
  readonly agentRef?: (channel?: string) => AgentRef;
  /** That agent with the model its run there is really on (core/subscriptions.ts). */
  readonly runsAs?: (channel: string, agent: AgentRef) => AgentRef;
  /** The agents your card lists: a friend's room ask may name one of those (BLG-520). */
  readonly agents?: () => readonly AgentRef[];
  /** Whether this Mac runs that agent now (unset: only your default). */
  readonly runsAgent?: (agent: AgentRef) => boolean;
  /** The backend for one of your agents' runtimes (unset: your default's for every run). */
  readonly backendFor?: (runtime: string) => AgentBackend | undefined;
  readonly shares: ShareService;
  readonly sharing: WorkspaceSharing;
  readonly people: People;
  readonly questions: QuestionBroker;
  readonly workspaces?: WorkspaceController;
  readonly toast: (text: string, level?: 'info' | 'success' | 'warn' | 'error') => void;
  readonly system: (text: string, level?: 'info' | 'warn' | 'error') => void;
  readonly approvalTimeoutMs: () => number;
  /**
   * Nobody can answer in this conversation, ever: a run on a factory that covers for a computer that is
   * off (factory/cover-here.ts). `what`: something there needs a yes now, so it is a no at once.
   */
  readonly nobodyAt?: (channel: string, what?: string) => boolean;
  /** How long a run may go on after its chat got a worktree (tests; unset: MOVED_GRACE_MS). */
  readonly movedGraceMs?: number;
  readonly refreshUsage: () => Promise<void>;
  /** People invited by link to edit: their Claude edits files in that folder without asking (commands still ask). */
  readonly canEditIn?: (peerId: string, channel: string) => boolean;
  /** Your environment variables for a run there (see env-vars.ts). */
  readonly envFor?: (channel: string, dir?: string) => Record<string, string>;
  /** Whether your own Claude may read .env files there without asking, and remembering when you said always (env-vars.ts). */
  readonly dotenvAccess?: DotenvAccess;
  /** Claude in Chrome's Always for a project and your answers (default: ~/.beluga/chrome-access.json). */
  readonly chromeAccess?: ChromeAccessBook;
  /** Stop the test runs a worktree's Claude started and left behind (see workspaces/test-procs.ts). */
  readonly stopTests?: (dir: string) => Promise<unknown>;
  /** A short worktree name for a task (a small model names it). */
  readonly nameTask?: NameTask;
  /** Where the details of Claude's steps are kept (default: in memory only). */
  readonly steps?: StepBook;
  /** How long slow commands took per project, so a rerun shows a filling bar (BLG-1378). */
  readonly commandTimes?: CommandTimes;
  /** Guests invited into one project only (not the whole room). */
  readonly isGuest?: (peerId: string) => boolean;
  /** The task board for a run in this conversation (your own runs): its tools and the task's brief. */
  readonly board?: (channel: string, from: string, opts: { readonly plan: boolean; readonly friend?: import('./board/work.js').BoardFriend }) => import('./board/work.js').RunBoard | undefined;
  /** The Sentinel chat (core/sentinel/chat.ts, your own runs): where its Claude runs, its own folder and session. */
  readonly sentinelChat?: (channel: string, from: string) => AgentPlace | undefined;
  /** What is picked in a Sentinel chat's message box, and a message there with the recent conversation its agent can't read. */
  readonly sentinelPicks?: { readonly agentIn: (channel: string) => AgentRef | undefined; readonly withCarry: (channel: string, message: string, requestId?: string) => string };
  /** Your shared folders, for the agent's share tools (core/share-tools.ts). */
  readonly shareFolders?: () => import('./share-tools.js').ShareFolderOps | undefined;
  /** Sentinels (your own runs): their tools, and a sentinel run's brief in its Claude step's conversation (core/sentinel). */
  /** `member`: on a factory, whose message this turn answers. `starts`: this run may start threads and tasks, for that chat (Work and Ship access). */
  /** Beluga itself as tools, for a sentinel (external/service.ts insideTools). */
  readonly appTools?: (app: NonNullable<import('./sentinel/sentinels.js').RunSentinel['app']>) => import('../agent/app-tools.js').AppTools | undefined;
  readonly sentinel?: (channel: string, from: string, member: string | undefined, requestId: string) => (Pick<import('./sentinel/sentinels.js').RunSentinel, 'mark' | 'unasked' | 'onlyLooks' | 'app' | 'stepFolder' | 'whaleFolder'> & { readonly tools: import('../agent/types.js').SentinelTools; readonly dashboard?: import('../agent/types.js').DashboardTools; readonly brief: string; readonly inRun: boolean; readonly access?: import('./sentinel/model.js').Access; readonly starts?: { readonly channel: string }; readonly covered?: true }) | undefined;
  /** How much a request may do in a sentinel's chat, or one that is a sentinel's work (Sentinels.rightsOf); none: a chat like any other. */
  readonly sentinelRights?: (channel: string, requestId: string) => number | undefined;
  /** A plan's home conversation (your own runs): its plan tools and what Claude is told about the plan (core/plans). */
  readonly plans?: (channel: string, from: string, chain?: () => import('../agent/types.js').ChatChain) => { readonly tools?: import('../agent/types.js').PlanTools; readonly brief?: string; readonly checker?: boolean; readonly opener?: boolean } | undefined;
  /** Child threads (core/threads): their tools, bound to this chat. Your own runs only, with the flag on (see runAgent). */
  /** `acts`: on a factory, whom the run acts for. `run`: a sentinel's run starts them for its own chat (`channel`). */
  readonly threads?: (channel: string, acts: () => string | undefined, view?: RunView, run?: import('./threads/service.js').ThreadRunOptions) => import('../agent/types.js').ThreadTools | undefined;
  /** Beluga controls itself (core/chat-links/self-control.ts): merge a worktree, Full Autopilot. Runs you asked for only (see runAgent). */
  readonly selfControl?: (channel: string, view?: RunView) => import('./chat-links/self-control.js').SelfControl | undefined;
  /** On a factory: what a run may see and do, by the member it acts for (none elsewhere: a run of yours sees all of yours). */
  readonly runView?: RunViews;
  /** On a factory: whom the last run in each chat acted for, kept over a restart (factory/acts-book.ts). */
  readonly actsKept?: ActsKept;
  /** Bring an archived chat of yours back, for a message your agent sends it; throws why when it stays archived. */
  readonly restoreChat?: (workspaceId: string) => Promise<void>;
  /** The factories you're in, for your own agent's chat tools (factory/chats-there.ts). */
  readonly factoryChats?: import('./chat-links/factories.js').FactoryChats;
  /** Settle a chat when the run that asks ends (core/triage); throws why it can't. */
  readonly settleAfterRun?: (channel: string, by: { readonly run: string; readonly turn: string }) => void;
  /** MCP Apps (Settings › Advanced › Experimental): what apps in this conversation told the model since its last turn, taken by this one. */
  readonly appContext?: (channel: string) => ReadonlyArray<{ readonly app: string; readonly text: string }>;
  /**
   * "Your Mac" (core/assistant), your own runs in its conversation: where it runs, its tools, what Claude is told.
   * `threadsBrief`: what Claude is told in a run with the thread tools (project work goes to a thread), when it differs.
   */
  readonly assistant?: (channel: string, from: string) => { readonly place: AgentPlace; readonly tools: MacTools; readonly brief: string; readonly threadsBrief?: string; readonly ask?: true } | undefined;
  /** A chat with no project: Your Mac's tools and brief, in its own place (core/assistant). */
  readonly plainChatMac?: (channel: string, from: string) => { readonly tools: MacTools; readonly brief: string; readonly threadsBrief?: string } | undefined;
  /** Your own agent asked in a friend's worktree (your "@claude" there): where it runs here, and what it's told about theirs. */
  readonly guestRun?: (channel: string, from: string) => { readonly place: AgentPlace; readonly brief: string } | undefined;
  /** Open a web page on your screen: an MCP sign-in your own run starts (core/mcp-sign-in.ts). */
  readonly openPage?: (url: string) => Promise<void>;
  /** Draw a live preview off screen in the Mac window: your own runs check a preview before they show it (preview/check.ts). */
  readonly drawPreview?: (frame: import('../preview/check.js').DrawRequest) => Promise<unknown>;
  /** The notes of calls you were in (core/calls, BLG-715), as tools for your own runs. */
  readonly callNotes?: () => import('../agent/types.js').CallNotesTools | undefined;
  /** Your phone (core/phone, BLG-150), your own runs: tools to act on it, saving screenshots in `scratchDir`. `env` lets Bash use adb/scrcpy (BLG-174). */
  readonly phone?: (scratchDir?: string) => { readonly tools: import('../agent/types.js').PhoneTools; readonly brief: string; readonly env?: Record<string, string> } | undefined;
  /** How freely Claude may use the phone now (off · ask · use · full), for the owner-approval gate. */
  /** Your own worktree runs: the project's setup, and Claude's tool to correct it (core/workbench). */
  readonly setup?: (channel: string) => import('../agent/types.js').SetupTools | undefined;
  /** An external agent's run starts in this conversation. */
  readonly externalRuns?: (channel: string) => void;
  readonly phoneUse?: () => 'off' | 'ask' | 'use' | 'full';
  /** The agent's own terminal is driving this conversation now (BLG-534): the chat waits until you take over. */
  readonly terminalDriving?: (channel: string) => boolean;
  /** An answer's pictures from this computer, made visible to the others who read it there (core/answer-images.ts). */
  readonly shareImages?: (text: string, channel: string, requester: string) => string;
}

/** File tools an Edit guest may use without asking, and the input naming their file. */
const GUEST_FILE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookEdit: ['notebook_path'],
  Glob: ['path'],
  Grep: ['path'],
  LS: ['path'],
};

/** The real location of `target`, or of its nearest existing parent (a file about to be written). */
function realOrParent(target: string): string {
  let dir = target;
  for (;;) {
    try {
      return path.join(realpathSync(dir), path.relative(dir, target));
    } catch {
      const up = path.dirname(dir);
      if (up === dir) return target;
      dir = up;
    }
  }
}

/**
 * An Edit guest's tool call that may run without asking: a file tool whose file (after following
 * symlinks) is inside `cwd`. Shell commands, the web, room tools and everything else ask you:
 * a command can reach anywhere, whatever its arguments look like.
 */
export function toolInside(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
  const fields = GUEST_FILE_TOOLS[toolName];
  if (!fields) return false;
  const root = realOrParent(path.resolve(cwd));
  const raw = fields.map((f) => input[f]).find((v) => typeof v === 'string' && v);
  if (typeof input.pattern === 'string' && /(^|\/)\.\.(\/|$)/.test(input.pattern)) return false;
  const target = realOrParent(path.resolve(cwd, typeof raw === 'string' ? raw : '.'));
  return target === root || target.startsWith(root + path.sep);
}

const MAX_PENDING_APPROVALS = 20;

/** How you answered an approval. 'project': always, for this project (a secret's approvals only). */
/** What git and gh say without a GitHub sign-in. */
const NO_GITHUB = /could not read Username for 'https:\/\/github\.com|please run: +gh auth login|Authentication failed for 'https:\/\/github\.com/;

export type ApprovalAnswer = 'yes' | 'no' | 'always' | 'project' | 'message';
/** Tools that only read the file they name (a secret's approval says "read", not "change"). */
const READS_FILE = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const MAX_APPROVALS_PER_PERSON = 3;
const SEEN_REQUESTS = 1000;
/** Requests still going whose agent label is kept: more than this can't be going at once. */
const REQUEST_VIA_KEPT = 500;
const CONTEXT_LINES = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Requests one person may have waiting for your Claude at once. */
const MAX_QUEUED_PER_PERSON = 10;
/** A suggested next message is a few words; anything much longer isn't one. */
const MAX_SUGGESTION = 500;

/** A message waiting in a conversation. `askTo`: who gets Claude's questions. `compact`: not a message but compacting the conversation (Compact now, /compact). */
interface Waiting {
  from: string;
  body: BodyOf<'agent_request'>;
  urgent?: boolean;
  askTo?: string;
  compact?: boolean;
}

/** On a factory (factory/runs-here.ts): whose message is next, or none's and whose run it goes on with → whose turn it is now. */
type NextTurn = (channel: string, member: string | undefined, goesOn?: string) => string | undefined;

/** The queue for one conversation (the room, or a workspace). */
interface Lane {
  readonly channel: string;
  waiting: Waiting[];
  pumping: boolean;
  current?: AbortController;
  /** The request the current run is for (with its controller: a compaction after it isn't it). */
  currentRequest?: { readonly id: string; readonly controller: AbortController };
  interruptedBy?: string;
  /** Why the current run was stopped for a newer message, when there's more to say (see rush). */
  interruptNote?: string;
  /** Set while you stop the current run here (see stopRun), so it says who stopped it. */
  stopping?: boolean;
  /** Why the last run's tool call was cut off: told to the agent at the start of its next run here. */
  cutStep?: string;
  /** Who started the current run. */
  runFrom?: string;
  /** On a factory: the member whose own message the current run answers, and nobody else's (see memberRun). */
  runMember?: string;
  /**
   * On a factory: the member the run here (or the last one) acts for, whose chats its tools reach. Wider
   * than runMember: a message that a member's agent sent acts for that member too (see actsFor). An object
   * of the run's own, so that its tools never read the member of the run after it.
   */
  acts?: ActingRun;
  /** On a factory: whose account the current run (or the last one) is on, whoever joined it since ('' the factory's own). */
  turnOf?: string;
  /** The member whose message started the current run (none: a sentinel's step, a run that goes on). */
  startedBy?: string | undefined;
  /** What the current run works with: its runtime, and the endpoint of a factory item on a local model (see runModel). */
  runOn?: Pick<RunModel, 'runtime' | 'target'>;
  /** The folder the current run works in (its commands' times are kept for that project, BLG-1378). */
  runCwd?: string;
  /** The external agent that asked for the current run, which is yours (see agentOf). */
  runAgent?: string;
  /** The current run has the plan's tools (BLG-773): one started before the conversation had a plan never takes your messages in. */
  runPlanTools?: boolean;
  /** In a sentinel's chat: what the current run may do (deps.sentinelRights). A request with less to say never joins it. */
  runRights?: number;
  /** This chat's own keys as the current run got them, and whether it takes changes to them (BLG-1737). */
  runKeys?: Readonly<Record<string, string>>;
  liveVars?: boolean;
  /** Set while the run has answered but waits on background agents: messages go straight in. */
  followUps?: (followUp: FollowUp) => boolean;
  /** Set while a run of Claude's works here: your urgent messages steer it (see steer). */
  steer?: Steer;
  /** Set while a steer interrupts the current run: the next steer waits for it (see rush). */
  interrupting?: Promise<void>;
  /** Your messages steered into the running turn that Claude hasn't read yet, by request (Send now: see steerNow; Cancel: see cancelSteer). */
  steered?: Map<string, { readonly followUp: FollowUp; readonly item: Waiting }>;
  /**
   * The last run failed (a usage limit, a crash): what waits here stays waiting, in order, until
   * you go on (Continue, or any message of yours) or Beluga resumes it (see shared/run-failure.ts).
   */
  held?: boolean;
  /** The chain of the current run, or of the last one (see RunChain). */
  chain?: RunChain;
  /** The request the open run answers now: its own, or a later message's with a turn of its own in it. */
  turn?: { id: string };
  /**
   * Later messages with a turn of their own in the open run, started and not answered yet: how
   * each card ends. When the run ends first (Stop, a crash), they end with it (see runAgent).
   */
  openTurns?: Map<string, (reason: string) => void>;
  /** The slot wait its first message's card shows now ("requestId running/limit"), so it's said once (see pump). */
  slotNoted?: string;
  /** Where what you send the current run goes (see withSentFiles): your own run with a scratch folder only. */
  sent?: SentPlace;
  /** Your own run: the long pastes its messages named, which it may Read (BLG-1248, policy.ts PolicyContext.pastes). */
  pastes?: Set<string>;
}

/** A conversation's folder and, from its root, the folder copies of what you send it go in. */
interface SentPlace {
  readonly root: string;
  readonly rel: string;
}

/** A tool running at least this long: a steer interrupts it instead of waiting for Claude's next step. */
const STEER_WAIT_MS = 20_000;
/** A run silent this long with no tool running (stuck in a step): a steer interrupts it. */
const STEER_QUIET_MS = 60_000;
/** A run silent this long with no tool running (and not thinking): dead; a steer starts a fresh turn instead. */
const DEAD_RUN_MS = 5 * 60_000;
/**
 * A stopped run that hasn't ended after this long has its Claude Code killed. Stopped for a newer
 * message (a steer or a dead run), it's then left behind so that message can start.
 */
const ABORT_GRACE_MS = 5_000;
/** After work_in_project made a worktree, how long the runtime has to end its turn itself before Beluga stops the run. */
const MOVED_GRACE_MS = 20_000;
/** How long a run whose Claude Code exited gets to end on its own (its error, with stderr) before it's closed out. */
export const EXIT_GRACE_MS = 3_000;
/** How long quitting waits for stopped runs to end before the last save (see abort). */
const QUIT_SETTLE_MS = 2_000;
/** Said when a run that wouldn't take an interrupt was stopped for your message. */
/** A message in a conversation its terminal is driving (BLG-534). */
export const TERMINAL_DRIVING = 'The terminal is driving this conversation: type there, or Take over to talk here.';
const STOPPED_FOR_YOU = 'Your agent didn’t stop when asked, so its run was stopped for your message';
/** Why a tool call stopped when Beluga didn't stop it: Claude Code or the system did, and gave no reason. */
const UNKNOWN_CUT = 'Unknown: Beluga didn’t stop it, and the tool gave no reason';
/** Why a tool call stopped when Beluga quit or restarted while it ran. */
const RESTART_CUT = 'Beluga restarted while it ran';
/** Said when an agent that can't read a message mid-turn (OpenCode) had its turn stopped to read yours. */
const STOPPED_TO_READ = 'Stopped to read your message';
/** A later message's turn still open when its run ended with an answer: it gets no answer of its own. */
export const RUN_ENDED_FIRST = 'The agent’s run ended before it answered this message';


/**
 * How a steer reaches Claude now, from what its run is doing: into the running turn when Claude
 * will soon be at its next step; interrupt the turn when a tool has run long (a test suite) or
 * the run went quiet; a fresh turn when the run looks dead. No status (an older backend): steer.
 */
export function planSteer(status: LiveStatus | undefined, now: number): { kind: 'steer' } | { kind: 'interrupt' | 'restart'; note: string } {
  if (!status) return { kind: 'steer' };
  if (status.alive === false) return { kind: 'restart', note: 'The agent’s run had ended without finishing: started over with your message' };
  if (status.between) return { kind: 'steer' };
  if (status.tool) {
    const ran = now - status.tool.since;
    return ran < STEER_WAIT_MS ? { kind: 'steer' } : { kind: 'interrupt', note: `Interrupted: ${status.tool.label} (${span(ran)}) to read your message` };
  }
  const quiet = now - status.lastEventAt;
  // Thinking is Claude at work (its process still runs): interrupted, never taken for dead.
  if (quiet >= DEAD_RUN_MS && !status.thinking) return { kind: 'restart', note: `The agent had gone quiet for ${span(quiet)}: stopped to start over with your message` };
  if (quiet >= STEER_QUIET_MS) return { kind: 'interrupt', note: `Interrupted: the agent was ${status.thinking ? 'thinking' : 'quiet'} for ${span(quiet)}; reading your message` };
  return { kind: 'steer' };
}

/** A place without its questions-only rule (a plan's own conversation: see runAgent). */
function withoutAskOnly<T extends { readonly askOnly?: unknown }>(place: T): T {
  const { askOnly: _askOnly, ...rest } = place;
  return rest as T;
}

/** How a factory item's local run is said in its chat: the factory and its model ("Lucebox · Qwen3.8 Flash Next"), run by Claude Code (the 'local' runtime), Codex or OpenCode. */
export function localRunAgent(local: LocalRun, factory: string | undefined): AgentRef {
  const value = local.runtime === LOCAL_RUNTIME ? local.target.model : `${LOCAL_AGENT_PREFIX}${local.target.model}`;
  return { runtime: local.runtime, model: value.slice(0, 64), label: localSpeaker(factory, local.target.model) };
}

/** A place whose run goes to a factory's local model (see runAgent): its agent is that runtime, on that model. */
function onLocal<T extends { readonly agent?: AgentRef }>(place: T | undefined, local: LocalRun | undefined): T | undefined {
  if (!place || !local) return place;
  return { ...place, agent: { runtime: local.runtime, model: local.target.model, label: local.target.model } };
}

/** The board in a sentinel's run, or a turn of it that only looks: no archive, delete or move, and a start only for one that may, which reports to its own chat (see runAgent). */
function runTools(tools: BoardTools, forChat: string | undefined): BoardTools {
  const start: BoardTools['start'] = forChat
    ? (key, o) => tools.start(key, { ...o, forChat })
    : () => Promise.reject(new Error('This only looks: leave the task in Ready for the user to Start. A whale starts tasks itself in its runs, with Work access'));
  return { ...withoutRemoving(tools), start };
}

/** The board in a Sentinel chat: a task started on another place tells that chat how it went, as one started here does. */
const tellsChat = (tools: BoardTools, forChat: string): BoardTools => ({ ...tools, start: (key, o) => tools.start(key, { ...o, forChat }) });

/** The board in a turn of a sentinel's nobody asked for: what it starts, it starts on this computer. */
function hereOnly(tools: BoardTools): BoardTools {
  return { ...tools, start: (key, o) => (elsewhere(o?.place) ? Promise.reject(new Error(HERE_ONLY)) : tools.start(key, o)) };
}

/** The board without archiving or deleting tasks. */
function withoutRemoving(tools: BoardTools): BoardTools {
  const { archive: _archive, remove: _remove, moveTo: _moveTo, ...rest } = tools;
  return rest;
}


const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The names of a chat's own variables (keys pasted into it, BLG-965), for its run's instructions. */
function chatVarsOf(byWorktree: Readonly<Record<string, readonly string[]>> | undefined, channel: string): { chatVars?: readonly string[] } {
  const names = channel.startsWith('ws:') ? byWorktree?.[channel.slice(3)] : undefined;
  return names?.length ? { chatVars: names } : {};
}

/** Who a Chrome card says wants your Chrome (agent/chrome.ts). */
function chromeAsker(own: boolean, external: string | undefined, requesterName: string, sentinelRun: boolean | undefined): string {
  if (external) return `${external}, your external agent,`;
  if (sentinelRun) return 'Your agent (in a whale’s run)';
  return own ? 'Your agent' : `Your agent (working for ${requesterName})`;
}

/**
 * Your Claude serving requests (yours and other people's): who may use it, the queue, the
 * approvals you're asked for, running it in the right place with the right model, and
 * reporting what it does to everyone who should see it.
 */
export class AgentHost {
  private externalLookup: ExternalLookup = () => undefined;
  /** Waiting cards for an external agent's tool call (external/launch.ts), not for a step of its run. */
  private readonly callCards = new Set<string>();
  /** The conversation whose run started last: only a fallback, each run's tools post to their own (agent-bridge.ts). */
  currentChannel = 'room';
  private readonly approvals = new Map<string, (answer: ApprovalAnswer) => void>();
  /** Setup cards that Full Autopilot's stand-in may allow (Approval.ownSetup): whether it still may, asked as it says yes. */
  private readonly ownSetups = new Map<string, () => boolean>();
  private readonly alwaysTools = new Set<string>();
  /** Always on an edit outside the shared folders: one requester, one folder (BLG-1244). */
  private readonly outsideGrants = new OutsideGrants();
  /** Requests you sent from a screen yourself (core/by-hand.ts): their runs use Claude in Chrome as usual. */
  private readonly yourRequests = new Set<string>();
  /** Requests Beluga itself sends your agent (a task-run notice, BLG-1258): their prompt names Beluga, not you. */
  private readonly belugaRequests = new Set<string>();
  /** "person:project" pairs you said Always to (this session). */
  private readonly alwaysProjects = new Set<string>();
  /** Claude in Chrome: the projects you said Always for, and your last answers (Settings › People & access). */
  readonly chromeAccess: ChromeAccessBook;
  /**
   * One queue per conversation: each workspace's Claude works on its own, at the same time as
   * the others, while messages within one conversation run in order (urgent ones jump the line).
   */
  private readonly lanes = new Map<string, Lane>();
  /** Worktrees whose Claude ran something that may have started test processes since they were last stopped. */
  private readonly testRuns = new Set<string>();
  /** A chat whose last run's time limit stopped background commands (B2-161): its agent hears so in its next turn. */
  private readonly shellsStoppedNote = new Map<string, string>();
  /** Runs holding one of the slots for working at once (prefs.parallelRuns; see pump). */
  private running = 0;
  /** On a factory: its queue (factory/queue.ts). */
  private factoryQueue?: FactoryQueue;
  /** On a factory: the run's owner's git and GitHub environment. */
  private nextTurn?: NextTurn;
  private ranOn?: (channel: string) => RanOn | undefined;
  private ownerEnv?: (channel: string) => Readonly<Record<string, string>> | undefined;
  /** Each chat's keys as its agent last heard of them (see keysNote). */
  private readonly toldKeys = new Map<string, Readonly<Record<string, string>>>();
  /** On a factory: what a conversation's next run is told once (its .env files: factory/env-waits.ts). */
  private runNote?: (channel: string) => string | undefined;
  private noGitHub?: (channel: string) => void;
  /** On a factory: a conversation's run when its item runs unattended (factory/unattended.ts, BLG-1541). */
  private nightOf?: (channel: string, cwd: string | undefined) => NightRun | undefined;
  /** On a factory: a conversation's run when its item runs on a local model (factory/local-run.ts). */
  private localRunOf?: (channel: string) => LocalRun | undefined;
  /** Looks at what a local model's server runs now, before a run there reads localRunOf. */
  private lookBefore?: (channel: string) => Promise<void>;
  /** klaud is quitting (see abort): nothing waiting starts. */
  private quitting = false;
  /** Approvals waiting per person, so one person can't crowd out everyone else's. */
  private readonly approvalsBy = new Map<string, number>();
  private readonly seenRequests: string[] = [];
  /** Requests your app made from another computer, driving this one (BLG-803): their runs are told so. */
  private readonly remoteRequests = new Set<string>();
  /** On a factory: the member whose own message a request is (see markYours), or whose turn it goes on with. */
  private readonly requestMembers = new Map<string, string>();
  /** On a factory: the member a request no member wrote acts for (undefined: none), as noted when it was sent (see noteActs). `cause`: only who set it going. */
  private readonly requestActs = new Map<string, { readonly member: string | undefined; readonly cause?: true }>();
  /** On a factory: the run that each request went to, for whom it acted (see actedFor). */
  private readonly runActs = new Map<string, ActingRun>();
  /** Members' names by their id, as their link's certificate gave them. */
  private readonly memberNames = new Map<string, string>();
  /** Each run's working folder, by request: a picture its answer names by a wrong path is looked for there (BLG-1299). */
  private readonly runFolders = new Map<string, string>();
  /** Requests already given to Claude under their own id (a retry gets a fresh one: ids are unique in its transcript). */
  private readonly promptIds = new Set<string>();
  /** Tool approvals waiting → the conversation whose run asked for them. */
  private readonly toolApprovals = new Map<string, string>();
  /**
   * Room asks that named an agent (BLG-520), by request id: the one that runs (its events name it),
   * and, until the first event has said it, why it isn't the one named.
   */
  private readonly named = new Map<string, { readonly agent: AgentRef; fallback?: string }>();
  /** Conversations where another model answers for the one picked (see standIn). */
  private readonly standIns = new Map<string, string>();
  /** The agent behind a friend's request (`<from>:<request id>`), until its final event: every event of it says so. */
  private readonly requestVia = new Map<string, MessageVia>();
  /** Turns in friends' chats waiting for their answer (runChat), by request id. */
  private readonly chatWaiters = new Map<string, { resolve: (text: string) => void; reject: (err: Error) => void; onStep?: (step: string) => void }>();
  /** What Beluga did for a message before its run (a project brought here), by request: its agent reads it with the message. */
  private readonly notes = new Map<string, string>();
  /** Waiting for a conversation's current run to end (see idle). */
  private readonly idleWaiters = new Map<string, Array<() => void>>();
  /** Final agent events that could not be sent while disconnected. */
  private outbox: Array<{ body: BodyInput; opts: { to?: string; keep?: boolean } }> = [];

  /** Every step of your Claude's runs in detail, for the screens on this computer (see step-book.ts). */
  readonly steps: StepBook;
  /** Your messages whose worktree is still being made: their card's first step (see before-run.ts). */
  readonly beforeRuns: BeforeRuns;
  /** Compacting conversations, by hand or when they're nearly full (see compactor.ts). */
  private readonly compactor: Compactor;
  /** Side questions (/btw), answered beside conversations (see btw.ts). */
  readonly btw: BtwDesk;
  /** Chat links (core/chat-links/host.ts): the one seam to messages, chains and tools between chats. */
  private readonly links: HostChatLinks;

  constructor(private readonly deps: AgentHostDeps) {
    this.steps = deps.steps ?? new StepBook();
    this.chromeAccess = deps.chromeAccess ?? new ChromeAccessBook();
    this.beforeRuns = new BeforeRuns({ emit: (requestId, event, text, channel) => this.emitAgent(requestId, this.selfId, event, text, channel), put: (requestId, record) => this.steps.put(runKey(requestId), record) });
    this.compactor = new Compactor({
      store: deps.store,
      agent: () => this.agent,
      place: (channel) => this.deps.workspaces?.place(channel),
      emit: (requestId, kind, text, channel) => this.emitAgent(requestId, this.selfId, kind, text, channel),
      requesterName: () => peerName(this.store.getState(), this.selfId),
      modelFor: (place) => this.modelFor(place?.model, place?.agent, place?.effort),
    });
    this.links = new HostChatLinks({
      store: deps.store,
      selfId: () => this.selfId,
      sharing: deps.sharing,
      ...(deps.agentRef ? { agentRef: deps.agentRef } : {}),
      ...(deps.terminalDriving ? { terminalDriving: deps.terminalDriving } : {}),
      load: (channel) => void (channel.startsWith('ws:') && deps.workspaces?.ensureLoaded(channel.slice(3))),
      ...(deps.restoreChat ? { restore: deps.restoreChat } : {}),
      ...(deps.factoryChats ? { factories: deps.factoryChats } : {}),
      history: (channel) => (channel.startsWith('ws:') ? deps.workspaces?.savedHistory(channel.slice(3)) : undefined),
      queuedFromChats: (channel) => this.lanes.get(channel)?.waiting.filter((w) => w.body.origin).length ?? 0,
      deliver: (body, steer, member) => this.deliverFromChat(body, steer, member),
      send: (body, to) => this.send(body, { to }),
      askChain: (title, detail, channel) => this.pose('chain', title, detail, undefined, channel, { once: true }).then((answer) => answer !== 'no'),
      cancelChain: (chainId, why) => this.cancelChain(chainId, why),
      deny: (requestId, from, text, channel) => this.emitAgent(requestId, from, 'denied', text, channel),
      authorize: (from, body) => this.authorizeRequest(from, body),
    });
    this.btw = new BtwDesk({
      store: deps.store,
      agent: () => this.agent,
      place: (channel) => {
        const at = this.deps.workspaces?.btwPlace(channel);
        // Settings' model is Claude's: a conversation on another agent uses its own.
        const model = at && this.modelFor(at.model, this.deps.workspaces?.agentIn(channel)).model;
        return at && { ...at, ...(model ? { model } : {}) };
      },
    });
  }

  /**
   * Compact a conversation: Claude summarizes what matters and continues from there (the chat
   * stays). Waits for Claude's current turn there to end first; once is enough when asked twice.
   */
  compact(channel: string, instructions = ''): void {
    if (!this.agent) return this.toast('No agent is running on this computer', 'warn');
    const cant = this.noCompact(channel);
    if (cant) return this.toast(cant, 'warn');
    const lane = this.lane(channel);
    if (lane.waiting.some((w) => w.compact)) return;
    const body: BodyOf<'agent_request'> = { kind: 'agent_request', requestId: `compact-${randomUUID()}`, prompt: instructions.slice(0, 2000), viaAgent: false, channel, urgent: false, plan: false };
    // On a factory, whoever asks for it has it on their account.
    const by = currentAsker();
    this.noteMember(body.requestId, by?.kind === 'member' ? by.id : undefined);
    lane.waiting.push({ from: this.selfId, body, compact: true });
    if (lane.current) this.toast('Your agent compacts this conversation when it finishes what it’s doing');
    void this.pump(lane);
  }

  /** Messages agents send between chats (see chat-links/service.ts). */
  get chatSends(): ChatSendService {
    return this.links.sends;
  }

  /** Why this conversation's runtime can't be compacted by Beluga (an ACP agent keeps its own); undefined when it can. */
  private noCompact(channel: string): string | undefined {
    if (this.deps.terminalDriving?.(channel)) return TERMINAL_DRIVING;
    return fallbackFor(this.deps.agentRef?.(channel).runtime, 'compact');
  }

  /** A conversation starts over (its chat was cleared fresh): forget how full it was. */
  forgetContext(channel: string): void {
    this.compactor.forget(channel);
  }

  /** Compact in the conversation's queue, as its current run (so a new message waits for it). */
  private async runCompaction(lane: Lane, auto: boolean, instructions = ''): Promise<void> {
    const controller = new AbortController();
    lane.current = controller;
    lane.runFrom = this.selfId;
    try {
      await this.compactor.run(lane.channel, auto ? 'auto' : 'manual', controller.signal, instructions);
    } finally {
      if (lane.current === controller) {
        lane.current = undefined;
        lane.runFrom = undefined;
      }
      lane.stopping = undefined;
      lane.interruptedBy = undefined;
      if (!lane.current) this.wakeIdle(lane.channel);
    }
  }

  /** Nothing runs in this conversation any more: let whoever waited for that go on. */
  private wakeIdle(channel: string): void {
    const waiters = this.idleWaiters.get(channel) ?? [];
    this.idleWaiters.delete(channel);
    for (const resolve of waiters) resolve();
  }

  /**
   * The steps of a Claude card in a conversation, light. Only for your own Claude's work (runs
   * on this computer, or turns imported from your Claude Code transcripts): someone else's
   * Claude keeps its details on their computer.
   */
  stepsFor(channel: string, itemId: string, after?: number): StepPage {
    const key = this.stepKey(channel, itemId);
    return key ? this.steps.page(key, after) : { steps: [], version: 0, missing: true };
  }

  /** One step of a Claude card, with its input, output or thinking. */
  stepFor(channel: string, itemId: string, stepId: string): StepRecord | undefined {
    const key = this.stepKey(channel, itemId);
    return key ? this.steps.get(key, stepId) : undefined;
  }

  /** A step of a run, kept: a slow command's usual time goes with it, and its time is remembered (BLG-1378). */
  private putStep(requestId: string, record: StepRecord, cwd: string | undefined, channel: string): void {
    // Which files a main-folder task's agent wrote (B22-57); a stand-in controller may not keep them.
    this.deps.workspaces?.noteStep?.(channel, record, cwd);
    this.steps.put(runKey(requestId), this.deps.commandTimes ? this.deps.commandTimes.observe(record, cwd) : record);
  }

  /** Keep the steps of turns imported from a Claude Code transcript (by session, then chat item). */
  keepImported(sessionId: string, steps: Readonly<Record<string, readonly StepRecord[]>>): void {
    for (const [itemId, records] of Object.entries(steps)) if (records.length) this.steps.putAll(importedKey(sessionId, itemId), records);
  }

  /** Keep the steps of the agent's terminal turns (BLG-534), by each card's request id (its own id). */
  keepTerminalSteps(steps: Readonly<Record<string, readonly StepRecord[]>>): void {
    for (const [requestId, records] of Object.entries(steps)) if (records.length) this.steps.putAll(runKey(requestId), records);
  }

  /**
   * The steps of a conversation that moves to another computer (BLG-1694), by the book's own keys,
   * newest runs first, up to `max` characters. `left`: runs whose steps did not fit.
   */
  stepsToMove(items: readonly LogItem[], max: number): { readonly steps: Readonly<Record<string, readonly StepRecord[]>>; readonly left: number } {
    const steps: Record<string, readonly StepRecord[]> = {};
    let room = max;
    let left = 0;
    for (const item of [...items].reverse()) {
      const key = this.stepKeyOf(item, items);
      const records = key && !steps[key] ? this.steps.records(key) : [];
      if (!key || !records.length) continue;
      const size = JSON.stringify(records).length;
      if (size > room) left++;
      else {
        room -= size;
        steps[key] = records;
      }
    }
    return { steps, left };
  }

  /** Steps that came with a conversation; a run this computer has already keeps its own. */
  keepMoved(steps: Readonly<Record<string, readonly StepRecord[]>>): void {
    for (const [key, records] of Object.entries(steps)) if (/^(run|imp):/.test(key) && records.length && !this.steps.has(key)) this.steps.putAll(key, records);
  }

  private stepKey(channel: string, itemId: string): string | undefined {
    const log = this.store.getState().log;
    const item = log.find((l) => l.id === itemId && l.channel === channel);
    return item && this.stepKeyOf(item, log);
  }

  private stepKeyOf(item: LogItem, log: readonly LogItem[]): string | undefined {
    if (item.type !== 'agent' || item.owner !== this.selfId) return undefined;
    // A turn imported from Claude Code: the conversation's note says which transcript it came from.
    if (isImportedItem(item.id)) {
      const note = [...log].reverse().find((l) => l.channel === item.channel && l.id.startsWith('import-'));
      if (note) return importedKey(note.id.slice('import-'.length), item.id);
    }
    return runKey(item.requestId);
  }

  private get store(): Store {
    return this.deps.store;
  }

  private get selfId(): string {
    return this.deps.selfId();
  }

  private get agent(): AgentBackend | undefined {
    return this.deps.agent?.();
  }

  private get approvalTimeoutMs(): number {
    return this.deps.approvalTimeoutMs();
  }

  private send(body: BodyInput, opts: { to?: string; keep?: boolean } = {}): boolean {
    return this.deps.send(body, opts);
  }

  private toast(text: string, level?: 'info' | 'success' | 'warn' | 'error'): void {
    this.deps.toast(text, level);
  }

  private system(text: string, level?: 'info' | 'warn' | 'error'): void {
    this.deps.system(text, level);
  }

  /** Resolves once nothing runs in this conversation (right away when nothing does). */
  idle(channel: string): Promise<void> {
    if (!this.lanes.get(channel)?.current) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.set(channel, [...(this.idleWaiters.get(channel) ?? []), resolve]));
  }

  /** Whether a run of your Claude is under way in this conversation: its Claude Code process is there. */
  runningIn(channel: string): boolean {
    return Boolean(this.lanes.get(channel)?.current);
  }

  /**
   * Beluga takes over a stalled conversation (a plan's watchdog waking its Claude): the current run
   * stops, and your messages waiting there come out of the queue to go with the wake (returned in
   * order). Quiet: no toast. Resolves once nothing runs there.
   *
   * Stopped the way a steer stops a run (see runAgent's gone): a run that won't end has its Claude
   * Code killed after the grace, so no Claude is left working in the folder beside the wake. A
   * steer still interrupting lands first, and a message steered into the run but not read comes
   * back in line before the queue is taken: none is lost, and nothing else starts in between.
   */
  async takeOver(channel: string): Promise<string[]> {
    const lane = this.lanes.get(channel);
    if (!lane) return [];
    while (lane.interrupting) await lane.interrupting;
    lane.held = true;
    const run = lane.current;
    if (run && !run.signal.aborted) {
      lane.interruptedBy = 'watchdog';
      lane.interruptNote = 'Stopped by Beluga to wake the agent';
      run.abort();
    }
    await this.idle(channel);
    // A message from another chat isn't yours to send along as your words: it keeps its place.
    const mine = lane.waiting.filter((w) => w.from === this.selfId && !w.compact && !w.body.origin);
    lane.waiting = lane.waiting.filter((w) => !mine.includes(w));
    lane.held = undefined;
    for (const { from, body } of mine) this.emitAgent(body.requestId, from, 'done', 'Sent along with Beluga’s wake-up', body.channel);
    // Someone else's request waiting here goes on as before.
    void this.pump(lane);
    return mine.map((w) => w.body.prompt);
  }

  /**
   * A chat's agent needs to change files (work_in_project): the chat gets a new worktree to work in,
   * with the same conversation. Where: `where.project` (or the one your message names or @-tags), a new
   * scratch project `where.newProject`, else Beluga asks you (the likely projects, New project, Not now).
   * Your own requests go ahead (unless Settings › Agent says Ask me first); anyone else's ask you first.
   * `moves`: what this turn got already; the same work again makes no second worktree.
   * Returns what Claude is told.
   */
  private async workInProject(from: string, requesterName: string, channel: string, task: string, finished: Promise<void>, moves: TurnMoves, requestId: string, where: { readonly project?: string; readonly newProject?: boolean }, via?: MessageVia): Promise<string> {
    const ctl = this.deps.workspaces;
    const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
    if (!ctl || !id) return "Couldn't get a worktree from here. Tell the user to use Work in a Project… in this chat's menu.";
    const yours = from === this.selfId && !via;
    const again = moves.repeats(task, { project: where.project?.trim() ? (ctl.projectNamed(where.project)?.name ?? where.project) : undefined, fresh: where.newProject === true });
    if (again) return `This chat already has the worktree "${again.worktree}" for this. The work goes on there in your next turn, which Beluga starts. Stop now, and do not call work_in_project again.`;
    const notNow = 'The user chose not to work in a worktree now. Change no project files; say so in one short line.';
    const ask = (q: Parameters<typeof this.deps.questions.ask>[3]) => this.deps.questions.ask(from, requestId, channel, q, { beluga: true });
    let into: string | undefined;
    // No project fits (the agent said so, or you have none): a new one, set up by itself.
    let fresh = where.newProject === true || !ctl.likelyProjects(channel).length;
    // Your message names or @-tags exactly one project: that is sure, even when its agent left it out.
    const known = fresh ? undefined : where.project?.trim() ? ctl.projectNamed(where.project) : ctl.projectNamed(ctl.projectSaidIn(channel));
    if (!fresh && where.project?.trim() && !known) return `There is no project named "${where.project}". The projects are: ${ctl.likelyProjects(channel).join(', ') || 'none'}. Call work_in_project again with one of them, with new_project when none fits, or with neither and Beluga asks the user.`;
    if (known) into = known.name;
    else if (!fresh) {
      const pick = movePick(await ask(moveQuestion(ctl.likelyProjects(channel))));
      if (!pick) return notNow;
      // You picked it on the card: that was the yes.
      if (pick === MOVE_NEW_PROJECT) fresh = true;
      else if (!ctl.projectNamed(pick)) return `The user picked "${pick}", but there is no project by that name. Tell the user in one short line, and ask which project to use.`;
      else into = ctl.projectNamed(pick)!.name;
    }
    if (known && yours && this.store.getState().prefs.moveToWorktree === 'ask' && !moveConfirmed(await ask(moveConfirmQuestion(into!)))) return notNow;
    if (from !== this.selfId) {
      // You see where: a worktree of which project, or a new project on this Mac.
      const where = fresh ? ' in a new project' : into ? ` of ${into}` : '';
      const answer = await this.ask('request', `${requesterName}'s request wants a new worktree${where}`, task, from, channel);
      if (answer === 'no') return 'The owner of this computer declined a new worktree. Change no project files and say so.';
    }
    if (fresh) {
      // Named from the task (a small model's short name for it, else its own words).
      const words = await (this.deps.nameTask?.(task, undefined, undefined) ?? Promise.resolve(task)).catch(() => task);
      const made = await ctl.newScratchProject(task, words || task);
      if (!made) return "Couldn't make the new project (Beluga showed the user why). Change nothing; tell the user briefly.";
      into = made.name;
      this.store.dispatch({ type: 'system', channel, text: `Made a new project ${made.name} for this.` });
    }
    const carryOn = (): ReturnType<typeof ctl.continueInWorktree> => goesOnFor(this.lanes.get(channel)?.runMember, channel, () => ctl.continueInWorktree(id, (p, rule, project) => this.deps.nameTask?.(p, rule, project) ?? Promise.resolve('worktree'), { task, after: finished, quiet: true, ...(into ? { project: into } : {}) }));
    // An external agent's run goes on there under its own grant and label: you on another screen.
    const ws = await (via ? asActingAgent(via, carryOn) : carryOn());
    if (!ws) return "Couldn't create the worktree (Beluga showed the user why). Don't change anything; tell the user briefly.";
    moves.add({ task, project: into, fresh, worktree: ws.name });
    return `Done: this chat works in the worktree "${ws.name}"${into ? ` of ${into}${fresh ? ' (a new scratch project)' : ''}` : ''} now (branch ${ws.branch}, from ${ws.base}). Beluga ends this turn now and starts the next one there, with this conversation: do the task then, not now. If the request also needs another worktree, ask for it in that turn.`;
  }

  /**
   * Stop whatever is running (when Beluga quits): nothing new starts, and it resolves once those
   * runs have ended (their ends sent), or after `waitMs` for one that won't.
   */
  async abort(waitMs = QUIT_SETTLE_MS): Promise<void> {
    this.quitting = true;
    const busy = [...this.lanes.values()].filter((l) => l.current);
    for (const lane of busy) lane.current?.abort();
    if (!busy.length) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
    await Promise.race([Promise.all(busy.map((l) => this.idle(l.channel))), late]);
    clearTimeout(timer);
  }

  private lane(channel: string): Lane {
    let lane = this.lanes.get(channel);
    if (!lane) {
      lane = { channel, waiting: [], pumping: false };
      this.lanes.set(channel, lane);
    }
    return lane;
  }

  /** Send the final results that couldn't go out while you were disconnected. */
  flushOutbox(): void {
    const queued = this.outbox;
    this.outbox = [];
    for (const item of queued) this.send(item.body, item.opts);
  }

  /** Run your Claude for someone else in one of your workspaces (they were invited to work there). */
  runFor(from: string, channel: string, prompt: string, plan = false, requestId: string = randomUUID()): void {
    const via = from === this.selfId ? actingVia() : undefined;
    const body: BodyOf<'agent_request'> = { kind: 'agent_request', requestId, prompt: prompt.slice(0, MAX_TEXT), viaAgent: false, channel, urgent: false, plan, ...(via ? { via } : {}) };
    this.deps.questions.track(body.requestId, this.selfId, channel);
    void this.onAgentRequest(from, body);
  }

  /**
   * Your own Claude takes a turn in a friends' chat (`dm:`/`group:`, BLG-207), with its tools (it
   * works in Your Mac's folder: see assistant.forChat), and the answer comes back here for the chat.
   * It goes in that chat's lane like any run of yours; a stop or a failure is an error.
   */
  runChat(channel: string, prompt: string, onStep?: (step: string) => void): Promise<string> {
    const requestId = randomUUID();
    const body: BodyOf<'agent_request'> = { kind: 'agent_request', requestId, prompt: prompt.slice(0, MAX_TEXT), viaAgent: false, channel, urgent: false, plan: false };
    this.deps.questions.track(requestId, this.selfId, channel);
    const answer = new Promise<string>((resolve, reject) => this.chatWaiters.set(requestId, { resolve, reject, ...(onStep ? { onStep } : {}) }));
    void this.onAgentRequest(this.selfId, body);
    return answer;
  }

  /**
   * Run your Claude in one of your conversations with text that came from someone else (e.g. a
   * handoff note). Their trust level decides what it may do without asking you; its questions
   * come to you.
   */
  runOnBehalf(from: string, channel: string, prompt: string): void {
    const body: BodyOf<'agent_request'> = { kind: 'agent_request', requestId: randomUUID(), prompt: prompt.slice(0, MAX_TEXT), viaAgent: true, channel, urgent: false, plan: false };
    this.deps.questions.track(body.requestId, this.selfId, channel);
    if (this.trustIn(from).level === 'blocked') return;
    this.enqueue(from, body, this.selfId);
  }

  answerApproval(answer: ApprovalAnswer, id?: string, typed?: string): boolean {
    const target = id ?? this.store.getState().approvals[0]?.id;
    const resolve = target ? this.approvals.get(target) : undefined;
    if (!target || !resolve) return false;
    // A big file over 2 GB (BLG-1294): yes only with its size typed in, never from a one-tap shortcut.
    const big = this.store.getState().approvals.find((a) => a.id === target)?.transfer;
    if (big && big.tier !== 'ask' && answer !== 'no' && !typedConfirmOk(typed ?? '', big.size)) {
      this.toast(`Type ${confirmPhrase(big.size)} to transmit a file this big`, 'warn');
      return false;
    }
    this.approvals.delete(target);
    this.store.dispatch({ type: 'approval_remove', id: target });
    resolve(answer);
    return true;
  }

  /** Full Autopilot's stand-in allows a setup card (Approval.ownSetup). → false: it may not (any more), or the card is gone. Nothing is answered then. */
  allowSetupAsStandIn(id: string): boolean {
    return Boolean(this.ownSetups.get(id)?.()) && this.answerApproval('yes', id);
  }

  stopAgent(): void {
    const lanes = [...this.lanes.values()];
    if (!lanes.some((l) => l.current || l.waiting.length)) {
      this.toast('Your agent is not running anything');
      return;
    }
    for (const id of [...this.toolApprovals.keys()]) this.answerApproval('no', id);
    this.deps.questions.cancelAll();
    for (const lane of lanes) {
      const cancelled = lane.waiting;
      lane.waiting = [];
      lane.current?.abort();
      for (const { from, body, compact } of cancelled) if (!compact) this.emitAgent(body.requestId, from, 'error', 'Cancelled by owner', body.channel);
    }
    this.toast('Stopping your agent everywhere (queued requests cancelled)', 'warn');
  }

  /**
   * A conversation's worktree is going (deleted or archived): everything your Claude has there
   * ends, quietly, whoever asked for it. Its run stops (its approvals denied, its questions
   * skipped) and what waits there is dropped, saying `why`. Resolves once nothing runs there, so
   * no card lands in a conversation that's gone and no Claude works in a folder that's gone.
   */
  endIn(channel: string, why: string): Promise<void> {
    const lane = this.lanes.get(channel);
    if (!lane || (!lane.current && !lane.waiting.length)) return Promise.resolve();
    for (const [id, at] of [...this.toolApprovals]) if (at === channel) this.answerApproval('no', id);
    this.deps.questions.cancelChannel(channel);
    const dropped = lane.waiting;
    lane.waiting = [];
    for (const { from, body, compact } of dropped) {
      if (compact) continue;
      this.emitAgent(body.requestId, from, 'error', why, body.channel);
      this.links.lost(body, why);
    }
    if (lane.current) {
      lane.interruptedBy = 'beluga';
      lane.interruptNote = why;
      lane.current.abort();
    }
    return this.idle(channel);
  }

  /**
   * Stop your Claude in one conversation only. Its current run there stops (whoever asked for
   * it), and that run's waiting tool approvals are denied and its questions skipped. Your own
   * messages still waiting there come out of the queue: their prompts are returned in queue order
   * so the screen can put them back in the message box (Claude goes quiet, nothing typed is lost).
   * Other people's requests there keep their places and run next; other conversations carry on.
   * `threads`: how many child threads this Stop also stopped (see stopChat), so the toast says so.
   * `quiet`: no toast (an agent stopped its thread; nobody pressed anything).
   */
  stopRun(channel: string, opts: { readonly quiet?: boolean; readonly threads?: number } = {}): { stopped: boolean; returned: string[] } {
    const lane = this.lanes.get(channel);
    const mine = lane?.waiting.filter((w) => w.from === this.selfId) ?? [];
    const threads = opts.threads ? `${opts.threads} thread${opts.threads === 1 ? '' : 's'}` : '';
    // Messages still waiting for their worktree to be made (before-run.ts): taken back, nothing ran yet.
    const early = this.beforeRuns.stop(channel);
    if (early.length && (!lane || (!lane.current && !mine.length))) {
      const back = `${early.length} message${early.length === 1 ? '' : 's'} back in the box`;
      if (!opts.quiet) this.toast(`Stopped your agent here${threads ? ` and ${threads}` : ''} · ${back}`, 'success');
      return { stopped: true, returned: early };
    }
    if (!lane || (!lane.current && !mine.length)) {
      if (threads) this.toast(`Stopped ${threads}`, 'success');
      else if (!opts.quiet) this.toast([...this.lanes.values()].some((l) => l.current || l.waiting.length) ? "Your agent isn't working here" : 'Your agent is not running anything');
      return { stopped: Boolean(threads), returned: [] };
    }
    for (const [id, at] of [...this.toolApprovals]) if (at === channel) this.answerApproval('no', id);
    this.deps.questions.cancelChannel(channel);
    lane.waiting = lane.waiting.filter((w) => w.from !== this.selfId);
    for (const { from, body, compact } of mine) {
      if (compact) continue;
      this.emitAgent(body.requestId, from, 'error', 'Taken out of the queue when you stopped your agent', body.channel);
      this.links.lost(body, 'The owner stopped the agent in that chat');
    }
    if (lane.current) {
      lane.stopping = true;
      lane.current.abort();
    }
    // A message from another chat is dropped, never put in your box as your words.
    const yours = mine.filter((w) => !w.compact && !w.body.origin);
    const n = yours.length + early.length;
    const back = n ? ` · ${n} queued message${n === 1 ? '' : 's'} back in the box` : '';
    if (!opts.quiet) this.toast(`Stopped your agent here${threads ? ` and ${threads}` : ''}${back}`, 'success');
    return { stopped: true, returned: [...early, ...yours.map((w) => w.body.prompt)] };
  }

  /**
   * Send one of your waiting requests now (Steer): it always does something you can see (see
   * rush). False, with a toast saying why, when it isn't yours or isn't waiting any more.
   * `interrupt`: Beluga's own urgent messages (a plan's head) stop a long step to be read; yours never do.
   */
  promote(requestId: string, { interrupt = false }: { interrupt?: boolean } = {}): boolean {
    for (const lane of this.lanes.values()) {
      const i = lane.waiting.findIndex((w) => w.body.requestId === requestId);
      if (i < 0) continue;
      if (lane.waiting[i]!.from !== this.selfId) {
        this.toast("Only the person who sent a message can steer it", 'warn');
        return false;
      }
      const [item] = lane.waiting.splice(i, 1);
      // Your go-ahead: a queue held after a failed run goes on (see Lane.held).
      lane.held = undefined;
      this.rush(lane, item!, interrupt);
      return true;
    }
    this.toast('That message isn’t waiting any more', 'warn');
    return false;
  }

  /**
   * Send one of your waiting messages next, never interrupting (Send Now, beside Steer Now): into
   * the running turn when it can take it (read at Claude's next step), else first in line, after
   * your other urgent ones, with the run left to finish. False, with a toast saying why, when it
   * isn't yours or isn't waiting any more.
   */
  sendNext(requestId: string): boolean {
    for (const lane of this.lanes.values()) {
      const i = lane.waiting.findIndex((w) => w.body.requestId === requestId);
      if (i < 0) continue;
      const item = lane.waiting[i]!;
      if (item.from !== this.selfId) {
        this.toast('Only the person who sent a message can send it now', 'warn');
        return false;
      }
      lane.waiting.splice(i, 1);
      // Your go-ahead: a queue held after a failed run goes on (see Lane.held).
      lane.held = undefined;
      const { from, body } = item;
      const live = lane.current && !lane.current.signal.aborted && !lane.interrupting;
      const steer = live && lane.steer && lane.runFrom === from && !body.plan && !body.project && !item.compact && !this.missesPlanTools(lane, from, body.channel) ? lane.steer : undefined;
      if (steer && this.steerIn(lane, item, steer)) return true;
      const at = lane.waiting.findIndex((w) => !w.urgent);
      lane.waiting.splice(at === -1 ? lane.waiting.length : at, 0, { ...item, urgent: true });
      this.store.dispatch({ type: 'queue_order', owner: this.selfId, ids: lane.waiting.filter((w) => w.from === this.selfId && !w.compact).map((w) => w.body.requestId) });
      void this.pump(lane);
      return true;
    }
    this.toast('That message isn’t waiting any more', 'warn');
    return false;
  }

  /**
   * Your message, now (a queued one you steer, or one sent with ⌥↩): into the running turn, read
   * at Claude's next step, however long the step it's on runs. It never stops the turn by itself
   * (Send now on the message does, and Cancel takes it back), so steering again while one waits
   * just adds to it. `interrupt` (Beluga's own urgent messages): a tool running long or Claude
   * gone quiet has its turn interrupted, the message answered next. An agent that can't take a
   * message mid-turn has its turn stopped for it. No run to steer, or a dead one: the message
   * goes first in line and the current run stops, so a fresh turn starts with it. The card says
   * which; nothing is lost when a step fails (it goes back in line).
   */
  private rush(lane: Lane, item: Waiting, interrupt = false): void {
    // Another steer is interrupting the run: this one goes after it, so they're answered in the order you sent them.
    if (lane.interrupting) {
      void lane.interrupting.then(() => this.rush(lane, item, interrupt));
      return;
    }
    const { from, body } = item;
    if (this.othersTurn(lane, body.requestId)) {
      lane.waiting.unshift(item);
      return this.emitAgent(body.requestId, from, 'queued', body.prompt, body.channel);
    }
    const live = lane.current && !lane.current.signal.aborted;
    const steer = live && lane.steer && lane.runFrom === from && !body.plan && !body.project && !item.compact && !this.missesPlanTools(lane, from, body.channel) ? lane.steer : undefined;
    const plan = steer ? planSteer(steer.status?.(), Date.now()) : undefined;
    const emit = (event: BodyOf<'agent_event'>['event'], text = ''): void => this.emitAgent(body.requestId, from, event, text, body.channel);
    const into = plan?.kind === 'steer' || (plan?.kind === 'interrupt' && !interrupt);
    if (steer && into && this.steerIn(lane, item, steer)) return;
    // An agent that can't take a message into its running turn (OpenCode: one prompt at a time) stops the turn for it instead.
    const note = plan?.kind === 'interrupt' && interrupt ? plan.note : into && steer?.interrupt && !steer.status?.().between ? STOPPED_TO_READ : undefined;
    if (steer?.interrupt && note) {
      const run = lane.current;
      // Its running tool call is cut for this message: the agent reads why first.
      const plain = this.followUp(lane, item);
      const followUp = { ...plain, prompt: midStepNote(note) + plain.prompt };
      this.joinsRun(lane, body);
      this.raiseHop(lane, body);
      // Sent, not read yet: Claude's step is being stopped for it (its turn starts once it is).
      emit('text', STOPPING_FOR);
      const interrupting: Promise<void> = steer
        .interrupt(followUp, note)
        .catch(() => false)
        .then((ok) => {
          if (lane.interrupting === interrupting) lane.interrupting = undefined;
          if (ok) return;
          // Claude answered meanwhile and waits between turns: the message starts its turn now.
          if (lane.current === run && steer.status?.().between && steer(followUp)) return;
          // Still mid-turn: stopped for it (and said so). Ended already: it just goes first.
          this.jump(lane, item, run && lane.current === run && !run.signal.aborted ? STOPPED_FOR_YOU : undefined, run);
        });
      lane.interrupting = interrupting;
      return;
    }
    this.jump(lane, item, plan?.kind === 'restart' ? plan.note : undefined, lane.current);
  }

  /**
   * First in line (after your other urgent messages), with `run` (the conversation's current run)
   * stopped so it starts at once, continuing the same conversation.
   */
  private jump(lane: Lane, item: Waiting, note: string | undefined, run: AbortController | undefined): void {
    const at = lane.waiting.findIndex((w) => !w.urgent);
    lane.waiting.splice(at === -1 ? lane.waiting.length : at, 0, { ...item, urgent: true });
    // Back in line: its card says so (it may have said started).
    if (!item.compact) this.emitAgent(item.body.requestId, item.from, 'queued', item.body.prompt, item.body.channel);
    if (run && lane.current === run && !run.signal.aborted) {
      lane.interruptedBy = item.body.requestId;
      lane.interruptNote = note;
      run.abort();
    }
    if (note) this.toast(note, 'warn');
    void this.pump(lane);
  }
  /**
   * Move one of your waiting requests to `index` among your others in its conversation (friends'
   * requests keep their places). The log follows, so every screen shows the new order.
   */
  reorderQueued(requestId: string, index: number): boolean {
    for (const lane of this.lanes.values()) {
      const isMine = (w: Lane['waiting'][number]): boolean => w.from === this.selfId && !w.urgent && !w.compact;
      const mine = lane.waiting.filter(isMine);
      const from = mine.findIndex((w) => w.body.requestId === requestId);
      if (from < 0) continue;
      const to = Math.max(0, Math.min(index, mine.length - 1));
      const moved = mine.filter((_, i) => i !== from);
      const order = [...moved.slice(0, to), mine[from]!, ...moved.slice(to)];
      let k = 0;
      lane.waiting = lane.waiting.map((w) => (isMine(w) ? order[k++]! : w));
      this.store.dispatch({ type: 'queue_order', owner: this.selfId, ids: order.map((w) => w.body.requestId) });
      return true;
    }
    return false;
  }

  /**
   * Beluga no longer needs one of its requests (a milestone check you passed past): taken out of
   * the queue, or its run stopped, quietly (no toast; the run says `note`). → whether it was there.
   */
  cancelRun(requestId: string, note = 'Stopped by Beluga: no longer needed'): boolean {
    if (this.cancelQueued(requestId)) return true;
    for (const lane of this.lanes.values()) {
      const run = lane.currentRequest;
      if (run?.id !== requestId || lane.current !== run.controller || run.controller.signal.aborted) continue;
      lane.interruptedBy = 'beluga';
      lane.interruptNote = note;
      run.controller.abort();
      return true;
    }
    return false;
  }

  /** Drop what waits from one chain of messages between chats, in all conversations. */
  private cancelChain(chainId: string, why: string): void {
    for (const lane of this.lanes.values()) {
      const dropped = lane.waiting.filter((w) => w.body.origin?.chainId === chainId);
      lane.waiting = lane.waiting.filter((w) => !dropped.includes(w));
      for (const { from, body } of dropped) this.emitAgent(body.requestId, from, 'error', why, body.channel);
    }
  }

  /**
   * Put new words in one of your waiting requests, in its place in line (Beluga's own notices fold
   * the next one into it, so the queue keeps one row). False when it isn't waiting any more.
   */
  rewriteQueued(requestId: string, prompt: string): boolean {
    for (const lane of this.lanes.values()) {
      const i = lane.waiting.findIndex((w) => w.body.requestId === requestId && w.from === this.selfId && !w.compact);
      if (i < 0) continue;
      const item = lane.waiting[i]!;
      const body = { ...item.body, prompt: prompt.slice(0, MAX_TEXT) };
      lane.waiting = lane.waiting.map((w, k) => (k === i ? { ...item, body } : w));
      this.emitAgent(requestId, item.from, 'queued', body.prompt, body.channel);
      return true;
    }
    return false;
  }

  /** Drop one of your waiting requests before it starts. */
  cancelQueued(requestId: string): boolean {
    for (const lane of this.lanes.values()) {
      const i = lane.waiting.findIndex((w) => w.body.requestId === requestId && w.from === this.selfId);
      if (i < 0) continue;
      const [item] = lane.waiting.splice(i, 1);
      this.emitAgent(requestId, item!.from, 'error', 'Cancelled before it started', item!.body.channel);
      return true;
    }
    return false;
  }

  /** On a factory: the agent an item on a local model is said as (none elsewhere, or when its pick is refused: the run says why). */
  private localAgentIn(channel: string): AgentRef | undefined {
    if (!this.localRunOf || channel === 'room') return undefined;
    try {
      const local = this.localRunOf(channel);
      return local ? localRunAgent(local, this.factoryQueue?.name) : undefined;
    } catch {
      return undefined;
    }
  }

  /** `model` answers in `channel` for the one picked (shared/fable-limit.ts); unset: the one picked does. */
  standIn(channel: string, model?: string): void {
    if (model) this.standIns.set(channel, model);
    else this.standIns.delete(channel);
  }

  private emitAgent(requestId: string, requester: string, event: BodyOf<'agent_event'>['event'], text = '', channel = 'room', slotWait?: SlotWait): void {
    const final = event === 'done' || event === 'error' || event === 'denied';
    // A turn in a friends' chat (runChat): its answer goes back for the chat.
    // Each step of it, as the chat's "answering" line says it (its tool's line; see shared/live-step.ts).
    if (event === 'tool') this.chatWaiters.get(requestId)?.onStep?.(text);
    const waiter = final ? this.chatWaiters.get(requestId) : undefined;
    if (waiter) {
      this.chatWaiters.delete(requestId);
      if (event === 'done') waiter.resolve(text);
      else waiter.reject(new Error(text || 'It stopped'));
    }
    const named = this.named.get(requestId);
    const fallback = named?.fallback;
    if (named) named.fallback = undefined;
    if (named && final) this.named.delete(requestId);
    // Its first event says it came from another chat: from then on, its card knows.
    const fromChat = this.links.cardOf(requestId);
    const asked = `${requester}:${requestId}`;
    const via = this.requestVia.get(asked) ?? this.viaOf(requester);
    if (final) this.requestVia.delete(asked);
    // A picture named by a slightly wrong path (a folder mistyped): pointed at the file in its run's folder.
    const folder = this.runFolders.get(requestId);
    if (final) this.runFolders.delete(requestId);
    if (event === 'done' && folder) text = fixImagePaths(text, [folder, path.join(folder, SCRATCH_DIR)]).text;
    // Pictures it shows by their path here: the others reading it get a copy they can fetch.
    if (event === 'done' && this.deps.shareImages) text = this.deps.shareImages(text, channel, requester);
    // On a factory, an item on a local model is said as that model ("qwen3.8-flash-next"), not as the place's agent.
    const agent = this.localAgentIn(channel) ?? named?.agent ?? this.deps.agentRef?.(channel) ?? CLAUDE_AGENT;
    // What it runs on is known as it starts; which model answered, once it did.
    const on = event === 'started' || event === 'done' || event === 'error' ? this.ranOn?.(channel) : undefined;
    const answered = on && event === 'done' && on.account !== 'local' ? this.store.getState().context[channel]?.model : undefined;
    const ran = on && answered ? { ...on, model: answered } : on;
    const body: BodyInput = { kind: 'agent_event', requestId, requester, event, text: text.slice(0, 60_000), channel, ...(slotWait ? { slotWait } : {}), agent: answeredBy(this.deps.runsAs?.(channel, agent) ?? agent, this.standIns.get(channel)), ...(fallback ? { fallback } : {}), ...(via ? { via } : {}), ...(fromChat ? { fromChat } : {}), ...(ran ? { ran } : {}) };
    // Workspace conversations are private: events go to you and the people you invited, never to the room.
    const targets = channel === 'room' ? [{ keep: final }] : [this.selfId, ...this.agentRecipients(channel)].map((to) => ({ to }));
    for (const opts of targets) {
      // A private chat's title only to those who can read that chat (BLG-305).
      const theirs = fromChat && 'to' in opts ? { ...body, fromChat: this.links.cardFor(fromChat, opts.to) } : body;
      if (!this.send(theirs, opts) && final) this.outbox = [...this.outbox, { body: theirs, opts }].slice(-50);
    }
  }

  /**
   * Who hears your agent's turn in a workspace. Your own agent in a friend's worktree shared over the
   * network tells only its owner, who passes it on (the others there aren't your links).
   */
  private agentRecipients(channel: string): string[] {
    const shared = this.deps.sharing.sharedFor(channel);
    return shared?.via === 'mesh' ? [shared.owner] : this.deps.sharing.recipients(channel);
  }

  /** A request off the wire. `ext:` is no peer's name: an external agent comes only through runExternal. */
  async onAgentRequest(from: string, body: BodyOf<'agent_request'>): Promise<void> {
    if (isExternalRequester(from)) return;
    // What it keeps from another chat: its origin and chain, only where they may be (chat-links/host.ts).
    return this.acceptRequest(from, this.links.received(from, body));
  }

  /** A request to a worktree a chat works in, sent to that chat (where its agent is). */
  private inConversation(body: BodyOf<'agent_request'>): BodyOf<'agent_request'> {
    const id = body.channel.startsWith('ws:') ? body.channel.slice(3) : undefined;
    const conv = id ? this.deps.workspaces?.conversationOf?.(id) : undefined;
    return conv && conv.id !== id ? { ...body, channel: `ws:${conv.id}` } : body;
  }

  /** Who stands behind each `ext:` requester. */
  setExternalAgents(lookup: ExternalLookup): void {
    this.externalLookup = lookup;
  }

  /**
   * Run your agent in one of your conversations, as your own run, for an external agent: you steering
   * from another UI. `via` names the agent; its grant's level decides what asks you at each step. Its
   * questions come to you. The tool that called this decided the launch.
   * A steer goes only into this agent's own run: approvals in a run are judged for its requester.
   * → how the message went in. It runs to here without waiting, so the answer is what happened.
   */
  runExternal(requester: string, channel: string, prompt: string, opts: { readonly requestId?: string; readonly mode?: ExternalSendMode } = {}): ExternalDelivery {
    const requestId = opts.requestId ?? randomUUID();
    const via = this.viaOf(requester);
    const body: BodyOf<'agent_request'> = { kind: 'agent_request', requestId, prompt: prompt.slice(0, MAX_TEXT), viaAgent: false, channel, urgent: false, plan: false, ...(via ? { via } : {}) };
    // A restart skips acceptRequest, and its events must still name the agent on a friend's copy.
    if (via) this.keepRequestVia(`${this.selfId}:${requestId}`, via);
    this.deps.questions.track(requestId, this.selfId, channel);
    const lane = this.lane(channel);
    // As full as yours: the same queue limit as any message of yours.
    const queued = [...this.lanes.values()].reduce((n, l) => n + l.waiting.filter((w) => w.from === this.selfId).length, 0);
    if (!this.agent || this.trustIn(requester).level === 'blocked' || queued >= MAX_QUEUED_PER_PERSON) {
      void this.acceptRequest(this.selfId, body);
      return 'denied';
    }
    const item: Waiting = { from: this.selfId, body };
    const run = lane.current && !lane.current.signal.aborted ? lane.current : undefined;
    if (opts.mode === 'restart' && run) {
      if (lane.runAgent !== requester) return 'not_interruptible';
      this.declineRunCards(lane, requester);
      this.jump(lane, item, undefined, run);
      return 'restarted';
    }
    if (opts.mode === 'steer' && run && lane.steer && lane.runAgent === requester && this.steerIn(lane, item, lane.steer)) return 'steered';
    void this.acceptRequest(this.selfId, body, opts.mode === 'queue');
    if (lane.steered?.has(requestId)) return 'steered';
    return lane.waiting.some((w) => w.body.requestId === requestId) ? 'queued' : 'started';
  }

  /** Whether this agent's restart may go in: nothing runs here, or what runs is its own. */
  mayRestartExternal(requester: string, channel: string): boolean {
    const lane = this.lanes.get(channel);
    return !lane?.current || lane.current.signal.aborted || lane.runAgent === requester;
  }

  /**
   * An external agent stops its own work in one conversation: its queued messages, and the current
   * run when it asked for that run (that run's waiting cards are declined, its questions skipped).
   * It never stops someone else's run or touches their cards and questions: `not_yours`.
   */
  interruptExternal(requester: string, channel: string): ExternalInterrupt {
    const lane = this.lanes.get(channel);
    const mine = lane?.waiting.filter((w) => this.agentOf(w.from, w.body) === requester) ?? [];
    if (!lane || (!lane.current && !mine.length)) return 'no_active_run';
    lane.waiting = lane.waiting.filter((w) => this.agentOf(w.from, w.body) !== requester);
    for (const { from, body } of mine) this.emitAgent(body.requestId, from, 'error', 'Taken out of the queue', body.channel);
    if (!lane.current) return 'stopped';
    if (lane.runAgent !== requester) return 'not_yours';
    if (lane.current.signal.aborted) return 'stopped';
    this.declineRunCards(lane, requester);
    lane.interruptedBy = requester;
    lane.interruptNote = `Interrupted by ${this.nameOf(requester)}`;
    lane.current.abort();
    return 'stopped';
  }

  /**
   * The cards and questions of this agent's run in this lane, as it stops. The only `no` an agent's
   * call can cause. Its call cards about this chat aren't the run's: a person still answers those.
   */
  private declineRunCards(lane: Lane, requester: string): void {
    for (const a of this.store.getState().approvals) if (a.peer === requester && a.channel === lane.channel && !this.callCards.has(a.id)) this.answerApproval('no', a.id);
    this.deps.questions.cancelChannel(lane.channel);
  }

  /** Where this external agent has a run going now. */
  /** Whether a new run for an external agent would be taken now: a free slot, or room in your queue. */
  takesNewRun(): boolean {
    const queued = [...this.lanes.values()].reduce((n, l) => n + l.waiting.filter((w) => w.from === this.selfId).length, 0);
    return Boolean(this.agent) && (this.running < this.slotLimit() || queued < MAX_QUEUED_PER_PERSON);
  }

  externalRunChannels(requester: string): readonly string[] {
    // A run of its that waits for a free slot counts too: it is a run the agent has going.
    const id = requester.slice(requester.indexOf(':') + 1);
    return [...this.lanes.values()].filter((l) => (l.runAgent === requester && l.current && !l.current.signal.aborted) || l.waiting.some((w) => w.body.kind === 'agent_request' && w.body.via?.id === id)).map((l) => l.channel);
  }

  /**
   * A person stops an external agent: every run it asked for ends (its questions skipped, the kill
   * limit as for any stop), and what it queued and has waiting goes: each card with this agent as
   * its peer, and no other, so another agent's card or yours about the same chat stays. Stopping an
   * agent is not stopping the chat (stopRun is). → whether there was anything to stop.
   */
  stopExternal(requester: string): boolean {
    let stopped = false;
    for (const lane of this.lanes.values()) {
      const queued = lane.waiting.filter((w) => this.agentOf(w.from, w.body) === requester);
      lane.waiting = lane.waiting.filter((w) => this.agentOf(w.from, w.body) !== requester);
      for (const { from, body } of queued) this.emitAgent(body.requestId, from, 'error', 'Taken out of the queue when you stopped this agent', body.channel);
      stopped ||= queued.length > 0;
      if (lane.runAgent !== requester || !lane.current || lane.current.signal.aborted) continue;
      this.deps.questions.cancelChannel(lane.channel);
      lane.stopping = true;
      lane.current.abort();
      stopped = true;
    }
    for (const a of this.store.getState().approvals) if (a.peer === requester) stopped = this.answerApproval('no', a.id) || stopped;
    return stopped;
  }

  private keepRequestVia(key: string, via: MessageVia): void {
    this.requestVia.set(key, { ...via, name: viaName(via) });
    if (this.requestVia.size > REQUEST_VIA_KEPT) this.requestVia.delete(this.requestVia.keys().next().value!);
  }

  private async acceptRequest(from: string, asked: BodyOf<'agent_request'>, queueOnly = false): Promise<void> {
    // A worktree a chat works in has no conversation of its own: what its agent is asked goes to that chat.
    const body = this.inConversation(asked);
    // Drop replays of a request we've already seen.
    const key = `${from}:${body.requestId}`;
    if (this.seenRequests.includes(key)) return;
    // Asked from your app on another computer: noted now, while the request is its (a queued run starts later).
    if (from === this.selfId && fromMachine()) this.remoteRequests.add(body.requestId);
    this.noteMember(body.requestId, from === this.selfId ? takeGoesOn(body.channel) : undefined);
    if (from === this.selfId) this.noteSender(body);
    this.seenRequests.push(key);
    if (this.seenRequests.length > SEEN_REQUESTS) this.seenRequests.shift();
    this.pickNamed(from, body);
    if (body.via) this.keepRequestVia(key, body.via);
    if (!this.agent) {
      this.emitAgent(body.requestId, from, 'denied', 'No agent is running on this machine.', body.channel);
      return;
    }
    if (body.origin && from !== this.selfId) {
      const admitted = await this.links.admitPeer(from, body, body.origin);
      if (admitted) this.enqueue(from, admitted);
      return;
    }
    if (body.project && body.channel === 'room' && !this.projectRoot(body.project)) {
      this.emitAgent(body.requestId, from, 'denied', `There is no project called ${body.project} on this computer.`, body.channel);
      return;
    }
    const external = this.agentOf(from, body);
    if (external && this.trustIn(external).level === 'blocked') {
      this.emitAgent(body.requestId, from, 'denied', 'This external agent has no live grant.', body.channel);
      return;
    }
    const inWorkspace = body.channel !== 'room' && from !== this.selfId;
    if (inWorkspace && (this.deps.sharing.sharedFor(body.channel) || !this.deps.sharing.canPost(from, body.channel))) {
      this.emitAgent(body.requestId, from, 'denied', "That workspace isn't shared with you.", body.channel);
      return;
    }
    // Inviting someone to contribute to a workspace is your yes to their requests there
    // (each risky step still asks you, unless you fully trust them).
    const allowed = Boolean(external) || (inWorkspace ? this.store.getState().policy !== 'deny' : await this.authorizeRequest(from, body));
    if (!allowed) {
      this.emitAgent(body.requestId, from, 'denied', 'Request declined by the machine owner.', body.channel);
      return;
    }
    this.enqueue(from, body, undefined, queueOnly);
  }

  /**
   * A room ask that named an agent ("@codex", "@bob:codex", BLG-520): yours runs any agent this Mac
   * runs; a friend's, one your card lists that runs here (agentForAsk), else your default with why.
   * A project's ask keeps the project's agent.
   */
  private pickNamed(from: string, body: BodyOf<'agent_request'>): void {
    if (!body.agent || body.channel !== 'room' || body.project) return;
    const mine = this.deps.agentRef?.(body.channel) ?? CLAUDE_AGENT;
    const runs = this.deps.runsAgent;
    const own = from === this.selfId && body.agent.runtime !== mine.runtime && runs?.(body.agent);
    const picked = own ? { agent: body.agent } : agentForAsk(body.agent, mine, this.deps.agents?.() ?? [], runs);
    if (picked.agent.runtime === mine.runtime && !picked.note) return;
    this.named.set(body.requestId, { agent: picked.agent, ...(picked.note ? { fallback: picked.note } : {}) });
    if (this.named.size > 200) this.named.delete(this.named.keys().next().value!);
  }

  /**
   * A message from another of your chats (chat-links/service.ts). Steer only goes into the running
   * turn, the way Send Now does, and never stops the turn: when the turn can't take it, it queues.
   * `member`: on a factory, whose agent sent it. The run is on their account, as for their own message.
   */
  private async deliverFromChat(body: BodyOf<'agent_request'>, steer: boolean, member?: { readonly id: string; readonly name: string }): Promise<Delivered | undefined> {
    // What onAgentRequest and enqueue would deny: its card comes back too late to answer the send with.
    const waiting = [...this.lanes.values()].reduce((n, l) => n + l.waiting.filter((w) => w.from === this.selfId).length, 0);
    if (!this.agent || waiting >= MAX_QUEUED_PER_PERSON) return undefined;
    if (member) this.noteFrom(body.requestId, member);
    const lane = this.lane(body.channel);
    const item: Waiting = { from: this.selfId, body };
    this.links.noteCard(body);
    this.noteSender(body);
    const live = lane.current && !lane.current.signal.aborted && !lane.interrupting;
    const run = live && lane.steer && lane.runFrom === this.selfId && !body.plan && !body.project ? lane.steer : undefined;
    const steeredIn = (): Delivered => ({ delivery: 'steered', ...(lane.currentRequest ? { readBy: lane.currentRequest.id } : {}) });
    if (steer && run && this.steerIn(lane, item, run)) return steeredIn();
    await this.onAgentRequest(this.selfId, body);
    if (lane.steered?.has(body.requestId)) return steeredIn();
    return { delivery: lane.waiting.some((w) => w.body.requestId === body.requestId) ? 'queued' : 'started' };
  }

  /**
   * Queue a request. Normal requests wait their turn (and say so); urgent ones from you reach
   * Claude now (see rush).
   */
  private enqueue(from: string, body: BodyOf<'agent_request'>, askTo?: string, queueOnly = false): void {
    const lane = this.lane(body.channel);
    if (from === this.selfId) lane.held = undefined;
    if (!queueOnly && this.sendFollowUp(lane, from, body)) return;
    const urgent = body.urgent && from === this.selfId;
    if (urgent) return this.rush(lane, { from, body });
    const queued = [...this.lanes.values()].reduce((n, l) => n + l.waiting.filter((w) => w.from === from).length, 0);
    if (queued >= MAX_QUEUED_PER_PERSON) {
      this.emitAgent(body.requestId, from, 'denied', 'Too many requests waiting; try again when the current ones finish.', body.channel);
      return;
    }
    lane.waiting.push({ from, body, ...(askTo ? { askTo } : {}) });
    // The prompt goes with it, so the queue can show (and you can edit) what's waiting.
    if (lane.current || lane.waiting.length > 1) this.emitAgent(body.requestId, from, 'queued', body.prompt, body.channel);
    void this.pump(lane);
  }

  /**
   * While the current run only waits on its background agents, send a message from the same
   * person straight into it instead of queueing behind it (or interrupting and killing them).
   * Someone else's message still queues: approvals in that run are judged for its requester.
   */
  /**
   * The conversation became a plan's home after its current run started (Plan with Tasks, chosen
   * while the agent worked: BLG-773). That run has no plan tools, and a run's tools are fixed when it
   * starts, so your message must start a run of its own (with them) instead of joining this one.
   */
  private missesPlanTools(lane: Lane, from: string, channel: string): boolean {
    if (!lane.current || lane.runPlanTools || from !== this.selfId) return false;
    // A chat that can still only open a plan (chatPlans' opener) misses nothing: its run has those tools.
    const plans = this.deps.plans?.(channel, from);
    return Boolean(plans?.tools && !plans.opener);
  }

  /** You changed this chat's keys, and the open run can't take the change: your message starts a run that has them. */
  private missesKeys(lane: Lane, from: string, channel: string): boolean {
    if (!lane.current || lane.liveVars || !lane.runKeys || from !== this.selfId) return false;
    return !sameVars(lane.runKeys, this.chatKeys(channel));
  }

  /** This chat's own keys, names and values: for telling what changed, never sent anywhere. */
  private chatKeys(channel: string): Readonly<Record<string, string>> {
    const names = chatVarsOf(this.store.getState().envKeys.worktrees, channel).chatVars;
    if (!names) return {};
    const vars = this.deps.envFor?.(channel) ?? {};
    return Object.fromEntries(names.flatMap((name) => (vars[name] === undefined ? [] : [[name, vars[name]]])));
  }

  /** What to tell your agent about this chat's keys since its last message (names only), once. */
  private keysNote(channel: string): string | undefined {
    if (!channel.startsWith('ws:')) return undefined;
    const now = this.chatKeys(channel);
    const was = this.toldKeys.get(channel);
    this.toldKeys.set(channel, now);
    return was && keysChangedNote(was, now);
  }

  private sendFollowUp(lane: Lane, from: string, body: BodyOf<'agent_request'>): boolean {
    // Another member's message gets a turn of its own, on their own account (BLG-1766).
    if (this.othersTurn(lane, body.requestId)) return false;
    // A request for one of your projects runs in that project's folder, so it never joins a run elsewhere.
    if (!lane.followUps || lane.runFrom !== from || lane.runAgent !== this.agentOf(from, body) || body.plan || body.project || this.missesPlanTools(lane, from, body.channel) || this.missesKeys(lane, from, body.channel)) return false;
    // Claude went on working (a background job reported back): it isn't between turns, so the
    // message goes into the turn it's on, read at its next step, like a steer (urgent: see rush).
    const steer = lane.steer;
    if (steer?.status && !steer.status().between) return !body.urgent && this.steerIn(lane, { from, body }, steer);
    const emit =(event: BodyOf<'agent_event'>['event'], text = ''): void => {
      if (event === 'done' || event === 'error') openTurns?.delete(body.requestId);
      this.emitAgent(body.requestId, from, event, text, body.channel);
    };
    const openTurns = lane.openTurns;
    const sent = lane.followUps({
      prompt: this.promptOf(body, from, lane.sent, lane.pastes),
      ...this.promptIdOf(body),
      requesterName: this.askerOf(body, from),
      viaAgent: body.viaAgent,
      model: this.modelNow(body.channel),
      context: this.recentChat(body.channel),
      onEvent: (kind, text) => emit(kind, text),
      onStep: (record) => this.putStep(body.requestId, record, lane.runCwd, body.channel),
      // Sent close behind another, Claude Code may answer both in one turn.
      onFolded: () => emit('done', STEERED_IN),
      onDone: (final) => {
        this.steps.flush(runKey(body.requestId));
        emit('done', final || '(done)');
      },
      onError: (reason) => emit('error', reason),
    });
    if (sent) {
      this.joinsRun(lane, body);
      // A turn of its own, in the run that is already open: its tools read the same chain object.
      // A person's message starts a new chain; a chat's message never lowers the hop of the run.
      if (lane.chain) {
        const next = this.links.chainOf(body);
        Object.assign(lane.chain, body.origin ? { ...next, hop: Math.max(lane.chain.hop, next.hop) } : next);
      }
      if (lane.turn) lane.turn.id = body.requestId;
      openTurns?.set(body.requestId, (reason) => emit('error', reason));
      emit('started');
    }
    return sent;
  }

  /**
   * A message of yours steered into the run working in this conversation (see rush). Taken in
   * mid-turn, it gets no card of its own (the turn's answer covers it; a card it already had as
   * a queued message says so); else it's answered in a turn of its own. Only your own messages
   * into your own run: approvals are judged for its requester.
   */
  private followUp(lane: Lane, item: Waiting): FollowUp {
    const { from, body } = item;
    const emit = (event: BodyOf<'agent_event'>['event'], text = ''): void => this.emitAgent(body.requestId, from, event, text, body.channel);
    let read = false;
    const openTurns = lane.openTurns;
    const settled = (): void => {
      lane.steered?.delete(body.requestId);
      openTurns?.delete(body.requestId);
    };
    return {
      prompt: this.promptOf(body, from, lane.sent, lane.pastes),
      ...this.promptIdOf(body),
      requesterName: this.askerOf(body, from),
      viaAgent: body.viaAgent,
      model: this.modelNow(body.channel),
      // The conversation is the run's own: what's said in the chat it has already.
      context: [],
      onEvent: (kind, text) => {
        read = true;
        emit(kind, text);
      },
      onStep: (record) => this.putStep(body.requestId, record, lane.runCwd, body.channel),
      onStart: () => {
        read = true;
        settled();
        if (lane.turn) lane.turn.id = body.requestId;
        openTurns?.set(body.requestId, (reason) => {
          settled();
          emit('error', reason);
        });
        emit('started');
      },
      // Read: the message's card says so (it was "sent, not read yet" till now: see steerIn).
      onFolded: () => {
        read = true;
        settled();
        emit('done', STEERED_IN);
      },
      onDone: (final) => {
        settled();
        this.steps.flush(runKey(body.requestId));
        emit('done', final || '(done)');
      },
      onError: (reason) => {
        settled();
        // The run ended before Claude read it (and you didn't stop it): it goes back in line, first.
        if (read || lane.stopping) return emit('error', reason);
        this.jump(lane, item, 'The agent’s run ended before it read your message: it runs next', undefined);
      },
    };
  }

  /**
   * Into the running turn, read at Claude's next step. Its card is a note until then (sent, not
   * read yet: the chat shows that on your message, with Send now), and says so once Claude read it.
   */
  private steerIn(lane: Lane, item: Waiting, steer: Steer): boolean {
    if (this.othersTurn(lane, item.body.requestId)) return false;
    const followUp = this.followUp(lane, item);
    if (!steer(followUp)) return false;
    this.joinsRun(lane, item.body);
    this.raiseHop(lane, item.body);
    (lane.steered ??= new Map()).set(item.body.requestId, { followUp, item });
    this.emitAgent(item.body.requestId, item.from, 'text', READS_AFTER_STEP, item.body.channel);
    return true;
  }

  /**
   * A message steered into a run: the run keeps its chain, at the higher of the two hops. The
   * message's hop is its origin's, or its own chain's when your agent sent it on (a plan's message).
   */
  private raiseHop(lane: Lane, body: BodyOf<'agent_request'>): void {
    if (lane.chain) lane.chain.hop = Math.max(lane.chain.hop, (body.origin ?? body.chain)?.hop ?? 0);
  }

  /**
   * Send now (BLG-54): a message of yours steered into the running turn, that Claude hasn't read
   * yet, is answered at once. The step Claude is on stops (Claude Code's interrupt, as Stop does)
   * and the conversation goes on from your message, nothing lost. When Claude can't be
   * interrupted the run is stopped and your message runs next. False, with a toast, when it isn't
   * waiting any more.
   */
  async steerNow(requestId: string): Promise<boolean> {
    const lane = [...this.lanes.values()].find((l) => l.steered?.has(requestId));
    const followUp = lane?.steered?.get(requestId)?.followUp;
    if (!lane || !followUp) {
      this.toast('Your agent has read that message already', 'info');
      return false;
    }
    const steer = lane.steer;
    const run = lane.current;
    const tool = steer?.status?.().tool;
    const note = tool ? `Interrupted: ${tool.label} to read your message` : 'Interrupted to read your message';
    // Sent, not read yet: Claude's step is being stopped for it.
    this.emitAgent(requestId, this.selfId, 'text', STOPPING_FOR, lane.channel);
    if (steer?.force && (await steer.force(followUp, note).catch(() => false))) return true;
    // Read meanwhile (its turn started, or Claude took it in): nothing to do.
    if (!lane.steered?.has(requestId)) return true;
    // Claude couldn't be interrupted: its run stops, and your message (never read) runs next, first in line.
    if (run && lane.current === run && !run.signal.aborted) {
      lane.interruptedBy = requestId;
      lane.interruptNote = STOPPED_FOR_YOU;
      run.abort();
      return true;
    }
    // No run to stop: it still waits for Claude's next step.
    this.emitAgent(requestId, this.selfId, 'text', READS_AFTER_STEP, lane.channel);
    this.toast('Your agent couldn’t be stopped: it reads your message at its next step', 'warn');
    return false;
  }

  /**
   * Cancel a message of yours steered into the running turn that Claude hasn't read yet: it's
   * taken back (never read nor answered) and its card says so. → its words, for the screen to put
   * back in the box. Not cancelled, with a toast saying why, when Claude read it already or its
   * agent can't take a message back.
   */
  async cancelSteer(requestId: string): Promise<{ cancelled: boolean; prompt?: string }> {
    const lane = [...this.lanes.values()].find((l) => l.steered?.has(requestId));
    const entry = lane?.steered?.get(requestId);
    const cancel = lane?.steer?.cancel;
    if (!lane || !entry) {
      this.toast('Your agent has read that message already', 'info');
      return { cancelled: false };
    }
    if (!cancel) {
      this.toast('This agent can’t take a message back once it’s sent', 'warn');
      return { cancelled: false };
    }
    const taken = await cancel(entry.followUp).catch((err: unknown) => {
      this.toast(`Couldn’t take it back: ${errorText(err)}`, 'warn');
      return undefined;
    });
    if (taken === undefined) return { cancelled: false };
    if (!taken || !lane.steered?.has(requestId)) {
      this.toast('Your agent is reading that message already', 'info');
      return { cancelled: false };
    }
    lane.steered.delete(requestId);
    const { from, body } = entry.item;
    this.emitAgent(requestId, from, 'error', TAKEN_BACK, body.channel);
    return { cancelled: true, prompt: body.prompt };
  }

  private async pump(lane: Lane): Promise<void> {
    if (lane.pumping) return;
    lane.pumping = true;
    try {
      // Nearly full (after the last run, or before the next message): compact first, between turns.
      for (;;) {
        const auto = this.compactor.due(lane.channel) && !this.noCompact(lane.channel);
        if (this.quitting) break;
        const head = auto || lane.held ? undefined : lane.waiting[0];
        if (!auto && !head) break;
        // Whose message it is decides what it runs with (a factory's chat, BLG-1766): before the queue reads that.
        this.beginTurn(lane, head);
        // A plan's own conversation (its head Claude, the orchestrator) never waits for a slot behind
        // the task runs it started: you can always talk to it, and stop or redirect them from there.
        // Nor does a message you steer: you asked for it now.
        const free = this.isPlanHome(lane.channel) || Boolean(head?.urgent);
        const wait = free ? undefined : this.slotWait(lane, head);
        if (wait) {
          // It stays in line meanwhile (so you can still steer, edit or drop it), and its card says why it waits.
          if (head && !head.compact) this.noteSlotWait(lane, head, wait);
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        lane.slotNoted = undefined;
        const next = head ? lane.waiting.shift() : undefined;
        let holds = !free;
        if (holds) this.running++;
        // Started by hand past the limit, it still runs on the factory: its queue counts it, and it's out of line.
        const leaveQueue = holds || head?.urgent ? this.factoryQueue?.start(lane.channel) : undefined;
        // A run that answered and only waits on its background agents gives its slot back (see runAgent).
        const release = (): void => {
          if (holds) this.running--;
          leaveQueue?.();
          holds = false;
        };
        try {
          await this.lookBefore?.(lane.channel).catch(() => undefined);
          // A side question asked meanwhile had the chat's pick for a moment.
          this.beginTurn(lane, next);
          if (!next || next.compact) await this.runCompaction(lane, auto, next?.body.prompt);
          else await this.runAgent(next.from, next.body, lane, next.askTo, release).catch((err: unknown) => this.system(`Agent run failed: ${errorText(err)}`, 'error'));
        } finally {
          release();
        }
      }
    } finally {
      lane.pumping = false;
    }
  }

  /** How many conversations your Claude may work in at once (Settings › Agent). */
  private slotLimit(): number {
    return clampParallelRuns(this.store.getState().prefs.parallelRuns);
  }

  /**
   * Why a lane's next run can't start now; undefined: it may. On a factory its queue decides (the
   * limits it learns, and who goes next: factory/queue.ts); elsewhere prefs.parallelRuns.
   */
  private slotWait(lane: Lane, head: Waiting | undefined): SlotWait | undefined {
    if (this.factoryQueue) {
      const said = this.factoryQueue.admit(lane.channel, head?.from);
      return said.go ? undefined : { running: said.running, limit: said.limit, why: said.why };
    }
    return this.running >= this.slotLimit() ? { running: this.running, limit: this.slotLimit() } : undefined;
  }

  /** Another member's turn runs in this conversation: `requestId`'s message never joins it, as it would run on that member's account (BLG-1766). */
  private othersTurn(lane: Lane, requestId: string): boolean {
    // In a sentinel's chat, a turn's tools are what whoever asked for it may do: one with less to say gets a turn of its own.
    if (lane.runRights !== undefined && lane.current && !lane.current.signal.aborted && (this.deps.sentinelRights?.(lane.channel, requestId) ?? lane.runRights) < lane.runRights) return true;
    const member = this.requestMembers.get(requestId);
    if (!this.nextTurn || !lane.current || lane.current.signal.aborted) return false;
    // A sentinel's own step in its chat: it is on the sentinel's accounts, never in a turn a member started.
    if (member === undefined) return lane.startedBy !== undefined && sentinelBehind(this.store.getState().projects, lane.channel) !== undefined;
    return lane.turnOf !== undefined && member !== lane.turnOf;
  }

  /** On a factory: told whose message is next in a conversation, before its run reads the account and model (factory/runs-here.ts). */
  attachTurns(next: NextTurn | undefined, ranOn?: (channel: string) => RanOn | undefined): void {
    this.ranOn = ranOn;
    this.nextTurn = next;
  }

  /** Whose turn starts: the message's sender, or (a run that goes on, a compaction) whoever's the last run here was. */
  private beginTurn(lane: Lane, head: Waiting | undefined): void {
    if (!this.nextTurn) return;
    lane.startedBy = head && this.requestMembers.get(head.body.requestId);
    lane.turnOf = this.nextTurn(lane.channel, lane.startedBy, lane.turnOf);
  }

  /**
   * On a factory: what the asking member starts here beside a message (a side question, the agent's
   * own terminal) runs on their account. Only for that call: whose turn it is stays as it was, so a
   * run that goes on later is still its member's. Refused while another member's turn runs.
   */
  turnFor<T>(channel: string, work: () => T): T {
    const by = currentAsker();
    const next = this.nextTurn;
    if (!next || by?.kind !== 'member') return work();
    const lane = this.lanes.get(channel);
    if (lane?.current) {
      if (lane.turnOf !== undefined && lane.turnOf !== by.id) throw new Error('Another member’s turn runs in this chat now. Try again when it ends, or send a message: it waits its turn.');
      return work();
    }
    const was = next(channel, undefined, lane?.turnOf);
    next(channel, by.id);
    try {
      return work();
    } finally {
      next(channel, was);
    }
  }

  /** The secret values this conversation's runs get here (a member's GitHub token, the project's variables). */
  secretsOf(channel: string): string[] {
    const env = this.ownerEnv?.(channel) ?? {};
    return [...new Set(Object.entries(env).flatMap(([k, v]) => (/^GIT_(AUTHOR|COMMITTER)_|^GIT_CONFIG_|^GIT_TERMINAL/.test(k) || v.length < 8 ? [] : [v])))].sort((a, b) => b.length - a.length);
  }

  /** On a factory: what a conversation's runs get as its owner's (git identity and GitHub token: factory/git-owner.ts). */
  attachOwnerEnv(env: ((channel: string) => Readonly<Record<string, string>> | undefined) | undefined): void {
    this.ownerEnv = env;
  }

  /**
   * Severe memory on a factory (factory/queue.ts): the run here is asked, as a message steered in, to
   * stop at the end of its current step, and its work goes back to the front of this conversation's
   * line, to go on when there's room. It's never killed. False: nothing of yours runs here, or it
   * can't be steered.
   */
  yieldRun(channel: string, why: string): boolean {
    const lane = this.lanes.get(channel);
    if (!lane?.current || lane.current.signal.aborted || !lane.steer || lane.runFrom !== this.selfId) return false;
    const ask = (prompt: string): Waiting => ({ from: this.selfId, body: { kind: 'agent_request', requestId: randomUUID(), prompt, viaAgent: false, channel, urgent: false, plan: false } });
    if (!this.steerIn(lane, ask(`${why}. Finish the step you are on, then stop here and say in one line where you are. Don’t start anything new.`), lane.steer)) return false;
    const goOn = ask('There’s room again: go on with the work you stopped, from where you were.');
    lane.waiting.unshift(goOn);
    this.emitAgent(goOn.body.requestId, goOn.from, 'queued', goOn.body.prompt, channel);
    this.system(`Paused here: ${why}.`, 'warn');
    return true;
  }

  /** Taken out of a factory's queue (its owner or an admin): what waits in this conversation goes, each card saying so. How many. */
  dropWaiting(channel: string, why: string, member?: string): number {
    const lane = this.lanes.get(channel);
    // `member`: another member's messages stay (what nobody wrote goes on with that member's work, so it goes).
    const goes = (w: Waiting): boolean => !w.compact && (member === undefined || (this.requestMembers.get(w.body.requestId) ?? member) === member);
    const dropped = lane?.waiting.filter(goes) ?? [];
    if (!lane || !dropped.length) return 0;
    lane.waiting = lane.waiting.filter((w) => !goes(w));
    for (const { from, body } of dropped) this.emitAgent(body.requestId, from, 'error', why, body.channel);
    return dropped.length;
  }

  /**
   * On a factory (BLG-1541): an unattended item's runs ask nobody. Inside its worktree they run
   * without asking; what its night run refuses is refused; questions are parked; a stuck run stops.
   */
  attachUnattended(nightOf: ((channel: string, cwd: string | undefined) => NightRun | undefined) | undefined): void {
    this.nightOf = nightOf;
  }

  /**
   * On a factory: an item whose Runs With is a local model runs there, on the local runtime with that
   * endpoint (no sign-in of anyone's), whatever agent the conversation's place names.
   */
  attachLocalRuns(of: ((channel: string) => LocalRun | undefined) | undefined, lookBefore?: (channel: string) => Promise<void>): void {
    this.localRunOf = of;
    this.lookBefore = lookBefore;
    this.deps.workspaces?.attachLocalRuntimes?.(of ? (channel) => this.localAgentIn(channel)?.runtime : undefined);
  }

  /** On a factory: hears of a command GitHub refused for want of a sign-in (factory/runs-here.ts). */
  attachNoGitHub(hear: ((channel: string) => void) | undefined): void {
    this.noGitHub = hear;
  }

  attachRunNotes(of: ((channel: string) => string | undefined) | undefined): void {
    this.runNote = of;
  }

  /** This computer is a factory: its queue decides when each run starts (undefined: as before). */
  attachFactoryQueue(queue: FactoryQueue | undefined): void {
    this.factoryQueue = queue;
  }

  /** A message waiting for a free Claude: its card says so (once, and again when the count or the reason changes). */
  private noteSlotWait(lane: Lane, item: Waiting, slotWait: SlotWait): void {
    const key = `${item.body.requestId} ${slotWait.running}/${slotWait.limit} ${slotWait.why ?? ''}`;
    if (lane.slotNoted === key) return;
    lane.slotNoted = key;
    this.emitAgent(item.body.requestId, item.from, 'queued', item.body.prompt, item.body.channel, slotWait);
  }

  /** A running (or drafting) plan's own conversation: its head Claude. */
  private isPlanHome(channel: string): boolean {
    const plan = planForHome(this.store.getState().plans, channel);
    return Boolean(plan && plan.status !== 'done');
  }

  /** The main folder of one of your projects, by name. */
  private projectRoot(name: string): string | undefined {
    return this.deps.workspaces?.manager.list.find((p) => p.root && p.name === name)?.root;
  }

  /**
   * What a friend's run may do with your board (BLG-701), by how much you trust them: Full trust
   * uses it freely, like you; Trusted reads freely and asks you before a change; Ask me each time
   * asks for every look too. Blocked, or a guest invited by link: no board.
   */
  private boardAccess(from: string): 'free' | 'writes' | 'all' | undefined {
    if (this.deps.isGuest?.(from)) return undefined;
    const level = trustOf(this.store.getState(), from);
    return level === 'full' ? 'free' : level === 'trusted' ? 'writes' : level === 'ask' ? 'all' : undefined;
  }

  private async authorizeRequest(from: string, body: BodyOf<'agent_request'>): Promise<boolean> {
    if (from === this.selfId) return true;
    const state = this.store.getState();
    const { level, reach: reachLevel } = this.trustIn(from);
    if (level === 'blocked') return false;
    const name = peerName(state, from);
    // A project isn't a shared folder: working in one asks you unless you fully trust them.
    if (body.project && body.channel === 'room') {
      const scope = `${from}:${body.project}`;
      if (level === 'full' || this.alwaysProjects.has(scope)) return true;
      this.emitAgent(body.requestId, from, 'awaiting_approval', `Waiting for ${state.self?.name ?? 'owner'} to approve`, body.channel);
      const answer = await this.ask('request', `${name}${body.viaAgent ? "'s agent" : ''}${viaLabel(body.via)} wants your agent to work in ${body.project} (Always: for ${body.project}, until Beluga quits)`, body.prompt, from);
      if (answer === 'always') this.alwaysProjects.add(scope);
      return answer !== 'no';
    }
    if (level === 'trusted' || level === 'full') return true;
    this.emitAgent(body.requestId, from, 'awaiting_approval', `Waiting for ${state.self?.name ?? 'owner'} to approve`, body.channel);
    const reach = reachLevel === 'full' ? 'whole computer' : 'shared folders; anything else asks you';
    // A message from their chat says which chat sent it: its title is theirs, so it is one line at most.
    const who = this.links.approvalAsker(body, name) ?? `${name}${body.viaAgent ? "'s agent" : ''}${viaLabel(body.via)}`;
    const answer = await this.ask('request', `${who} wants your agent to run this (${reach})`, body.prompt, from, body.channel);
    if (answer === 'always') this.deps.people.setTrust(from, 'trusted');
    return answer !== 'no';
  }

  /** Ask you to approve something; `peer` is who it's for (each person can have a few waiting at most). */
  ask(kind: 'request' | 'tool', title: string, detail: string, peer?: string, channel = 'room', meta: { task?: string; once?: boolean; why?: string; whole?: true; ownSetup?: () => boolean; asker?: string; call?: boolean; signal?: AbortSignal; onExpired?: () => void; onFull?: () => void; words?: Approval['words']; mirror?: string } = {}): Promise<'yes' | 'no' | 'always'> {
    // Only a secret offers "for this project": anywhere else it's a plain yes. `once` offers no Always: one that comes anyway is a yes.
    return this.pose(kind, title, detail, peer, channel, meta).then((answer) => (answer === 'project' || answer === 'message' || (meta.once && answer === 'always') ? 'yes' : answer));
  }

  /**
   * A big file wants to come to you (BLG-1294): its own card, whose button names the size. Over
   * 2 GB there is no Always (one that comes anyway counts once), and the Mac asks you to type the size.
   */
  askTransfer(info: TransferAsk, title: string, detail: string, peer?: string, channel = 'room', signal?: AbortSignal): Promise<'yes' | 'no' | 'always'> {
    const big = info.tier !== 'ask';
    return this.pose('transfer', title, detail, peer, channel, { transfer: info, ...(big ? { once: true } : {}), ...(signal ? { signal } : {}) }).then((a) => (a === 'project' || a === 'message' || (big && a === 'always') ? 'yes' : a));
  }

  private pose(kind: Approval['kind'], title: string, detail: string, peer?: string, channel = 'room', meta: { task?: string; project?: string; once?: boolean; why?: string; whole?: true; ownSetup?: () => boolean; asker?: string; call?: boolean; signal?: AbortSignal; onExpired?: () => void; onFull?: () => void; transfer?: TransferAsk; words?: Approval['words']; factory?: Approval['factory']; message?: boolean; mirror?: string } = {}): Promise<ApprovalAnswer> {
    if (this.deps.nobodyAt?.(channel, title)) return Promise.resolve('no');
    // Too many cards waiting: no card is shown, and the caller hears it is not a person's no.
    const full = this.approvals.size >= MAX_PENDING_APPROVALS || (peer && peer !== this.selfId && (this.approvalsBy.get(peer) ?? 0) >= MAX_APPROVALS_PER_PERSON);
    if (full) return (meta.onFull?.(), Promise.resolve('no'));
    if (peer) this.approvalsBy.set(peer, (this.approvalsBy.get(peer) ?? 0) + 1);
    const id = randomUUID();
    if (kind !== 'request') this.toolApprovals.set(id, channel);
    if (meta.call) this.callCards.add(id);
    if (meta.ownSetup) this.ownSetups.set(id, meta.ownSetup);
    return new Promise((resolve) => {
      // Nobody should be stuck waiting forever on an approval you didn't see.
      const expiry = setTimeout(() => {
        // Said apart from a no: nobody answered, so nobody declined (BLG-1227).
        if (this.approvals.has(id)) meta.onExpired?.();
        if (this.answerApproval('no', id)) this.toast(`An approval expired after ${Math.round(this.approvalTimeoutMs / 60_000)} min without an answer`, 'warn');
      }, this.approvalTimeoutMs);
      expiry.unref();
      meta.signal?.addEventListener('abort', () => this.answerApproval('no', id), { once: true });
      this.approvals.set(id, (answer) => {
        clearTimeout(expiry);
        this.toolApprovals.delete(id);
        this.callCards.delete(id);
        this.ownSetups.delete(id);
        if (peer) this.approvalsBy.set(peer, Math.max(0, (this.approvalsBy.get(peer) ?? 1) - 1));
        resolve(answer);
      });
      this.store.dispatch({ type: 'approval_add', approval: { id, kind, title, detail, askedAt: Date.now(), timeoutMs: this.approvalTimeoutMs, ...(peer && peer !== this.selfId ? { peer } : {}), ...(meta.task ? { task: meta.task } : {}), ...(meta.project ? { project: meta.project } : {}), ...(meta.once ? { once: true } : {}), ...(meta.why ? { why: meta.why } : {}), ...(meta.whole ? { whole: true } : {}), ...(meta.ownSetup ? { ownSetup: true } : {}), ...(meta.asker ? { asker: meta.asker } : {}), ...(meta.transfer ? { transfer: meta.transfer } : {}), ...(meta.words ? { words: meta.words } : {}), ...(meta.factory ? { factory: meta.factory } : {}), ...(meta.message ? { message: true } : {}), ...(meta.mirror ? { mirror: meta.mirror } : {}), ...(channel !== 'room' ? { channel } : {}) } });
    });
  }

  /** `release`: gives back this run's slot for working at once, when it only waits on background agents. */
  private async runAgent(from: string, body: BodyOf<'agent_request'>, lane: Lane, askTo = from, release?: () => void): Promise<void> {
    // The agent's own terminal has this conversation (BLG-534): two at once would split it in two.
    if (this.deps.terminalDriving?.(body.channel)) return this.emitAgent(body.requestId, from, 'error', TERMINAL_DRIVING, body.channel);
    // A room ask that named another of your agents (BLG-520) runs on that one's backend, with its model.
    // On a factory, an item that runs on a local model goes there, whatever else was named.
    let localRun: LocalRun | undefined;
    try {
      localRun = this.localRunOf?.(body.channel);
    } catch (err) {
      return this.emitAgent(body.requestId, from, 'error', errorText(err), body.channel);
    }
    const named = localRun ? undefined : this.named.get(body.requestId)?.agent;
    const other = named && named.runtime !== (this.deps.agentRef?.(body.channel) ?? CLAUDE_AGENT).runtime ? this.deps.backendFor?.(named.runtime) : undefined;
    const agent = other ?? (this.agent as AgentBackend);
    const controller = new AbortController();
    lane.current = controller;
    lane.currentRequest = { id: body.requestId, controller };
    lane.runFrom = from;
    lane.runRights = from === this.selfId ? this.deps.sentinelRights?.(body.channel, body.requestId) : undefined;
    // An agent's message (a member's chat tools) runs on their account, and is no word of their own (memberRun).
    lane.runMember = body.origin ? undefined : this.requestMembers.get(body.requestId);
    const acts = this.actIn(lane, this.actsFor(lane, body));
    const { view } = acts;
    this.runActs.set(body.requestId, acts);
    this.forgetOldest(this.runActs);
    /** The factory's own user wrote it, at the factory. */
    const own = this.yourRequests.has(body.requestId) && !this.requestMembers.has(body.requestId);
    lane.runOn = { runtime: localRun?.runtime ?? (other && named ? named : (this.deps.agentRef?.(body.channel) ?? CLAUDE_AGENT)).runtime, ...(localRun ? { target: localRun.target } : {}) };
    const chain = this.links.chainOf(body);
    lane.chain = chain;
    const turn = { id: body.requestId };
    lane.turn = turn;
    const openTurns = new Map<string, (reason: string) => void>();
    lane.openTurns = openTurns;
    /** Why the run ended, when it didn't answer: a later message's turn still open in it ends the same way. */
    let endedWith: string | undefined;
    /** An unattended item's run (BLG-1541), why it was stopped as stuck, and its no-progress check. */
    let night: NightRun | undefined;
    let nightStuck: string | undefined;
    let nightIdle: NodeJS.Timeout | undefined;
    const external = this.agentOf(from, body);
    if (external) this.deps.externalRuns?.(body.channel);
    lane.runAgent = external;
    const requesterName = this.requesterOf(from, body);
    /** Below full, an external agent's run has your tools and its cards, and not what only you may hand out. */
    const yours = from === this.selfId && (!external || this.trustIn(external).level === 'full');
    const root = body.project && body.channel === 'room' ? this.projectRoot(body.project) : undefined;
    // A friend's request in your project gets a fresh conversation in its main folder: questions only.
    // "Your Mac": its own folder and session, and its tools (your runs only: nobody else can write there).
    const mac = root ? undefined : this.deps.assistant?.(body.channel, from);
    // A chat with no project gets Your Mac's tools too, and keeps its own place.
    const macHere = root || mac ? undefined : this.deps.plainChatMac?.(body.channel, from);
    // The Sentinel chat: its own folder and session (your runs only).
    const sentinelChat = root || mac ? undefined : this.deps.sentinelChat?.(body.channel, from);
    // A friend's worktree, your own agent asked there: it works here and reads theirs from afar.
    const guest = root || mac || sentinelChat ? undefined : this.deps.guestRun?.(body.channel, from);
    const place = root ? { cwd: root, additionalDirectories: [], autoEdit: false, onSession: () => undefined, askOnly: { project: body.project ?? '' } } : (mac?.place ?? sentinelChat ?? guest?.place ?? this.deps.workspaces?.place(body.channel));
    lane.runCwd = place?.cwd;
    let markFinished: () => void = () => undefined;
    /** Claude Code's process for this run (see gone), and whether the run is over. */
    let proc: RunProcess | undefined;
    let ended = false;
    const finished = new Promise<void>((resolve) => (markFinished = resolve));
    // In a main folder, a change request carries the conversation into a new worktree.
    // A chat gets worktrees to work in before it changes a project: in its own project by default, else the one it names
    // (or Beluga asks). In a main folder anyone's request may ask for it (you're asked first); elsewhere your own runs.
    const ownProject = (): string | undefined => {
      const ws = this.deps.workspaces?.inChannel(body.channel);
      return ws && ws.projectId !== CHATS_PROJECT ? this.deps.workspaces?.projectNamed?.(ws.projectId)?.name : undefined;
    };
    const askOnlyMove = place?.askOnly && !place.syncMain && !place.askOnly.stays && body.channel !== 'room';
    const moves = new TurnMoves();
    let movedLate: NodeJS.Timeout | undefined;
    /** The chat got its worktree: this turn ends, and what is sent meanwhile waits for the next one. A runtime that doesn't end it is stopped. */
    const endMoved = (): void => {
      if (!moves.over || movedLate) return;
      if (lane.current === controller) {
        lane.steer = undefined;
        lane.followUps = undefined;
      }
      movedLate = setTimeout(() => controller.abort(), this.deps.movedGraceMs ?? MOVED_GRACE_MS);
      movedLate.unref();
    };
    const move =
      askOnlyMove || (place?.movesFor && from === this.selfId && !external)
        ? (task: string, where: { readonly project?: string; readonly newProject?: boolean } = {}) =>
            moves.next(() => this.workInProject(from, requesterName, body.channel, task, finished, moves, body.requestId, where.project || where.newProject ? where : { ...((place?.askOnly?.project ?? ownProject()) ? { project: place?.askOnly?.project ?? ownProject() } : {}) }, askOnlyMove && external ? body.via : undefined)).finally(endMoved)
        : undefined;
    if (body.channel !== 'room' && !place) {
      const why = isAssistant(body.channel)
        ? `${ASSISTANT_TITLE}’s assistant needs the Beluga app.`
        : /^(dm|group):/.test(body.channel)
          ? 'Your agent acts in chats only in the Beluga app, and only when you ask it.'
        : this.deps.workspaces?.inChannel(body.channel)?.kind === 'main'
          ? 'The main folder has no conversation of its own: start a new chat in the project.'
          : 'That workspace is archived or missing.';
      this.emitAgent(body.requestId, from, 'error', why, body.channel);
      if (lane.current === controller) {
        lane.current = undefined;
        lane.runAgent = undefined;
      }
      return;
    }
    // A worktree's run: what it starts carries BELUGA_WORKTREE (and the old KLAUD_WORKTREE), so test runs it leaves behind can be stopped.
    const worktree = place && place.autoEdit && !place.askOnly ? place.cwd : undefined;
    // Asked from your app on another computer (BLG-803): the run hears so (run-instructions.ts), and what it starts.
    // BROWSER=none (BLG-838): tools that open a browser themselves (create-react-app, vite --open) don't, here where nobody is.
    const remote = this.remoteRequests.has(body.requestId);
    const tag: Record<string, string> = { ...(worktree ? belugaEnvBoth('WORKTREE', worktree) : {}), ...(remote ? { BELUGA_REMOTE_CLIENT: '1', BROWSER: 'none' } : {}) };
    /** What this run kept running on purpose (see keepsRunning), noted in the conversation when it ends. */
    const kept = new Set<string>();
    /** This run's own tool calls still running, and its last one (see cutStepOf). */
    const openTools = new Set<string>();
    let lastTool: StepRecord | undefined;
    // The last run here was cut off mid tool call (or Beluga restarted under it): the agent hears why first.
    const cutBefore = this.cutBefore(lane, body);
    /** Background commands its time limit stopped (B2-161): said in the chat when it ends, and to the agent next turn. */
    let shellsStopped: readonly string[] = [];
    this.currentChannel = body.channel;
    if (place) this.runFolders.set(body.requestId, place.cwd);
    this.emitAgent(body.requestId, from, 'started', '', body.channel);
    try {
      // A workspace (not a main folder, where nothing may change) gets its scratch folder.
      const scratch = place && !place.askOnly && this.store.getState().prefs.scratchFolder && (await ensureScratch(place.cwd)) ? SCRATCH_DIR : undefined;
      // What you send it (images, files) is copied into its scratch folder, this message and the ones that join this run.
      lane.sent = scratch && place && from === this.selfId ? { root: place.cwd, rel: sentFolder(body.channel, this.ownFolder(body.channel)) } : undefined;
      // The long pastes your messages name (BLG-1248): this run may Read them, also with no scratch folder (a main folder).
      lane.pastes = yours ? new Set() : undefined;
      // Your phone (core/phone): your own runs can drive it; a screenshot lands in this run's scratch.
      const phone = from === this.selfId ? this.deps.phone?.(scratch && place ? path.join(place.cwd, scratch) : undefined) : undefined;
      // Calls you were in (BLG-715): your own runs look up what was said, a page at a time.
      const callNotes = from === this.selfId ? this.deps.callNotes?.() : undefined;
      // Your MCP servers: runs you asked for sign in to one from the chat (never a friend's, a guest's or an external agent's); its page opens on your screen.
      const openPage = this.deps.openPage;
      const mcpTools = from === this.selfId && !external && openPage && agent.mcpSignIn && !this.deps.nobodyAt?.(body.channel) ? mcpSignInTools(agent.forCall?.({ channel: body.channel }) ?? agent, { roots: () => this.store.getState().projects.map((p) => p.root), openPage }) : undefined;
      // Live previews (Settings › Advanced › Experimental): your own runs in a project's folder learn to show what they build.
      // In a project's conversations (a worktree, its main folder, its chats), a chat of your own
      // (which works in worktrees through its threads) and Your Mac: the chat draws previews there, a
      // chat's, a sentinel's and Your Mac's of the worktree a block names. Not a friend's worktree.
      const inProject = Boolean(place && !guest && !root);
      const previewBrief = from === this.selfId && inProject && experimentOn(this.store.getState().prefs.experiments, 'previews') ? buildPreviewAppend() : undefined;
      // And check one before they show it: built here, drawn off screen in the Mac window (preview/check.ts, loaded when used).
      const previewTools = previewBrief && place ? previewToolsFor(place.cwd, scratch ? path.join(place.cwd, scratch, 'previews') : undefined, this.deps.drawPreview, (name) => findWorkspace((view?.state() ?? this.store.getState()).projects, name)?.path) : undefined;
      // A plan's home conversation (a main folder's chat, often): the plan's tools.
      const plans = from !== this.selfId || place?.syncMain ? undefined : this.deps.plans?.(body.channel, from, () => ({ ...chain }));
      // A plan's home (its head Claude), not a chat that can only open one (chatPlans' plan_open): that chat stays as it is.
      const planHome = plans?.tools && !plans.opener;
      // Syncing main never gets them, so it never counts as missing them. An opener run has only plan_open: once that makes the plan, it misses them.
      lane.runPlanTools = Boolean(planHome || place?.syncMain);
      // Your own runs get the board: a run doing a task gets it, and the tools to keep it true. A main
      // folder's chat too (BLG-626): the board is Beluga's, not a file there, so the folder stays read-only.
      // A plan's own conversation too, for tasks outside the plan. Not while syncing main. A
      // milestone's checker gets only what its check asks of it: reading the tasks and ticking what
      // it checked (task_get, task_list, task_brief_edit, task_attach_proof; board-tools.ts CHECK_TOOLS).
      const planFirst = body.plan && !planHome;
      // Sentinels (your own runs): a sentinel run's Claude step gets its brief, and the task tools (it makes tasks).
      const sentinel = from === this.selfId && !place?.syncMain ? this.deps.sentinel?.(body.channel, from, this.requestMembers.get(body.requestId), body.requestId) : undefined;
      const appTools = sentinel?.app && this.deps.appTools?.(sentinel.app);
      // Other chats (core/chat-links): only runs you asked for find and read them, never a friend's, a guest's or an external agent's.
      // A Look sentinel's run and one syncing main send to none: a message makes a chat act, with nobody there.
      // An Ask chat (BLG-63) only reads: it gets no way to send at all.
      // Nor does a turn of a sentinel's that only looks.
      const sends = !place?.syncMain && !(sentinel?.inRun && sentinel.access === 'look') && !sentinel?.onlyLooks && !mac?.ask;
      const { settleAfterRun } = this.deps;
      const linked = this.links.toolsFor({ from, external: Boolean(external), channel: body.channel, chain: () => chain, signal: controller.signal, sends, view, ...(settleAfterRun ? { settle: () => this.maySettle(body.channel, view, () => settleAfterRun(body.channel, { run: body.requestId, turn: turn.id })) } : {}) });
      // Beluga controls itself: a run you asked for merges worktrees and sets Full Autopilot, as you do in the app.
      // Never a friend's, a guest's, an external agent's or a sentinel run's, nor one that only reads or syncs main.
      // Not in a turn nobody asked for either (a sentinel's run led to it): merging waits for you.
      const ownControl = from === this.selfId && !external && !sentinel?.inRun && !sentinel?.unasked && sends && !linked?.readsOnly;
      const control = ownControl ? this.deps.selfControl?.(body.channel, view) : undefined;
      const chats = linked && control ? { ...linked, ...control } : linked;
      const checking = Boolean(place?.askOnly && plans?.checker && !sentinel?.inRun);
      const noBoard = place?.syncMain;
      // A friend's run gets its repo's board too, as their trust allows (BLG-701; see boardAccess).
      const friendBoard = from === this.selfId ? undefined : this.boardAccess(from);
      const runBoard = noBoard || (from !== this.selfId && !friendBoard) ? undefined : this.deps.board?.(body.channel, from, { plan: planFirst && from === this.selfId, ...(friendBoard ? { friend: { id: from, name: requesterName } } : {}) });
      // A sentinel run makes tasks, and starts one only with Work or Ship access: it reports to the sentinel's own chat.
      // It never archives, deletes or moves one to another place (task_archive, task_delete, task_move_to are your own runs').
      // In the chat of a sentinel, a task you have it start on another place tells that chat how it went.
      const starts = sentinel?.inRun ? sentinel.starts : undefined;
      const onlyLooks = sentinel?.onlyLooks === true;
      const mark = sentinel?.mark;
      /** A turn of a sentinel's nobody asked for: what its tools make keeps whose it is (sentinel/acting.ts). */
      const its = <T extends object>(tools: T): T => (mark ? markedTools(tools, mark) : tools);
      // One a factory runs for a computer that is off gets none: the board here isn't that computer's.
      const boardTools = !runBoard?.tools || sentinel?.covered ? undefined : sentinel?.inRun || onlyLooks ? runTools(runBoard.tools, starts?.channel) : sentinelChat ? tellsChat(runBoard.tools, body.channel) : runBoard.tools;
      const board = sentinel?.covered ? undefined : runBoard && boardTools ? { ...runBoard, tools: its(mark ? hereOnly(boardTools) : boardTools) } : runBoard;
      // Child threads: your own runs in your own chats, with the flag on. A dialogue's turn comes through runDialogueTurn and never gets them.
      // Not an external agent's run: a thread would run as you, without its grant, label or Stop.
      // Your shared folders (core/share-tools.ts): a run you asked for acts as Files does; anyone else's
      // (a friend, an agent below full, a sentinel run with nobody there) asks you before each change.
      // Not a guest's run, an Ask chat's or one syncing main.
      const shareOps = place?.syncMain || mac?.ask || (from !== this.selfId && this.deps.isGuest?.(from)) ? undefined : this.deps.shareFolders?.();
      const shareTools = shareOps ? shareToolsFor(shareOps, { owner: yours && !sentinel?.inRun && !sentinel?.unasked, confirm: async (title, detail) => (await this.askTool(external ?? from, title, detail, body.channel, { once: true })) !== 'no' }) : undefined;
      // A sentinel's run gets them as it gets task_start (Work or Ship), for the sentinel's own chat: the run ends, the chat stays.
      const threaded = from === this.selfId && !external && this.store.getState().prefs.agentThreads && !root && !place?.syncMain;
      const threadTools = !threaded || onlyLooks ? undefined : !sentinel?.inRun ? this.deps.threads?.(body.channel, () => acts.member, view, mark ? { hereOnly: true } : undefined) : starts ? this.deps.threads?.(starts.channel, () => acts.member, view, { inRun: true, hereOnly: true }) : undefined;
      const threads = threadTools && its(threadTools);
      // A run stopped but not ending (wedged, or never started: no Claude Code yet) has its Claude
      // Code killed after a moment (at once when it's gone already), then is left behind so what
      // comes next in the conversation starts (BLG-402): never while its Claude Code could still
      // work in this folder.
      const gone = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          'abort',
          () => {
            const timer = setTimeout(() => {
              if (ended) return;
              void (proc?.kill() ?? Promise.resolve()).then(() => !ended && reject(new Error('aborted')));
            }, proc && !proc.alive() ? 0 : ABORT_GRACE_MS);
            timer.unref();
          },
          { once: true },
        ),
      );
      gone.catch(() => undefined);
      // Claude Code exited and the run didn't end with it (no result, no error): closed out after a
      // moment, so it never shows as running with nothing behind it.
      let lost: (err: Error) => void = () => undefined;
      const exited = new Promise<never>((_, reject) => (lost = reject));
      exited.catch(() => undefined);
      const watch = (p: RunProcess): void => {
        void p.exited?.then(() => {
          const timer = setTimeout(() => {
            if (!ended && proc === p) lost(new RunFailedError({ kind: 'crash', detail: 'Claude Code exited without ending its turn.' }));
          }, EXIT_GRACE_MS);
          timer.unref();
        });
      };
      // The plan's head Claude orchestrates: it may change things where it runs (your approvals and
      // Beluga's secrets rules still apply), not only read like other main-folder chats: a change request
      // there gives the chat a worktree of its own (work_in_project).
      // What a chat may change in a main folder was approved for its owner and the agent that started it: anyone else's run only reads.
      const writes = place?.askOnly?.writes;
      const at = place?.askOnly && writes && !(from === this.selfId && (!external || external === writes.by)) ? { ...place, askOnly: { ...place.askOnly, writes: undefined } } : place;
      const runPlace = onLocal(planHome && at?.askOnly && !at.syncMain ? withoutAskOnly(at) : at, localRun);
      // An Ask chat (BLG-63) only reads chats: readChatsOnly keeps that of the run, and nothing else.
      const scoped = mac?.ask ? readChatsOnly : (run: AgentRunInput): AgentRunInput => run;
      // An unattended item on a factory (BLG-1541): nobody is asked; stuck ends it with why.
      night = this.nightOf?.(body.channel, place?.cwd);
      const stopStuck = (why: string | undefined): void => {
        if (!why || nightStuck || controller.signal.aborted) return;
        nightStuck = why;
        lane.interruptedBy = 'beluga';
        lane.interruptNote = `Stuck: ${why}`;
        controller.abort();
      };
      nightIdle = night ? setInterval(() => stopStuck(night?.idle()), 60_000) : undefined;
      nightIdle?.unref();
      // Your variables as this run gets them; changed while it's open, its commands get the change (BLG-1737).
      const runVars = yours ? (this.deps.envFor?.(body.channel, place?.cwd) ?? {}) : undefined;
      const ownVars = yours ? { ...this.ownerEnv?.(body.channel), ...(phone?.env ?? {}), ...tag } : {};
      const fixedVars = new Set(['PATH', ...Object.keys(ownVars)]);
      lane.runKeys = yours ? this.chatKeys(body.channel) : undefined;
      lane.liveVars = undefined;
      // A suggested next message (BLG-1799): only after what you sent from a screen, where you may answer from the box.
      const suggests = yours && !external && !body.viaAgent && !body.origin && !night && !sentinel?.inRun && !localRun && !place?.syncMain && this.suggestsIn(body.channel, body.requestId);
      const final = await Promise.race([gone, exited, outsideYourHand(() => this.asActing(acts, own, () => agent.run(scoped({
        ...(scratch ? { scratchDir: scratch } : {}),
        ...this.links.linkOf(body.channel),
        ...(board?.tools ? { board: board.tools, ...(checking ? { boardCheckOnly: true } : {}) } : {}),
        ...(board?.brief && !checking ? { taskBrief: board.brief } : {}),
        ...(board?.needsDefinition && board.planApproved ? { planTask: { needsDefinition: board.needsDefinition, approved: board.planApproved } } : {}),
        ...(plans?.tools ? { planTools: plans.tools } : {}),
        ...(plans?.brief ? { planBrief: plans.brief } : {}),
        ...(threads ? { threadTools: threads } : {}),
        // With threads, the Mac brief sends project work to a thread of this chat, not to a worktree of its own.
        ...(mac ? { macTools: its(mac.tools), macBrief: (threads && mac.threadsBrief) || mac.brief } : macHere ? { macTools: its(macHere.tools), macBrief: (threads && macHere.threadsBrief) || macHere.brief } : {}),
        ...(guest ? { sharedBrief: guest.brief } : {}),
        ...(phone ? { phoneTools: phone.tools, phoneBrief: phone.brief } : {}),
        ...(callNotes ? { callNotesTools: callNotes } : {}),
        ...(mcpTools ? { mcpTools } : {}),
        ...(chats ? { chatTools: chats } : {}),
        ...(previewBrief ? { previewBrief } : {}),
        ...(previewTools ? { previewTools } : {}),
        ...this.writingOf(),
        ...(shareTools ? { shareTools } : {}),
        ...(appTools ? { appTools } : {}),
        ...(sentinel ? { sentinelTools: sentinel.tools, sentinelBrief: sentinel.brief, ...(sentinel.inRun ? { sentinelRun: true } : {}), ...(sentinel.dashboard ? { dashboardTools: sentinel.dashboard } : {}) } : {}),
        // What MCP Apps here said for the model: your own runs only, wrapped as data (apps are third-party).
        prompt: withAppContext((cutBefore ? midStepNote(cutBefore) : '') + this.promptOf(body, from, lane.sent, lane.pastes) + (night ? `\n\n${night.brief}` : ''), from === this.selfId ? (this.deps.appContext?.(body.channel) ?? []) : []),
        ...this.promptIdOf(body),
        ...this.ownWordsOf(from, body),
        requesterName: this.askerOf(body, from),
        viaAgent: body.viaAgent,
        context: this.recentChat(body.channel),
        // Named as a folder of the run too, where it may write: a sandboxed runtime opens only those.
        ...(runPlace ? { place: yours && sentinel?.whaleFolder && !runPlace.askOnly ? { ...runPlace, additionalDirectories: [...runPlace.additionalDirectories, sentinel.whaleFolder] } : runPlace } : {}),
        channel: body.channel,
        scope: external ? this.trustIn(external).reach : from === this.selfId ? 'full' : this.trustIn(from).reach,
        outsideEdits: this.store.getState().prefs.outsideEdits,
        ...(from !== this.selfId && this.deps.isGuest?.(from) ? { guest: true } : {}),
        ...(board?.tools && friendBoard && friendBoard !== 'free' ? { boardAsks: friendBoard } : {}),
        signal: controller.signal,
        onEvent: (kind, text) => {
          if (kind === 'tool') moves.noteTool();
          // It went on after the move and was refused: what it makes of that is not the result.
          if (kind === 'text' && moves.muted) return;
          this.compactor.observe(body.channel, kind, text);
          this.emitAgent(body.requestId, from, kind, text, body.channel);
        },
        onShellsStopped: (jobs) => void (shellsStopped = jobs),
        onStep: (record) => {
          if (worktree && record.tool === 'Bash' && mayLeaveProcesses(record.input?.command, record.input?.run_in_background)) {
            this.testRuns.add(worktree);
            if (keepsRunning(record.input?.command)) kept.add(String(record.input?.command).slice(0, 120));
          }
          // A worktree it makes by hand (a milestone check's temporary one) is this conversation's own (BLG-1377).
          if (record.tool === 'Bash' && typeof record.input?.command === 'string' && record.input.command.includes('worktree add')) {
            this.deps.workspaces?.noteMadeWorktrees(body.channel, worktreeAddTargets(record.input.command, place?.cwd ?? ''));
          }
          if (record.tool && !record.parent) {
            if (record.status === 'running') openTools.add(record.id);
            // Every runtime closes its open steps as it stops (StepRecorder.finish): one closed by the stop stays cut.
            else if (!controller.signal.aborted) openTools.delete(record.id);
            lastTool = record;
          }
          this.putStep(body.requestId, record, place?.cwd, body.channel);
          if (this.noGitHub && record.tool === 'Bash' && record.output && NO_GITHUB.test(record.output)) this.noGitHub(body.channel);
          if (night && record.tool && !record.parent && (record.status === 'done' || record.status === 'error')) {
            stopStuck(night.step({ tool: record.tool, ...(record.input ? { input: record.input } : {}), ok: record.status !== 'error', ...(record.output ? { output: record.output } : {}) }));
          }
        },
        // Another Claude asked: give it the answer now rather than after every background agent.
        ...(body.viaAgent && from !== this.selfId ? { onAnswered: (text: string) => this.emitAgent(body.requestId, from, 'answered', text, body.channel) } : {}),
        ...(suggests ? { onSuggestion: (text: string) => this.suggest(lane, controller, text) } : {}),
        onFileTouched: (abs) => this.announceAgentFocus(abs),
        // Unattended: what its night run didn't refuse runs without asking (as Full Autopilot).
        canUseTool: night ? async () => true : (toolName, input) => this.authorizeTool(external ?? from, requesterName, toolName, input, body.channel, place?.cwd),
        // A Plastic task: a file someone else holds locked is refused before it's written, and a lockable one is checked out (B22-94).
        ...(place?.plasticTask ? { beforeTool: writeLockGate(runCm, place.cwd, place.plasticTask.branch) } : {}),
        // Only your own Claude may ask for a .env file; for anyone else it stays refused.
        ...(yours ? { canUseSecret: (toolName: string, input: Record<string, unknown>) => this.authorizeSecret(toolName, input, body.channel, place?.cwd, external) } : {}),
        ...(lane.pastes ? { pastes: lane.pastes } : {}),
        // A whale run's conversation: its own steps' outputs, for you alone.
        ...(yours && sentinel?.stepFolder ? { stepFolder: sentinel.stepFolder } : {}),
        // Its whale's own folder: its scripts, its notes, and what it makes for you.
        ...(yours && sentinel?.whaleFolder ? { whaleFolder: sentinel.whaleFolder } : {}),
        // "My agent asks before commands": a runtime that doesn't ask per command on its own (Codex) asks for each.
        ...(from === this.selfId && this.store.getState().prefs.selfApproval === 'ask' ? { askBeforeCommands: true } : {}),
        ...withNight(night, this.chatRunGates(body.channel, external ? this.externalRunGates(external) : {}, { canStart: Boolean(board?.tools) && !onlyLooks && (!sentinel?.inRun || Boolean(starts)), ...(from !== this.selfId ? { askedBy: requesterName } : {}) }), yours ? sentinel?.whaleFolder : undefined),
        askUser: night ? async (question) => night!.question(question) : this.deps.nobodyAt?.(body.channel) ? async (question) => nobodyAnswers(question) : (question) => this.deps.questions.ask(askTo, body.requestId, body.channel, question),
        plan: body.plan,
        // A plan's conversation plans; it doesn't move to a worktree.
        ...(move && !planHome ? { continueInWorktree: mark ? (task, where) => asSentinel(mark, () => move(task, where)) : move, turnOver: () => moves.over } : {}),
        // Your own Claude in a worktree keeps the project's setup true for the next one.
        ...(worktree && from === this.selfId && body.channel.startsWith('ws:') ? (({ setup }) => (setup ? { setup } : {}))({ setup: this.deps.setup?.(body.channel) }) : {}),
        onProcess: (p) => {
          proc = p;
          watch(p);
        },
        onSteer: (steer) => {
          if (lane.current === controller && !moves.over) lane.steer = steer;
        },
        onFollowUps: (send) => {
          if (lane.current !== controller || moves.over) return;
          lane.followUps = send;
          if (send) release?.();
          // Anything that queued up behind this run from the same person can go in now.
          if (send) lane.waiting = lane.waiting.filter((w) => !this.sendFollowUp(lane, w.from, w.body));
        },
        ...this.modelFor(place?.model, place?.agent ?? named, place?.effort),
        // A factory item on a local model: that model, on its endpoint (agent/runtime/local.ts).
        ...(localRun ? { model: localRun.target.model, localTarget: localRun.target } : {}),
        // Your MCP servers (your logins: Figma, Linear…) are for runs you asked for, never a friend's.
        ...(yours ? { ownerMcp: true } : {}),
        // Its MCP Apps are drawn for you to see (a server may tell the model so and say less): not for a
        // Sentinel run's report, an external agent or another chat's agent, who read only the answer.
        ...(yours && !external && !sentinel?.inRun && !body.viaAgent ? { appsShown: true } : {}),
        // Claude in Chrome: as usual on what you sent yourself, asking you on anything else (a Sentinel run included).
        ...this.chromeFor({ requestId: body.requestId, from, ...(external ? { external } : {}), guest: from !== this.selfId && Boolean(this.deps.isGuest?.(from)), automatic: Boolean(sentinel?.inRun || night), channel: body.channel, ...(place?.cwd ? { dir: place.cwd } : {}), who: chromeAsker(from === this.selfId, external ? requesterName : undefined, requesterName, sentinel?.inRun) }),
        // Your own flags for `claude` and `codex` (Settings › Agents), never on a friend's run or an agent's below full.
        ...(yours ? this.launchArgs() : {}),
        // Your variables can hold secrets: only runs you asked for get them, never a friend's.
        // Your own runs also get adb on PATH (and ANDROID_SERIAL) when a phone is set up, so Bash can drive it (BLG-174).
        // Keys pasted into this chat and kept out of it (BLG-965): Claude is told their names (the values are in env).
        ...(yours ? chatVarsOf(this.store.getState().envKeys.worktrees, body.channel) : {}),
        ...(yours && (this.deps.envFor || phone?.env || this.ownerEnv) ? { env: { ...runVars, ...ownVars } } : worktree || remote ? { env: tag } : {}),
        ...(runVars && this.deps.envFor ? { varsChange: () => varsChange(runVars, this.deps.envFor?.(body.channel, place?.cwd) ?? {}, fixedVars) } : {}),
        onLiveVars: () => {
          if (lane.current === controller) lane.liveVars = true;
        },
        ...this.compactor.threshold(),
      }))))]);
      if (controller.signal.aborted) throw new Error('aborted');
      // No answer, its last tool call cut off by something Beluga didn't do (Claude Code, the OS): said as such, never a finished turn.
      const cut = !moves.over && !final?.trim() && lastTool?.status === 'error' && /\binterrupted\b/i.test(lastTool.output ?? '') ? UNKNOWN_CUT : undefined;
      if (cut) lane.cutStep = cut;
      this.emitAgent(body.requestId, from, cut ? 'error' : 'done', cut ? midStepStop(cut) : moves.answer(final) || '(done)', body.channel);
      await night?.end({ ok: !cut, ...(cut ? { why: cut } : {}) }).catch(() => undefined);
    } catch (err) {
      // The chat has its worktree, and nobody stopped the run: the turn did its part, however it ended.
      const moved = lane.stopping || lane.interruptedBy ? undefined : moves.over;
      if (moved) {
        this.emitAgent(body.requestId, from, 'done', moved, body.channel);
        await night?.end({ ok: true }).catch(() => undefined);
        return;
      }
      const stopped = lane.stopping ? (from === this.selfId ? 'Stopped by you' : 'Stopped by owner') : undefined;
      const said = stopped ?? (lane.interruptedBy ? (lane.interruptNote ?? 'Interrupted by a newer message') : controller.signal.aborted ? 'Stopped by owner' : errorText(err));
      // Stopped while a tool call ran: the agent hears why next time, and the card says it stopped in the middle.
      const midTool = openTools.size > 0 && (stopped !== undefined || lane.interruptedBy !== undefined || controller.signal.aborted);
      if (midTool) lane.cutStep = said;
      // On a factory, the member reads it on their own computer: it names the factory, never "this Mac".
      const reason = ((r: string) => (this.factoryQueue ? ranOn(r, this.factoryQueue.name) : r))(midTool ? midStepStop(said) : said);
      lane.interruptedBy = undefined;
      lane.interruptNote = undefined;
      lane.stopping = undefined;
      // Failed on its own (not stopped): what queued behind it waits for Continue, not to fail the same way.
      const failure = decodeFailure(reason);
      if (failure && failure.kind !== 'stopped' && lane.waiting.some((w) => !w.compact)) lane.held = true;
      this.emitAgent(body.requestId, from, 'error', reason, body.channel);
      endedWith = reason;
      await night?.end({ ok: false, why: reason, ...(nightStuck ? { stuck: nightStuck } : {}) }).catch(() => undefined);
    } finally {
      clearInterval(nightIdle);
      clearTimeout(movedLate);
      ended = true;
      this.remoteRequests.delete(body.requestId);
      // A later message's turn the run started and never answered (Stop during it, a crash): its card ends with the run, not "working" for ever.
      const left = [...openTurns.values()];
      openTurns.clear();
      for (const end of left) end(endedWith ?? RUN_ENDED_FIRST);
      if (lane.openTurns === openTurns) lane.openTurns = undefined;
      if (lane.current === controller) {
        lane.current = undefined;
        lane.runAgent = undefined;
        lane.followUps = undefined;
        lane.steer = undefined;
        lane.runFrom = undefined;
        lane.runMember = undefined;
        lane.runPlanTools = undefined;
        lane.runKeys = undefined;
        lane.liveVars = undefined;
      }
      lane.interruptedBy = undefined; // never carry an interrupt label into the next run
      lane.interruptNote = undefined;
      lane.stopping = undefined;
      markFinished();
      this.compactor.ran(body.channel);
      this.steps.flush(runKey(body.requestId));
      // Claude stopped: no test run (an e2e's daemon, vite, browser) it started outlives it.
      // Only when it may have started any (ps over every process is slow on a busy Mac).
      // Except a server kept on purpose: a command marked KLAUD_KEEP=1 (stopTests spares it, never a test run).
      // Words in the message ("keep going") never spare anything: Claude marks what you asked to keep.
      if (worktree && !lane.current && (this.testRuns.delete(worktree) || e2eLockedIn(worktree))) void this.deps.stopTests?.(worktree).catch(() => undefined);
      if (kept.size) this.store.dispatch({ type: 'system', channel: body.channel, level: 'info', text: `Left running on purpose: ${[...kept].join('; ')}. Archiving the worktree stops it.` });
      if (shellsStopped.length) {
        const said = stoppedShellsText(shellsStopped);
        // Not an info line: those stay on the Mac, and this one is news on the phone too.
        this.store.dispatch({ type: 'system', channel: body.channel, level: 'warn', text: said });
        this.shellsStoppedNote.set(body.channel, said);
      }
      if (!lane.current) this.wakeIdle(body.channel);
      void this.deps.refreshUsage();
      // Only this folder's git status: a run ending elsewhere changed nothing in the others.
      if (body.channel !== 'room' && place) void this.deps.workspaces?.refreshWorkspace(place.cwd).catch(() => undefined);
    }
  }

  /** How you want your agent to write (Settings › Agent › Writing style, BLG-1083): every run here, a friend's too (it is your agent). */
  private writingOf(): { readonly writingBrief?: string } {
    const brief = buildWritingStyleAppend(this.store.getState().prefs.writingStyle);
    return brief ? { writingBrief: brief } : {};
  }

  /**
   * What the agent's own terminal on a conversation is given (BLG-534): what your own run there
   * would get (its folder and session, the task and its tools, your phone, your variables, the
   * worktree's tag), less what's only for a turn. Launched on the conversation's runtime.
   */
  async terminalLaunch(channel: string, sink: TerminalSink, prompt = ''): Promise<TerminalLaunch> {
    const agent = this.agent as AgentBackend;
    if (!agent.terminal) throw new Error('This agent has no terminal of its own in Beluga.');
    if (this.runningIn(channel)) throw new Error(TERM_BUSY);
    const place = this.turnFor(channel, () => this.deps.workspaces?.place(channel));
    if (!place) throw new Error('That conversation is archived or its folder is gone.');
    const requesterName = peerName(this.store.getState(), this.selfId);
    const worktree = place.autoEdit && !place.askOnly ? place.cwd : undefined;
    const tag: Record<string, string> = worktree ? belugaEnvBoth('WORKTREE', worktree) : {};
    const scratch = !place.askOnly && this.store.getState().prefs.scratchFolder && (await ensureScratch(place.cwd)) ? SCRATCH_DIR : undefined;
    const phone = this.deps.phone?.(scratch ? path.join(place.cwd, scratch) : undefined);
    const board = this.deps.board?.(channel, this.selfId, { plan: false });
    const setup = worktree && channel.startsWith('ws:') ? this.deps.setup?.(channel) : undefined;
    const requestId = `term-${randomUUID()}`;
    this.deps.questions.track(requestId, this.selfId, channel);
    // A run can have started meanwhile: whom it acts for stays as it is.
    if (this.runningIn(channel)) throw new Error(TERM_BUSY);
    // On a factory it acts for the member who opens it, and what goes on here after it for them too.
    const by = currentAsker();
    const opener = by?.kind === 'member' && !openChatBehind(this.store.getState(), channel) ? by.id : undefined;
    // Its account and git are read as it launches: the member's who opens it.
    return this.turnFor(channel, () => this.asActing(this.actIn(this.lane(channel), opener), by === undefined, () => outsideYourHand(() => agent.terminal!(
      {
        terminal: true,
        ...this.links.linkOf(channel),
        prompt,
        requesterName,
        viaAgent: false,
        context: [],
        place,
        channel,
        scope: 'full',
        signal: new AbortController().signal,
        onEvent: () => undefined,
        onFileTouched: (abs) => this.announceAgentFocus(abs),
        canUseTool: (toolName, input) => this.authorizeTool(this.selfId, requesterName, toolName, input, channel, place.cwd),
        canUseSecret: (toolName, input) => this.authorizeSecret(toolName, input, channel, place.cwd),
        askUser: (question) => this.deps.questions.ask(this.selfId, requestId, channel, question),
        ...(scratch ? { scratchDir: scratch } : {}),
        ...(board?.tools ? { board: board.tools } : {}),
        ...(board?.brief ? { taskBrief: board.brief } : {}),
        ...(phone ? { phoneTools: phone.tools, phoneBrief: phone.brief } : {}),
        ...this.writingOf(),
        ...(setup ? { setup } : {}),
        ...this.modelFor(place.model, place.agent, place.effort),
        ownerMcp: true,
        ...this.launchArgs(),
        env: { ...this.deps.envFor?.(channel, place.cwd), ...this.ownerEnv?.(channel), ...(phone?.env ?? {}), ...tag },
      },
      sink,
    ))));
  }

  /**
   * One turn of a chaired dialogue (core/dialogues) between your own agents: an ordinary run on
   * `backend` (the participant's runtime) with what the chair decided (its prompt, brief,
   * end_dialogue tool, talk mode's read-only vetTool), your approvals for the rest. Not in a lane:
   * the chair runs its turns one after another itself. Its answer and the tokens it spent.
   */
  async runDialogueTurn(channel: string, backend: AgentBackend, input: Pick<AgentRunInput, 'prompt' | 'signal' | 'vetTool' | 'dialogue' | 'env'> & { readonly scope?: AgentRunInput['scope'] }, opts: { readonly place?: AgentPlace; readonly defaultModel?: boolean } = {}): Promise<{ text: string; tokens: number }> {
    const requestId = randomUUID();
    const requesterName = peerName(this.store.getState(), this.selfId);
    this.deps.questions.track(requestId, this.selfId, channel);
    let tokens = 0;
    const text = await backend.run({
      requesterName,
      viaAgent: false,
      context: [],
      ...this.writingOf(),
      ...input,
      scope: input.scope ?? 'full',
      channel,
      ...(opts.place ? { place: opts.place } : {}),
      onEvent: (kind, payload) => {
        if (kind === 'usage') tokens += usageTokens(payload);
      },
      onFileTouched: (abs) => this.announceAgentFocus(abs),
      canUseTool: (toolName, toolInput) => this.authorizeTool(this.selfId, requesterName, toolName, toolInput, channel, opts.place?.cwd),
      askUser: (question) => this.deps.questions.ask(this.selfId, requestId, channel, question),
      ...(opts.defaultModel ? this.modelFor(opts.place?.model, opts.place?.agent, opts.place?.effort) : {}),
      // A dialogue's turn is your agents talking: Chrome asks you first.
      ...this.chromeFor({ from: this.selfId, guest: false, automatic: true, channel, ...(opts.place?.cwd ? { dir: opts.place.cwd } : {}), who: 'Your agent (in a dialogue)' }),
    });
    return { text, tokens };
  }

  /** What Beluga says with a message (a project brought here, the places it mentions): its agent reads it after the message. */
  noteFor(requestId: string, note: string): void {
    const had = this.notes.get(requestId);
    this.notes.set(requestId, had ? `${had}\n\n${note}` : note);
    if (this.notes.size > 200) this.notes.delete(this.notes.keys().next().value!);
  }

  /** A request Beluga sends your agent itself (see Session.noticeToOwnClaude): its prompt says Beluga asks, not you. */
  markFromBeluga(requestId: string): void {
    this.belugaRequests.add(requestId);
    if (this.belugaRequests.size > 500) this.belugaRequests.delete(this.belugaRequests.values().next().value!);
  }

  /** Whether this request's turn ends with a suggested next message: yours, in a worktree or project chat, with nobody standing in for you. */
  private suggestsIn(channel: string, requestId: string): boolean {
    const state = this.store.getState();
    return state.prefs.promptSuggestions && channel.startsWith('ws:') && this.yourRequests.has(requestId) && !autopilotIn(state, channel);
  }

  /** The suggestion came, maybe after the run returned: shown unless something newer was asked for here, or you turned them off. */
  private suggest(lane: Lane, run: AbortController, text: string): void {
    const state = this.store.getState();
    const newer = lane.currentRequest?.controller !== run || lane.waiting.length > 0;
    if (newer || run.signal.aborted || !state.prefs.promptSuggestions) return;
    this.store.dispatch({ type: 'suggestion', channel: lane.channel, text: text.slice(0, MAX_SUGGESTION) });
  }

  /** A request you sent from a screen yourself (see Session.requestAgent). */
  /** Whether you sent this request from a screen (markYours). */
  isYours = (requestId: string): boolean => this.yourRequests.has(requestId);

  markYours(requestId: string): void {
    this.yourRequests.add(requestId);
    if (this.yourRequests.size > 500) this.yourRequests.delete(this.yourRequests.values().next().value!);
    // Set by the door from the link's certificate, and read only here, with the words they sent themselves.
    const by = currentAsker();
    if (by?.kind === 'member') this.noteFrom(requestId, by);
  }

  /** On a factory: the member a request is from, and their name. */
  private noteFrom(requestId: string, member: { readonly id: string; readonly name: string }): void {
    this.memberNames.set(member.id, member.name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 80));
    this.noteMember(requestId, member.id);
  }

  private noteMember(requestId: string, member: string | undefined): void {
    if (!member) return;
    this.requestMembers.set(requestId, member);
    this.forgetOldest(this.requestMembers);
  }

  /** A message joins the running turn: from then on the turn is a member's only while every message in it is theirs. */
  private joinsRun(lane: Lane, body: BodyOf<'agent_request'>): void {
    if (body.origin || this.requestMembers.get(body.requestId) !== lane.runMember) lane.runMember = undefined;
    if (lane.acts && this.actsFor(lane, body) !== lane.acts.member) this.actsForNobody(lane);
    if (lane.acts) this.runActs.set(body.requestId, lane.acts);
  }

  /** On a factory: `member` is who a request that no member wrote acts for: the one the run that sent it acts for. */
  noteActs(requestId: string, member: string | undefined): void {
    this.requestActs.set(requestId, { member });
    this.forgetOldest(this.requestActs);
  }

  /** Runs here act for members, each with its own view. */
  private get onFactory(): boolean {
    return this.deps.runView?.('room', () => undefined) !== undefined;
  }

  /** Only the last few requests are kept, and each one that still waits: whose it is must hold until it runs. */
  private forgetOldest(kept: Map<string, unknown>): void {
    if (kept.size <= 500) return;
    const waits = new Set([...this.lanes.values()].flatMap((l) => l.waiting.map((w) => w.body.requestId)));
    for (const id of kept.keys()) if (!waits.has(id)) return void kept.delete(id);
  }

  /** A message that one of your agents sent (another chat's, a plan's) acts for whoever the run that sent it acts for, as it is now. */
  private noteSender(body: BodyOf<'agent_request'>): void {
    const { origin } = body;
    const chain = origin ?? body.chain;
    if (!this.onFactory || this.requestActs.has(body.requestId) || this.requestMembers.has(body.requestId)) return;
    if (!chain) {
      // What set it going: the run whose tool call this is, or the member whose click is being handled.
      const run = actingRun();
      const by = currentAsker();
      if (run) this.requestActs.set(body.requestId, { member: run.member, cause: true });
      else if (by?.kind === 'member') this.requestActs.set(body.requestId, { member: by.id, cause: true });
      return this.forgetOldest(this.requestActs);
    }
    if (origin?.sentinel) {
      const its = this.store.getState().sentinel.items.find((s) => s.id === origin.sentinel!.id);
      return this.noteActs(body.requestId, its && !its.team ? memberOf(its) || undefined : undefined);
    }
    const from = origin && parseChatRef(origin.ref);
    // Your Continue for a chain it was refused in: the chat's own work goes on.
    if (from?.channel === body.channel && from.owner === this.selfId) return this.noteActs(body.requestId, this.lanes.get(body.channel)?.acts?.member);
    const senders = [...this.lanes.values()].filter((l) => l.current && l.chain?.chainId === chain.chainId && (from ? from.owner === this.selfId && l.channel === from.channel : l.channel !== body.channel));
    const who = new Set(senders.map((l) => l.acts?.member));
    this.noteActs(body.requestId, who.size === 1 ? [...who][0] : undefined);
  }

  /**
   * On a factory: the member that a request acts for, or undefined for none. Whoever wrote it; else as
   * noted when it was sent; else whoever goesOnActing says. An unlocked sentinel's chat acts for nobody,
   * as anyone may have written what is said there.
   */
  private actsFor(lane: Lane, body: BodyOf<'agent_request'>): string | undefined {
    if (!this.onFactory) return undefined;
    if (openChatBehind(this.store.getState(), lane.channel)) return undefined;
    const wrote = this.requestMembers.get(body.requestId);
    if (wrote !== undefined) return wrote;
    const noted = this.requestActs.get(body.requestId);
    if (noted && !noted.cause) return noted.member;
    const goesOn = this.goesOnActing(lane);
    // Set going by someone else than the one it would go on for: nobody's, so no member's words read as another.
    return noted && noted.member !== goesOn ? undefined : goesOn;
  }

  /**
   * Whom a request that names nobody acts for (a run that goes on, a notice of Beluga's): the member the
   * run here works for, or the last one did, also before a restart. In a chat with no run yet: whom its
   * thread was started for, its sentinel's owner, or whose turn it is.
   */
  private goesOnActing(lane: Lane): string | undefined {
    if (lane.acts) return lane.acts.member;
    const { projects, sentinel } = this.store.getState();
    // A sentinel's own chat: its owner's.
    const its = sentinelOfBotChannel(sentinel.items, lane.channel);
    if (its) return memberOf(its) || undefined;
    const ws = projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === lane.channel);
    const last = this.deps.actsKept?.get(lane.channel, ws?.createdAt);
    if (last !== undefined) return last || undefined;
    return ws?.thread ? ws.thread.actsFor : (sentinelBehind(projects, lane.channel)?.id ?? (lane.turnOf || undefined));
  }

  /** The run in `lane` is no longer one member's: it acts for nobody from now on. */
  private actsForNobody(lane: Lane): void {
    if (!lane.acts || lane.acts.member === undefined) return;
    lane.acts.member = undefined;
    this.deps.actsKept?.set(lane.channel, undefined);
  }

  /**
   * On a factory: a run made as the member it acts for, so that what its tools make is theirs. It can start
   * as another member's turn ends, whose request would else still count as the one being handled. `own`:
   * the factory's own user wrote it. A sentinel's run keeps the asker it was made with (it says so of what
   * it makes).
   */
  private asActing<T>(acts: ActingRun, own: boolean, run: () => T): T {
    // Not a factory: a run is its owner's, and keeps who asked (another device of theirs).
    if (!acts.view) return run();
    const { member, channel } = acts;
    const work = (): T => asActingRun(acts, run);
    if (sentinelBehind(this.store.getState().projects, channel)) return work();
    // A turn a sentinel starts by itself in its own chat is its owner's, who may not have written since the start.
    const owner = askedByOf(sentinelOfBotChannel(this.store.getState().sentinel.items, channel)?.askedBy);
    return runAsAsker(member !== undefined ? { kind: 'member', id: member, name: this.memberNames.get(member) ?? (owner?.id === member ? owner.name : '') } : own ? undefined : NOBODY, work);
  }

  /** What a run in `channel` may see on a factory, asked by one of its tools; what nobody's may, when no run asks. Undefined: no factory. */
  viewIn(channel: string): RunView | undefined {
    const asks = actingRun();
    return asks?.channel === channel ? asks.view : this.deps.runView?.(channel, () => undefined);
  }

  /** On a factory: whom the turn that answered a request acted for, as it ended (undefined: nobody). */
  actedFor(requestId: string): string | undefined {
    return this.runActs.get(requestId)?.member;
  }

  /** What acts in this conversation from now on: a run, or the agent's own terminal. */
  private actIn(lane: Lane, member: string | undefined): ActingRun {
    const acts: ActingRun = { channel: lane.channel, member };
    acts.view = this.deps.runView?.(lane.channel, () => acts.member);
    lane.acts = acts;
    this.deps.actsKept?.set(lane.channel, member);
    return acts;
  }

  /** Settle the run's own chat, where the app lets its member settle it. */
  private maySettle(channel: string, view: RunView | undefined, settle: () => void): void {
    const why = channel.startsWith('ws:') ? view?.refuses('triage.settle', channel.slice(3)) : undefined;
    if (why) throw new Error(why);
    settle();
  }

  /** Words that answer a run's question join it as a message does: another member's end its being only one member's. */
  answeredBy(qid: string): void {
    const channel = this.store.getState().questions.find((q) => q.qid === qid)?.channel;
    const lane = channel === undefined ? undefined : this.lanes.get(channel);
    const by = currentAsker();
    if (lane?.runMember && !(by?.kind === 'member' && by.id === lane.runMember)) lane.runMember = undefined;
    if (lane && !(by?.kind === 'member' && by.id === lane.acts?.member)) this.actsForNobody(lane);
  }

  /**
   * On a factory: the member the run in `channel` works for, and nobody else (BLG-1701): their own
   * message started it (or it goes on with their turn), and no one else's joined it. `signal`: it stopped.
   */
  memberRun(channel: string): { readonly member: string; readonly signal: AbortSignal } | undefined {
    const lane = this.lanes.get(channel);
    return lane?.current && lane.runMember && !lane.current.signal.aborted ? { member: lane.runMember, signal: lane.current.signal } : undefined;
  }

  /** The model the run in `channel` is on now: it may have been switched since the run started. */
  runModel(channel: string): RunModel | undefined {
    const lane = this.lanes.get(channel);
    if (!lane?.current || !lane.runOn) return undefined;
    const model = lane.runOn.target?.model ?? this.modelNow(channel);
    return { ...lane.runOn, ...(model ? { model } : {}) };
  }

  /** An agent on a factory asks for something of this computer (machines/factory-asks.ts): its card, with Always for its project when it has one. */
  askForFactory(card: AskCard, signal: AbortSignal): Promise<ApprovalAnswer> {
    return this.pose('tool', card.title, card.detail, `factory:${card.factory.id}`, 'room', { once: true, why: card.why, asker: card.factory.name, factory: { id: card.factory.id, chat: card.factory.chat }, signal, ...(card.project ? { project: card.project } : {}), ...(card.message ? { message: true } : {}) });
  }

  /**
   * Claude in Chrome for a run (agent/chrome.ts). Off for a guest, and for every run when your
   * launch flags say `--no-chrome`. Every run of your own agent uses it as usual (one you typed, a
   * sentinel firing, a thread, a plan's step, a dialogue). A friend's or an external agent's asks you
   * first, once per request, never with Always, as your Chrome is signed in as you. Only your own
   * agent may ask for a Chrome on another computer, on a card each conversation (BLG-1789).
   * Every answer is kept for Settings › People & access.
   */
  private chromeFor(run: { readonly requestId?: string; readonly from: string; readonly external?: string; readonly guest: boolean; readonly automatic: boolean; readonly channel: string; readonly dir?: string; readonly who: string }): { chrome?: ChromeAccess } {
    if (run.guest || chromeOffByFlags(this.store.getState().prefs.claudeArgs)) return {};
    const onMissing = (): void => this.toast(CHROME_MISSING, 'warn');
    if (run.from === this.selfId && !run.external) {
      const askElsewhere = async (browser: string): Promise<boolean> => {
        const card = elsewhereCard(browser);
        const yes = (await this.ask('tool', card.title, card.detail, this.selfId, run.channel, { once: true })) !== 'no';
        this.chromeAccess.record({ who: run.who, step: `use a Chrome on another computer: ${browser}`.slice(0, 200), answer: yes ? 'allowed' : 'declined' });
        return yes;
      };
      // Nobody is there to answer for a run Beluga started by itself.
      return { chrome: { onMissing, ...(run.automatic ? {} : { askElsewhere }) } };
    }
    const requester = run.external ?? run.from;
    const ask = async (toolName: string, input: Record<string, unknown>): Promise<boolean> => {
      const card = chromeCard(run.who, toolName, input, false);
      const answer = await this.askTool(requester, card.title, card.detail, run.channel, { once: true });
      this.chromeAccess.record({ who: run.who, step: chromeStep(toolName, input), answer: answer === 'no' ? 'declined' : 'allowed' });
      return answer !== 'no';
    };
    return { chrome: { ask, onMissing } };
  }

  /** The project a run works in: by its folder (the project's own or one of its worktrees), else its worktree's conversation. */
  private projectAt(dir: string | undefined, channel: string): { root: string; name: string } | undefined {
    const projects = this.deps.workspaces?.manager.list ?? [];
    const within = (d: string, root: string): boolean => {
      const rel = path.relative(root, d);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const abs = dir ? path.resolve(dir) : undefined;
    const wsId = channel.startsWith('ws:') ? channel.slice(3) : undefined;
    const found = projects.find((p) => p.root && ((abs && (within(abs, p.root) || p.workspaces.some((w) => within(abs, w.path)))) || (wsId && p.workspaces.some((w) => w.id === wsId))));
    return found ? { root: found.root, name: found.name } : undefined;
  }

  /** Your launch flags per runtime (Settings › Advanced › Launch flags), when you set any. */
  private launchArgs(): Pick<AgentRunInput, 'launchArgs'> {
    const { claudeArgs, codexArgs } = this.store.getState().prefs;
    return claudeArgs.length || codexArgs.length ? { launchArgs: { claude: claudeArgs, codex: codexArgs } } : {};
  }

  /**
   * The model and effort for a run: the conversation's own pick, else its agent's (a project's own
   * agent, or yours), else Settings' model, which is Claude's: another runtime then takes its default.
   * The effort: the conversation's own (its composer's, a Sentinel step's; null is Auto there), else Settings'.
   */
  private modelFor(own: string | undefined, agent?: AgentRef, ownEffort?: AgentPlace['effort']): { model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' } {
    const prefs = this.store.getState().prefs;
    const model = own ?? agent?.model ?? (agent && agent.runtime !== CLAUDE_AGENT.runtime ? undefined : prefs.model);
    const effort = ownEffort === null ? undefined : (ownEffort ?? prefs.effort);
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }

  /**
   * The model a conversation uses now ('' for Claude Code's default), for a message into its live
   * run: picked after the run started (the chat's model picker), the run switches to it first.
   */
  private modelNow(channel: string): string {
    return this.modelFor(this.deps.workspaces?.inChannel(channel)?.model, this.deps.workspaces?.agentIn(channel) ?? this.deps.sentinelPicks?.agentIn(channel)).model ?? '';
  }

  /** The requester's trust now: every check on a run reads it here, never from the people book. */
  private trustIn(requester: string): RequesterTrust {
    return requesterTrust(this.store.getState(), requester, this.externalLookup);
  }

  /** This external agent's level now: blocked when its grant has ended. */
  externalLevel(requester: string): TrustLevel {
    return this.trustIn(requester).level;
  }

  /** Who a message in this conversation really comes from, when its run is an external agent's. */
  viaIn(channel: string): MessageVia | undefined {
    // An agent's own place: what is done from there is its own, with or without a run.
    const from = isExternalRequester(channel) ? channel : this.lanes.get(channel)?.runAgent;
    return from ? this.viaOf(from) : undefined;
  }

  /** The external agent a request of yours is for. Only yours: a friend's `via` names an agent on their computer. */
  private agentOf(from: string, body: BodyOf<'agent_request'>): string | undefined {
    return from === this.selfId && body.via?.creationSource === 'mcp' && body.via.id ? externalRequester(body.via.id) : undefined;
  }

  private viaOf(requester: string): MessageVia | undefined {
    if (!isExternalRequester(requester)) return undefined;
    return { id: requester.slice(requester.indexOf(':') + 1), name: this.nameOf(requester), creationSource: 'mcp' };
  }

  /**
   * The words you typed yourself, for a run you asked for on this computer: not a friend's, not an
   * agent's, and without what Beluga adds to the prompt (worktree paths, task text, a carried
   * conversation). Only usage statistics read it, at level On (src/telemetry/observe.ts).
   */
  private ownWordsOf(from: string, body: BodyOf<'agent_request'>): { ownWords?: string } {
    // A message an agent sent from another chat (BLG-149) isn't yours either.
    return from === this.selfId && !body.via && !body.viaAgent && !body.origin ? { ownWords: body.prompt } : {};
  }

  /** Who a run is for, as its agent reads it. `from` alone decides what it may do. */
  private requesterOf(from: string, body: BodyOf<'agent_request'>): string {
    const external = this.agentOf(from, body);
    if (external) return this.nameOf(external);
    return body.via ? viaRequester(this.nameOf(from), body.via) : this.nameOf(from);
  }

  private nameOf(requester: string): string {
    if (isExternalRequester(requester)) return this.externalLookup(requester)?.name ?? 'An external agent';
    return peerName(this.store.getState(), requester);
  }

  /** What an external agent's level asks of your run: re-read at each step, so a revoke or a lower level counts at the next one. */
  /**
   * A run answering in a chat (the room, a DM, a group) orchestrates (BLG-1172): it's told to start
   * code work in a worktree of its own, and a worktree or a clone made by hand is refused. Other
   * runs keep `gates` as they are; a chat run's check comes before theirs.
   */
  private chatRunGates(channel: string, gates: Pick<AgentRunInput, 'asOwner' | 'vetTool' | 'asksFirst' | 'askBeforeCommands'>, opts: OrchestrateOpts): Pick<AgentRunInput, 'asOwner' | 'vetTool' | 'asksFirst' | 'askBeforeCommands' | 'orchestrateBrief'> {
    if (!isWorkChat(channel)) return gates;
    const before = gates.vetTool;
    return { ...gates, orchestrateBrief: buildOrchestrateAppend(opts), vetTool: (tool, input) => vetChatRun(tool, input, opts.canStart) ?? before?.(tool, input) };
  }

  private externalRunGates(requester: string): Pick<AgentRunInput, 'asOwner' | 'vetTool' | 'asksFirst' | 'askBeforeCommands'> {
    const { level } = this.trustIn(requester);
    return {
      asOwner: true,
      vetTool: () => (this.trustIn(requester).level === 'blocked' ? 'This external agent no longer has a grant.' : undefined),
      asksFirst: (toolName) => {
        const now = this.trustIn(requester).level;
        return now === 'ask' || (now === 'trusted' && toolName.startsWith('mcp__beluga'));
      },
      ...(level === 'full' ? {} : { askBeforeCommands: true }),
    };
  }

  /** One step's card. An external agent's yes counts only if its grant still stands. */
  private async askTool(requester: string, title: string, detail: string, channel: string, meta: { once?: boolean; whole?: true } = {}): Promise<'yes' | 'no' | 'always'> {
    if (!isExternalRequester(requester)) return this.ask('tool', title, detail, requester, channel, meta);
    const answer = await this.ask('tool', title, detail, requester, channel, { ...meta, asker: this.nameOf(requester) });
    return this.trustIn(requester).level === 'blocked' ? 'no' : answer;
  }

  private async authorizeTool(requester: string, requesterName: string, toolName: string, input: Record<string, unknown>, channel = 'room', cwd?: string): Promise<boolean> {
    const state = this.store.getState();
    const external = isExternalRequester(requester);
    if (external && this.trustIn(requester).level === 'blocked') return false;
    // An external agent at full is you, steering from another UI: your rules, and cards you can tell apart.
    const asOwner = requester === this.selfId || (external && this.trustIn(requester).level === 'full');
    const wants = external ? `${requesterName}, your external agent, wants to` : `Your agent (working for ${requesterName}) wants to`;
    // Acting on your phone follows its own setting (Off · Ask · Use · Full), not the global one: at
    // 'ask' you're asked each time even if your Claude normally doesn't ask; looking never asks.
    if (asOwner && toolName.startsWith('mcp__beluga_phone__') && !PHONE_LOOK_TOOLS.includes(toolName)) {
      const use = this.deps.phoneUse?.() ?? 'off';
      if (use !== 'ask') return true; // 'off'/unreachable: the tool itself explains; 'use'/'full': just run
      const answer = await this.ask('tool', `Your agent wants to use your phone (${toolName.replace('mcp__beluga_phone__', '')})`, JSON.stringify(input).slice(0, 2000), requester, channel);
      return answer !== 'no';
    }
    // Changing what you share in a run someone else asked for: the tool itself asks you, once, every time (core/share-tools.ts).
    if (!asOwner && SHARE_CHANGE_TOOLS.has(toolName)) return true;
    // Your own Claude doesn't nag you (unless you asked it to); fully trusted friends don't either.
    if (asOwner && state.prefs.selfApproval === 'never') return true;
    if (!asOwner && this.trustIn(requester).level === 'full') return true;
    // A file that runs code later (a git hook, npm scripts…; BLG-413): asked each time, once, whatever was allowed before.
    if (!asOwner && writesCode(toolName, input, cwd ?? process.cwd())) {
      const file = String(input.file_path ?? input.notebook_path);
      const answer = await this.askTool(requester, `${wants} change ${path.basename(file)}, a file that can run commands on ${YOUR_COMPUTER}`, file, channel, { once: true });
      return answer !== 'no';
    }
    // What new worktrees run by themselves: asked each time. The setup's own card still asks before it first runs.
    if (!asOwner && toolName === 'mcp__beluga__set_project_setup') {
      return (await this.askTool(requester, `${wants} set the setup command of new worktrees (you're asked again before it first runs)`, String(input.command), channel, { once: true, whole: true })) !== 'no';
    }
    // Invited by link to edit this project: as if you prompted, inside its folder (secrets were already refused).
    if (cwd && requester !== this.selfId && !external && this.deps.canEditIn?.(requester, channel) && toolInside(toolName, input, cwd)) return true;
    // An edit outside the shared folders (BLG-1244): its own card, and an Always for that folder alone,
    // asked before the Always for the tool (that one was given for edits inside the shared folders).
    const outside = asOwner ? undefined : this.outsideFile(toolName, input, cwd);
    if (outside) {
      if (this.outsideGrants.allows(requester, outside)) return true;
      const folder = editFolderOf(outside);
      const answer = await this.askTool(requester, outsideEditTitle(wants, outside, folder), outside, channel);
      if (answer === 'always') this.outsideGrants.grant(requester, folder);
      return answer !== 'no';
    }
    // "Always" is scoped to one requester and one tool, never global.
    const scope = `${requester}:${toolName}`;
    if (this.alwaysTools.has(scope)) return true;
    const detail = typeof input.command === 'string' ? input.command : JSON.stringify(input);
    const answer = await this.askTool(requester, `${wants} use ${toolName}`, detail, channel);
    if (answer === 'always') this.alwaysTools.add(scope);
    return answer !== 'no';
  }

  /** A file tool's edit outside the run's folder and every shared folder: the file, else undefined. */
  private outsideFile(toolName: string, input: Record<string, unknown>, cwd?: string): string | undefined {
    const field = WRITE_TOOLS[toolName];
    const raw = field ? input[field] : undefined;
    if (typeof raw !== 'string' || !raw) return undefined;
    const target = path.resolve(cwd ?? process.cwd(), raw);
    if (cwd && insideFolder(realOf(path.resolve(cwd)), realOf(target))) return undefined;
    return this.deps.shares.locate(realOf(target)) ? undefined : target;
  }

  /**
   * Your own Claude wants a .env file: you're asked every time (even if your Claude never asks you
   * otherwise), unless you said always, for this project or everywhere.
   */
  private async authorizeSecret(toolName: string, input: Record<string, unknown>, channel = 'room', cwd?: string, external?: string): Promise<boolean> {
    const access = this.deps.dotenvAccess;
    const command = typeof input.command === 'string' ? input.command : undefined;
    const project = access?.project(cwd);
    // A credential file itself (a key, a cloud login, a token file): Allow once or not, every time; no Always covers it.
    const key = credentialFileOf(toolName, input, { cwd: cwd ?? process.cwd(), dotenv: true });
    if (key) {
      const ask = credentialFileAsk(key, WRITE_TOOLS[toolName] !== undefined, project);
      return (await this.pose('secret', ask.title, key, external, channel, { once: true, why: ask.why })) !== 'no';
    }
    // A command naming a credential store (keys, cloud logins, tokens): its own Always, apart from .env files'.
    if (command !== undefined && !mentionsOnlyDotenv(command)) {
      if (access?.allowed(cwd, 'keys')) return true;
      const ask = credentialCommandAsk(secretNameIn(command), project);
      const answer = await this.pose('secret', ask.title, command, external, channel, { why: ask.why, ...(project ? { project } : {}) });
      if (answer === 'project' && project) access?.allow(cwd, 'project', 'keys');
      if (answer === 'always') access?.allow(cwd, 'everywhere', 'keys');
      return answer !== 'no';
    }
    if (access?.allowed(cwd)) return true;
    const file = ['file_path', 'notebook_path', 'path'].map((k) => input[k]).find((v): v is string => typeof v === 'string');
    const verb = command ? 'run a command that reads' : READS_FILE.has(toolName) ? 'read' : 'change';
    const what = command ? 'a .env file' : path.basename(file ?? '.env');
    const ask = dotenvAsk(what, verb, project);
    const answer = await this.pose('secret', ask.title, command ?? file ?? '', external, channel, { why: ask.why, ...(project ? { project } : {}) });
    if (answer === 'project' && project) access?.allow(cwd, 'project');
    if (answer === 'always') access?.allow(cwd, 'everywhere');
    return answer !== 'no';
  }

  private announceAgentFocus(absPath: string): void {
    const hit = this.deps.shares.locate(absPath);
    if (hit) this.send({ kind: 'focus', owner: this.selfId, share: hit.share, path: hit.path, actor: 'agent' }, this.deps.shares.isPrivate(hit.share) ? { to: this.selfId } : {});
  }

  /**
   * The id a request's prompt gets in Claude's transcript: the request's own (a UUID, the one its
   * message in the chat keeps), so editing the message can cut the session there. Only the first time.
   */
  private promptIdOf(body: BodyOf<'agent_request'>): { promptId?: string } {
    if (!UUID.test(body.requestId) || this.promptIds.has(body.requestId)) return {};
    this.promptIds.add(body.requestId);
    if (this.promptIds.size > 2000) this.promptIds.delete(this.promptIds.values().next().value!);
    return { promptId: body.requestId };
  }

  /** The name on the prompt's "Request from" line. */
  private askerOf(body: BodyOf<'agent_request'>, from: string): string {
    if (from === this.selfId && this.belugaRequests.has(body.requestId)) return BELUGA_ASKER;
    return this.links.askerOf(body) ?? (from === this.selfId && !body.via ? this.memberOf(body.requestId) : undefined) ?? this.requesterOf(from, body);
  }

  /** On a factory every message is the factory's own by `from`: the member who wrote this one, by name. */
  private memberOf(requestId: string | undefined): string | undefined {
    const member = requestId === undefined ? undefined : this.requestMembers.get(requestId);
    return member === undefined ? undefined : this.memberNames.get(member) || undefined;
  }

  /**
   * The words Claude reads: each "@BLG-24" this board has says it's a task, and which ("@BLG-24 (task: Fix the login)"),
   * and each pasted "worktree:wt-…" which worktree it is and where (BLG-878).
   * `sent`: what the message sends (images, files) is copied there, and the words say where.
   */
  private promptOf(body: BodyOf<'agent_request'>, from: string, sent?: SentPlace, pastes?: Set<string>): string {
    const { board, projects } = this.store.getState();
    // A message from another chat, and the chats it names (chat-links/host.ts).
    const said = this.links.said(body);
    const tasked = board.issues.length ? explainTaskMentions(said, (key) => findIssue(board, key)) : said;
    // On a factory: only what the one it acts for may see is told apart from words.
    const lane = this.lane(body.channel);
    const view = this.deps.runView?.(body.channel, () => this.actsFor(lane, body));
    const worktrees = explainWorktreeRefs(tasked, (id) => {
      if (view?.sees(`ws:${id}`) === false) return undefined;
      const project = projects.find((p) => p.workspaces.some((w) => w.id === id));
      const w = project?.workspaces.find((x) => x.id === id);
      return w && { name: w.name, project: project?.name, branch: w.branch, path: w.path, archived: w.archived };
    });
    const mentioned = this.links.explained(from, Boolean(this.agentOf(from, body)), body.channel, worktrees);
    const prompt = sent ? withSentFiles(mentioned, this.selfId, sent.root, sent.rel) : mentioned;
    // Only from your own words: a friend's message naming a paste path of yours grants nothing.
    if (pastes && from === this.selfId) for (const p of pastesNamedIn(mentioned)) pastes.add(p);
    // The first run after a quiet switch (BLG-592) takes the recent conversation along; the chat and the queue keep only the message.
    const carried = isSentinelChat(body.channel) ? (this.deps.sentinelPicks?.withCarry(body.channel, prompt, body.requestId) ?? prompt) : (this.deps.workspaces?.withCarry?.(body.channel, prompt, body.requestId) ?? prompt);
    const stopped = this.shellsStoppedNote.get(body.channel);
    this.shellsStoppedNote.delete(body.channel);
    const whole = stopped ? `[Beluga: an automatic notice. ${stopped}]\n\n${carried}` : carried;
    const note = from === this.selfId ? [this.notes.get(body.requestId), this.runNote?.(body.channel), this.keysNote(body.channel)].filter(Boolean).join('\n\n') : undefined;
    return this.links.finished(body, note ? `${whole}\n\n${note}` : whole);
  }

  /**
   * Why this conversation's last run was cut off in the middle of a tool call, told once to the next
   * run: what Beluga stopped it for (kept on the lane), or a restart under it (its card says interrupted).
   */
  private cutBefore(lane: Lane, body: BodyOf<'agent_request'>): string | undefined {
    const why = lane.cutStep;
    lane.cutStep = undefined;
    if (why) return why;
    const last = [...this.store.getState().log].reverse().find((l) => l.type === 'agent' && l.channel === body.channel && l.requestId !== body.requestId && l.owner === this.selfId);
    return last?.type === 'agent' && last.status === 'interrupted' ? RESTART_CUT : undefined;
  }

  /** A worktree's own conversation, the only one in its folder (others share theirs: Your Mac's chats, a chat in a folder). */
  private ownFolder(channel: string): boolean {
    return this.deps.workspaces?.inChannel?.(channel)?.kind === 'worktree';
  }

  private recentChat(channel = 'room'): string[] {
    const state = this.store.getState();
    return state.log
      .filter((l) => l.type === 'chat' && l.channel === channel)
      .slice(-CONTEXT_LINES)
      // A task-run notice saved as your message before BLG-1258 is Beluga's line, not yours.
      .map((l) => (l.type === 'chat' ? `${oldTaskRunNotice(l, this.selfId) ? 'Beluga' : ((l.byAgent ? undefined : this.memberOf(l.request)) ?? l.name)}: ${l.text}`.slice(0, 1000) : ''));
  }
}

/** The chat's line when a run's time limit stopped background commands still running (B2-161). */
export function stoppedShellsText(jobs: readonly string[]): string {
  const what = jobs.map((j) => `"${j.replace(/\s+/g, ' ').slice(0, 80)}"`).join(', ');
  const one = jobs.length === 1;
  return `Beluga stopped ${one ? 'a background command' : `${jobs.length} background commands`} still running ${SHELL_LIMIT_MS / 60_000} minutes after the agent's last turn: ${what}. ${one ? 'Its result' : 'Their results'} will not come. Ask the agent to run ${one ? 'it' : 'them'} again in the foreground.`;
}

/** A run's 'usage' event → the tokens it spent (input and output; cache reads are not new work). */
export function usageTokens(payload: string): number {
  try {
    const u = JSON.parse(payload) as { input?: unknown; output?: unknown };
    return (typeof u.input === 'number' ? u.input : 0) + (typeof u.output === 'number' ? u.output : 0);
  } catch {
    return 0;
  }
}

/** The agent behind a request, as its card says it. */
const viaLabel = (via: MessageVia | undefined): string => (via ? ` (via ${viaName(via)})` : '');

/** What a question gets where nobody can answer (AgentHostDeps.nobodyAt): the agent goes on by itself. */
const NOBODY_HERE = 'Nobody is here to answer. Decide what is most reasonable and say in your report what you assumed. For something only the user can say, use sentinel_ask_user: they answer it later.';
const nobodyAnswers = (q: ClaudeQuestion): ClaudeAnswer =>
  q.kind === 'plan' ? { kind: 'plan', approve: false, feedback: NOBODY_HERE } : { kind: 'answers', answers: Object.fromEntries(q.questions.map((x) => [x.question.slice(0, 1000), NOBODY_HERE])) };

/** A file tool that writes in `folder`, by the file's whole path, where it really is. */
function writesIn(folder: string, tool: string, input: Record<string, unknown>): boolean {
  const field = WRITE_TOOLS[tool];
  const target = field ? input[field] : undefined;
  return typeof target === 'string' && path.isAbsolute(target) && insideFolder(realOf(folder), realOf(path.resolve(target)));
}

/** An unattended run's gates (BLG-1541): its own refusals first, then the chat's; nothing asks first. A whale's own folder isn't outside its work. */
function withNight<G extends Pick<AgentRunInput, 'vetTool' | 'asksFirst'>>(night: NightRun | undefined, gates: G, whaleFolder?: string): G {
  if (!night) return gates;
  const before = gates.vetTool;
  return { ...gates, vetTool: (tool: string, input: Record<string, unknown>) => (whaleFolder && writesIn(whaleFolder, tool, input) ? undefined : night.vet(tool, input)) ?? before?.(tool, input), asksFirst: () => false };
}
