import type { MainWrites } from '../agent/main-writes.js';
import type { SentinelMark } from '../shared/sentinel-mark.js';
import type { AgentRef } from '../protocol.js';
import type { Effort } from '../shared/settings-schema.js';
import type { ThreadRecord } from '../shared/threads.js';
import type { AskedFrom } from '../shared/chat-work.js';
import type { Carried } from './carried.js';
import type { AskedBy } from '../shared/asked-by.js';
import type { Status } from './git.js';
import type { ForkOf } from './github.js';
import type { DefaultBranch, FetchProblem } from './sync.js';
import type { ProjectScripts, ResolvedScripts } from './scripts.js';

/** How the main folder stands with Plastic (from `cm status --header`), as last asked. */
export interface PlasticLine {
  /** The Plastic branch the workspace is on ("/main"). */
  readonly branch?: string;
  /** The changeset the workspace has. */
  readonly changeset?: number;
  /** On a changeset, not a branch: the branch that changeset was checked in on (cm find changeset), when cm says; '' when cm says none (deleted since). */
  readonly changesetBranch?: string;
  /** false: the branch has newer changesets than the workspace (Update main brings them). */
  readonly atHead?: boolean;
  /** Commits on main that aren't checked in to Plastic yet. */
  readonly toCheckIn: number;
  readonly checkedAt?: number;
  /** Why the last `cm status` failed (cm missing, signed out, the server unreachable). */
  readonly error?: string;
  /** Tasks use Plastic (no git anywhere): each one a Plastic workspace on its own branch (plastic-tasks.ts). */
  readonly native?: true;
  /** The branch new tasks start from and merge into, when one is set (Project Settings); unset: the main folder's. */
  readonly workedOn?: string;
  /** New tasks keep their work as pending changes in the main folder, when that is set (Project Settings; plastic-pending.ts). */
  readonly pendingChanges?: true;
}

/**
 * A worktree's Plastic code review, in GitHub's pull request's place. The main folder's one
 * workspace stays on main, so the review's child branch lives in a second, partial (Gluon) Plastic
 * workspace that Beluga keeps for the project (`dir`): only the files the worktree's commits changed load there, are
 * checked in to the child branch, and `cm codereview` opens the review on that branch.
 */
export interface PlasticReview {
  /** The review's number in Plastic. */
  readonly id: number;
  /** Its Plastic branch ("/main/beluga-task"). */
  readonly branch: string;
  /** The worktree commit last checked in to it: commits after it aren't in the review yet. */
  readonly head: string;
  readonly changeset?: number;
  /** As Plastic says it: "Under review", "Reviewed", "Rework required". */
  readonly status?: string;
  readonly checkedAt?: number;
  /** Why the last status check failed. */
  readonly error?: string;
}

/** Claude usage in one workspace, summed over every run. */
export interface WorkspaceUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Estimated cost in USD (what the SDK reports; not a bill). */
  readonly cost: number;
  readonly runs: number;
  /** A local or bring-your-own model (BLG-450): no plan, no cost; how fast its last turn wrote, in tokens a second. */
  readonly local?: { readonly tps?: number };
  /** The SDK reports running totals per conversation; remembered to add only what's new. */
  readonly lastSession?: string;
  readonly last?: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly cost: number };
  /** What each local day ("2026-10-18") added, the last few weeks (see usage-days.ts). */
  readonly days?: Readonly<Record<string, UsageDay>>;
  /** When Claude last reported usage here (epoch ms). */
  readonly lastAt?: number;
}

/** Claude usage on one day: tokens (input, output and cache writes) and estimated cost in USD. */
export interface UsageDay {
  readonly tokens: number;
  readonly cost: number;
}

export type WorkspaceKind = 'main' | 'worktree' | 'chat';

/** What checking a pull request out in a worktree needs to know about it (BLG-633). */
export interface PullHead {
  readonly number: number;
  /** Its head branch (headRefName). */
  readonly branch: string;
  /** For the worktree's name. */
  readonly title?: string;
  /** The branch it merges into: the worktree is compared with it. */
  readonly base?: string;
  /** Its branch is on a fork: fetched from GitHub's pull ref. */
  readonly fork?: boolean;
}

/** What renaming a workspace did: its name, and a worktree's branch (`branchKept`: why it kept its name). */
export interface RenameResult {
  readonly name: string;
  readonly branch?: string;
  readonly branchKept?: 'pushed' | 'plastic';
}

/** What we remember about a workspace between runs. */
export interface WorkspaceRecord {
  readonly id: string;
  readonly projectRoot: string;
  readonly name: string;
  /** The user set this name. Automatic titles must preserve it. */
  readonly nameSetByUser?: boolean;
  readonly path: string;
  readonly kind: WorkspaceKind;
  readonly branch?: string;
  readonly base?: string;
  readonly createdAt: number;
  readonly archived?: boolean;
  /** Being archived (B2-62): saved before the slow work, so an archive a quit cut short is finished at the next start. */
  readonly archiving?: boolean;
  /**
   * Its sessions in OpenCode itself (B2-168): being archived there, archived (so Restore brings them
   * back), or being brought back. One still "being" at the next start is asked once more.
   */
  readonly inOpenCode?: 'archiving' | 'archived' | 'restoring';
  /** Archived smartly: how much space it freed, what it kept, and what makes the rest again. */
  readonly archive?: { readonly freedBytes: number; readonly keptBytes: number; readonly remake: readonly string[]; readonly at: number };
  /**
   * Archived with nothing on its branch (no commit or changeset of its own, nothing uncommitted): the
   * branch was removed, and Restore makes it again at `at` (a commit, or a Plastic changeset).
   * `newest`: `at` couldn't be found, so the next Restore starts it from its base's newest point.
   */
  readonly branchRemoved?: { readonly at: string; readonly newest?: true };
  /** Its own Docker Compose projects whose containers archiving removed: their volumes, networks and images go when it's deleted (BLG-1173). */
  readonly dockerProjects?: readonly string[];
  /** Folders its agent made with `git worktree add` by hand (a milestone checker's temporary one): those worktrees are its own (`inChat`), wherever they are (BLG-1377). */
  readonly madeWorktrees?: readonly string[];
  /** The conversation to resume in this workspace (its runtime's own id: see sessionRuntime). */
  readonly sessionId?: string;
  /** The runtime sessionId and forkFromSession belong to (unset: 'claude'); another runtime never resumes them. */
  readonly sessionRuntime?: string;
  /** The agent picked for this workspace (unset: your default). */
  readonly agent?: AgentRef;
  /** Switched quietly from this agent (its name, BLG-592): the recent conversation goes with your next message, then this clears. */
  readonly carryFrom?: string;
  /**
   * Its agent's session came along from another computer (BLG-1694): `session` is its id, `dir` the
   * folder it worked in there. The next message resumes it, instead of the replay `carryFrom` asks
   * for, when the agent here can read it. Then both clear.
   */
  readonly movedSession?: { readonly session: string; readonly dir: string };
  /** Which of your subscriptions of its agent's provider it runs on (a stateKey, shared/subscriptions.ts; unset: the default). */
  readonly subscription?: string;
  /** Set on forks until their first run, so Claude branches the parent's conversation. */
  readonly forkFromSession?: string;
  readonly forkedFrom?: string;
  /** Local changes that came along from another workspace as it started (B2-57, carried.ts): never committed or checked in while they are as they came. */
  readonly carried?: Carried;
  /** Carried files set aside while a Plastic task's merge is solved and checked in (bringParentIn, B2-147), each with its hash in the folder once set aside ('' : none there): they wait in its carried pack and come back after (layCarriedBack), unless the folder's file changed meanwhile. */
  readonly carriedAside?: Readonly<Record<string, string>>;
  /** Brought in from a conversation outside Beluga: Claude Code's or Codex's session id (BLG-321), else "gemini-cli:<id>" or "<app>:<id>" for an export's (BLG-1597). */
  readonly importedSession?: string;
  /** Hashes of env files copied into this worktree at creation, to detect changes later. */
  readonly envSnapshot?: Readonly<Record<string, string>>;
  /** Env files changed here that you said stay in this worktree (by their hash then): not asked again until they change. */
  readonly envKept?: Readonly<Record<string, string>>;
  /** Env files a factory's member sent for this worktree alone: never offered to, or copied into, the project's folder. */
  readonly envSent?: readonly string[];
  /** Model picked for this conversation (unset: your default). */
  readonly model?: string;
  /**
   * Thinking effort picked for this conversation (its composer, or a Sentinel step's, BLG-498):
   * null is Auto picked here (the agent decides, whatever Settings says); unset: Settings'.
   */
  readonly effort?: Effort | null;
  readonly usage?: WorkspaceUsage;
  /** Handed off to a friend (their name), who continues it on their computer. */
  readonly handedTo?: string;
  /** Came from a friend's handoff (their name). */
  readonly handedFrom?: string;
  /** A chat in a project's main folder: what the owner approved it to change there, when it was started (agent/main-writes.ts). */
  readonly mainWrites?: MainWrites;
  /** An external agent started it: its grant's id and name, for the label and for what it may do here. */
  readonly startedByAgent?: { readonly id: string; readonly name: string };
  /** An external agent (at any trust) or another computer had a part in it: a setup your agent finds here isn't surely its own (Workbench.causedElsewhere). */
  readonly elsewhere?: true;
  /** Who below Full trust its files came from, by name (a friend's handoff or fork, a fork's pull request, who can write in it), kept by a fork of it. */
  readonly othersFiles?: string;
  /** A mention of Beluga in Slack started it (BLG-1512): where it was asked ("#general", or a direct message), for its row's mark. */
  readonly fromSlack?: { readonly where: string };
  /** Started from a chat (BLG-1172): it reports back there, and who asked may follow it (core/chat-work). */
  readonly askedFrom?: AskedFrom;
  /** A sentinel had it made with nobody asking (docs/sentinel-bots.md): what it does counts as the sentinel's (core/sentinel/run-behind.ts). */
  readonly sentinel?: SentinelMark;
  /** Another of your devices asked for it, over a device link (BLG-1340): that device owns it; Take Over Here clears it. */
  readonly askedBy?: AskedBy;
  /** The chat whose agent started this task's worktree with task_start (its channel): told when a run here ends or asks. */
  readonly startedInChat?: string;
  /** Kept on this factory (BLG-1669): its owner asked to keep it, or Beluga left it because removing it would lose work (why). */
  readonly kept?: { readonly why: string; readonly at: number };
  /** A copy of a worktree on another computer (`from`), here only to run its commands (factory/warm-copies.ts): it goes by itself unless kept. */
  readonly runCopy?: { readonly from: string; readonly branch: string };
  /** Someone chose Keep on it (BLG-1712): Beluga never puts it away by itself (a chat's: nor the worktrees it works in). Apart from `kept`, whose Remove deletes at once. */
  readonly stay?: { readonly at: number };
  /** Beluga archived it by itself, and why. */
  readonly putAway?: { readonly why: string; readonly at: number };
  /** Continued on another computer of yours (its name, BLG-808): archived here once it ran there. */
  readonly continuedOn?: string;
  /** Continued here from another computer of yours (its name). */
  readonly continuedFrom?: string;
  /**
   * A chat: the worktrees it works in (their ids, in the order they were added). The first that
   * isn't archived is its primary: its agent's working folder; the others are extra folders it may
   * edit. A chat stays a chat: each worktree has its own branch, pull request and merge.
   */
  readonly worktrees?: readonly string[];
  /** A worktree a chat works in (its id): no conversation of its own; its agent is that chat's. */
  readonly chat?: string;
  /** The folder this conversation's agent session last ran in: Beluga carries the session when its working folder changes. */
  readonly sessionDir?: string;
  /** Another agent started this chat through the thread tools (core/threads). Its harness stays in `agent`. */
  readonly thread?: ThreadRecord;
  /** Archived because this chat (its id) was: restoring that chat restores it too. Unset: archived on its own. */
  readonly archivedWith?: string;
  /** A conversation started for one job: 'sync_main' is Claude bringing the main folder up to date. */
  readonly purpose?: 'sync_main';
  /** You carried on after this PR merged (Continue After Merge): it and older ones are done, so the branch can have a new one. */
  readonly prDone?: number;
  /**
   * That PR (Continue After Merge): Claude is told its earlier work shipped in it, and that what's new goes in a new one.
   * `head`: the commit it merged at, so Delete warns only about commits made after it (BLG-831).
   */
  readonly prShipped?: { readonly number: number; readonly url?: string; readonly into: string; readonly head?: string };
  /** The PR whose merge this chat already shows (its merged line): said once, across restarts too. */
  readonly mergeSaid?: number;
  /** The commit its pull request merged at, as GitHub last said (BLG-833): only commits after it count as pushed nowhere. */
  readonly mergedHead?: string;
  /**
   * Merge When Ready: Beluga merges PR `number` itself once its checks pass (and stops, saying why,
   * if they fail or it conflicts). Not GitHub's auto-merge: that merges at once when no check is required.
   */
  readonly mergeWhenReady?: MergeWait;
  /** Its Plastic code review, a Plastic project's pull request: see plastic.ts. */
  readonly plasticReview?: PlasticReview;
  /**
   * A Plastic project's task (plastic-tasks.ts): its folder is a Plastic workspace (`workspace`, its
   * name there) on its own branch (`branch`) under the one it merges into (`base`), in repository
   * `rep`. `baseCs`: the changeset of `base` it has (where it began, or what was last brought in).
   */
  readonly plasticTask?: {
    readonly rep: string;
    readonly baseCs: number;
    readonly workspace: string;
    /** Each message's restore point (its request id → the changeset the folder was on as it went). */
    readonly points?: Readonly<Record<string, number>>;
    /** Its branch's changeset Beluga last merged: a rewind can't go back past it. */
    readonly merged?: number;
    /** Files Beluga wrote conflict markers in (bringParentIn): nothing lands or merges while one still has them. */
    readonly unsolved?: readonly string[];
    /** A friend's task's branch it started from (Run Here: your agent on their task finds it again). */
    readonly from?: string;
    /**
     * Pending changes mode (plastic-pending.ts): the task has no branch of its own (`branch` is unset)
     * and nothing is checked in unless the owner asks. A task made now has no folder of its own: its
     * `path` is the project's main folder, where its agent works on the owner's files (inMainFolder).
     * `laid`: the task's files there, per path, by hash after its turn (GONE: it deleted the file).
     * An older task (its own folder, legacy) copies its work in when a turn ends: `laid` is what Beluga
     * put there. `checkedIn`: that work was checked in from the main folder and nothing new was done since.
     */
    readonly pendingMode?: {
      readonly laid: Readonly<Record<string, string>>;
      readonly checkedIn?: true;
      /** The main folder's pending files its folder started with, each as it came (plastic-pending.ts bringPending): the owner's, not its work. Legacy only. */
      readonly came?: Readonly<Record<string, string>>;
      /** In the main folder: what was pending there, by hash, as its turn began (mainSnapshot); unset between turns. */
      readonly before?: Readonly<Record<string, string>>;
      /** In the main folder, during a turn: the files its agent named, and when its shell commands ran (plastic-pending.ts TurnSteps). */
      readonly wrote?: Readonly<Record<string, string>>;
      readonly ran?: Readonly<Record<string, readonly number[]>>;
      /** In the main folder: its files that also hold the owner's own pending edits (ownerEditsIn), so Check In… says it takes them too. */
      readonly withOwner?: readonly string[];
      /** In the main folder: its files that only a shell command's time made its (agentChanges `byShell`): they may be the owner's, so Rewind Here leaves them. */
      readonly byShell?: readonly string[];
    };
  };
  /**
   * The check-in message for its work that isn't checked in yet (B22-111, plastic-pending.ts nextDraft): its agent's
   * (`agent`), and the owner's own text from Check In… (`mine`); `newer`: the agent's came after it. A check-in clears it.
   */
  readonly checkinDraft?: CheckinDraft;
  /**
   * After its PR merged: archive or delete it once the deploy on merge commit `sha` passes (core/ci/after-deploy.ts).
   * A failed deploy keeps it, and says so in its chat.
   */
  readonly afterDeploy?: AfterDeploy;
  /**
   * Straight to main: each time its agent's turn ends, its work lands on its base in the main folder
   * (rebased onto it, then fast-forwarded; no pull request, nothing pushed). See workspaces/land.ts.
   */
  readonly landOnBase?: boolean;
  /**
   * Made as an instant copy of the main folder (or of the worktree it was forked from), sharing its
   * space (BLG-1051): as clean as a full copy, or `cached` with what git ignores (BLG-1066).
   */
  readonly copy?: 'instant' | 'cached' | 'lean';
  /**
   * A task that takes turns in the project's main folder (BLG-1068): a chat there with a branch of
   * its own, made from `base`, which the main folder is switched to while it holds the turn.
   */
  readonly turn?: { readonly branch: string; readonly base: string };
  /** A code-only worktree's (`copy: 'lean'`, BLG-1063): the folders it leaves out, until they're brought in. */
  readonly leftOut?: readonly string[];
  /** When an instant copy's files were cloned (epoch ms): what's changed since is its own space (BLG-1058). */
  readonly copiedAt?: number;
  /**
   * Remind Me Later from before BLG-770 (epoch ms): read once at start, carried into triage.json
   * (core/triage/service.ts, which keeps Remind Me Later now, per person), then cleared.
   */
  readonly remindAt?: number;
  /**
   * A project's main checkout only: the chat its conversation from before became (BLG-70). The main
   * checkout is no conversation of its own; opening it opens that chat, or the project's home.
   */
  readonly movedTo?: string;
}

export interface CheckinDraft {
  readonly agent?: string;
  readonly mine?: string;
  readonly newer?: true;
}

export interface MergeWait {
  readonly number: number;
  readonly method: 'squash' | 'merge' | 'rebase';
  /** When you asked (a PR with no checks yet gets a moment for them to show up). */
  readonly since: number;
  readonly deleteBranch?: boolean;
  /** The commit it pushed before waiting (BLG-840): until GitHub's PR has it, what GitHub says is about an older one. */
  readonly head?: string;
}

/** What to do with a merged worktree once its deploy passes (Archive or Delete ▸ When the Deploy Succeeds). */
export interface AfterDeploy {
  readonly then: 'archive' | 'delete';
  /** The merge commit the deploy runs on. */
  readonly sha: string;
  /** When you asked: a deploy that never shows up stops the wait after a while. */
  readonly since: number;
}

/** What deleting a worktree would throw away that archiving keeps (BLG-617): commits only its branch has. */
export interface DeletePlan {
  readonly branch: string;
  /** What "not merged" means: its base ("main"). */
  readonly into: string;
  /** Commits on neither `into` nor any remote. */
  readonly unpushed: number;
  /** The newest of them (subjects, at most 5). */
  readonly subjects: readonly string[];
  /** A Plastic task (B2-85): `unpushed` counts changesets not merged into `into`. They stay on its branch in Plastic; the task goes. */
  readonly plastic?: true;
  /** The remote could not be reached to check (BLG-1315): they may be pushed or merged, Beluga can't tell. */
  readonly unchecked?: true;
}

/** The work that goes for good with a worktree, read now: an archived one's is in its archive. */
export interface DeleteLoss {
  /** Uncommitted files. */
  readonly files: number;
  /** Commits that are on no other branch, not in its base and on no remote. */
  readonly unpushed: number;
  /** Those commits could not be checked against the remote (BLG-1315). */
  readonly unchecked?: true;
}

/** A pending changes task made since B22-41: no folder of its own, its agent works in the project's main folder itself. One with its own folder is an older one (legacy). */
export const inMainFolder = (ws: Pick<WorkspaceRecord, 'path' | 'projectRoot' | 'plasticTask'>): boolean => Boolean(ws.plasticTask?.pendingMode) && ws.path === ws.projectRoot;

/** A Plastic task with no branch of its own and pending files (B22-12): Archive has nowhere to keep them, so it refuses. */
export const stuckInArchive = (ws: Workspace): boolean => ws.kind === 'worktree' && Boolean(ws.plasticTask) && !ws.plasticTask?.pendingMode && !ws.branch && Boolean(ws.status?.changed);

/** A workspace as shown in the UI: record + live git status. */
export interface Workspace extends WorkspaceRecord {
  readonly projectId: string;
  /** A worktree that exists in git but wasn't created by Beluga (e.g. by another tool). */
  readonly external: boolean;
  /**
   * The chat it belongs to: an agent ran `git worktree add` for it. Either its folder is inside that
   * chat's own folder (~/.beluga/chats/<id>; only with Agent threads on), or that chat's agent made it
   * anywhere else and Beluga saw the command (its record's madeWorktrees).
   */
  readonly inChat?: string;
  readonly status?: Status;
  /**
   * A project's main folder (its main checkout, or a chat there): questions only. Claude can read
   * and answer but changes nothing; work moves to a new worktree.
   */
  readonly askOnly?: boolean;
  /** A turn task's place (BLG-1068): holding the main folder now, or waiting (1 is next). */
  readonly turnAt?: 'holding' | number;
  /** Being made: its row and page show at once, while git makes the folder (see core/optimistic.ts). */
  readonly pending?: boolean;
  /** Being made as an instant or a full copy, when that was picked for it (BLG-1051); unset: as its project's setting says. */
  readonly copying?: 'full' | 'instant' | 'cached' | 'lean';
}

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly base: string;
  readonly workspaces: readonly Workspace[];
  readonly error?: string;
  /** A scratch project an agent made for work that fit no project (in Beluga's scratch folder): kept, it's a project like any other. */
  readonly scratch?: ScratchInfo;
  /** Setup and run commands that apply to this project. */
  readonly scripts?: ResolvedScripts;
  /** The default branch (main or master) against its remote, and fetching it (see sync.ts). */
  readonly sync?: ProjectSync;
  /** Origin is a GitHub fork: the original repository, and how far behind it the fork is (learned with gh after a fetch). */
  readonly fork?: ForkOf;
  /** The main folder is a Plastic SCM workspace too: Plastic is where main is shared (see plastic.ts). */
  readonly plastic?: PlasticLine;
  /** Its git is kept outside its folder, in Beluga's (side-git.ts): nothing of git's is in the project folder. */
  readonly gitOutside?: true;
  /** Origin is on GitHub (read from the git config): pull requests can be opened. */
  readonly github?: boolean;
  /** Its git origin, without any sign-in in it (BLG-1434): how the same repository is found on your other computers. */
  readonly origin?: string;
  /** Origin is on cnb.cool: its pull requests go through cnb.cool's OpenAPI (workspaces/cnb.ts), not gh. */
  readonly cnb?: boolean;
  /** Origin is on Azure DevOps: its pull requests go through Azure's REST API (workspaces/azure-api.ts), not gh. */
  readonly azure?: boolean;
}

/** How a project's default branch stands, plus Beluga's fetching of it. */
export interface ProjectSync extends DefaultBranch {
  /** A fetch is running now. */
  readonly fetching?: boolean;
  /** The last fetch failed (cleared by the next one that works). */
  readonly fetchError?: { readonly reason: FetchProblem; readonly message: string; readonly at: number };
}

export interface ProjectGroup {
  readonly name: string;
  /** Project roots in this group. */
  readonly projects: readonly string[];
}

/** A scratch project (workspaces/scratch-projects.ts): what it's for, when it was made, when it was archived (unused). */
export interface ScratchInfo {
  readonly purpose?: string;
  readonly at: number;
  readonly archivedAt?: number;
  /** When Beluga last said it has work that isn't elsewhere, and what that work was then (scratchSweep says it again only when it changed). */
  readonly told?: { readonly at: number; readonly work: string };
}

export interface ScratchEntry extends ScratchInfo {
  readonly root: string;
}

export interface ProjectsConfig {
  /** Parent folders scanned for git projects. */
  readonly roots: readonly string[];
  /** Individually added projects. */
  readonly projects: readonly string[];
  /** Projects you chose to hide. */
  readonly hidden: readonly string[];
  /**
   * Projects you removed from Beluga (Delete Project) that a scanned root would otherwise find
   * again. Unlike hidden ones they aren't offered back; adding the project again clears it.
   */
  readonly removed?: readonly string[];
  /** Your own grouping of projects in the sidebar. */
  readonly groups?: readonly ProjectGroup[];
  /**
   * The sidebar's top level in the order you arranged it: project roots and `group:<name>`.
   * Missing until you arrange something (then: projects alphabetically, then groups).
   */
  readonly order?: readonly string[];
  /** Setup / run commands you set per project (by project root), over beluga.json and guesses. */
  readonly scripts?: Readonly<Record<string, ProjectScripts>>;
  /** Setup commands your agent worked out, or a project's own beluga.json/conductor.json names, that you allowed to run (by root → command hashes). */
  readonly approvedScripts?: Readonly<Record<string, readonly string[]>>;
  /** Setup commands you said no to, kept the same way. */
  readonly refusedScripts?: Readonly<Record<string, readonly string[]>>;
  /** Projects whose git folder Beluga keeps outside them (side-git.ts): root → git folder. */
  readonly gitDirs?: Readonly<Record<string, string>>;
  /** Projects moved onto a Dev Drive: the path each keeps (a link there) → where its files are now (manager.ts setKeptPaths). */
  readonly movedTo?: Readonly<Record<string, string>>;
  /** Scratch projects: made by an agent for work that fit no project, until you keep them. */
  readonly scratch?: readonly ScratchEntry[];
  /** A project folder moving to another disk (Keep This Project): finished or undone on the next start (folder-move.ts). */
  readonly moving?: { readonly from: string; readonly to: string; readonly tmp: string };
}
