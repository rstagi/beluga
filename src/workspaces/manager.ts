import { shortBranch } from '../shared/branch-label.js';
import { cnbRepoOf } from './cnb.js';
import { azureRepoOf } from './azure.js';
import { type LandResult, changedFiles, landOnto } from './land.js';
import { type Carried, type CarriedFile, carriable, carriedLeft, checkCarrySize, fingerprint, splitCarried } from './carried.js';
import { type MergePreview, mergePreview } from './merge-preview.js';
import { type KeptMergeResult, mergeKeepingChanges } from './merge-keep.js';
import { catchUpForMerge } from './merge-catch-up.js';
import { createHash, randomUUID } from 'node:crypto';
import { onPlastic } from '../core/branch-state.js';
import { systemOpen } from '../core/os-open.js';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { findProjects, isMainCheckout, isPlasticProject } from './discovery.js';
import * as g from './git.js';
import { type FolderMove, type MoveSteps, moveFolder, moveTmpOf, settleMove } from './folder-move.js';
import { moveGitOut, setUpSideGit } from './side-git.js';
import { mergedPrAtHead, prFromCommits } from './pr.js';
import * as sync from './sync.js';
import { type EnvChange, type PlasticEnv, applyEnvChanges, copyEnvFiles, envChangesAsync, envHashes, envSnapshot, followMainEnvAsync, sameIgnoreList, plasticEnvFiles, scanEnvFiles } from './env.js';
import { WorkspaceStore } from './store.js';
import { migrateMainConversations, repairChatTitles } from './main-migration.js';
import { within } from './bounded-run.js';
import { type LeavePreview, NOTHING_OPEN, closeLeftovers, openIn } from './leftovers.js';
import { applySnapshot, dropSnapshots, forkRef, snapshot, snapshotBase } from './snapshots.js';
import { archivedChanges, type ArchiveManifest, type ArchivePhase, type ArchivePreview, archiveWorktree, dropArchive, freeSpace, planArchive, previewOf, readManifest, restoreWorktree, samePath, sweepArchivedLeftovers, sweepPartialArchives } from './archive.js';
import { worktreeOrigin } from './origin.js';
import { deleteFolderInBackground, removeWorktreeKeepingBranch, sweepSetAside, trackLeftovers } from './others.js';
import { moveToTrash } from './trash.js';
import { dropFolderSessions, dropSession, pathVariants, sessionFoldersUnder } from '../agent/runtime/claude/claude-sessions.js';
import { dropCodexSessions } from '../agent/runtime/codex/codex-sessions.js';
import { dropOpenCodeFolder, dropOpenCodeSession } from '../agent/runtime/opencode/sessions.js';
import { archiveOpenCodeSessions, restoreOpenCodeSessions } from '../agent/runtime/opencode/archive.js';
import { dropCopilotFolder, dropCopilotSession } from '../agent/runtime/copilot/sessions.js';
import { dropAgyFolder, dropAgySession } from '../agent/runtime/antigravity/sessions.js';
import { addDay, dayKey } from './usage-days.js';
import type { AgentRef } from '../protocol.js';
import type { AskedFrom } from '../shared/chat-work.js';
import type { AskedBy } from '../shared/asked-by.js';
import type { AfterDeploy, DeleteLoss, DeletePlan, MergeWait, Project, ProjectGroup, PullHead, ProjectSync, ProjectsConfig, RenameResult, ScratchEntry, ScratchInfo, Workspace, WorkspaceRecord, WorkspaceUsage } from './types.js';
import { type ForkOf, configOf, ghHosts, originRepo, remoteUrlIn } from './github.js';
import { publicOrigin } from '../shared/repo-key.js';
import { type PlasticPlace, changesetBranch } from './history-plastic.js';
import { ALREADY_EXISTS, CM_MISSING, type CmRunner, type PlasticLine, type PlasticReview, isPlasticWorkspace, reviewBranchName, runCm, toCheckIn } from './plastic.js';
import { ART_TYPES, type ArtWeight, type BaseReads, type BinarySides, type KeepSides, MERGE_NEEDED, pendingBinarySides, taskBinarySides, unlandedChangesets, CLOAK, diffPaths, downloadMs, followBranch, ON_CHANGESET, onChangeset, startBranch, type TaskRef, branchHasReview, branchHead, renameTaskBranch, branchOnServer, mapLimit, branchWithSpace, serverBranches, bringIntoTask, setAside, layAsideBack, bringIntoPendingTask, checkinMainPaths, checkinTask, closeWorkspace, updateMainFolder, combineOnPlastic, createTask, type FolderCloner, headOf, type PlasticHead, ignoreScratch, layPending, mergeComment, mergeTask, openOnBranch, parentBranch, pendingFiles, plasticIdentity, putAwayTask, dropEmptyBranch, remakeBranch, StartGone, removeTask, reopenTask, repOfIdentity, repoGuid, reviewTask, rewindTask, shareableBranch, taskFileDiff, taskMergePreview, taskPoint, taskReview, taskStatus, userIgnoreConf, weighArt } from './plastic-tasks.js';
import { type MainPending, NO_CHANGESETS, POINT_MAX_BYTES, type PendingPoint, type PendingRewind, bringMainEditsIn, bringPending, changedFiles as mainChanged, checkinLaid, keepPoints, landPending, layPoint, loadPoint, movedBetween, ownChanges, pendingState, pointFile, readMainPending, rewindPending, savePoint, startAgain } from './plastic-pending.js';
import { plasticPrefix } from '../shared/naming.js';
import { repoKey, sameRepo } from '../shared/repo-key.js';
import type { Effort } from '../shared/settings-schema.js';
import { ArrangeError, type Item, type Layout, MAX_GROUP_NAME, arrangedOrder, groupKey, groupOfKey, isGroupKey, keyOf, move, settle } from './arrange.js';

/** A project (by id) or a group (by name), for arranging the sidebar. */
export type ArrangeTarget = { readonly project: string } | { readonly group: string };
import { type ProjectScripts, type ResolvedScripts, resolveScripts, saveProjectCopy, saveProjectFile } from './scripts.js';
import { RepoWeights } from './repo-weight.js';
import { canClone, cloneEntries } from './clone-tree.js';
import { makeDevDrive, moveOnto, readVolumes } from './dev-drive.js';
import { type DevDriveMade, type DevDriveMoved, type DevDrivePlan, planDevDrive } from '../shared/dev-drive.js';
import { NEEDS_GIT_WORKTREES, SPACE_MARGIN, devDriveHelps, hasDevDrives, pickCopy, plasticCopy } from '../shared/copy-choice.js';
import { addInstantWorktree } from './instant-worktree.js';
import { addLeanWorktree, fillIn } from './lean-worktree.js';
import { Turns } from './turns.js';
import { type TurnOwner, cantSwitch, forgetTurn, hand } from './turns-git.js';
import type { CopyChoice, CopyKind, CopyMode } from '../shared/worktree-copy.js';
import { formatBytes } from '../shared/format.js';
import { PROJECT_DIR, sentFolder } from '../shared/scratch-dir.js';
import { copyScratch, dropSent } from './scratch.js';
import { BRANCH_PREFIX_DEFAULT } from '../shared/settings-schema.js';
import { envRecord, parseEnvText } from '../shared/env-vars.js';
import type { ThreadRecord } from '../shared/threads.js';

/** How long the Delete and Archive dialogs wait to learn what a worktree runs (BLG-1173) before going on without it. */
export const LEAVE_PREVIEW_MS = 8_000;
/** How long Delete and Archive wait for what a worktree runs to stop before going on anyway. */
export const CLOSE_LEFTOVERS_MS = 20_000;

/** Letters with their marks taken off ("çatal ığdır" → "catal igdir"), so a name in another language keeps its letters in a slug. */
export const plainLetters = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');

export const slug = (s: string): string =>
  plainLetters(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workspace';

/** A pull request's worktree name: pr-<n> and the first whole words of its title ("pr-51-decode-emails-safely"). */
export function pullName(pull: { readonly number: number; readonly title?: string | undefined }): string {
  let name = `pr-${pull.number}`;
  for (const word of pull.title ? slug(pull.title).split('-') : []) {
    if (name.length + word.length + 1 > 28) break;
    name += `-${word}`;
  }
  return name;
}

/** How many folders made by hand a conversation's record remembers (the newest). */
const MADE_WORKTREES_KEPT = 20;

/**
 * Canonical path: resolves symlinks (macOS /var → /private/var) and, via the native call,
 * the on-disk letter case, so ~/projects and ~/Projects on a case-insensitive disk are one folder.
 */
export const real = (p: string): string => kept(physical(p));

/** Where a folder really is: through every link, a moved project's own too (its drive, for what must be on the same disk). */
export const physical = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Projects moved onto a Dev Drive, where they really are → the path they keep (a link there, B2-81).
 * `real` answers with the kept path, so a moved project is the same project: its id, its open
 * tasks, its settings and everything else kept by its root still find it.
 */
let keptPaths: ReadonlyArray<readonly [at: string, keeps: string]> = [];
export const setKeptPaths = (movedTo: Readonly<Record<string, string>>): void => {
  keptPaths = Object.entries(movedTo).map(([keeps, at]) => [at, keeps] as const);
};
const kept = (at: string): string => {
  for (const [to, keeps] of keptPaths) {
    if (at === to) return keeps;
    if (at.startsWith(to + path.sep)) return keeps + at.slice(to.length);
  }
  return at;
};

/** Whether git still has `dir` as one of `repo`'s worktrees (when it can't tell, assume it does). */
async function isWorktreeOf(repo: string, dir: string): Promise<boolean> {
  const list = await g.listWorktrees(repo).catch(() => undefined);
  return !list || list.some((w) => real(w.path) === real(dir));
}

export const projectId = (root: string): string => createHash('sha1').update(real(root)).digest('hex').slice(0, 10);
const pathId = (p: string): string => `wt-${createHash('sha1').update(real(p)).digest('hex').slice(0, 10)}`;
/** New workspaces get a fresh id, so a reused name never inherits an old record or history. */
const freshId = (): string => `wt-${randomUUID().slice(0, 12)}`;

/** The session a fork goes on from: `session` when one was given (null: none, Claude starts fresh), else a branch of the source's. */
/** A fork keeps the source's agent, and its session stays filed under the runtime that made it. */
const forkSessionOf = (source: Workspace, session: string | null | undefined): Pick<WorkspaceRecord, 'sessionId' | 'forkFromSession' | 'sessionRuntime' | 'agent' | 'model' | 'subscription'> => ({
  ...(source.agent ? { agent: source.agent } : {}),
  ...(source.subscription ? { subscription: source.subscription } : {}),
  ...(source.model ? { model: source.model } : {}),
  ...(source.sessionRuntime ? { sessionRuntime: source.sessionRuntime } : {}),
  ...(session === undefined ? (source.sessionId ? { forkFromSession: source.sessionId } : {}) : session ? { sessionId: session } : {}),
});
/** A record's agent and model from one AgentRef (its model kept as the workspace's model, as setAgent does). */
/** Heads of a worktree's pull requests that merged (BLG-831, BLG-833): GitHub keeps them, so what's in them isn't pushed nowhere. */
/**
 * What a worktree's commits count against: its base. Straight to main's lands in the main folder,
 * not on origin, so its base's own local branch (origin/main → main): landed there is landed.
 */
const ownBase = <T extends string | undefined>(base: T, landOnBase?: boolean): T => (landOnBase && base?.startsWith('origin/') ? base.slice('origin/'.length) : base) as T;
const statusBase = (ws: Pick<WorkspaceRecord, 'kind' | 'base' | 'landOnBase'>): string | undefined => (ws.kind === 'main' ? undefined : ownBase(ws.base, ws.landOnBase));

// A Plastic review's last check-in is in Plastic too: only commits after it are pushed nowhere (and not in the review).
const shippedOf = (ws: Pick<WorkspaceRecord, 'mergedHead' | 'prShipped' | 'plasticReview'>): string[] => [...new Set([ws.mergedHead, ws.prShipped?.head, ws.plasticReview?.head].filter((h): h is string => Boolean(h)))];

const agentFields = (agent: AgentRef | undefined): Pick<WorkspaceRecord, 'agent' | 'model'> => {
  if (!agent) return {};
  const { model, ...ref } = agent;
  return { agent: ref, ...(model ? { model } : {}) };
};
export const mainId = (root: string): string => `${projectId(root)}:main`;

/** How a worktree's folder was made, and a code-only one's folders left out. */
interface Made {
  readonly kind: CopyKind;
  readonly leftOut?: readonly string[];
}

/** A worktree record's fields for how it was made: an instant copy and when its files were cloned (BLG-1058), or code only and what it left out (BLG-1063). */
const copiedFields = (made: Made | CopyKind, at: number): Pick<WorkspaceRecord, 'copy' | 'copiedAt' | 'leftOut'> => {
  const m = typeof made === 'string' ? { kind: made } : made;
  if (m.kind === 'full') return {};
  if (m.kind === 'lean') return { copy: 'lean', leftOut: m.leftOut ?? [] };
  return { copy: m.kind, copiedAt: at };
};

/** Chats that don't belong to any project live in this pseudo-project. */
export const CHATS_PROJECT = 'chats';
/** Beluga's own branches: beluga/<name> by default (klaud/<name> from before the rename still count as its own). */
export const BRANCH_PREFIX = BRANCH_PREFIX_DEFAULT;
export const LEGACY_BRANCH_PREFIX = 'klaud/';

/**
 * A branch Beluga made for a worktree named `name`: under a folder-like prefix of its own (yours, beluga/,
 * klaud/), else exactly the prefix and the worktree's name (-2, -3…), so a branch of yours is never renamed.
 */
export function isOwnBranch(branch: string, name: string, prefix: string): boolean {
  if ([prefix, BRANCH_PREFIX, LEGACY_BRANCH_PREFIX].some((p) => p.endsWith('/') && branch.startsWith(p))) return true;
  const rest = branch.startsWith(prefix) ? branch.slice(prefix.length) : undefined;
  return rest === name || (rest?.startsWith(`${name}-`) === true && /^\d+$/.test(rest.slice(name.length + 1)));
}

export class WorkspaceError extends Error {}

/**
 * Owns projects and their workspaces on this computer: discovery, worktree
 * lifecycle (create, fork, archive, delete), review, merge, and chat history.
 */
/** Plastic tasks whose numbers are asked of cm at once (each one is four cm calls). */
/** One round of status reads over a project's tasks: what every task would ask the same way is asked once (B2-99). */
interface StatusRound {
  readonly base: BaseReads;
  readonly main: Map<string, ReturnType<typeof mainChanged>>;
}
const newRound = (): StatusRound => ({ base: new Map(), main: new Map() });

/** Tasks use › Git worktrees, on a computer with no git. */
export const NO_GIT_FOR_WORKTREES = 'Git isn’t installed on this computer. Install it, then choose Git worktrees again. Tasks keep using Plastic.';

export const TASKS_AT_ONCE = 2;
/** Rewind Here keeps Beluga's copy of a pending changes task's files for this many of its latest messages. */
export const POINTS_KEPT = 20;
/** A name from outside (a task id, a message's request id) as one folder name. */
const folderName = (id: string): string => id.replace(/[^\w-]/g, '_');

/** A base a caller asked for, when it names a Plastic branch ("/main/art"); a git one (the project's default) is no choice on Plastic. */
const plasticBase = (base?: string): { base?: string } => (base?.startsWith('/') ? { base } : {});

/** How many files or changesets a Plastic task's archive preview names. */
const PLAN_LIST = 10;

export class WorkspaceManager {
  private records: WorkspaceRecord[];
  private config: ProjectsConfig;
  private projects: Project[] = [];
  /** The refresh running now, and the one queued behind it (every call made meanwhile shares it). */
  private refreshing?: Promise<readonly Project[]>;
  private followUp?: Promise<readonly Project[]>;
  private archivesSwept = false;
  private sessionsSwept = false;
  /** One folder's status refresh in flight, per folder: the next waits for it (see refreshWorkspace). */
  private readonly folderRefreshes = new Map<string, Promise<boolean>>();
  /** Fetching state per project root (in flight, the last failure), shown with the default branch. */
  private fetchState = new Map<string, Pick<ProjectSync, 'fetching' | 'fetchError'>>();
  private plasticState = new Map<string, Omit<PlasticLine, 'toCheckIn'>>();
  /** What each project's origin was forked from (by root), as gh last said. */
  private forks = new Map<string, ForkOf>();
  /** A remote's default branch learned while fetching, for repos without origin/HEAD (by root). */
  private remoteDefaults = new Map<string, string>();
  /** Worktree branches (root and branch) already checked for a fork pull request's head to follow: git asked once each. */
  private readonly pullHeadsChecked = new Set<string>();

  /** Each project's size and disk, to pick how its worktrees are made (BLG-1051). */
  private readonly weights: RepoWeights;
  /** Who holds each project's main folder, and who waits for it (BLG-1068). */
  private readonly turns: Turns;

  /** What new branches in the project at `root` start with (its naming rule, else Settings › Workspaces; the session points this at your choice). */
  branchPrefix: (root: string) => string = () => BRANCH_PREFIX;

  /** Archives sessions in OpenCode itself, with their subagents' (tests: a fake). */
  archiveOpenCode: (req: Parameters<typeof archiveOpenCodeSessions>[0]) => Promise<number> = (req) => archiveOpenCodeSessions(req);
  /** Brings them back there, for Restore (tests: a fake). */
  restoreOpenCode: (req: Parameters<typeof restoreOpenCodeSessions>[0]) => Promise<boolean> = (req) => restoreOpenCodeSessions(req);
  /** Plastic's cm, for Plastic projects' tasks (tests: a fake). */
  cm: CmRunner = runCm;
  /** The user's Plastic ignore.conf, where Beluga's scratch folder is ignored (tests: one of their own). */
  plasticIgnore: string = userIgnoreConf();
  /** A Plastic task's instant copy: whether the main folder's disk clones into the tasks' folder, and the copy itself (tests give their own). */
  plasticClone: { readonly can: (from: string, to: string) => Promise<{ readonly ok: boolean }>; readonly copy: FolderCloner } = { can: (from, to) => canClone(from, to, this.platform), copy: (from, to, entries) => cloneEntries(from, to, entries, { platform: this.platform }) };
  /** A Plastic task's numbers as cm last gave them, by id: asked again after its own events and on Check, never on every refresh. */
  private readonly taskStatuses = new Map<string, g.Status>();
  /** Names and folders of Plastic tasks being made: two started at the same moment never get the same one (B2-99). */
  private readonly claimed = new Set<string>();
  private readonly taskTurns = new Map<string, Promise<unknown>>();
  /** What a Plastic project's files weigh (by root), read once: a heavy one's tasks are code only. */
  private readonly artWeights = new Map<string, Promise<ArtWeight>>();
  /** A Plastic project's repository spec (by root), as cm last said it: its identity for sharing. */
  private readonly plasticReps = new Map<string, string>();
  /** A repository spec's GUID on its server, once cm said it. */
  private readonly plasticGuids = new Map<string, string>();

  /** The prefix a new branch here really gets: on a Plastic project, one Plastic level. */
  private prefixFor(root: string): string {
    const prefix = this.branchPrefix(root);
    const project = this.projects.find((p) => p.root === root);
    // Shared on Plastic (not a GitHub project that also has a Plastic workspace); before the first refresh, its .plastic folder says.
    return (project ? onPlastic(project) : isPlasticWorkspace(root)) ? plasticPrefix(prefix) : prefix;
  }

  constructor(
    readonly store: WorkspaceStore = new WorkspaceStore(),
    /** The system's (Windows keeps a project's worktrees on its own drive, see worktreesBase). */
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    // No standing main conversation (BLG-70): one from before becomes a chat in its project, once.
    this.records = migrateMainConversations(store, store.loadRecords()).records;
    // Chat titles saved with an image's link in them (#687) get readable ones, once.
    this.records = repairChatTitles(store, this.records);
    this.config = store.loadConfig();
    this.settleMoving();
    g.setSideGits(this.config.gitDirs ?? {});
    setKeptPaths(this.config.movedTo ?? {});
    this.weights = new RepoWeights(path.join(store.home, 'repo-weights.json'), (root) => this.worktreesBase(root));
    this.turns = new Turns(path.join(store.home, 'turns.json'));
  }

  get list(): readonly Project[] {
    return this.projects;
  }

  get settings(): ProjectsConfig {
    return this.config;
  }

  find(id: string): Workspace | undefined {
    for (const p of this.projects) {
      const ws = p.workspaces.find((w) => w.id === id);
      if (ws) return ws;
    }
    return undefined;
  }

  private require(id: string): Workspace {
    const ws = this.find(id);
    if (!ws) throw new WorkspaceError('That workspace no longer exists');
    return ws;
  }

  private projectOf(ws: Workspace): Project {
    const p = this.projects.find((x) => x.id === ws.projectId);
    if (!p) throw new WorkspaceError('Project not found');
    return p;
  }

  private saveRecord(record: WorkspaceRecord): void {
    this.records = [...this.records.filter((r) => r.id !== record.id), record];
    this.store.saveRecords(this.records);
    // Its folder and branch are taken for real now: the holds that kept them free for it go.
    this.claimed.delete(record.path);
    if (record.branch) this.claimed.delete(`branch\n${record.projectRoot}\n${record.branch}`);
  }

  private patchRecord(id: string, patch: Partial<WorkspaceRecord>): void {
    const existing = this.records.find((r) => r.id === id);
    const ws = this.find(id);
    const base: WorkspaceRecord | undefined = existing ?? (ws ? stripLive(ws) : undefined);
    if (!base) return;
    this.saveRecord({ ...base, ...patch });
    // Reflect the change immediately, without waiting for the next refresh.
    this.projects = this.projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === id ? { ...w, ...patch } : w)) }));
  }

  // ---------------------------------------------------------------- projects

  /** Mark a project scratch (an agent made it for work that fit no project, `info`), or not (undefined): kept, it's like any other. */
  setScratch(root: string, info: ScratchInfo | undefined): void {
    const others = (this.config.scratch ?? []).filter((r) => r.root !== root);
    this.config = { ...this.config, scratch: info ? [...others, { root, ...info }] : others };
    this.store.saveConfig(this.config);
    this.projects = this.projects.map((p) => {
      if (p.root !== root) return p;
      const { scratch: _was, ...rest } = p;
      return info ? { ...rest, scratch: info } : rest;
    });
  }

  /**
   * Move a project's main folder to `to` (a kept scratch project going to your projects folder):
   * git is told where its worktrees are again (`worktree repair`), and every record of it follows.
   * Its worktrees' own folders stay where they are. → whether git found its worktrees again.
   */
  async moveProjectFolder(root: string, to: string, steps: Omit<MoveSteps, 'mark'> = {}): Promise<boolean> {
    if (existsSync(to) || existsSync(moveTmpOf(to))) throw new WorkspaceError(`${to} is already there`);
    const worktrees = this.records.filter((r) => r.projectRoot === root && r.kind === 'worktree' && !r.archived && existsSync(r.path)).map((r) => r.path);
    mkdirSync(path.dirname(to), { recursive: true });
    // Another disk: copied next to it first, and the original goes only once its new place is saved.
    const move = moveFolder(root, to, { ...steps, mark: (moving) => this.markMoving(moving) });
    const moved = real(to);
    // Where it is now is saved first: the folder has moved, so a repair that fails (or a quit) must not leave the project pointing at nothing.
    // Kept: listed where it is now (an archived one was taken off the list), never hidden at its old place.
    this.config = { ...this.config, projects: [...new Set([...this.config.projects.filter((r) => r !== root), moved])], hidden: this.config.hidden.filter((r) => r !== root), scratch: (this.config.scratch ?? []).filter((r) => r.root !== root) };
    this.store.saveConfig(this.config);
    this.records = this.records.map((r) => (r.projectRoot === root ? { ...r, projectRoot: moved, ...(r.path === root ? { path: moved } : {}) } : r));
    this.store.saveRecords(this.records);
    move.done();
    const repaired = worktrees.length ? await g.git(moved, ['worktree', 'repair', ...worktrees]).then(() => true, () => false) : true;
    await this.refresh();
    return repaired;
  }

  /** Save (or clear) the mark of a cross-disk move under way: a quit meanwhile is settled on the next start. */
  private markMoving(moving: FolderMove | undefined): void {
    const { moving: _was, ...rest } = this.config;
    this.config = moving ? { ...rest, moving } : rest;
    this.store.saveConfig(this.config);
  }

  /** A cross-disk move a quit cut short: finished when its new place was saved, else undone (folder-move.ts settleMove). */
  private settleMoving(): void {
    const moving = this.config.moving;
    if (!moving) return;
    const listed = this.config.projects.some((r) => r === moving.to || (existsSync(moving.to) && r === real(moving.to)));
    try {
      settleMove(moving, listed);
    } catch {
      // Left as it is: the next start tries again.
      return;
    }
    this.markMoving(undefined);
  }

  /** The scratch projects there are (kept ones are none). */
  get scratchProjects(): readonly ScratchEntry[] {
    return this.config.scratch ?? [];
  }

  /** What a scratch project's record says, by its root. */
  private scratchOf(root: string): ScratchInfo | undefined {
    const e = this.config.scratch?.find((r) => r.root === root);
    if (!e) return undefined;
    const { root: _r, ...info } = e;
    return info;
  }

  addProject(dir: string): string {
    const root = path.resolve(dir);
    if (!existsSync(root)) throw new WorkspaceError(`${root} isn’t there anymore`);
    if (!isMainCheckout(root)) throw new WorkspaceError(`${root} is not a git project (no .git folder)`);
    const removed = this.config.removed?.filter((r) => real(r) !== real(root));
    const hidden = this.config.hidden.filter((h) => real(h) !== real(root));
    this.config = { ...this.config, projects: [...new Set([...this.config.projects, root])], hidden, ...(removed ? { removed } : {}) };
    this.store.saveConfig(this.config);
    return projectId(root);
  }

  /**
   * A Plastic workspace with no git, made a project with nothing written into it: git is kept in
   * Beluga's folder beside its worktrees (side-git.ts). One added before keeps its git (and its
   * task branches). Returns the root, to add.
   */
  async setUpSideGit(dir: string): Promise<string> {
    const root = path.resolve(dir);
    const gitDir = this.sideGitDir(root);
    if (!existsSync(gitDir)) await setUpSideGit(root, gitDir);
    this.keepGitDirs({ ...(this.config.gitDirs ?? {}), [root]: gitDir });
    return root;
  }

  /** Where a project's git goes when it's kept outside it: beside its worktrees, on the same drive. */
  private sideGitDir(root: string): string {
    return path.join(path.dirname(this.worktreesBase(root)), 'git', projectId(root));
  }

  private keepGitDirs(gitDirs: Readonly<Record<string, string>>): void {
    this.config = { ...this.config, gitDirs };
    this.store.saveConfig(this.config);
    g.setSideGits(gitDirs);
  }

  /**
   * A Plastic project's tasks: `plastic`, Plastic workspaces with no git (git it had is put aside in
   * Beluga's folder, never deleted); `git`, git worktrees, git kept in Beluga's folder (side-git.ts).
   * Refused while either holds work the other can't take: Plastic tasks left, or git tasks or
   * commits not checked in to Plastic.
   */
  async setTasksUse(projectId: string, use: 'plastic' | 'git'): Promise<void> {
    const project = this.repoProject(projectId);
    const root = project.root;
    if (!isPlasticWorkspace(root)) throw new WorkspaceError(`${project.name} isn’t a Plastic workspace`);
    if ((use === 'plastic') === Boolean(project.plastic?.native)) return;
    // A project with a git remote (GitHub, or one main isn't tracking yet) keeps its own .git: it never moves out.
    if (use === 'plastic' && (!onPlastic(project) || project.github || (await g.hasRemote(root)))) throw new WorkspaceError(`${project.name} is shared through its git remote, so its tasks stay git worktrees`);
    const tasks = project.workspaces.filter((w) => w.kind === 'worktree');
    if (use === 'git') {
      // Asked first, before "delete its tasks first": with no git, the choice says so and the project stays as it is (B2-98, B2-116).
      if (!(await g.gitRuns())) throw new WorkspaceError(NO_GIT_FOR_WORKTREES);
      // Archived ones count too (Restore would make a Plastic workspace again): said, or "0 active" on the project's page makes the refusal a riddle.
      const away = tasks.filter((w) => w.archived).length;
      if (tasks.length) throw new WorkspaceError(`Merge, then delete its Plastic task${tasks.length === 1 ? '' : 's'} first (${names(tasks)}${away ? `; ${away === tasks.length ? (away === 1 ? 'it is' : 'they are') : `${away} of them ${away === 1 ? 'is' : 'are'}`} in the Archive` : ''}): ${tasks.length === 1 ? 'it’s a Plastic workspace' : 'they’re Plastic workspaces'}, not git worktrees`);
      await this.setUpSideGit(root);
      this.plasticState.delete(root);
      return;
    }
    const toCheckIn = project.plastic?.toCheckIn ?? 0;
    const inWay = [tasks.length ? `${tasks.length} git task${tasks.length === 1 ? '' : 's'} (${names(tasks)})` : '', toCheckIn ? `${toCheckIn} commit${toCheckIn === 1 ? '' : 's'} not checked in to Plastic` : ''].filter(Boolean);
    if (inWay.length) throw new WorkspaceError(`Git still holds work Plastic doesn’t have: ${inWay.join(' and ')}. Check in and delete ${tasks.length ? 'them' : 'it'} first`);
    // Kept, out of the way: nothing of git's is lost, and the folder reads as Plastic only from now on.
    const aside = `${this.sideGitDir(root)}-put-aside-${Date.now()}`;
    const side = g.isSideGitRoot(root) ? g.sideGitOf(root) : undefined;
    if (side) {
      this.keepGitDirs(Object.fromEntries(Object.entries(this.config.gitDirs ?? {}).filter(([r]) => real(r) !== real(root))));
      try {
        renameSync(side.gitDir, aside);
      } catch {
        // Left where it was: unused from now on.
      }
    } else {
      // Worktrees made outside Beluga keep finding their git where it's put aside.
      const others = (await g.listWorktrees(root).catch(() => [])).map((w) => w.path).filter((p) => real(p) !== real(root));
      await moveGitOut(root, aside, others);
    }
    this.plasticState.delete(root);
  }

  /** The branch a Plastic project's new tasks are set to start from and merge into; unset: the main folder's (see workedOn). */
  private fixedBranch(root: string): string | undefined {
    return this.config.scripts?.[root]?.workedOn;
  }

  /**
   * The branch a Plastic project's new tasks and plans start from and merge into: the one set in
   * Project Settings (asked fresh: it may be gone from the server), else the main folder's.
   */
  async workedOn(project: Project, mainHead?: Promise<PlasticHead>): Promise<string> {
    const fixed = this.fixedBranch(project.root);
    if (fixed) {
      if (!(await branchOnServer(this.cm, project.root, fixed))) throw new WorkspaceError(`Plastic has no branch ${fixed} now. Pick another in Project Settings.`);
      return fixed;
    }
    const head = await (mainHead ?? headOf(this.cm, project.root));
    const on = await startBranch(this.cm, project.root, head);
    if (!on) throw new WorkspaceError(ON_CHANGESET);
    return on;
  }

  /**
   * Check in only the named paths in a Plastic project's main folder (checkinMainPaths), so a task
   * started next branches from them. Refused when the main folder isn't on the branch tasks start from.
   */
  async checkinMain(projectId: string, paths: readonly string[], comment: string): Promise<{ readonly checkedIn: readonly string[]; readonly changeset?: number }> {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError(`${project.name} isn’t a Plastic project: checkinPaths is for Plastic main folders`);
    const head = await headOf(this.cm, project.root);
    if (!head.branch) throw new WorkspaceError(onChangeset(head, await startBranch(this.cm, project.root, head)));
    const on = await this.workedOn(project);
    if (on !== head.branch) throw new WorkspaceError(`The main folder is on ${head.branch}, but tasks start from ${on}: check those files in on ${on} in Plastic instead`);
    // Behind its branch (a merge since the last update): update first, your changes kept, so the check-in lands on the head.
    if (!head.atHead) {
      const updated = await updateMainFolder(this.cm, project.root);
      if (updated.kind === 'failed') throw new WorkspaceError(`Couldn’t update the main folder before the check-in: ${updated.message}`);
    }
    return checkinMainPaths(this.cm, project.root, paths, comment).catch((err: unknown) => {
      throw new WorkspaceError(`Couldn’t check in ${paths.join(', ')}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** Set the branch a Plastic project's new tasks start from and merge into (null: the main folder's). Open tasks keep theirs. */
  async setWorkedOn(projectId: string, branch: string | null): Promise<void> {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError(`${project.name}’s tasks aren’t Plastic workspaces`);
    if (branch !== null) {
      if (!shareableBranch(branch)) throw new WorkspaceError(`${branchWithSpace(branch).replace(/ first$/, '')}, or pick another branch`);
      if (!(await branchOnServer(this.cm, project.root, branch))) throw new WorkspaceError(`Plastic has no branch ${branch}`);
    }
    const { workedOn: _old, ...rest } = this.config.scripts?.[project.root] ?? {};
    this.config = { ...this.config, scripts: { ...(this.config.scripts ?? {}), [project.root]: branch ? { ...rest, workedOn: branch } : rest } };
    this.store.saveConfig(this.config);
  }

  /** A Plastic workspace's branch now and the server's branches (newest first), before or after it's added. */
  async plasticBranchesAt(dir: string): Promise<{ current?: string; branches: string[] }> {
    const [head, branches] = await Promise.all([headOf(this.cm, dir), serverBranches(this.cm, dir)]);
    return { ...(head.branch ? { current: head.branch } : {}), branches };
  }

  /** Why a Plastic workspace can't be added with Plastic tasks: cm missing, or not answering (signed out, server unreachable). Undefined: it can. */
  async plasticCantAdd(dir: string): Promise<{ readonly error: string; readonly canInit?: true } | undefined> {
    return headOf(this.cm, path.resolve(dir)).then(
      () => undefined,
      (err: unknown) => ((err instanceof Error ? err.message : String(err)) === CM_MISSING ? { error: 'Install Unity Version Control (cm), then Add again. Or use git worktrees (a full git copy).', canInit: true as const } : { error: 'Sign in to Unity Version Control, then Add again.' }),
    );
  }

  /** Watch a folder of projects: new ones in it show up, and ones you removed from it come back. */
  addFolder(dir: string): number {
    const root = path.resolve(dir);
    if (!existsSync(root)) throw new WorkspaceError(`${root} doesn't exist`);
    const inside = real(root) + path.sep;
    const removed = this.config.removed?.filter((r) => !real(r).startsWith(inside));
    this.config = { ...this.config, roots: [...new Set([...this.config.roots, root])], ...(removed ? { removed } : {}) };
    this.store.saveConfig(this.config);
    return findProjects([root]).length;
  }

  /** Whether a project's (real) root is one the config lists and shows. */
  private wanted(root: string): boolean {
    const is = (r: string): boolean => real(r) === root;
    if (!existsSync(root) || this.config.hidden.some(is) || this.config.removed?.some(is)) return false;
    return this.config.projects.some(is) || findProjects(this.config.roots).some(is);
  }

  /**
   * A project just added, read from git now and listed, without waiting for a full refresh of
   * every project (that follows). Undefined: it isn't one the config shows anymore.
   */
  async loadAdded(dir: string): Promise<Project | undefined> {
    const root = real(dir);
    if (!this.wanted(root)) return undefined;
    const project = await this.loadProject(root);
    if (!this.wanted(root)) return undefined;
    const repos = [...this.projects.filter((p) => p.root && p.id !== project.id), project].sort((a, b) => a.name.localeCompare(b.name));
    this.projects = [...this.projects.filter((p) => !p.root), ...repos];
    return project;
  }

  get groups(): readonly ProjectGroup[] {
    return this.config.groups ?? [];
  }

  /** Projects that show, alphabetically (the arrangement's starting point). */
  private shownRoots(): string[] {
    return this.projects.filter((p) => p.root).map((p) => p.root);
  }

  private layout(): Layout {
    return { groups: this.config.groups ?? [], ...(this.config.order ? { order: this.config.order } : {}) };
  }

  private saveLayout(layout: Required<Layout>): void {
    this.config = { ...this.config, order: layout.order, groups: layout.groups };
    this.store.saveConfig(this.config);
  }

  /** Projects (Chats first) and groups in the order you arranged them, and the top level's keys. */
  arrangement(): { projects: readonly Project[]; groups: readonly ProjectGroup[]; order: readonly string[] } {
    const repos = this.projects.filter((p) => p.root);
    const { projects, groups, order } = arrangedOrder(this.layout(), repos);
    return { projects: [...this.projects.filter((p) => !p.root), ...projects], groups, order };
  }

  private rootOf(id: string): string {
    const project = this.projects.find((p) => p.id === id && p.root);
    if (!project) throw new WorkspaceError('Project not found');
    return project.root;
  }

  /** A project (by id) or a group, as the arrangement knows it (by root or name). */
  private itemOf(item: ArrangeTarget): Item {
    return 'project' in item ? { project: this.rootOf(item.project) } : { group: item.group };
  }

  /**
   * Move a project into a group or to the top level, or a group among the top level, before
   * another item (or at the end). Unknown projects, groups or places are refused.
   */
  arrange(item: ArrangeTarget, place: { into?: string | null; before?: ArrangeTarget | null } = {}): void {
    try {
      const before = place.before ? this.itemOf(place.before) : null;
      this.saveLayout(move(this.layout(), this.shownRoots(), this.itemOf(item), { into: place.into ?? null, before }, new Set(this.config.hidden)));
    } catch (err) {
      throw err instanceof ArrangeError ? new WorkspaceError(err.message) : err;
    }
  }

  /**
   * A new, empty group (it stays until you delete it), before an item or at the end. With a
   * project, that project moves in, and the group takes its place.
   */
  newGroup(name: string, opts: { before?: ArrangeTarget | null; project?: string } = {}): string {
    const clean = name.trim().slice(0, MAX_GROUP_NAME);
    if (!clean) throw new WorkspaceError('A group needs a name');
    if (this.groups.some((g) => g.name === clean)) throw new WorkspaceError(`There’s already a group called "${clean}"`);
    const roots = this.shownRoots();
    const start = settle(this.layout(), roots, new Set(this.config.hidden));
    const root = opts.project ? this.rootOf(opts.project) : undefined;
    const home = root ? start.groups.find((g) => g.projects.includes(root)) : undefined;
    // Where it goes: before what you said; else where its project is (after that project's group); else last.
    const before = opts.before ? keyOf(this.itemOf(opts.before)) : root && !home ? root : undefined;
    const after = !opts.before && home ? groupKey(home.name) : undefined;
    const at = before !== undefined ? start.order.indexOf(before) : after !== undefined ? start.order.indexOf(after) + 1 : start.order.length;
    if (at < 0) throw new WorkspaceError('It can’t go there');
    const key = groupKey(clean);
    let layout: Required<Layout> = { order: [...start.order.slice(0, at), key, ...start.order.slice(at)], groups: [...start.groups, { name: clean, projects: [] }] };
    if (root) layout = move(layout, roots, { project: root }, { into: clean }, new Set(this.config.hidden));
    this.saveLayout(layout);
    return clean;
  }

  /** Put a project in a group (creating it), or take it out with `group` undefined. */
  setGroup(projectId: string, group: string | undefined): void {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) throw new WorkspaceError('Project not found');
    const name = group?.trim().slice(0, MAX_GROUP_NAME);
    const left = (this.config.groups ?? []).find((g) => g.projects.includes(project.root));
    const others = (this.config.groups ?? []).map((g) => ({ ...g, projects: g.projects.filter((r) => r !== project.root) }));
    const groups = name
      ? others.some((g) => g.name === name)
        ? others.map((g) => (g.name === name ? { ...g, projects: [...g.projects, project.root] } : g))
        : [...others, { name, projects: [project.root] }]
      : others;
    // The group it left goes when that leaves it empty (empty groups you made yourself stay).
    const kept = groups.filter((g) => !(g.name === left?.name && g.name !== name && g.projects.length === 0));
    const order = this.config.order ? this.orderAfterSetGroup(this.config.order, project.root, left?.name, name, kept) : undefined;
    this.config = { ...this.config, groups: kept, ...(order ? { order } : {}) };
    this.store.saveConfig(this.config);
  }

  /** Once arranged: a project taken out of its group lands right after it; a group that went, goes. */
  private orderAfterSetGroup(order: readonly string[], root: string, left: string | undefined, into: string | undefined, groups: readonly ProjectGroup[]): string[] {
    const names = new Set(groups.map((g) => g.name));
    const live = (k: string): boolean => k !== root && (!isGroupKey(k) || names.has(groupOfKey(k)));
    if (into) {
      const base = order.filter(live);
      return names.has(into) && !base.includes(groupKey(into)) ? [...base, groupKey(into)] : base;
    }
    // Right after the group it left (in the group's place, if that went).
    const at = left ? order.indexOf(groupKey(left)) : -1;
    if (at < 0) return [...order.filter(live), root];
    return [...order.slice(0, at + 1).filter(live), root, ...order.slice(at + 1).filter(live)];
  }

  /** Rename a group (into another one's name: the two become one). It keeps its place. */
  renameGroup(from: string, to: string): void {
    const name = to.trim().slice(0, MAX_GROUP_NAME);
    const list = this.config.groups ?? [];
    const group = list.find((g) => g.name === from);
    if (!group) throw new WorkspaceError(`No group called "${from}"`);
    if (!name) throw new WorkspaceError('A group needs a name');
    if (name === from) return;
    const into = list.find((g) => g.name === name);
    const groups = into
      ? list.filter((g) => g.name !== from).map((g) => (g.name === name ? { ...g, projects: [...new Set([...g.projects, ...group.projects])] } : g))
      : list.map((g) => (g.name === from ? { ...g, name } : g));
    const order = this.config.order?.flatMap((k) => (k !== groupKey(from) ? [k] : into ? [] : [groupKey(name)]));
    this.config = { ...this.config, groups, ...(order ? { order } : {}) };
    this.store.saveConfig(this.config);
  }

  /** Remove a group: its projects stay, back in the plain project list (where the group was). */
  ungroup(name: string): void {
    const group = (this.config.groups ?? []).find((g) => g.name === name);
    const order = this.config.order?.flatMap((k) => (k === groupKey(name) ? [...(group?.projects ?? [])] : [k]));
    this.config = { ...this.config, groups: (this.config.groups ?? []).filter((g) => g.name !== name), ...(order ? { order } : {}) };
    this.store.saveConfig(this.config);
  }

  /** Projects you hid that are still on disk (their roots), to show again. */
  get hiddenProjects(): readonly string[] {
    const shown = new Set(this.shownRoots());
    return [...new Set(this.config.hidden)].filter((r) => !shown.has(r) && existsSync(r) && isMainCheckout(r)).sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  }

  /** Show a hidden project again: it comes back where it was (its group, its place). */
  showProject(root: string): void {
    if (!this.config.hidden.includes(root)) throw new WorkspaceError('That project isn’t hidden');
    this.addProject(root);
  }

  /** Forget a hidden project's folder (a scratch project deleted after it was archived). */
  forgetHidden(root: string): void {
    this.config = { ...this.config, hidden: this.config.hidden.filter((h) => h !== root) };
    this.store.saveConfig(this.config);
  }

  hideProject(id: string): void {
    const project = this.projects.find((p) => p.id === id);
    if (!project) return;
    this.config = {
      ...this.config,
      projects: this.config.projects.filter((p) => p !== project.root),
      hidden: [...new Set([...this.config.hidden, project.root])],
    };
    this.store.saveConfig(this.config);
  }

  /**
   * Remove a project from Beluga (Delete Project): Beluga's own worktrees of it are archived first
   * (losslessly, restorable if you add it back), then it leaves the project list, the hidden
   * ones, its group and the sidebar's order. One a scanned root would find again is kept out.
   * The folder itself stays unless `trash`: then it goes to the Trash (never deleted outright).
   */
  async removeProject(id: string, opts: { trash?: boolean; toTrash?: (dir: string) => Promise<void>; onPhase?: (wsId: string, phase?: ArchivePhase) => void } = {}): Promise<{ root: string; archived: number; trashed: boolean }> {
    const project = this.projects.find((p) => p.id === id && p.root);
    if (!project) throw new WorkspaceError('Project not found');
    const root = project.root;
    let archived = 0;
    for (const w of project.workspaces.filter((x) => x.kind === 'worktree' && !x.archived && worktreeOrigin(x) === 'beluga')) {
      try {
        await this.archive(w.id, opts.onPhase ? (phase) => opts.onPhase!(w.id, phase) : undefined);
      } finally {
        opts.onPhase?.(w.id);
      }
      archived++;
    }
    // The config may hold it as added (/var/…) or resolved (/private/var/…): either is this project.
    const other = (r: string): boolean => real(r) !== real(root);
    const scanned = findProjects(this.config.roots).some((r) => !other(r));
    const groups = this.config.groups?.map((g) => ({ ...g, projects: g.projects.filter(other) }));
    const order = this.config.order?.filter((k) => isGroupKey(k) || other(k));
    this.config = {
      ...this.config,
      projects: this.config.projects.filter(other),
      hidden: this.config.hidden.filter(other),
      ...(groups ? { groups } : {}),
      ...(order ? { order } : {}),
      ...(scanned && !opts.trash ? { removed: [...new Set([...(this.config.removed ?? []), root])] } : {}),
    };
    this.store.saveConfig(this.config);
    let trashed = false;
    if (opts.trash) {
      await (opts.toTrash ?? moveToTrash)(root);
      trashed = true;
    }
    await this.refresh();
    return { root, archived, trashed };
  }

  /**
   * Re-scan projects and worktrees and refresh git status for every workspace. Single-flight: a call
   * while one runs waits for one more after it (what's running may have read things before the
   * call's change), and every call meanwhile shares that one.
   */
  refresh(): Promise<readonly Project[]> {
    if (!this.refreshing) return this.startRefresh();
    this.followUp ??= this.refreshing
      .catch(() => undefined)
      .then(() => {
        this.followUp = undefined;
        return this.startRefresh();
      });
    return this.followUp;
  }

  private startRefresh(): Promise<readonly Project[]> {
    const run: Promise<readonly Project[]> = this.scan()
      .then((projects) => {
        // Worktree folders an earlier background delete couldn't finish sit next to the ones still here.
        void sweepSetAside(new Set(projects.flatMap((p) => p.workspaces.filter((w) => w.kind === 'worktree').map((w) => path.dirname(w.path)))));
        // Archives cut short by a quit (their worktree is still there): once a run, before any new archive starts.
        if (!this.archivesSwept) {
          this.archivesSwept = true;
          void sweepSetAside([this.store.archivesDir]).then(() => sweepPartialArchives(this.store.archivesDir));
          // Folders an archive or delete couldn't remove yet (held on Windows): tried again now, and until they go.
          void trackLeftovers(path.join(this.store.home, 'leftover-folders.json'))
            .then(() => sweepArchivedLeftovers(this.store.archivesDir, (dir) => this.records.some((r) => !r.archived && samePath(r.path, dir))))
            .catch((err: unknown) => console.warn('[workspaces] cleaning up leftover folders failed:', err));
        }
        if (!this.sessionsSwept) {
          this.sessionsSwept = true;
          void this.sweepLeftoverSessions().catch(() => undefined);
        }
        return projects;
      })
      .finally(() => {
      if (this.refreshing === run) this.refreshing = undefined;
    });
    this.refreshing = run;
    return run;
  }

  /**
   * Refresh one folder's git status (a run there ended), not every project's → whether it changed.
   * Waits for a full refresh in flight first, so that one's older reading never lands after this;
   * and for this folder's previous one, so two run endings there both land, the later reading last.
   */
  refreshWorkspace(dir: string): Promise<boolean> {
    const key = real(dir);
    const before = this.folderRefreshes.get(key);
    const run = (before ? before.catch(() => false) : Promise.resolve(false)).then(() => this.refreshFolder(key));
    this.folderRefreshes.set(key, run);
    const forget = (): void => {
      if (this.folderRefreshes.get(key) === run) this.folderRefreshes.delete(key);
    };
    run.then(forget, forget);
    return run;
  }

  private async refreshFolder(key: string): Promise<boolean> {
    if (this.refreshing) await (this.followUp ?? this.refreshing).catch(() => undefined);
    const find = (): Workspace | undefined => this.projects.flatMap((p) => p.workspaces).find((w) => !w.archived && w.kind !== 'chat' && real(w.path) === key);
    const read = find();
    if (!read) return false;
    const status = read.plasticTask ? await this.readTaskStatus(read) : await this.ownStatus(read, await g.status(read.path, statusBase(read), shippedOf(read), read.mergedHead).catch(() => undefined));
    if (this.refreshing) return false; // a full refresh started meanwhile: it has the newer reading
    // As it is now (a full refresh may have replaced it meanwhile), not as it was before git ran.
    const ws = find();
    if (!ws || ws.id !== read.id) return false;
    // Claude may have switched branches there (detached shows as "HEAD": keep what's known).
    const branch = status?.branch && status.branch !== 'HEAD' ? status.branch : ws.branch;
    if (isDeepStrictEqual(status, ws.status) && branch === ws.branch) return false;
    const next: Workspace = { ...ws, status, ...(branch ? { branch } : {}) };
    this.projects = this.projects.map((p) => (p.workspaces.includes(ws) ? { ...p, workspaces: p.workspaces.map((w) => (w === ws ? next : w)) } : p));
    return true;
  }

  private async scan(): Promise<readonly Project[]> {
    const roots = [...new Set([...findProjects(this.config.roots), ...this.config.projects].map(real))].filter(
      (r) => !this.config.hidden.includes(r) && !this.config.removed?.includes(r) && existsSync(r),
    );
    const hosts = ghHosts(); // hosts.yml once per listing, not once per project
    const read = (await Promise.all(roots.map((root) => this.loadedNow(root, hosts)))).map((take) => take());
    // Projects added while this ran (it read the config before them) stay until the next scan finds them.
    const scanned = new Set(roots);
    const loaded = [...read, ...this.projects.filter((p) => p.root && !scanned.has(p.root) && this.wanted(p.root))];
    // Same-named projects (e.g. two clones) get their parent folder added so you can tell them apart.
    const counts = new Map<string, number>();
    for (const p of loaded) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
    const named = loaded
      .map((p) => ((counts.get(p.name) ?? 0) > 1 ? { ...p, name: `${p.name} (${path.basename(path.dirname(p.root))})` } : p))
      .sort((a, b) => a.name.localeCompare(b.name));
    this.projects = this.withAdopted([this.chatsProject(new Set(roots)), ...named]);
    return this.projects;
  }

  /** Stand-alone Claude chats, always listed first. */
  private chatsProject(roots: ReadonlySet<string> = new Set()): Project {
    const workspaces = this.records
      .filter((r) => r.projectRoot === '')
      // A chat started in a project's main folder is questions only, like any run there.
      .map((r): Workspace => ({ ...r, projectId: CHATS_PROJECT, external: false, ...((roots.has(real(r.path)) && !this.worksInWorktrees(r)) || r.thread?.readOnly ? { askOnly: true } : {}) }))
      .sort(order);
    return { id: CHATS_PROJECT, name: 'Chats', root: '', base: '', workspaces };
  }

  /**
   * A project read for a full listing, taken when every project is read. A record saved after this one
   * was read and before the slowest one is (a thread's result, an agent picked) is taken as it is then,
   * never put back as it was: a lost thread result left its parent waiting with nothing to wake it.
   */
  private async loadedNow(root: string, hosts: ReturnType<typeof ghHosts>): Promise<() => Project> {
    const project = await this.loadProject(root, hosts);
    const seen = new Map(this.records.map((r) => [r.id, r]));
    return () => {
      const changed = project.workspaces.some((w) => {
        const now = this.records.find((r) => r.id === w.id);
        return now !== undefined && now !== seen.get(w.id);
      });
      if (!changed) return project;
      return { ...project, workspaces: project.workspaces.map((w) => withRecord(w, this.records.find((r) => r.id === w.id), seen.get(w.id))) };
    };
  }

  private async loadProject(root: string, hosts = ghHosts()): Promise<Project> {
    if (isPlasticProject(root)) return this.loadPlasticProject(root);
    const id = projectId(root);
    const name = path.basename(root);
    try {
      const base = await this.baseOf(root);
      const trees = await g.listWorktrees(root);
      const records = this.records.filter((r) => r.projectRoot === root);
      const workspaces: Workspace[] = [];
      const bases = real(this.basesDir) + path.sep;
      for (const tree of trees) {
        // Hidden worktrees (combining branches for a task's start) aren't the project's.
        if (real(tree.path).startsWith(bases) || tree.path.startsWith(this.basesDir + path.sep)) continue;
        const isMain = real(tree.path) === real(root);
        const rec = isMain ? records.find((r) => r.kind === 'main') : records.find((r) => r.kind === 'worktree' && real(r.path) === real(tree.path));
        const record: WorkspaceRecord = rec ?? {
          id: isMain ? mainId(root) : pathId(tree.path),
          projectRoot: root,
          name: isMain ? 'main' : path.basename(tree.path),
          path: tree.path,
          kind: isMain ? 'main' : 'worktree',
          createdAt: 0,
        };
        workspaces.push({ ...record, branch: tree.branch ?? record.branch, base: record.base ?? base, projectId: id, external: !rec && !isMain, ...(isMain ? { askOnly: true } : this.chatFolderOf(tree.path)) });
      }
      for (const rec of records) {
        // Chats in the main folder (every project chat, so far) are questions only: work happens in worktrees.
        // A turn task (BLG-1068) works there while it holds the turn, on its own branch.
        if (rec.kind === 'chat') {
          const at = rec.turn ? this.turns.placeOf(root, rec.id) : undefined;
          const holds = at === 'holding';
          workspaces.push({ ...rec, ...(rec.turn ? { branch: rec.turn.branch, base: rec.turn.base } : {}), projectId: id, external: false, ...(at !== undefined ? { turnAt: at } : {}), ...((real(rec.path) === real(root) && !holds && !this.worksInWorktrees(rec)) || rec.thread?.readOnly ? { askOnly: true } : {}) });
        }
        else if (rec.archived && rec.kind === 'worktree') workspaces.push({ ...rec, projectId: id, external: false, ...this.chatFolderOf(rec.path) });
        // Its folder went before a quit cut its archive short: still listed, so the archive can be finished.
        else if (rec.archiving && rec.kind === 'worktree' && !workspaces.some((w) => w.id === rec.id)) workspaces.push({ ...rec, projectId: id, external: false, ...this.chatFolderOf(rec.path) });
      }
      await this.followPullHeads(root, workspaces);
      const withStatus = await Promise.all(
        workspaces.map(async (w) => (w.archived || w.kind === 'chat' ? w : { ...w, status: await this.ownStatus(w, await g.status(w.path, statusBase(w), shippedOf(w), w.mergedHead).catch(() => undefined)) })),
      );
      // The main checkout's status (just read) says what it's on and how much is uncommitted.
      const mainStatus = withStatus.find((w) => w.kind === 'main')?.status;
      const known = mainStatus ? { current: mainStatus.branch && mainStatus.branch !== 'HEAD' ? mainStatus.branch : undefined, dirty: mainStatus.changed } : undefined;
      const line = await sync.defaultBranch(root, base, known).catch(() => undefined);
      const syncInfo: ProjectSync | undefined = line ? { ...line, ...this.fetchState.get(root) } : undefined;
      // Git was read meanwhile: a record changed since (an agent picked, a session remembered, a rename)
      // is taken as it is now, never put back as it was when this read began.
      const current = (w: Workspace): Workspace => {
        const now = this.records.find((r) => r.id === w.id);
        if (!now || now === records.find((r) => r.id === w.id)) return w;
        const branch = w.kind === 'worktree' || w.kind === 'main' ? (trees.find((t) => real(t.path) === real(w.path))?.branch ?? now.branch) : now.branch;
        return { ...now, ...(branch ? { branch } : {}), base: now.base ?? base, projectId: id, external: false, ...(w.askOnly ? { askOnly: true } : {}), ...(w.inChat ? { inChat: w.inChat } : {}), ...(w.turnAt !== undefined ? { turnAt: w.turnAt } : {}), ...(w.status ? { status: w.status } : {}) };
      };
      const fork = this.forks.get(root);
      const config = configOf(root);
      const origin = config ? remoteUrlIn(config) : undefined;
      const shown = origin ? publicOrigin(origin) : undefined;
      // A Plastic workspace: how main stands with Plastic, as cm last said, and what's to check in now.
      const plastic: PlasticLine | undefined = isPlasticWorkspace(root) && line && !syncInfo?.upstream ? { ...this.plasticState.get(root), toCheckIn: await toCheckIn(root, line.branch).catch(() => 0) } : undefined;
      return { id, name, root, base, workspaces: withStatus.map(current).sort(order), scripts: resolveScripts(root, this.config.scripts?.[root]), github: Boolean(originRepo(root, hosts)), ...(cnbRepoOf(root) ? { cnb: true } : {}), ...(azureRepoOf(root) ? { azure: true } : {}), ...(shown ? { origin: shown } : {}), ...(syncInfo ? { sync: syncInfo } : {}), ...(fork ? { fork } : {}), ...(plastic ? { plastic } : {}), ...(g.isSideGitRoot(root) ? { gitOutside: true as const } : {}), ...(this.scratchOf(root) ? { scratch: this.scratchOf(root)! } : {}) };
    } catch (err) {
      return { id, name, root, base: 'HEAD', workspaces: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** origin's default branch ("origin/main"), or the one learned from the remote when origin/HEAD isn't set. */
  async baseOf(root: string): Promise<string> {
    const learned = this.remoteDefaults.get(root);
    if (learned && (await g.isCommit(root, `origin/${learned}`))) return `origin/${learned}`;
    return g.defaultBase(root);
  }

  /** The project for an id, with a folder (not the Chats pseudo-project). */
  repoProject(projectId: string): Project {
    const project = this.projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new WorkspaceError('Project not found');
    return project;
  }

  /** Where hidden worktrees go (combining branches for a task's start): never listed as a project's worktrees. */
  get basesDir(): string {
    return path.join(this.store.workspacesDir, '.bases');
  }

  /**
   * A task that builds on several unmerged branches starts from them all: what it needs of them
   * (none already in another, nor in the default branch), combined into `beluga/<key>-base` in a
   * hidden worktree. One left: that branch itself. A conflict is left there to fix (run again after).
   */
  async combineBase(projectId: string, key: string, branches: readonly string[], into?: string): Promise<g.CombineResult> {
    const project = this.repoProject(projectId);
    if (project.plastic?.native) return this.combineOnPlasticBase(project, key, branches, into ?? project.base);
    // In a plan: what's already in the plan's branch isn't needed again.
    const main = into ?? (await this.baseOf(project.root));
    const needed = await g.neededBranches(project.root, branches, main);
    const name = `${slug(key)}-base`;
    if (needed.length < 2) return { ok: true, branch: needed[0] ?? main };
    const dir = path.join(this.basesDir, `${slug(project.name)}-${project.id.slice(0, 4)}`, name);
    mkdirSync(path.dirname(dir), { recursive: true });
    return g.combineBranches(project.root, dir, `${this.prefixFor(project.root)}${name}`, needed);
  }

  /**
   * combineBase on Plastic, all on the server: a branch under `under` made at the first one's
   * newest changeset, the others merged into it. A conflict is left in a hidden
   * workspace to fix (combineOnPlastic).
   * shortcut: a branch already in another or in `under` isn't left out first (git's neededBranches); its merge-to just says "No merges detected".
   */
  private async combineOnPlasticBase(project: Project, key: string, branches: readonly string[], under: string): Promise<g.CombineResult> {
    const unique = [...new Set(branches)];
    if (unique.length < 2) return { ok: true, branch: unique[0] ?? under };
    const branch = reviewBranchName(under, `${plasticPrefix(this.branchPrefix(project.root)) || 'beluga-'}${slug(key)}-base`);
    const at = await branchHead(this.cm, project.root, unique[0]!);
    await this.cm(project.root, ['branch', 'create', `br:${branch}`, ...(at !== undefined ? [`--changeset=cs:${at}`] : []), `-c=${unique.join(' + ')}`]).catch((err: unknown) => {
      if (!ALREADY_EXISTS.test(err instanceof Error ? err.message : String(err))) throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    return this.mergeOnPlasticHidden(project, branch, at !== undefined ? unique.slice(1) : unique);
  }

  /** Branches merged into a Plastic branch on the server, a conflict left to fix in a hidden workspace (see combineOnPlastic). */
  private mergeOnPlasticHidden(project: Project, branch: string, branches: readonly string[]): Promise<g.CombineResult> {
    const dir = path.join(this.basesDir, `${slug(project.name)}-${project.id.slice(0, 4)}`, slug(branch));
    return combineOnPlastic(this.cm, { root: project.root, dir, workspace: `beluga-merge-${slug(branch).slice(-30)}-${freshId().slice(-6)}`, branch, branches }).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
  }

  // ------------------------------------------------------------- a plan's branch

  /** A plan's branch on Plastic: `<the worked-on branch>/beluga-plan-<name>`, made at its head unless it's there → its name, whether it was made. */
  async planBranchOnPlastic(projectId: string, name: string): Promise<{ made: boolean; branch: string }> {
    const project = this.repoProject(projectId);
    const { root } = project;
    // Asked again with the branch it gave before (a plan's tasks starting): that one, never a second branch named after it (B2-99).
    const branch = name.startsWith('/') ? name : reviewBranchName(await this.workedOn(project), `beluga-${name.replace(/^plan\//, 'plan-')}`);
    const made = await this.cm(root, ['branch', 'create', `br:${branch}`, `-c=Plan ${name}`]).then(
      () => true,
      (err: unknown) => {
        if (ALREADY_EXISTS.test(err instanceof Error ? err.message : String(err))) return false;
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      },
    );
    return { made, branch };
  }

  /** Task branches merged into a plan's branch on Plastic, a conflict left to fix in a hidden workspace. */
  mergeIntoPlanOnPlastic(projectId: string, branch: string, branches: readonly string[]): Promise<g.CombineResult> {
    return this.mergeOnPlasticHidden(this.repoProject(projectId), branch, branches);
  }

  /** A plan's branch: made from the latest default branch unless it's there (here, or on origin) → whether it was made. */
  async planBranch(projectId: string, branch: string): Promise<{ made: boolean }> {
    const { root } = this.repoProject(projectId);
    if (!/^plan\/[\w.-]+$/.test(branch)) throw new WorkspaceError(`“${branch}” isn’t a plan branch name`);
    if (await g.isCommit(root, `refs/heads/${branch}`)) return { made: false };
    if (await g.hasRemote(root)) await g.tryGit(root, ['fetch', 'origin', '--prune']);
    if (await g.isCommit(root, `refs/remotes/origin/${branch}`)) {
      await g.git(root, ['branch', '--track', branch, `origin/${branch}`]);
      return { made: false };
    }
    await g.git(root, ['branch', '--no-track', branch, await this.baseOf(root)]);
    return { made: true };
  }

  /**
   * Merge task branches (--no-ff) into a plan's branch, those already in it skipped: in a hidden
   * worktree, or where the branch is checked out already (kept there; it must be clean). A conflict
   * is left there to fix (run again after).
   */
  async mergeIntoPlan(projectId: string, branch: string, branches: readonly string[]): Promise<g.CombineResult> {
    const project = this.repoProject(projectId);
    const hidden = path.join(this.basesDir, `${slug(project.name)}-${project.id.slice(0, 4)}`, slug(branch));
    const out = (await g.listWorktrees(project.root)).find((w) => w.branch === branch && real(w.path) !== real(hidden));
    if (out) {
      const dirty = (await g.git(out.path, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
      const merging = await g.tryGit(out.path, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
      if (dirty.length && !merging) throw new WorkspaceError(`${branch} is checked out in ${out.path} with uncommitted changes: commit them, and the merge goes on`);
      return g.combineBranches(project.root, out.path, branch, branches, { keep: true });
    }
    mkdirSync(path.dirname(hidden), { recursive: true });
    return g.combineBranches(project.root, hidden, branch, branches);
  }

  /** The default branch as GitHub has it now ("origin/main", fetched first), else the local one. */
  async latestBase(projectId: string): Promise<string> {
    const { root } = this.repoProject(projectId);
    if (await g.hasRemote(root)) await g.tryGit(root, ['fetch', 'origin', '--prune']);
    return this.baseOf(root);
  }

  /** Whether a branch is already in the project's default branch. */
  async inDefaultBranch(projectId: string, branch: string): Promise<boolean> {
    const { root } = this.repoProject(projectId);
    return g.isAncestor(root, branch, await this.baseOf(root));
  }

  /** Delete a branch whose work is merged into `into` (git refuses one that isn't, or that's checked out). */
  async dropBranch(projectId: string, branch: string, into: string): Promise<void> {
    const { root } = this.repoProject(projectId);
    await g.deleteMergedBranch(root, branch, into);
    // A worktree that built on it (a task's blocked_by) now builds on where its work went: its
    // base never names a branch that's gone (merged "into" nothing, 0 commits, no word of it).
    for (const r of this.records) if (r.projectRoot === root && r.base === branch && r.branch !== branch) this.patchRecord(r.id, { base: into });
  }

  /** Merge a branch into the main folder, which must be on the default branch. */
  async mergeBranchIntoMain(projectId: string, branch: string): Promise<g.MergeResult> {
    const { root } = this.repoProject(projectId);
    const base = await this.baseOf(root);
    const target = base.startsWith('origin/') ? base.slice('origin/'.length) : base === 'HEAD' ? undefined : base;
    const res = await g.mergeInto(root, branch, target);
    await this.refresh();
    return res;
  }

  /** The default branch's name, without the remote ("main"). */
  async defaultBranchName(projectId: string): Promise<string> {
    const base = await this.baseOf(this.repoProject(projectId).root);
    return base.replace(/^origin\//, '');
  }

  /** Record what a project's origin was forked from (undefined: not a fork), shown right away. */
  setFork(projectId: string, fork: ForkOf | undefined): void {
    const project = this.projects.find((p) => p.id === projectId && p.root);
    if (!project) return;
    if (fork) this.forks.set(project.root, fork);
    else this.forks.delete(project.root);
    this.projects = this.projects.map((p) => {
      if (p !== project) return p;
      const { fork: _f, ...rest } = p;
      return fork ? { ...rest, fork } : rest;
    });
  }

  /** How a Plastic project's main folder stands with Plastic (from `cm status`), shown right away. */
  /** Whether a Plastic project's new tasks keep their work as pending changes in the main folder (yours only; open tasks stay as they are). */
  setPendingChanges(projectId: string, on: boolean): void {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError(`${project.name}’s tasks aren’t Plastic workspaces`);
    const { pendingChanges: _old, ...rest } = this.config.scripts?.[project.root] ?? {};
    this.config = { ...this.config, scripts: { ...(this.config.scripts ?? {}), [project.root]: on ? { ...rest, pendingChanges: true as const } : rest } };
    this.store.saveConfig(this.config);
    this.projects = this.projects.map((p) => { const { pendingChanges: _was, ...plastic } = p.plastic ?? {}; return p.id === project.id && p.plastic ? { ...p, plastic: { ...(plastic as typeof p.plastic), ...(on ? { pendingChanges: true as const } : {}) } } : p; });
  }

  setPlastic(projectId: string, state: Omit<PlasticLine, 'toCheckIn'>): void {
    const project = this.projects.find((p) => p.id === projectId && p.root);
    if (!project?.plastic) return;
    this.plasticState.set(project.root, state);
    this.projects = this.projects.map((p) => (p === project ? { ...p, ...(p.plastic!.native && !p.plastic!.workedOn && state.branch ? { base: state.branch } : {}), plastic: { ...state, toCheckIn: p.plastic!.toCheckIn, ...(p.plastic!.native ? { native: true as const } : {}), ...(p.plastic!.workedOn ? { workedOn: p.plastic!.workedOn } : {}), ...(p.plastic!.pendingChanges ? { pendingChanges: true as const } : {}) } } : p));
  }

  /** Mark a project as fetching (or record how its last fetch went), shown right away. */
  setFetchState(projectId: string, state: Pick<ProjectSync, 'fetching' | 'fetchError'>): void {
    const project = this.projects.find((p) => p.id === projectId && p.root);
    if (!project) return;
    this.fetchState.set(project.root, state);
    this.projects = this.projects.map((p) => {
      if (p !== project || !p.sync) return p;
      const { fetching: _f, fetchError: _e, ...line } = p.sync;
      return { ...p, sync: { ...line, ...state } };
    });
  }

  /** A remote's default branch, learned while fetching (used when origin/HEAD isn't set). */
  learnRemoteDefault(projectId: string, branch: string): void {
    const project = this.projects.find((p) => p.id === projectId && p.root);
    if (project && /^[\w./-]+$/.test(branch)) this.remoteDefaults.set(project.root, branch);
  }

  /**
   * The folder whose history to show for a project or workspace id: a worktree's own folder,
   * else the project's main folder.
   */
  historyDir(id: string): string {
    const project = this.projects.find((p) => p.id === id && p.root);
    if (project) return project.root;
    const ws = this.find(id);
    if (!ws) throw new WorkspaceError('That project or workspace no longer exists');
    if (ws.kind === 'worktree' && !ws.archived && existsSync(ws.path)) return ws.path;
    if (ws.projectRoot) return ws.projectRoot;
    throw new WorkspaceError('A chat outside a project has no history');
  }

  /** Where a Plastic project's (or task's) changesets are read; undefined for a git project. */
  plasticHistoryAt(id: string): PlasticPlace | undefined {
    const project = this.projects.find((p) => p.root && (p.id === id || p.workspaces.some((w) => w.id === id)));
    if (!project?.plastic?.native) return undefined;
    const workedOn = this.fixedBranch(project.root);
    return { dir: this.historyDir(id), root: project.root, ...(workedOn ? { workedOn } : {}) };
  }

  /** A new worktree on a new beluga/<name> branch starting at `startPoint` (a commit), compared with `base`. A Plastic project's: a task under that changeset's branch, at it. */
  async createWorktreeAt(projectId: string, name: string, startPoint: string, base?: string): Promise<Workspace> {
    const project = this.repoProject(projectId);
    if (project.plastic?.native) {
      const branch = await changesetBranch(this.cm, project.root, startPoint).catch((err: unknown) => {
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      });
      const cs = Number(startPoint);
      return this.plasticTaskFrom(projectId, name, { branch, base: branch, cs, baseCs: cs });
    }
    if (!(await g.isCommit(project.root, startPoint))) throw new WorkspaceError(`There’s no commit ${startPoint.slice(0, 12)} here`);
    const s = slug(name);
    const dir = this.freeDir(project, s);
    const branch = await this.freeBranch(project.root, `${this.prefixFor(project.root)}${s}`);
    const copiedAt = Date.now();
    const made = await this.makeWorktree(project, { dir, add: ['-b', branch, dir, startPoint], newBranch: branch, from: startPoint, source: project.root, fetch: false });
    const copy = made.kind;
    await g.excludeProjectDir(dir);
    if (copy !== 'cached') await copyEnvFiles(project.root, dir);
    const record: WorkspaceRecord = { id: freshId(), projectRoot: project.root, name: s, path: dir, kind: 'worktree', branch, base: base ?? project.base, createdAt: Date.now(), envSnapshot: await envSnapshot(dir), ...copiedFields(made, copiedAt) };
    this.saveRecord(record);
    await this.refresh();
    return this.require(record.id);
  }

  /**
   * "Move my changes to a new worktree": a worktree from the main folder's current commit gets
   * its uncommitted changes (stash, apply there), so the main folder is clean; then the default
   * branch fast-forwards. If the changes can't land in the worktree, they go back and nothing moves.
   */
  async moveChangesToWorktree(projectId: string, name = 'changes-from-main'): Promise<{ ws: Workspace; outcome: sync.UpdateOutcome }> {
    const project = this.repoProject(projectId);
    const operation = await sync.operationIn(project.root);
    if (operation) throw new WorkspaceError(`A ${operation} is in progress in the main folder. Finish or abort it first.`);
    const head = (await g.git(project.root, ['rev-parse', 'HEAD'])).trim();
    const ws = await this.createWorktreeAt(projectId, name, head);
    try {
      await this.carryChanges(project.root, ws, `moving to the worktree ${ws.name}`);
    } catch (err) {
      // Nothing moved: the new worktree (and its branch) go again.
      if (this.find(ws.id)) await this.remove(ws.id).catch(() => undefined);
      throw err;
    }
    const outcome = await sync.updateDefault(project.root, project.base);
    await this.refresh();
    return { ws: this.find(ws.id) ?? ws, outcome };
  }

  /**
   * The main folder is on another branch with uncommitted work: that branch and its changes move
   * to a worktree of their own, and the main folder goes back to the default branch.
   */
  async moveBranchToWorktree(projectId: string): Promise<{ ws: Workspace; branch: string }> {
    const project = this.repoProject(projectId);
    const line = await sync.defaultBranch(project.root, project.base);
    if (line.onDefault) throw new WorkspaceError(`The main folder is already on ${line.branch}`);
    if (line.operation) throw new WorkspaceError(`A ${line.operation} is in progress in the main folder. Finish or abort it first.`);
    const head = (await g.git(project.root, ['rev-parse', 'HEAD'])).trim();
    const stash = await sync.stashPush(project.root, `moving ${line.current ?? 'the detached HEAD'} to a worktree`);
    const switched = await sync.switchToDefault(project.root, project.base);
    if (switched.kind !== 'switched') {
      const back = stash ? (await sync.stashApply(project.root, stash.sha)).ok : true;
      if (stash && back) await sync.stashDrop(project.root, stash.sha);
      const why = switched.kind === 'dirty' ? `${switched.files.join(', ')} would be overwritten` : switched.message;
      throw new WorkspaceError(`Couldn’t switch to ${line.branch}: ${why}${stash && !back ? `. Your changes are safe in the stash “${stash.message}”.` : ''}`);
    }
    let ws: Workspace;
    try {
      ws = line.current ? await this.createWorktreeOn(projectId, line.current, line.current) : await this.createWorktreeAt(projectId, 'detached-work', head);
    } catch (err) {
      const kept = stash ? ` Your uncommitted changes are kept in the stash “${stash.message}”.` : '';
      throw new WorkspaceError(`The main folder is on ${line.branch} now, but the worktree for ${line.current ?? 'your work'} couldn’t be made: ${err instanceof Error ? err.message : String(err)}.${kept}`);
    }
    if (stash) {
      const applied = await sync.stashApply(ws.path, stash.sha);
      if (!applied.ok) throw new WorkspaceError(`${ws.name} is ready, but your changes conflicted there (${applied.conflicts.join(', ') || applied.message}). They’re kept in the stash “${stash.message}”.`);
      await sync.stashDrop(ws.path, stash.sha);
    }
    await this.refresh();
    return { ws: this.find(ws.id) ?? ws, branch: line.branch };
  }

  /** Move the main folder's uncommitted changes into `ws` (same commit), or put them back and remove `ws`. */
  private async carryChanges(root: string, ws: Workspace, label: string): Promise<void> {
    const stash = await sync.stashPush(root, label);
    if (!stash) return;
    const applied = await sync.stashApply(ws.path, stash.sha);
    if (applied.ok) return sync.stashDrop(root, stash.sha);
    // Back where they were; the new worktree goes (its branch has nothing of its own).
    const back = await sync.stashApply(root, stash.sha);
    if (back.ok) await sync.stashDrop(root, stash.sha);
    await this.remove(ws.id).catch(() => undefined);
    throw new WorkspaceError(`Couldn’t move the changes: ${applied.message}${back.ok ? '. They’re back in the main folder.' : ` They’re kept in the stash “${stash.message}”.`}`);
  }

  // -------------------------------------------------------------- workspaces

  /**
   * New worktree on a fresh branch from the latest origin default branch, or from `base` (any
   * branch of the project). The worktree remembers what it branched from, so what it's ahead by,
   * its review and its merge compare against that.
   */
  /** An id for a worktree about to be made (its row shows under it while it's made: see core/optimistic.ts). */
  newWorktreeId(): string {
    return freshId();
  }

  /** `opts.id`: the id it gets (from newWorktreeId), else a fresh one. */
  /** `opts.agent`: the agent it runs (unset: your default). */
  /** `opts.landOnBase`: Straight to main (see WorkspaceRecord.landOnBase). */
  /** `opts.copy`: make this one a full or an instant copy (unset: as the project's setting says, see copyChoice). */
  /** `opts.askedBy`: another of your devices asked for it (BLG-1340). */
  async createWorktree(projectIdOrRoot: string, name: string, base?: string, opts: { readonly id?: string; readonly agent?: AgentRef; readonly thread?: ThreadRecord; readonly landOnBase?: boolean; readonly pendingMode?: boolean; readonly copy?: CopyKind; readonly askedBy?: AskedBy } = {}): Promise<Workspace> {
    const project = this.projects.find((p) => p.id === projectIdOrRoot || p.root === projectIdOrRoot);
    if (!project) throw new WorkspaceError('Project not found');
    if (project.plastic?.native) return this.createPlasticTask(project, name, { ...opts, ...(base !== undefined ? { base } : {}) });
    if (base !== undefined && !(await g.isCommit(project.root, base))) throw new WorkspaceError(`There's no branch called ${base}`);
    const from = base ?? project.base;
    const s = slug(name);
    const dir = this.freeDir(project, s);
    // Straight to its base (B2-164): no branch of its own, a detached HEAD at the base; each land puts it on the base itself.
    const branch = opts.landOnBase ? undefined : await this.freeBranch(project.root, `${this.prefixFor(project.root)}${s}`);
    const copiedAt = Date.now();
    const made = await this.makeWorktree(project, { dir, add: branch ? ['-b', branch, dir, from] : ['--detach', dir, from], ...(branch ? { newBranch: branch } : {}), from, source: project.root, ...(opts.copy ? { want: opts.copy } : {}) });
    const copy = made.kind;
    await g.excludeProjectDir(dir);
    if (copy !== 'cached') await copyEnvFiles(project.root, dir);
    const record: WorkspaceRecord = { id: opts.id && !this.records.some((r) => r.id === opts.id) ? opts.id : freshId(), projectRoot: project.root, name: s, path: dir, kind: 'worktree', ...(branch ? { branch } : {}), base: from, createdAt: Date.now(), envSnapshot: await envSnapshot(dir), ...copiedFields(made, copiedAt), ...agentFields(opts.agent), ...(opts.thread ? { thread: opts.thread } : {}), ...(opts.landOnBase ? { landOnBase: true } : {}), ...(opts.askedBy ? { askedBy: opts.askedBy } : {}) };
    this.saveRecord(record);
    const status = await g.status(dir, from).catch(() => undefined);
    return this.adopt(project, { ...record, projectId: project.id, external: false, ...(status ? { status } : {}) });
  }

  /**
   * A worktree on a pull request's own branch (BLG-633). One from this repository gets its
   * branch, fetched from origin and tracking it, so a push there updates the pull request (a
   * local branch of that name is used as it is, moved up to origin's when it can be); one from a
   * fork gets its branch's name (pr-<n> when that's taken here) from GitHub's pull ref, which
   * `git pull` keeps current. Named pr-<n> and the first words of its title.
   * It's compared with the branch the pull request merges into.
   */
  async createPullWorktree(projectId: string, pull: PullHead, opts: { readonly id?: string } = {}): Promise<Workspace> {
    const project = this.repoProject(projectId);
    const root = project.root;
    if (!(await g.hasRemote(root))) throw new WorkspaceError('This project has no origin to fetch the pull request from');
    await g.tryGit(root, ['fetch', 'origin', '--prune']);
    const s = pullName(pull);
    const dir = this.freeDir(project, s);
    let branch: string;
    if (!pull.fork && pull.branch) {
      branch = pull.branch;
      if (!(await g.isCommit(root, `refs/remotes/origin/${branch}`))) throw new WorkspaceError(`${branch} isn’t on origin (it may have been deleted, or the fetch failed)`);
      if (await g.isCommit(root, `refs/heads/${branch}`)) {
        const out = (await g.listWorktrees(root)).find((w) => w.branch === branch);
        if (out) throw new WorkspaceError(`${branch} is already checked out in ${out.path}`);
        await g.git(root, ['worktree', 'add', dir, branch], g.CHECKOUT_TIMEOUT);
        // Your own commits on it stay; otherwise it catches up with the pull request.
        await g.tryGit(dir, ['merge', '--ff-only', `origin/${branch}`]);
      } else {
        await g.git(root, ['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`], g.CHECKOUT_TIMEOUT);
      }
    } else {
      const named = pull.branch && !pull.branch.startsWith('-') && !(await g.isCommit(root, `refs/heads/${pull.branch}`));
      branch = named ? pull.branch : await this.freeBranch(root, `pr-${pull.number}`);
      // Its head is kept too (BLG-746): GitHub has these commits, so they never read as pushed nowhere.
      await g.git(root, ['fetch', 'origin', `+refs/pull/${pull.number}/head:refs/heads/${branch}`, `+refs/pull/${pull.number}/head:${g.pullHeadRef(pull.number)}`]).catch((err: unknown) => {
        throw new WorkspaceError(`Couldn’t fetch pull request #${pull.number} from origin: ${err instanceof Error ? err.message : String(err)}`);
      });
      await g.git(root, ['worktree', 'add', dir, branch], g.CHECKOUT_TIMEOUT);
      // `git pull` there brings the pull request's new commits.
      await g.git(root, ['config', `branch.${branch}.remote`, 'origin']);
      await g.git(root, ['config', `branch.${branch}.merge`, `refs/pull/${pull.number}/head`]);
      // And keeps its head here current (BLG-948): what git pull brings is never "not on the PR".
      await g.followPullHead(root, branch).catch(() => undefined);
      this.pullHeadsChecked.add(`${root}\0${branch}`);
    }
    await g.excludeProjectDir(dir);
    await copyEnvFiles(root, dir);
    const base = pull.base && (await g.isCommit(root, `refs/remotes/origin/${pull.base}`)) ? `origin/${pull.base}` : project.base;
    const record: WorkspaceRecord = { id: opts.id && !this.records.some((r) => r.id === opts.id) ? opts.id : freshId(), projectRoot: root, name: s, path: dir, kind: 'worktree', branch, base, createdAt: Date.now(), envSnapshot: await envSnapshot(dir) };
    this.saveRecord(record);
    const status = await g.status(dir, base).catch(() => undefined);
    return this.adopt(project, { ...record, projectId: project.id, external: false, ...(status ? { status } : {}) });
  }

  /**
   * Fork pull requests' worktrees made before their heads were followed (BLG-948) get the fetch
   * refspec that keeps them current: once per branch while the daemon runs, never in a refresh's way.
   */
  private async followPullHeads(root: string, workspaces: readonly Workspace[]): Promise<void> {
    const fresh = workspaces.filter((w) => w.kind === 'worktree' && !w.archived && w.branch && !this.pullHeadsChecked.has(`${root}\0${w.branch}`));
    for (const w of fresh) {
      this.pullHeadsChecked.add(`${root}\0${w.branch}`);
      await g.followPullHead(root, w.branch!).catch(() => undefined);
    }
  }

  /**
   * A workspace just made, listed at once: no re-scan of every project on the way to its first
   * message (that took seconds with many projects, BLG-531). The next full refresh lists it as it
   * finds it; one that began before it was made keeps it here until then.
   */
  private adopt(project: Project, ws: Workspace): Workspace {
    this.adopted.set(ws.id, ws);
    this.projects = this.projects.map((p) => (p.id === project.id ? { ...p, workspaces: [...p.workspaces.filter((w) => w.id !== ws.id), ws].sort(order) } : p));
    return ws;
  }

  /** Workspaces listed by `adopt` that a full refresh hasn't found yet, by id. */
  private readonly adopted = new Map<string, Workspace>();

  /** A scan's projects, with what was made while it ran (it read the disk before them). */
  private withAdopted(projects: Project[]): Project[] {
    if (!this.adopted.size) return projects;
    const found = new Set(projects.flatMap((p) => p.workspaces.map((w) => w.id)));
    const kept = new Set(this.records.map((r) => r.id));
    // Found by now, or deleted meanwhile: nothing to keep.
    for (const id of this.adopted.keys()) if (found.has(id) || !kept.has(id)) this.adopted.delete(id);
    if (!this.adopted.size) return projects;
    return projects.map((p) => {
      // Its record as it is now (renamed, a session remembered since).
      const add = [...this.adopted.values()].filter((w) => w.projectId === p.id).map((w) => ({ ...w, ...this.records.find((r) => r.id === w.id) }));
      return add.length ? { ...p, workspaces: [...p.workspaces, ...add].sort(order) } : p;
    });
  }

  /** The branches a new worktree can start from, the project's default base first. */
  async branches(projectId: string): Promise<{ base: string; branches: string[] }> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    const all = project.plastic?.native ? await serverBranches(this.cm, project.root) : await g.listBranches(project.root);
    // A Plastic project: the branch a task would start from now, asked fresh. The main folder may have
    // switched since the project was read, and the draft must name where the work really goes (B2-110).
    const base = project.plastic?.native ? await this.workedOn(project).catch(() => project.base) : project.base;
    return { base, branches: [base, ...all.filter((x) => x !== base)] };
  }

  /** A folder for a new worktree that no live or archived workspace uses (adds -2, -3…). */
  /**
   * Where a project's worktrees go: Beluga's own folder, or on Windows a folder on the project's own
   * drive when that's another one (BLG-1061): a Dev Drive clones only within itself, and a big
   * project's worktrees don't fill the system drive. Falls back to Beluga's folder when that drive won't take one.
   */
  private worktreesBase(root: string): string {
    if (this.platform !== 'win32') return this.store.workspacesDir;
    // Its real folder's drive: a project moved onto a Dev Drive is still known by its old path (a junction there, BLG-1069).
    const drive = path.win32.parse(path.win32.resolve(physical(root))).root;
    if (!drive || drive.toLowerCase() === path.win32.parse(path.win32.resolve(this.store.workspacesDir)).root.toLowerCase()) return this.store.workspacesDir;
    const dir = path.win32.join(drive, '.beluga', 'workspaces');
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return this.store.workspacesDir;
    }
  }

  /** Whether a folder is one of Beluga's own worktrees' (in its folder, or a drive's own on Windows). */
  private inOwnFolder(p: string): boolean {
    const at = real(p);
    if (at.startsWith(real(this.store.workspacesDir) + path.sep)) return true;
    if (this.platform !== 'win32') return false;
    const drive = path.win32.parse(at).root;
    return Boolean(drive) && at.toLowerCase().startsWith(path.win32.join(drive, '.beluga', 'workspaces').toLowerCase() + '\\');
  }

  /** A task name no other task of the project shows ("fix-hud", then "fix-hud-2"), as its branch gets (B2-107); `mine`: the task being renamed. */
  private freeName(root: string | undefined, name: string, mine?: string): string {
    const taken = new Set(this.records.filter((r) => r.projectRoot === root && r.kind === 'worktree' && r.id !== mine).map((r) => r.name));
    for (let i = 1; ; i++) {
      const free = i === 1 ? name : `${name.slice(0, 37)}-${i}`;
      if (!taken.has(free) && !this.claimed.has(`${root}\n${free}`)) return free;
    }
  }

  private freeDir(project: Project, name: string): string {
    const parent = path.join(this.worktreesBase(project.root), `${slug(project.name)}-${project.id.slice(0, 4)}`);
    mkdirSync(parent, { recursive: true });
    const base = real(parent);
    for (let i = 1; ; i++) {
      const dir = path.join(base, i === 1 ? name : `${name}-${i}`);
      if (existsSync(dir) || this.claimed.has(dir) || this.records.some((r) => real(r.path) === dir)) continue;
      // Held at once: worktrees made at the same time with one name get dir and dir-2, not one dir twice.
      // shortcut: a start that fails keeps the folder and branch names until Beluga restarts (the next try gets -2), as plasticSlot does.
      this.claimed.add(dir);
      return dir;
    }
  }

  /** `mine`: the branch being renamed, free for itself (renaming foo-2 back to foo-2 keeps it). */
  private async freeBranch(repo: string, wanted: string, mine?: string): Promise<string> {
    for (let i = 1; ; i++) {
      const name = i === 1 ? wanted : `${wanted}-${i}`;
      if (name === mine) return name;
      // A rename (mine) holds nothing: only new worktrees race for a name.
      const claim = mine === undefined ? `branch\n${repo}\n${name}` : '';
      if (claim && this.claimed.has(claim)) continue;
      try {
        await g.git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
      } catch {
        // Checked again after the await: another start may have taken it meanwhile.
        if (claim && this.claimed.has(claim)) continue;
        if (claim) this.claimed.add(claim);
        return name;
      }
    }
  }

  /** Whether worktrees made by hand in a chat's own folder are the chat's (Agent threads is on): the list says so at once. */
  private ownsHandmade = false;
  setOwnsHandmade(on: boolean): void {
    if (on === this.ownsHandmade) return;
    this.ownsHandmade = on;
    this.reownHandmade();
  }

  /** Each worktree's chat worked out again (the list says so at once). */
  private reownHandmade(): void {
    const again = (w: Workspace): Workspace => {
      const { inChat: _was, ...rest } = w;
      return { ...rest, ...this.chatFolderOf(w.path) };
    };
    this.projects = this.projects.map((p) => (p.root ? { ...p, workspaces: p.workspaces.map((w) => (w.kind === 'worktree' ? again(w) : w)) } : p));
  }

  /**
   * A conversation's agent ran `git worktree add` for these folders (BLG-1377): those worktrees are its
   * own, wherever they are, so they have no row of their own and go when it goes. → whether anything new was noted.
   */
  noteMadeWorktrees(id: string, dirs: readonly string[]): boolean {
    const rec = this.records.find((r) => r.id === id);
    if (!rec || rec.kind === 'main' || !dirs.length) return false;
    const had = rec.madeWorktrees ?? [];
    const added = [...new Set(dirs.map((d) => path.resolve(d)))].filter((d) => !had.includes(d) && path.resolve(d) !== path.resolve(rec.path));
    if (!added.length) return false;
    this.saveRecord({ ...rec, madeWorktrees: [...had, ...added].slice(-MADE_WORKTREES_KEPT) });
    this.reownHandmade();
    return true;
  }

  /**
   * The chat a worktree Beluga didn't make belongs to: the one whose agent made it (seen running
   * `git worktree add`), or the one whose own folder it is in (Agent threads on).
   */
  private chatFolderOf(dir: string): Pick<Workspace, 'inChat'> {
    const at = real(dir);
    const maker = this.records.find((r) => r.madeWorktrees?.some((d) => d === at || real(d) === at));
    if (maker) return { inChat: maker.id };
    if (!this.ownsHandmade) return {};
    const base = real(this.chatsDir) + path.sep;
    const id = at.startsWith(base) ? at.slice(base.length).split(path.sep)[0] : undefined;
    return id && this.records.some((r) => r.id === id && r.kind === 'chat') ? { inChat: id } : {};
  }

  /** A conversation with Claude in the project's main folder, no worktree needed. */
  private get chatsDir(): string {
    return path.join(this.store.workspacesDir, '..', 'chats');
  }

  /** `opts`: a thread's chat (core/threads): its record, and the folder it reads (a project chat's own: the main folder). */
  async createChat(projectIdOrRoot: string, title: string, inDir?: string, opts: { readonly dir?: string; readonly thread?: ThreadRecord; readonly askedBy?: AskedBy } = {}): Promise<Workspace> {
    if (projectIdOrRoot === CHATS_PROJECT) return this.createStandaloneChat(title, opts.dir ?? inDir, opts.thread, opts.askedBy);
    const project = this.projects.find((p) => p.id === projectIdOrRoot || (p.root !== '' && p.root === projectIdOrRoot));
    if (!project) throw new WorkspaceError('Project not found');
    const record: WorkspaceRecord = { id: `chat-${randomUUID().slice(0, 8)}`, projectRoot: project.root, name: title.trim().slice(0, 40) || 'chat', path: opts.dir ?? project.root, kind: 'chat', createdAt: Date.now(), ...(opts.thread ? { thread: opts.thread } : {}), ...(opts.askedBy ? { askedBy: opts.askedBy } : {}) };
    this.saveRecord(record);
    // Questions only, like every chat in a project's main folder (see loadProject).
    return this.adopt(project, { ...record, projectId: project.id, external: false, askOnly: true });
  }

  /** A Claude chat with no project: its own scratch folder for anything Claude makes. */
  async createStandaloneChat(title: string, inDir?: string, thread?: ThreadRecord, askedBy?: AskedBy): Promise<Workspace> {
    const id = `chat-${randomUUID().slice(0, 8)}`;
    // Runs in the folder you give it (e.g. where you started Beluga), or its own scratch folder.
    const dir = inDir || path.join(this.chatsDir, id);
    mkdirSync(dir, { recursive: true });
    const record: WorkspaceRecord = { id, projectRoot: '', name: title.trim().slice(0, 40) || 'chat', path: real(dir), kind: 'chat', createdAt: Date.now(), ...(thread ? { thread } : {}), ...(askedBy ? { askedBy } : {}) };
    this.saveRecord(record);
    const chats = this.projects.find((p) => p.id === CHATS_PROJECT);
    if (!chats) {
      await this.refresh();
      return this.require(record.id);
    }
    // Started in a project's main folder: questions only (see chatsProject).
    const askOnly = thread?.readOnly || this.projects.some((p) => p.root && real(p.root) === record.path);
    return this.adopt(chats, { ...record, projectId: CHATS_PROJECT, external: false, ...(askOnly ? { askOnly: true } : {}) });
  }

  /**
   * Copy a workspace into a new worktree that starts from its current state, with its conversation.
   * A worktree goes whole: its commits, its uncommitted work (still uncommitted in the copy, taken
   * without touching a file or the index of the source) and its Scratch folder.
   * `at`: from an earlier snapshot of it instead (see snapshots.ts), with `session` (Claude's, cut to
   * there; null: none) and `history` (the conversation up to there) in place of the whole of them.
   * `id`: the id it gets (from newWorktreeId: its row shows under it while it's made), else a fresh one.
   */
  async fork(id: string, name: string, opts: { base?: string; at?: string; atCs?: number; /** A pending changes task: the message whose copy of its files the fork gets (takeForkPoint says how it went). */ atPoint?: string; session?: string | null; history?: readonly unknown[]; id?: string; copy?: CopyKind } = {}): Promise<Workspace> {
    const source = this.require(id);
    if (source.plasticTask) return this.forkPlasticTask(source, name, opts);
    const project = this.projectOf(source);
    // A chat (or the main folder's) in a Plastic project forks into a normal new Plastic task, with the conversation.
    if (project.plastic?.native) {
      const made = await this.createPlasticTask(project, name, { ...(opts.id ? { id: opts.id } : {}), ...(opts.copy ? { copy: opts.copy } : {}), ...plasticBase(opts.base === project.base ? undefined : opts.base) });
      this.patchRecord(made.id, { forkedFrom: source.id, ...forkSessionOf(source, opts.session) });
      if (opts.history) this.store.saveHistory(made.id, opts.history);
      else if (existsSync(this.store.historyFile(source.id))) copyFileSync(this.store.historyFile(source.id), this.store.historyFile(made.id));
      await this.refresh();
      return this.require(made.id);
    }
    const s = slug(name);
    const dir = this.freeDir(project, s);
    const newId = opts.id && !this.records.some((r) => r.id === opts.id) ? opts.id : freshId();
    const worktree = source.kind === 'worktree' && existsSync(source.path);
    const base = opts.base ?? source.base ?? project.base;
    const branch = await this.freeBranch(project.root, `${this.prefixFor(project.root)}${s}`);
    // An instant copy of the worktree itself (BLG-1051): as it is now, uncommitted, untracked and ignored files too.
    // An instant kind: a fork copies the worktree whole, so it's always one with its caches.
    // A code-only source (BLG-1063) has folders it never checked out: its fork is made whole, the full way.
    const forkKind = worktree && source.copy !== 'lean' ? await this.copyKind(project, opts.copy) : 'full';
    if (forkKind === 'instant' || forkKind === 'cached') {
      const exact = !opts.at && opts.base === undefined;
      const from = exact ? (await g.git(source.path, ['rev-parse', 'HEAD'])).trim() : opts.at ? await snapshotBase(source.path, opts.at) : opts.base!;
      if (opts.base !== undefined) await g.fetchForBase(project.root, opts.base);
      const copiedAt = Date.now();
      const made = await addInstantWorktree({ repo: project.root, dir, add: ['-b', branch, dir, from], newBranch: branch, source: source.path, exact });
      if (made.made) {
        await g.excludeProjectDir(dir);
        if (opts.at) await applySnapshot(dir, opts.at);
        await copyScratch(source.path, dir);
        return this.recordFork(source, { id: newId, name: s, dir, branch, base, root: project.root, ...copiedFields('cached', copiedAt) }, opts);
      }
    }
    // As it is now, uncommitted work too (`opts.base`: from there instead, e.g. the latest origin).
    const ref = forkRef(newId);
    const now = worktree && !opts.at && opts.base === undefined ? await snapshot(source.path, ref, 'Beluga: uncommitted work, forked') : undefined;
    const at = opts.at ?? now;
    try {
      const from = at ? await snapshotBase(source.path, at) : (opts.base ?? (source.kind === 'chat' ? project.base : (source.branch ?? 'HEAD')));
      // A fork of a chat comes from the main folder, which may be copied instantly; a worktree's was tried above.
      const copiedAt = Date.now();
      const made = await this.makeWorktree(project, { dir, add: ['-b', branch, dir, from], newBranch: branch, from, source: project.root, ...(worktree ? { want: 'full' as const } : opts.copy ? { want: opts.copy } : {}) });
      const copy = made.kind;
      await g.excludeProjectDir(dir);
      if (at) await applySnapshot(dir, at);
      if (worktree) await copyScratch(source.path, dir);
      if (copy !== 'cached') await copyEnvFiles(source.kind === 'chat' ? project.root : source.path, dir);
      return await this.recordFork(source, { id: newId, name: s, dir, branch, base, root: project.root, ...copiedFields(made, copiedAt) }, opts);
    } finally {
      if (now) await g.git(source.path, ['update-ref', '-d', ref]).catch(() => undefined);
    }
  }

  /** fork's record of the new worktree, its conversation (a copy of the source's, or `opts.history`) and the refreshed list. */
  private async recordFork(source: Workspace, made: { id: string; name: string; dir: string; branch?: string; base: string; root: string } & Pick<WorkspaceRecord, 'copy' | 'copiedAt' | 'leftOut' | 'plasticTask'>, opts: { session?: string | null; history?: readonly unknown[] }): Promise<Workspace> {
    const { dir, branch } = made;
    const record: WorkspaceRecord = {
      id: made.id,
      projectRoot: made.root,
      name: made.name,
      path: dir,
      kind: 'worktree',
      ...(branch ? { branch } : {}),
      base: made.base,
      createdAt: Date.now(),
      forkedFrom: source.id,
      // What came along with the source is still not the fork's own work (carried.ts).
      ...(source.carried ? { carried: source.carried } : {}),
      ...(made.plasticTask ? { plasticTask: made.plasticTask } : {}),
      // A fork of work another device asked for is that device's too (BLG-1340).
      ...(source.askedBy ? { askedBy: source.askedBy } : {}),
      ...(made.copy ? { copy: made.copy, ...(made.copiedAt ? { copiedAt: made.copiedAt } : {}), ...(made.leftOut ? { leftOut: made.leftOut } : {}) } : {}),
      ...forkSessionOf(source, opts.session),
      // A Plastic task has no env files copied in (and git can't list them there).
      ...(made.plasticTask ? {} : { envSnapshot: await envSnapshot(dir) }),
    };
    this.saveRecord(record);
    if (opts.history) this.store.saveHistory(record.id, opts.history);
    else if (existsSync(this.store.historyFile(source.id))) copyFileSync(this.store.historyFile(source.id), this.store.historyFile(record.id));
    await this.refresh();
    return this.require(record.id);
  }

  /**
   * A new chat beside a chat (BLG-385): in the same project (or its own scratch folder), with
   * `history` as its conversation and `session` as Claude's (null: Claude starts fresh).
   */
  async forkChat(id: string, name: string, opts: { session: string | null; history: readonly unknown[] }): Promise<Workspace> {
    const source = this.require(id);
    if (source.kind !== 'chat') throw new WorkspaceError('Only a chat forks into a chat');
    const standalone = source.projectRoot === '';
    const chatId = `chat-${randomUUID().slice(0, 8)}`;
    // A chat with its own scratch folder gets one of its own; one in a folder you chose stays there.
    const own = standalone && real(source.path).startsWith(real(this.chatsDir) + path.sep);
    const dir = own ? path.join(this.chatsDir, chatId) : source.path;
    if (own) mkdirSync(dir, { recursive: true });
    const record: WorkspaceRecord = { id: chatId, projectRoot: source.projectRoot, name: slug(name).slice(0, 40) || 'chat', path: own ? real(dir) : dir, kind: 'chat', createdAt: Date.now(), forkedFrom: source.id, ...forkSessionOf(source, opts.session) };
    this.saveRecord(record);
    this.store.saveHistory(record.id, opts.history);
    await this.refresh();
    return this.require(record.id);
  }

  /** Go on from `sessionId` (a copy of Claude's session, cut to an earlier message), or start fresh (null). */
  rewindSession(id: string, sessionId: string | null): void {
    this.patchRecord(id, { sessionId: sessionId ?? undefined, forkFromSession: undefined, ...(sessionId ? {} : { sessionRuntime: undefined }) });
  }

  /**
   * Give a chat a worktree to work in (it stays a chat): a new worktree of `opts.project` (unset: the
   * chat's own project), made like any other (branch from the latest origin or `opts.base`), linked
   * both ways. The first one (none live yet) becomes its primary, its agent's working folder, and gets
   * the chat's Scratch. A thread's chat gets none: it has its own way (core/threads).
   */
  async attachWorktree(chatId: string, name: string, opts: { base?: string; project?: string } = {}): Promise<{ wt: Workspace; primary: boolean }> {
    const chat = this.require(chatId);
    if (chat.kind !== 'chat' || chat.thread) throw new WorkspaceError('Only a chat can work in a worktree');
    const project = opts.project ? this.projects.find((p) => (p.id === opts.project || p.name === opts.project) && p.root) : chat.projectRoot ? this.projectOf(chat) : undefined;
    if (!project) throw new WorkspaceError(opts.project ? 'Project not found' : 'Say which project this chat works in');
    const primary = !this.primaryOf(chat);
    const made = await this.createWorktree(project.id, name, opts.base === project.base ? undefined : opts.base);
    // Its Scratch comes along to its first working folder (links in its old messages open there too); the old one stays.
    if (primary) await copyScratch(chat.path, made.path).catch(() => false);
    this.patchRecord(made.id, { chat: chatId });
    this.patchRecord(chatId, { worktrees: [...(chat.worktrees ?? []), made.id] });
    await this.refresh();
    return { wt: this.require(made.id), primary };
  }

  /** A chat in a main folder that works in worktrees of its own: then it is no questions-only chat (its agent works there). */
  private worksInWorktrees(rec: WorkspaceRecord): boolean {
    return Boolean(rec.worktrees?.some((id) => this.records.some((r) => r.id === id && r.chat === rec.id && !r.archived)));
  }

  /** A chat's worktrees that are still there (not archived), its primary first. */
  liveWorktreesOf(chat: { readonly worktrees?: readonly string[] }): Workspace[] {
    return (chat.worktrees ?? []).map((id) => this.find(id)).filter((w): w is Workspace => Boolean(w && w.kind === 'worktree' && !w.archived && !w.pending));
  }

  /** A chat's primary worktree: its agent's working folder. */
  primaryOf(chat: { readonly worktrees?: readonly string[] }): Workspace | undefined {
    return this.liveWorktreesOf(chat)[0];
  }

  /**
   * Archive smartly: everything of yours in the worktree is kept (uncommitted changes, new files,
   * .env and other ignored files of yours), dependencies, builds and caches are thrown away, and
   * the folder goes. Its conversation stays, and its branch when anything is on it; `restore` brings it all back.
   * A branch with nothing on it (B2-58: no commit or changeset of its own, nothing uncommitted, asked
   * of git or the Plastic server now) goes too, and `restore` makes it again where it started.
   * `pr`: whether it has a pull request (unset: not known). `say`: a line about its branch, for who archived it.
   */
  async archive(id: string, onPhase?: (phase: ArchivePhase) => void, opts: { readonly pr?: boolean; readonly say?: (line: string) => void } = {}): Promise<ArchiveManifest | undefined> {
    const ws = this.require(id);
    if (ws.kind === 'main') throw new WorkspaceError("The main folder can't be archived");
    const resume = Boolean(ws.archiving);
    // Saved before the slow work (B2-62): a quit meanwhile leaves the mark, and the next start finishes it.
    this.patchRecord(id, { archiving: true });
    try {
      return await this.archiveMarked(ws, resume, onPhase, opts);
    } catch (err) {
      this.patchRecord(id, { archiving: undefined });
      throw err;
    }
  }

  /** Archives a quit cut short: marked, and never finished. */
  get archivesLeft(): string[] {
    return this.records.filter((r) => r.archiving && !r.archived).map((r) => r.id);
  }

  private async archiveMarked(ws: Workspace, resume: boolean, onPhase?: (phase: ArchivePhase) => void, opts: { readonly pr?: boolean; readonly say?: (line: string) => void } = {}): Promise<ArchiveManifest | undefined> {
    const id = ws.id;
    let manifest: ArchiveManifest | undefined;
    const keeps = this.keepsBranch(ws, opts.pr);
    /** Where its removed branch started. */
    let gone: string | undefined;
    // What it has running (test runs, servers, Docker containers) goes first: nothing keeps running for a folder that's gone.
    // Capped like Delete's: a stuck ps, lsof or Docker never holds the archive.
    const closed = ws.kind === 'worktree' ? await within(closeLeftovers(ws.path), CLOSE_LEFTOVERS_MS, () => undefined) : undefined;
    // Its own Compose projects: their volumes (its data) stay while it's archived, and go when it's deleted.
    const dockerProjects = [...new Set([...(ws.dockerProjects ?? []), ...(closed?.projects ?? [])])];
    if (ws.plasticTask?.pendingMode) {
      // Its folder goes; what it put in the main folder stays there, pending. Work that isn't there yet would be lost.
      const waiting = existsSync(ws.path) ? (await pendingState(this.cm, { root: ws.projectRoot, dir: ws.path, laid: ws.plasticTask.pendingMode.laid, came: ws.plasticTask.pendingMode.came })).waiting : 0;
      // Continued on another computer: its work went there.
      if (waiting && !ws.continuedOn) throw new WorkspaceError(`${waiting} change${waiting === 1 ? ' isn’t' : 's aren’t'} in the main folder yet: put ${waiting === 1 ? 'it' : 'them'} there first (Put in the Main Folder), or delete the task to drop ${waiting === 1 ? 'it' : 'them'}`);
      await closeWorkspace(this.cm, ws.path);
    } else if (ws.plasticTask) {
      // The changeset its folder is on: with nothing checked in on its branch, where the branch started.
      const at = !keeps && existsSync(ws.path) ? await taskPoint(this.cm, ws.path).catch(() => undefined) : undefined;
      // What came along and is still local goes to the archive as plain files, and comes back with Restore.
      const { left } = await this.carriedIn(ws);
      if (left.length) layPending(left.filter((p) => existsSync(path.join(ws.path, p))).map((p) => ({ path: p, added: 0, removed: 0, state: 'modified' as const })), ws.path, this.carriedPack(id));
      // What the owner changed by hand since the last turn is checked in on the task's branch first, so Archive keeps it (the dialog says so).
      // One with no branch of its own (B2-171) is on the branch it lands on: nothing goes there unasked, so pending work refuses Archive (putAwayTask).
      if (existsSync(ws.path) && ws.branch) await checkinTask(this.cm, ws.path, `Work in progress: ${ws.name} archived`, left);
      await putAwayTask(this.cm, ws.path, left);
      if (at !== undefined && ws.branch)
        gone = await dropEmptyBranch(this.cm, ws.projectRoot, ws.branch!).then(
          (went) => (went ? String(at) : undefined),
          () => void opts.say?.(`Plastic couldn’t be asked about its branch ${ws.branch}, so the branch stays.`),
        );
    } else if (ws.kind === 'worktree') {
      // Deleted by hand already: nothing to keep; forget it in git.
      if (!existsSync(ws.path)) {
        await g.git(ws.projectRoot, ['worktree', 'prune']).catch(() => undefined);
        if (resume) manifest = readManifest(this.store.archivesDir, id);
      } else manifest = await archiveWorktree({ repo: ws.projectRoot, dir: ws.path, id, archivesDir: this.store.archivesDir, resume, ...(onPhase ? { onPhase } : {}), ...(ws.copy && ws.copiedAt ? { since: ws.copiedAt } : {}) });
      if (manifest && !keeps && (await this.dropGitBranch(ws, manifest, opts).catch(() => false))) gone = manifest.head;
    }
    if (gone) opts.say?.(`Its branch ${ws.branch} had nothing on it, so it’s removed. Restore makes it again.`);
    this.patchRecord(id, { archived: true, archiving: undefined, ...(ws.sessionRuntime === 'opencode' ? { inOpenCode: 'archiving' as const } : {}), ...(gone ? { branchRemoved: { at: gone } } : {}), ...(dockerProjects.length ? { dockerProjects } : {}), ...(manifest ? { archive: { freedBytes: manifest.freedBytes, keptBytes: manifest.keptBytes, remake: manifest.remake, at: manifest.archivedAt } } : {}) });
    await this.refresh();
    // In the background: OpenCode's server takes a second or more to start.
    if (ws.sessionRuntime === 'opencode') void this.archiveInOpenCode(id);
    return manifest;
  }

  /** What OpenCode holds of a workspace: its session, and for a worktree of ours, every session that ran in its folder. */
  private openCodeSessionsOf(ws: Workspace): Parameters<typeof archiveOpenCodeSessions>[0] {
    const folder = ws.kind === 'worktree' && !ws.external && this.inOwnFolder(ws.path) ? ws.path : undefined;
    return { sessionIds: ws.sessionId ? [ws.sessionId] : [], cwd: ws.projectRoot, ...(folder ? { folder } : {}) };
  }

  /**
   * OpenCode archives it too, with its subagents' sessions (B2-168). `last`: the try after a restart;
   * whatever comes of it, it isn't asked again. → whether OpenCode took it.
   */
  archiveInOpenCode(id: string, last = false): Promise<boolean> {
    return this.inOpenCodeTurn(id, async () => {
      const ws = this.find(id);
      // Restored meanwhile: its sessions stay active.
      if (!ws?.archived) return false;
      const ok = await this.archiveOpenCode(this.openCodeSessionsOf(ws)).then(() => true, () => false);
      if (this.find(id)?.archived && (ok || last)) this.patchRecord(id, { inOpenCode: ok ? 'archived' : undefined });
      return ok;
    });
  }

  /** Active again in OpenCode, what Beluga archived there. `last`: as for archiveInOpenCode. → whether OpenCode took it. */
  restoreInOpenCode(id: string, last = false): Promise<boolean> {
    return this.inOpenCodeTurn(id, async () => {
      const ws = this.find(id);
      // Archived again meanwhile: its sessions stay archived.
      if (!ws || ws.archived) return false;
      const ok = await this.restoreOpenCode(this.openCodeSessionsOf(ws)).catch(() => false);
      if (this.records.find((r) => r.id === id)?.inOpenCode === 'restoring' && (ok || last)) this.patchRecord(id, { inOpenCode: undefined });
      return ok;
    });
  }

  private readonly openCodeTurns = new Map<string, Promise<unknown>>();

  /** One at a time for a workspace, in the order asked: a Restore right after an Archive waits for it, so OpenCode ends as Beluga does. */
  private inOpenCodeTurn<T>(id: string, job: () => Promise<T>): Promise<T> {
    const turn = (this.openCodeTurns.get(id) ?? Promise.resolve()).then(job, job);
    const kept = turn.catch(() => undefined).finally(() => {
      if (this.openCodeTurns.get(id) === kept) this.openCodeTurns.delete(id);
    });
    this.openCodeTurns.set(id, kept);
    return turn;
  }

  /** What OpenCode was never told (it failed to start, or a quit came first): asked once more, one after another. Once a run. */
  async finishOpenCode(): Promise<void> {
    for (const r of [...this.records]) {
      if (r.inOpenCode === 'archiving' && r.archived) await this.archiveInOpenCode(r.id, true);
      else if (r.inOpenCode === 'restoring' && !r.archived) await this.restoreInOpenCode(r.id, true);
    }
  }

  /**
   * Whether an archive leaves its branch alone whatever is on it: not a worktree of ours, it has a pull
   * request or a review, it came from or went to another computer or person (the branch may be theirs
   * too), or another task starts from its branch.
   */
  private keepsBranch(ws: Workspace, pr?: boolean): boolean {
    if (ws.kind !== 'worktree' || !ws.branch || ws.external || !this.inOwnFolder(ws.path) || pr || ws.plasticTask?.pendingMode) return true;
    if (ws.handedTo || ws.handedFrom || ws.continuedOn || ws.continuedFrom || ws.plasticTask?.from) return true;
    if (ws.plasticReview || ws.prDone || ws.prShipped || ws.mergedHead || ws.mergeWhenReady) return true;
    return this.records.some((r) => r.id !== ws.id && r.projectRoot === ws.projectRoot && (r.base === ws.branch || r.turn?.base === ws.branch));
  }

  /**
   * An archived git worktree's branch goes when nothing is on it, asked of git now: nothing was
   * uncommitted, it's on the commit it was archived at, it never pointed anywhere else (its reflog;
   * none: can't tell, it stays) and has no commit its base lacks. On a remote too: only a branch
   * Beluga named, with no pull request, still at that commit there (a lease), and that goes first;
   * when it can't, the branch stays here as well. → whether it went.
   */
  private async dropGitBranch(ws: Workspace, m: ArchiveManifest, opts: { readonly pr?: boolean; readonly say?: (line: string) => void }): Promise<boolean> {
    const root = ws.projectRoot;
    const branch = ws.branch!;
    const ref = `refs/heads/${branch}`;
    if (!m.clean || !m.head || m.branch !== branch) return false;
    const moves = (await g.tryGit(root, ['reflog', 'show', '--format=%H', ref]))?.split('\n').map((l) => l.trim()).filter(Boolean) ?? [];
    if (!moves.length || moves.some((sha) => sha !== m.head)) return false;
    if ((await g.tryGit(root, ['rev-parse', '--verify', '--quiet', ref]))?.trim() !== m.head) return false;
    if ((await g.tryGit(root, ['rev-list', '--count', `${ws.base ?? (await this.baseOf(root))}..${ref}`]))?.trim() !== '0') return false;
    const there = (await g.git(root, ['for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', `refs/remotes/*/${branch}`])).split('\n').filter(Boolean);
    for (const line of there) {
      const [name, sha] = line.trim().split(' ');
      const remote = name!.slice(0, name!.length - branch.length - 1);
      if (opts.pr !== false || sha !== m.head || !isOwnBranch(branch, ws.name, this.prefixFor(root))) return false;
      const went = await g.git(root, ['push', `--force-with-lease=${branch}:${m.head}`, remote, `:${ref}`], 30_000).then(() => true, () => false);
      if (!went) {
        opts.say?.(`Its branch ${branch} couldn’t be removed from ${remote}, so the branch stays.`);
        return false;
      }
    }
    await g.deleteBranch(root, branch);
    return true;
  }

  /** What archiving (or freeing space in) a worktree would throw away and keep. */
  async archivePlan(id: string): Promise<ArchivePreview | undefined> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || ws.archived || !existsSync(ws.path)) return undefined;
    if (ws.plasticTask) return ws.plasticTask.pendingMode ? undefined : this.plasticArchivePlan(ws);
    return previewOf(await planArchive(ws.path, ws.copy && ws.copiedAt ? { since: ws.copiedAt } : {}));
  }

  /** Plastic previews by task, kept while its numbers (pending, changesets, landed) stay the same. */
  private readonly plasticPlans = new Map<string, { readonly key: string; readonly plan: Promise<ArchivePreview> }>();

  /**
   * What archiving a Plastic task does with its work (B2-85): its pending files are checked in on its branch first, and its
   * changesets not merged yet stay there. From its numbers (no cm call when both are none), else one cm call for each.
   */
  private plasticArchivePlan(ws: Workspace): Promise<ArchivePreview> {
    const st = ws.status;
    const unlanded = Boolean(ws.branch && st?.ahead && !st.landed);
    const key = `${st?.changed ?? 0}:${st?.ahead ?? 0}:${unlanded}`;
    const had = this.plasticPlans.get(ws.id);
    if (had?.key === key) return had.plan;
    const into = this.taskRef(ws).base;
    const plan = Promise.all([st?.changed ? pendingFiles(this.cm, ws.path) : [], unlanded ? unlandedChangesets(this.cm, ws.path, ws.branch!, ws.plasticTask?.merged) : []]).then(([files, sets]) => ({
      drop: [],
      dropBytes: 0,
      keep: [],
      keepCount: 0,
      remake: [],
      ...(files.length ? { pending: { files: files.slice(0, PLAN_LIST).map((f) => f.path), count: files.length } } : {}),
      ...(sets.length ? { unlanded: { into, comments: sets.slice(0, PLAN_LIST).map((c) => c.comment || `cs:${c.id}`), count: sets.length } } : {}),
    }));
    this.plasticPlans.set(ws.id, { key, plan });
    // A failed read is asked again next time.
    plan.catch(() => this.plasticPlans.delete(ws.id));
    return plan;
  }

  /**
   * What deleting a worktree would lose that archiving keeps (BLG-617): its branch's commits that are
   * on neither its base nor any remote. Undefined: nothing to warn about (not ours, no branch, all pushed).
   * `mergedHeads`: heads of its pull requests GitHub says merged; with its own prShipped, what's in
   * them shipped (BLG-831), so only commits made after count.
   */
  async deletePlan(id: string, mergedHeads: readonly string[] = []): Promise<DeletePlan | undefined> {
    const ws = this.require(id);
    // Another tool's worktree keeps its branch when deleted (see remove): nothing of it is lost.
    if (ws.kind !== 'worktree' || !ws.branch || ws.external || !this.inOwnFolder(ws.path)) return undefined;
    // A Plastic task's changesets stay on its branch, but the task that would merge them goes (B2-85): say which aren't merged.
    if (ws.plasticTask) {
      if (ws.plasticTask.pendingMode) return undefined;
      const into = this.taskRef(ws).base;
      const sets = await unlandedChangesets(this.cm, existsSync(ws.path) && !ws.archived ? ws.path : ws.projectRoot, ws.branch, ws.plasticTask.merged);
      return sets.length ? { branch: ws.branch, into, unpushed: sets.length, subjects: sets.slice(0, 5).map((c) => c.comment || `cs:${c.id}`), plastic: true } : undefined;
    }
    const into = ws.base ?? (await this.baseOf(ws.projectRoot));
    const shipped = [...new Set([...mergedHeads, ...shippedOf(ws)])];
    let lost = await g.unpushedCommits(ws.projectRoot, ws.branch, into, shipped);
    if (!lost.count) return undefined;
    // Checked against the remote before warning (BLG-746): merged on GitHub a minute ago reads as merged.
    const fetched = await g.catchUpForDelete(ws.projectRoot, ws.branch, into);
    lost = await g.unpushedCommits(ws.projectRoot, ws.branch, into, shipped);
    if (!lost.count) return undefined;
    // A pull request that merged with this very tip shipped it (BLG-1315). Only a yes counts, and never late.
    if (await this.prMergedAtTip(ws.projectRoot, ws.branch)) return undefined;
    // The remote couldn't be reached: say Beluga couldn't check, not that they were pushed nowhere.
    return { branch: ws.branch, into, unpushed: lost.count, subjects: lost.subjects, ...(fetched ? {} : { unchecked: true as const }) };
  }

  /** Asks GitHub whether a pull request merged at this tip (see pr.ts). Tests swap it. */
  mergedPrAtHead: (repo: string, sha: string) => Promise<boolean> = mergedPrAtHead;
  /** How long the delete check waits on that answer: past it, the warning stands. */
  prCheckMs = 6_000;

  private async prMergedAtTip(repo: string, branch: string): Promise<boolean> {
    const tip = (await g.tryGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]))?.trim();
    if (!tip) return false;
    const asked = Promise.resolve().then(() => this.mergedPrAtHead(repo, tip)).then((yes) => yes === true, () => false);
    return within(asked, this.prCheckMs, () => false);
  }

  /**
   * The work that a delete of it drops, read from git and its archive now (never from the list, which
   * can be half a minute old). It throws when it cannot tell: that is no "nothing".
   */
  async deleteLoss(id: string, mergedHeads: readonly string[] = []): Promise<DeleteLoss> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree') return { files: 0, unpushed: 0 };
    // A Plastic task: no git to ask. What's checked in is on the server; only what's pending in its folder goes.
    if (ws.plasticTask) return { files: ws.archived || !existsSync(ws.path) ? 0 : (await pendingFiles(this.cm, ws.path)).length, unpushed: 0 };
    // No answer from the repository is no "nothing to lose" either.
    await g.git(ws.projectRoot, ['rev-parse', '--git-dir']);
    const plan = await this.deletePlan(id, mergedHeads);
    const unpushed = plan?.unpushed ?? 0;
    const unchecked = plan?.unchecked ? { unchecked: true as const } : {};
    if (ws.archived) return { files: ws.archive ? await archivedChanges(ws.projectRoot, this.store.archivesDir, id) : 0, unpushed, ...unchecked };
    // Another tool's, or a folder that is gone: git refuses to drop changes in the first, and has none in the second.
    if (ws.external || !this.inOwnFolder(ws.path) || !existsSync(ws.path)) return { files: 0, unpushed, ...unchecked };
    const files = (await g.git(ws.path, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).length;
    // Off every branch: those commits have nothing else that keeps them.
    const loose = (await g.tryGit(ws.path, ['symbolic-ref', '--quiet', 'HEAD'])) ? 0 : Number((await g.git(ws.path, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags'])).trim());
    return { files, unpushed: unpushed + loose, ...unchecked };
  }

  /**
   * A project whose worktrees git could not list at the last look, while one of them is in this folder:
   * git's own notes say so (.git/worktrees/<name>/gitdir), with no git to ask. Notes that cannot be
   * read count too. → its name.
   */
  private unlistedIn(dir: string): string | undefined {
    const at = real(dir) + path.sep;
    const holds = (root: string): boolean => {
      const notes = path.join(root, '.git', 'worktrees');
      try {
        return readdirSync(notes).some((name) => real(path.dirname(path.resolve(notes, name, readFileSync(path.join(notes, name, 'gitdir'), 'utf8').trim()))).startsWith(at));
      } catch (err) {
        return (err as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    };
    return this.projects.find((p) => p.error !== undefined && holds(p.root))?.name;
  }

  private isChatScratch(dir: string): boolean {
    return real(dir).startsWith(real(this.chatsDir) + path.sep);
  }

  /** Empty a deleted chat's own folder: only ever one of Beluga's scratch folders, never a folder you started a chat in. A worktree in there that is still listed has work of somebody's: it stays, and so does its way there. */
  clearChatFolder(dir: string): void {
    if (!existsSync(dir) || !this.isChatScratch(dir) || this.unlistedIn(dir)) return;
    const at = real(dir) + path.sep;
    clearFolder(dir, this.projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree' && !w.archived && existsSync(w.path)).map((w) => real(w.path)).filter((p) => p.startsWith(at)));
  }

  /** What deleting or archiving a worktree would close: its servers, processes and Docker containers (BLG-1173). */
  async leavePreview(id: string): Promise<LeavePreview | undefined> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || !ws.path) return undefined;
    // A slow Mac answers "couldn't tell" rather than leave the dialog looking for good.
    return within(openIn(ws.path), LEAVE_PREVIEW_MS, () => ({ ...NOTHING_OPEN, unknown: true }));
  }

  /** Throw away a worktree's dependencies, builds and caches (it stays; they're made again by its setup). */
  async freeSpace(id: string): Promise<{ bytes: number; remake: readonly string[] }> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || ws.archived || !existsSync(ws.path)) throw new WorkspaceError('Only a worktree that’s there can be cleaned');
    const freed = await freeSpace(ws.path, ws.copy ? ws.copiedAt : undefined);
    return { bytes: freed.bytes, remake: freed.remake };
  }

  /** Bring an archived worktree back: as it was when archived smartly, else from its branch. */
  async restore(id: string): Promise<ArchiveManifest | undefined> {
    const ws = this.require(id);
    if (!ws.archived) return undefined;
    let manifest: ArchiveManifest | undefined;
    // Its branch went with the archive (nothing was on it): made again where it started, under its name when that's free.
    // A pending changes task (B2-55) has no branch of its own: its folder is on the branch it began from.
    const pendingMode = Boolean(ws.plasticTask?.pendingMode);
    const gone = ws.branch && !pendingMode ? ws.branchRemoved : undefined;
    let branch = ws.branch;
    let baseCs: number | undefined;
    // Straight to its branch with no branch of its own (B2-171): the same.
    const onBranch = pendingMode || !ws.branch ? ws.base : ws.branch;
    if (ws.plasticTask && onBranch) {
      const open = { dir: ws.path, workspace: ws.plasticTask.workspace, rep: ws.plasticTask.rep, codeOnly: ws.copy === 'lean', timeoutMs: await this.downloadMs(ws.projectRoot, ws.copy === 'lean') };
      if (gone) {
        const made = await remakeBranch(this.cm, { root: ws.projectRoot, branch: ws.branch!, title: ws.name, ...(gone.newest ? {} : { cs: Number(gone.at) }) }).catch((err: unknown) => {
          if (!(err instanceof StartGone)) throw err;
          // Nothing was made. Said once; the next Restore is the yes.
          this.patchRecord(id, { branchRemoved: { at: gone.at, newest: true } });
          throw new WorkspaceError(`Changeset ${gone.at}, where ${ws.branch} started, isn’t in Plastic any more. Restore it again to start it from the newest ${ws.base ?? parentBranch(ws.branch!) ?? 'changeset'}.`);
        });
        branch = made;
        // A step that fails takes the folder back (openOnBranch) and the branch made for it.
        baseCs = await openOnBranch(this.cm, { ...open, branch: made }).catch(async (err: unknown) => {
          await this.cm(ws.projectRoot, ['branch', 'delete', `br:${made}`]).catch(() => undefined);
          throw err;
        });
      } else await reopenTask(this.cm, { ...open, branch: onBranch });
      this.layCarriedPack(ws);
      const pm = ws.plasticTask.pendingMode;
      if (pm) {
        // Its folder comes back clean: what it put in the main folder comes in again as its own work. What
        // can't come in is the owner's from now on; kept in `laid`, its next landing would undo it there.
        const came = (await this.bringMainPending(ws)) ?? {};
        const laid = Object.fromEntries(Object.entries(pm.laid).filter(([rel, was]) => came[rel] === was));
        const owners = Object.fromEntries(Object.entries(came).filter(([rel]) => !(rel in laid)));
        this.patchRecord(id, { plasticTask: { ...ws.plasticTask, pendingMode: { laid, ...(Object.keys(owners).length ? { came: owners } : {}) } } });
      }
    } else if (ws.kind === 'worktree' && readManifest(this.store.archivesDir, id)) {
      if (gone) {
        for (let i = 2; (await g.isCommit(ws.projectRoot, `refs/heads/${branch}`)) || (await this.onRemote(ws.projectRoot, branch!)); i++) branch = `${ws.branch}-${i}`;
      }
      manifest = await restoreWorktree({ repo: ws.projectRoot, dir: ws.path, id, archivesDir: this.store.archivesDir, ...(gone && branch ? { remake: branch } : {}) });
      // As `git worktree add -b` from a remote branch set it when the worktree was made.
      if (gone && ws.base && (await g.isCommit(ws.projectRoot, `refs/remotes/${ws.base}`))) await g.tryGit(ws.projectRoot, ['branch', `--set-upstream-to=${ws.base}`, branch!]);
    } else if (ws.kind === 'worktree' && ws.branch) {
      mkdirSync(path.dirname(ws.path), { recursive: true });
      await g.git(ws.projectRoot, ['worktree', 'add', ws.path, ws.branch], g.CHECKOUT_TIMEOUT);
    }
    // Back from its branch alone (or an archive from before env files were kept): the main folder's env files again.
    // A Plastic task's: only the ones Plastic ignores (git's list would bring one in that the next check-in takes).
    if (ws.plasticTask) await copyEnvFiles(ws.projectRoot, ws.path, (await plasticEnvFiles(ws.projectRoot, this.cm).catch(() => undefined))?.files ?? []);
    else if (ws.kind === 'worktree') await copyEnvFiles(ws.projectRoot, ws.path);
    // Active again in OpenCode too, when Beluga archived it there (below, once it's back here).
    const inOpenCode = Boolean(this.records.find((r) => r.id === id)?.inOpenCode);
    this.patchRecord(id, { archived: false, archive: undefined, branchRemoved: undefined, inOpenCode: inOpenCode ? 'restoring' : undefined, ...(branch !== ws.branch ? { branch } : {}), ...(gone?.newest && baseCs !== undefined ? { plasticTask: { ...ws.plasticTask!, baseCs } } : {}) });
    await this.refresh();
    if (inOpenCode) void this.restoreInOpenCode(id);
    return manifest;
  }

  /**
   * Claude Code's sessions for worktrees of ours deleted before Delete took them too (BLG-532): ones
   * whose folder is gone and that no workspace still names (an archived one's stay, for Restore).
   * Once a run. → how many folders' sessions went.
   */
  async sweepLeftoverSessions(): Promise<number> {
    // An unreadable workspaces.json reads as none: then every archived worktree's would look left over.
    if (!this.records.length) return 0;
    const base = real(this.store.workspacesDir);
    const named = new Set(this.records.flatMap((r) => (r.path ? pathVariants(r.path) : [])));
    let dropped = 0;
    for (const cwd of await sessionFoldersUnder(base)) {
      // The worktree it ran in: <project>/<name> under the workspaces folder (Claude may have run in a sub-folder).
      const parts = path.relative(base, real(cwd)).split(path.sep);
      if (parts.length < 2 || parts[0] === '..') continue;
      const folder = path.join(base, parts[0]!, parts[1]!);
      if (existsSync(folder) || pathVariants(folder).some((v) => named.has(v))) continue;
      await dropFolderSessions(cwd).catch(() => 0);
      dropped++;
    }
    return dropped;
  }

  /** Permanently delete: worktree folder, its branch, and its conversation. */
  async remove(id: string): Promise<void> {
    const ws = this.require(id);
    if (ws.kind === 'main') throw new WorkspaceError("The main folder can't be deleted from Beluga");
    // Only ever delete Beluga's own scratch folders, never a folder you started a chat in.
    const scratch = ws.projectRoot === '' && this.isChatScratch(ws.path);
    // Its folder goes with it, so a worktree in there that no list shows would go too.
    const unlisted = scratch ? this.unlistedIn(ws.path) : undefined;
    if (unlisted) throw new WorkspaceError(`Git could not list the worktrees of “${unlisted}”, and this chat’s folder can have one with work in it. Beluga deleted nothing. Try again, or archive the chat`);
    // Claude Code's sessions for a folder of ours that's gone for good (BLG-532): another tool's folder keeps its own.
    // Resolved while the folder is still there, so it's filed under the same spelling Claude Code used.
    const sessionsDir = real(ws.path);
    const ours = scratch || (ws.kind === 'worktree' && !ws.external && this.inOwnFolder(sessionsDir));
    if (ws.kind === 'worktree') {
      // Made by another tool (Conductor, Claude Code), even if you've talked in it here: never force-remove it
      // (its uncommitted work isn't ours to discard) and keep its branch.
      const foreign = ws.external || !this.inOwnFolder(sessionsDir);
      // What it has running goes, and for good: its Compose project's volumes, networks and images too (BLG-1173).
      // Capped: a stuck ps, lsof or Docker never holds the delete itself (what's still running is logged and left).
      const leftovers = closeLeftovers(ws.path, { deleting: true, ...(ws.dockerProjects ? { projects: ws.dockerProjects } : {}) });
      await within<unknown>(leftovers, CLOSE_LEFTOVERS_MS, () => console.warn(`[workspaces] stopping what ${ws.path} runs took over ${CLOSE_LEFTOVERS_MS / 1000} s: deleting it anyway`));
      // A Plastic task: its workspace and folder go, and its branch when nothing was checked in on it.
      // Pending changes mode: it has no branch; what it put in the main folder stays there.
      if (ws.plasticTask?.pendingMode || (ws.plasticTask && !ws.branch)) await closeWorkspace(this.cm, ws.path);
      else if (ws.plasticTask && ws.branch) await removeTask(this.cm, { root: ws.projectRoot, dir: ws.path, branch: ws.branch });
      // Set aside and deleted in the background: a big folder deleted in place froze the Mac (see removeWorktreeKeepingBranch).
      else if (!ws.archived && existsSync(ws.path) && (await isWorktreeOf(ws.projectRoot, ws.path))) await removeWorktreeKeepingBranch(ws.projectRoot, ws.path, !foreign);
      else if (!ws.archived) {
        // Git already let the folder go (an earlier delete stopped halfway): `worktree remove` would only say
        // "is not a working tree", so take what's left away here. Another tool's folder only when it's empty.
        if (existsSync(ws.path) && (!foreign || !readdirSync(ws.path).length)) await deleteFolderInBackground(ws.path).catch(() => rmSync(ws.path, { recursive: true, force: true }));
        // Folder deleted by hand: forget it in git too, or the branch stays "checked out" and the worktree comes back.
        await g.git(ws.projectRoot, ['worktree', 'prune']).catch(() => undefined);
      }
      if (ws.branch && !foreign && !ws.plasticTask) await g.deleteBranch(ws.projectRoot, ws.branch).catch(() => undefined);
    }
    rmSync(this.store.historyFile(id), { force: true });
    if (ws.kind === 'worktree' && !ws.plasticTask && existsSync(ws.projectRoot)) await dropSnapshots(ws.projectRoot, id).catch(() => undefined);
    if (ws.archived) await dropArchive(ws.projectRoot, this.store.archivesDir, id).catch(() => undefined);
    rmSync(this.carriedPack(id), { recursive: true, force: true });
    rmSync(this.pointsOf(id), { recursive: true, force: true });
    if (scratch) this.clearChatFolder(ws.path);
    // A chat in a folder that stays (yours, or a worktree it was forked in): only what you sent it goes.
    else if (ws.kind === 'chat' && existsSync(ws.path)) await dropSent(ws.path, sentFolder(`ws:${ws.id}`, false)).catch(() => undefined);
    if (ours) {
      // Claude Code's (your own Claude and local models alike), Codex's, OpenCode's, Copilot's and Antigravity's, whichever agent ran there.
      for (const dir of new Set([sessionsDir, path.resolve(ws.path)])) await dropFolderSessions(dir).catch(() => 0);
      await dropCodexSessions({ dir: sessionsDir }).catch(() => 0);
      if (ws.sessionRuntime === 'opencode') {
        if (ws.sessionId) await dropOpenCodeSession(ws.sessionId).catch(() => false);
        await dropOpenCodeFolder(sessionsDir, ws.kind === 'worktree' ? ws.projectRoot : sessionsDir).catch(() => 0);
      }
      if (ws.sessionRuntime === 'copilot') await dropCopilotFolder(sessionsDir).catch(() => 0);
      if (ws.sessionRuntime === 'antigravity') {
        if (ws.sessionId) await dropAgySession(ws.sessionId).catch(() => false);
        await dropAgyFolder(sessionsDir).catch(() => 0);
      }
    } else if (ws.kind === 'chat' && this.ownSession(ws)) {
      if (ws.sessionRuntime === 'codex') await dropCodexSessions({ threadId: ws.sessionId! }).catch(() => 0);
      else if (ws.sessionRuntime === 'opencode') await dropOpenCodeSession(ws.sessionId!).catch(() => false);
      else if (ws.sessionRuntime === 'copilot') await dropCopilotSession(ws.sessionId!).catch(() => false);
      else if (ws.sessionRuntime === 'antigravity') await dropAgySession(ws.sessionId!).catch(() => false);
      else await dropSession(sessionsDir, ws.sessionId!).catch(() => undefined);
    }
    this.records = this.records.filter((r) => r.id !== id);
    this.store.saveRecords(this.records);
    await this.refresh();
  }

  /**
   * A chat's Claude Code session that's its alone: not one brought in from outside Beluga, and
   * not one another workspace resumes or branches from.
   */
  private ownSession(ws: WorkspaceRecord): boolean {
    const id = ws.sessionId;
    if (!id || id === ws.importedSession) return false;
    return !this.records.some((r) => r.id !== ws.id && (r.sessionId === id || r.forkFromSession === id || r.importedSession === id));
  }

  /**
   * Remove the worktrees Claude Code sub-agents left behind that have no uncommitted
   * changes. Their branches stay, so nothing committed is lost; anything with
   * uncommitted work is kept.
   */
  async cleanAgentWorktrees(projectId: string): Promise<{ removed: number; kept: number }> {
    const project = this.list.find((p) => p.id === projectId);
    if (!project) throw new WorkspaceError('That project is gone');
    let removed = 0;
    let kept = 0;
    for (const ws of project.workspaces.filter((w) => !w.archived && worktreeOrigin(w) === 'agent')) {
      if (ws.status?.changed !== 0) {
        kept++;
        continue;
      }
      try {
        await removeWorktreeKeepingBranch(project.root, ws.path, false);
        removed++;
      } catch {
        kept++;
      }
    }
    await this.refresh();
    return { removed, kept };
  }

  /** Pick the model for one workspace's conversation (undefined: your default). */
  /** Carry on after a merged PR: PR `number` and older are done (see Workbench.continueAfterMerge). */
  setPrDone(id: string, number: number, shipped?: { readonly url?: string; readonly into: string; readonly head?: string }): void {
    this.require(id);
    this.patchRecord(id, { prDone: number, ...(shipped ? { prShipped: { number, ...shipped } } : {}) });
  }

  /** Its chat shows PR `number` merged now (see Workbench.sayMerged). */
  setMergeSaid(id: string, number: number): void {
    this.require(id);
    this.patchRecord(id, { mergeSaid: number });
  }

  /** GitHub says its PR merged at `head` (BLG-833) → whether that's news (its status counts again then). */
  setMergedHead(id: string, head: string): boolean {
    if (this.require(id).mergedHead === head) return false;
    this.patchRecord(id, { mergedHead: head });
    return true;
  }

  /**
   * Merged with no pull request (into the main folder, or into main on GitHub): remember the commit, so a
   * branch that's all in main then reads Merged with Archive, not "No changes" (BLG-1201).
   */
  async markMerged(id: string): Promise<void> {
    const ws = this.find(id);
    // A Plastic task has no git: its merged changeset is on its own record (plasticTask.merged).
    const head = ws && !ws.plasticTask ? (await g.tryGit(ws.path, ['rev-parse', 'HEAD']))?.trim() : undefined;
    if (head) this.setMergedHead(id, head);
  }

  /** Merge When Ready is waiting on this worktree's PR (undefined: not anymore). See Workbench.mergeWhenReady. */
  setMergeWait(id: string, wait: MergeWait | undefined): void {
    this.require(id);
    this.patchRecord(id, { mergeWhenReady: wait });
  }

  /** This worktree's Plastic code review, as last opened, updated or checked. */
  setPlasticReview(id: string, review: PlasticReview | undefined): void {
    this.require(id);
    this.patchRecord(id, { plasticReview: review });
  }

  /** Archive or delete it once its deploy passes (undefined: not anymore). See core/ci/after-deploy.ts. */
  setAfterDeploy(id: string, wish: AfterDeploy | undefined): void {
    this.require(id);
    this.patchRecord(id, { afterDeploy: wish });
  }

  /** An old Remind Me Later (before BLG-770): undefined clears it, once it's carried into triage.json. */
  setRemindAt(id: string, at: number | undefined): void {
    this.require(id);
    this.patchRecord(id, { remindAt: at });
  }

  setModel(id: string, model: string | undefined): void {
    this.require(id);
    this.patchRecord(id, { model: model || undefined });
  }

  /**
   * Pick the agent for one workspace (undefined: your default). Its model, when it names one, is
   * the workspace's model. The stored session stays filed under its runtime: a different runtime
   * starts its own conversation (see session-carry.ts resumeFor).
   */
  /** Whether a workspace or chat runs on this runtime (its own agent; one that follows your default doesn't count). */
  usesRuntime(runtime: string): boolean {
    return this.records.some((r) => r.agent?.runtime === runtime);
  }

  setAgent(id: string, agent: AgentRef | undefined): void {
    this.require(id);
    // Another agent's model may not take the effort picked for the last one: Settings' again.
    this.patchRecord(id, { agent: undefined, model: undefined, effort: undefined, ...agentFields(agent) });
  }

  /** The subscription it runs on (undefined: the default). */
  setSubscription(id: string, subscription: string | undefined): void {
    this.require(id);
    this.patchRecord(id, { subscription });
  }

  /** An external agent started this chat. */
  setStartedBy(id: string, agent: { readonly id: string; readonly name: string }): void {
    this.require(id);
    this.patchRecord(id, { startedByAgent: agent });
  }

  /** A Slack mention started this worktree (BLG-1512), in `where`. */
  setFromSlack(id: string, where: string): void {
    this.require(id);
    this.patchRecord(id, { fromSlack: { where } });
  }

  /** Where this worktree's work was asked (BLG-1172): the chat it reports back to. */
  setAskedFrom(id: string, from: AskedFrom): void {
    this.require(id);
    this.patchRecord(id, { askedFrom: from });
  }

  /** Take Over Here (BLG-1340): work another device asked for becomes this computer's own. */
  clearAskedBy(id: string): void {
    this.require(id);
    this.patchRecord(id, { askedBy: undefined });
  }

  /** The chat that started this worktree's task (task_start): its channel, kept across restarts. */
  setStartedInChat(id: string, channel: string): void {
    this.require(id);
    this.patchRecord(id, { startedInChat: channel });
  }

  /** After a quiet switch, the agent it came from (BLG-592); undefined once its recent conversation went along. */
  /** Mark a workspace as brought in from another app (its conversation's key, BLG-1597): the same conversation opens it again, and its delete never touches the app's copy. */
  markImported(id: string, key: string): void {
    this.require(id);
    this.patchRecord(id, { importedSession: key });
  }

  /** Its first run branches `sessionId` (a Claude Code conversation brought in, BLG-1597): the original goes on untouched. */
  forkSessionFrom(id: string, sessionId: string): void {
    this.require(id);
    this.patchRecord(id, { sessionId: undefined, forkFromSession: sessionId, sessionRuntime: undefined });
  }

  setCarry(id: string, from: string | undefined): void {
    this.require(id);
    this.patchRecord(id, { carryFrom: from });
  }

  /** The chat whose archive took this one along (undefined: it stands on its own again). */
  setArchivedWith(id: string, chat: string | undefined): void {
    this.patchRecord(id, { archivedWith: chat });
  }

  /** A chat's thread record (core/threads), saved at once: a result must survive a restart. */
  setThread(id: string, thread: ThreadRecord): void {
    this.require(id);
    this.patchRecord(id, { thread });
  }

  /** Pick the thinking effort for one workspace's conversation (null: Auto here; undefined: Settings'). */
  setEffort(id: string, effort: Effort | null | undefined): void {
    this.require(id);
    this.patchRecord(id, { effort });
  }

  /**
   * Add one run's usage. The SDK reports running totals per conversation, so only the part
   * beyond the last total we saw for the same conversation is new.
   */
  addUsage(id: string, run: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; session?: string; free?: boolean; tps?: number }, now = Date.now()): WorkspaceUsage | undefined {
    const ws = this.find(id);
    if (!ws) return undefined;
    const prev = ws.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, runs: 0 };
    const last = prev.last;
    // Same conversation and nothing went down: these are running totals, so only the growth is new.
    const continues = run.session !== undefined && run.session === prev.lastSession && last !== undefined && run.input >= last.input && run.output >= last.output && run.cacheRead >= last.cacheRead && run.cacheWrite >= last.cacheWrite && run.cost >= last.cost;
    const delta = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cost'): number => (continues && last ? run[k] - last[k] : run[k]);
    const next: WorkspaceUsage = {
      input: prev.input + delta('input'),
      output: prev.output + delta('output'),
      cacheRead: prev.cacheRead + delta('cacheRead'),
      cacheWrite: prev.cacheWrite + delta('cacheWrite'),
      cost: prev.cost + delta('cost'),
      runs: prev.runs + 1,
      // A local run says how fast it was (the last speed stays when a turn is too short to tell).
      ...(run.free ? { local: { ...((run.tps ?? prev.local?.tps) ? { tps: run.tps ?? prev.local?.tps } : {}) } } : {}),
      ...(run.session ? { lastSession: run.session, last: { input: run.input, output: run.output, cacheRead: run.cacheRead, cacheWrite: run.cacheWrite, cost: run.cost } } : {}),
      // Per day too, for the Usage screen's chart and "this week".
      days: addDay(prev.days, dayKey(now), { tokens: delta('input') + delta('output') + delta('cacheWrite'), cost: delta('cost') }),
      lastAt: now,
    };
    this.patchRecord(id, { usage: next });
    return next;
  }

  /** Remember what a conversation was started for (e.g. Claude updating main). */
  markPurpose(id: string, purpose: 'sync_main'): void {
    this.patchRecord(id, { purpose });
  }

  markHandedOff(id: string, to: string): void {
    this.patchRecord(id, { handedTo: to });
  }

  /** A chat that came from another computer (BLG-1616): where from, and who its agent takes over from. */
  markContinuedFrom(id: string, from: string, carryFrom: string): void {
    this.require(id);
    this.patchRecord(id, { continuedFrom: from, carryFrom });
  }

  /** Continued on another computer of yours (BLG-808): said on it, in the Archive. */
  markContinuedOn(id: string, to: string): void {
    this.patchRecord(id, { continuedOn: to });
  }

  // ---------------------------------------------------------------- scripts

  /** The setup / run commands for a project (yours, then beluga.json, then a guess). */
  scripts(projectId: string): ResolvedScripts {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) return {};
    return resolveScripts(project.root, this.config.scripts?.[project.root]);
  }

  /** The commands (and what was learned) you have for a project, without the project's own files or guesses. */
  yourScripts(projectId: string): ProjectScripts {
    const project = this.projects.find((p) => p.id === projectId);
    return (project?.root && this.config.scripts?.[project.root]) || {};
  }

  /** Set a project's commands just for you, or in its beluga.json so the whole team gets them. */
  setScripts(projectId: string, scripts: ProjectScripts, opts: { inRepo?: boolean } = {}): void {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    if (opts.inRepo) {
      saveProjectFile(project.root, scripts);
      return;
    }
    const current = this.config.scripts?.[project.root] ?? {};
    const merged = Object.fromEntries(Object.entries({ ...current, ...scripts }).filter(([, v]) => v)) as ProjectScripts;
    this.config = { ...this.config, scripts: { ...(this.config.scripts ?? {}), [project.root]: merged } };
    this.store.saveConfig(this.config);
  }

  // ---------------------------------------------------------------- worktree copies (BLG-1051)

  /** How the project's new worktrees are made now, and why, in words. */
  async copyChoice(projectId: string): Promise<CopyChoice> {
    const project = this.projects.find((p) => p.id === projectId || p.root === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    const set = resolveScripts(project.root, this.config.scripts?.[project.root]).copy;
    if (project.plastic?.native) {
      const clones = (await this.plasticClone.can(project.root, this.worktreesBase(project.root))).ok;
      const choice = plasticCopy(set?.mode ?? 'auto', set?.source ?? 'default', await this.artWeightOf(project.root), clones);
      // A Plastic task on a disk that can't clone is a whole workspace downloaded again: on a Dev Drive it's a copy of seconds.
      return !clones && hasDevDrives(this.platform, os.release()) ? { ...choice, devDriveHelps: true } : choice;
    }
    const weight = await this.weights.weigh(project.root);
    // A submodule's git folder is the main folder's: a copy would share it, so those get full copies.
    const submodules = existsSync(path.join(project.root, '.gitmodules'));
    const known = weight && submodules ? { ...weight, canClone: false, cantClone: 'the project has git submodules' } : weight;
    const choice = pickCopy(set?.mode ?? 'auto', set?.source ?? 'default', known, { gitOutside: g.isSideGitRoot(project.root) });
    return devDriveHelps(this.platform, os.release(), known, submodules) ? { ...choice, devDriveHelps: true } : choice;
  }

  /** A Dev Drive's disk work (tests give their own: none is done there). */
  devDrive: { readonly volumes: typeof readVolumes; readonly make: typeof makeDevDrive; readonly move: typeof moveOnto } = { volumes: readVolumes, make: makeDevDrive, move: moveOnto };

  /** What Beluga would do to give this project a Dev Drive: use the one there is, make one, or why it can't. */
  async devDrivePlan(projectId: string): Promise<DevDrivePlan> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    const facts = { platform: this.platform, release: os.release(), projectDrive: path.win32.parse(path.win32.resolve(physical(project.root))).root.slice(0, 1) };
    if (this.platform !== 'win32') return planDevDrive({ ...facts, volumes: [], letters: [], projectBytes: 0 });
    const weight = project.plastic?.native ? undefined : await this.weights.weigh(project.root).catch(() => undefined);
    const projectBytes = project.plastic?.native ? (await this.artWeightOf(project.root)).bytes : (weight?.trackedBytes ?? 0) + (weight?.ignoredBytes ?? 0) + (weight?.depBytes ?? 0);
    return planDevDrive({ ...facts, ...(await this.devDrive.volumes()), projectBytes });
  }

  /** Make the Dev Drive: Windows asks for an administrator’s approval once; declined, nothing is changed. */
  async makeDevDrive(projectId: string): Promise<DevDriveMade> {
    const plan = await this.devDrivePlan(projectId);
    if (plan.kind === 'use' || plan.kind === 'on') return { ok: true, drive: plan.drive };
    return plan.kind === 'cant' ? { ok: false, why: plan.why } : this.devDrive.make(plan);
  }

  /** Move the project onto the Dev Drive there is; it keeps its path (a link there), so its Plastic workspace and its worktrees still find it. */
  async moveToDevDrive(projectId: string): Promise<DevDriveMoved> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    const plan = await this.devDrivePlan(projectId);
    if (plan.kind === 'on') throw new WorkspaceError(`${project.name} is on the Dev Drive ${plan.drive.slice(0, 2)} already.`);
    if (plan.kind !== 'use') throw new WorkspaceError(plan.kind === 'cant' ? plan.why : 'Make the Dev Drive first.');
    const moved = await this.devDrive.move(project.root, plan.drive);
    // From now on its files are at `to`, and it is still the project at its old path: `real` says so (see setKeptPaths).
    if ('to' in moved && isPlasticWorkspace(project.root)) {
      this.config = { ...this.config, movedTo: { ...(this.config.movedTo ?? {}), [project.root]: physical(moved.to) } };
      this.store.saveConfig(this.config);
      setKeptPaths(this.config.movedTo ?? {});
    }
    return moved;
  }

  /** Open Windows Settings where a Dev Drive is made (Disks & volumes; BLG-1062). */
  openDevDriveSettings(): boolean {
    if (this.platform !== 'win32') return false;
    systemOpen('ms-settings:disksandvolumes');
    return true;
  }

  /** Set how a project's new worktrees are made: just for you, or in its beluga.json for the team (Automatic clears it). */
  setCopy(projectId: string, mode: CopyMode, opts: { inRepo?: boolean } = {}): void {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) throw new WorkspaceError('Project not found');
    if (opts.inRepo) saveProjectCopy(project.root, mode === 'auto' ? undefined : mode);
    // Yours goes either way: saved for the team, the file is what counts.
    const { copy: _old, ...rest } = this.config.scripts?.[project.root] ?? {};
    const yours: ProjectScripts = opts.inRepo || mode === 'auto' ? rest : { ...rest, copy: mode };
    this.config = { ...this.config, scripts: { ...(this.config.scripts ?? {}), [project.root]: yours } };
    this.store.saveConfig(this.config);
    this.projects = this.projects.map((p) => (p.id === project.id ? { ...p, scripts: resolveScripts(p.root, yours) } : p));
  }

  /** What this worktree is made as: `want` when it can be, else the project's choice. */
  private async copyKind(project: Project, want?: CopyKind): Promise<CopyKind> {
    if (want === 'full') return 'full';
    const choice = await this.copyChoice(project.id).catch(() => undefined);
    if (!choice) return 'full';
    const kind = want ?? choice.use;
    if ((kind === 'instant' || kind === 'cached') && !choice.instantPossible) return 'full';
    if (kind === 'lean' && !choice.leanPossible) return 'full';
    return kind;
  }

  /**
   * Make a worktree's folder: an instant copy of `source` when that's what it should be (and can
   * be), else git's full checkout, which is also what happens when the copy can't be made.
   * `fetch`: fetch origin first when it starts from origin (default true). → how it was made.
   */
  private async makeWorktree(project: Project, o: { dir: string; add: readonly string[]; newBranch?: string; from: string; source: string; want?: CopyKind; fetch?: boolean }): Promise<Made> {
    // Forks, a chat made a worktree, a pull request's worktree: git worktrees, which a Plastic-mode project has none of.
    if (project.plastic?.native) throw new WorkspaceError(NEEDS_GIT_WORKTREES);
    if (o.fetch !== false) await g.fetchForBase(project.root, o.from);
    const kind = await this.copyKind(project, o.want);
    if (kind === 'instant' || kind === 'cached') {
      const made = await addInstantWorktree({ repo: project.root, dir: o.dir, add: o.add, source: o.source, exact: false, clean: kind === 'instant', ...(o.newBranch ? { newBranch: o.newBranch } : {}) });
      if (made.made) return { kind };
      console.warn(`[worktrees] instant copy of ${project.name} not made (${made.why}): making a full copy`);
    }
    if (kind === 'lean') {
      const leaveOut = ((await this.weights.weigh(project.root).catch(() => undefined))?.heavy ?? []).map((f) => f.path);
      if (leaveOut.length) {
        try {
          await addLeanWorktree({ repo: project.root, dir: o.dir, add: o.add, leaveOut, ...(o.newBranch ? { newBranch: o.newBranch } : {}) });
          return { kind, leftOut: leaveOut };
        } catch (err) {
          console.warn(`[worktrees] code-only worktree of ${project.name} not made (${err instanceof Error ? err.message : String(err)}): making a full copy`);
        }
      }
    }
    const weight = await this.weights.weigh(project.root).catch(() => undefined);
    if (weight && weight.trackedBytes + SPACE_MARGIN > weight.freeBytes) {
      const hint = weight.canClone ? ' Pick Instant copy in Project Settings to share the main folder’s space instead.' : ' Free some space first.';
      throw new WorkspaceError(`Not enough space for a full copy of ${project.name}: it needs about ${formatBytes(weight.trackedBytes)} and ${formatBytes(weight.freeBytes)} is free.${hint}`);
    }
    const started = Date.now();
    await g.git(project.root, ['worktree', 'add', ...o.add], g.CHECKOUT_TIMEOUT);
    this.weights.learnFull(project.root, (Date.now() - started) / 1000);
    return { kind: 'full' };
  }

  // ---------------------------------------------------------------- turns in the main folder (BLG-1068)

  /** Whether new tasks in the project take turns in its main folder (its New worktrees setting). */
  takesTurns(projectId: string): boolean {
    const project = this.projects.find((p) => p.id === projectId || (p.root !== '' && p.root === projectId));
    // A project with its git outside its folder can't: a turn commits in the main folder.
    return Boolean(project?.root && !project.plastic?.native && resolveScripts(project.root, this.config.scripts?.[project.root]).copy?.mode === 'turns' && !g.isSideGitRoot(project.root));
  }

  /** Who holds the project's main folder (a task's id; undefined: you), and who waits. */
  turnLine(root: string): { holder?: string; waiting: readonly string[] } {
    return this.turns.of(root);
  }

  /**
   * A new task that takes turns in the project's main folder: a chat there, with a branch of its
   * own made from `base` (fetched first when it's origin's). It joins the end of the line; it works
   * once it holds the main folder (takeTurn).
   */
  async createTurnTask(projectId: string, name: string, base?: string, opts: { readonly id?: string; readonly agent?: AgentRef } = {}): Promise<Workspace> {
    const project = this.projects.find((p) => p.id === projectId || (p.root !== '' && p.root === projectId));
    if (!project?.root) throw new WorkspaceError('Project not found');
    if (base !== undefined && !(await g.isCommit(project.root, base))) throw new WorkspaceError(`There's no branch called ${base}`);
    const from = base ?? project.base;
    await g.fetchForBase(project.root, from);
    const s = slug(name);
    const branch = await this.freeBranch(project.root, `${this.prefixFor(project.root)}${s}`);
    await g.git(project.root, ['branch', '--no-track', branch, from]);
    const id = opts.id && !this.records.some((r) => r.id === opts.id) ? opts.id : `chat-${randomUUID().slice(0, 8)}`;
    const record: WorkspaceRecord = { id, projectRoot: project.root, name: s, path: project.root, kind: 'chat', createdAt: Date.now(), turn: { branch, base: from }, ...agentFields(opts.agent) };
    this.saveRecord(record);
    this.turns.join(project.root, id);
    await this.refresh();
    return this.require(id);
  }

  /**
   * Give the main folder to task `id` (undefined: back to you). Whoever holds it parks their
   * uncommitted work; it comes back exactly when they get it again. `requeue`: the one giving it
   * up waits in line again (it still has work), rather than leaving the line.
   */
  async giveTurn(root: string, id: string | undefined, opts: { readonly requeue?: boolean } = {}): Promise<void> {
    const line = this.turns.of(root);
    if (line.holder === id) return;
    const to = id ? this.records.find((r) => r.id === id && r.turn && r.projectRoot === root) : undefined;
    if (id && !to?.turn) throw new WorkspaceError('That task doesn’t take turns in this main folder');
    const owner = (task?: string): TurnOwner => (task ? { task } : { you: true });
    await hand(root, { from: owner(line.holder), to: owner(id), ...(to?.turn ? { branch: to.turn.branch, base: to.turn.base } : {}) });
    this.turns.give(root, id, opts.requeue === true && Boolean(line.holder) && this.records.some((r) => r.id === line.holder));
    await this.refresh();
  }

  /**
   * Task `id` leaves its line for good (deleted or archived): holding the main folder, it hands it
   * to the next in line, or back to you; its parked work is forgotten (its branch stays).
   */
  async leaveTurn(id: string): Promise<void> {
    const rec = this.records.find((r) => r.id === id);
    if (!rec?.turn) return;
    const root = rec.projectRoot;
    const line = this.turns.of(root);
    if (line.holder === id) await this.giveTurn(root, line.waiting.find((w) => w !== id), { requeue: false });
    this.turns.leave(root, id);
    await forgetTurn(root, { task: id }).catch(() => undefined);
    // Nothing left of turns: your own work is back, so what was kept of it goes too.
    const now = this.turns.of(root);
    if (!now.holder && !now.waiting.length) await forgetTurn(root, { you: true }).catch(() => undefined);
  }

  /** Why the project's main folder can't change hands now (in words), if it can't. */
  cantTakeTurn(root: string): Promise<string | undefined> {
    return cantSwitch(root);
  }

  /**
   * Bring a code-only worktree's left-out folders in (BLG-1063): a whole worktree from then on.
   */
  async fillIn(id: string): Promise<void> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || ws.copy !== 'lean') throw new WorkspaceError('Only a code-only worktree has folders to bring in');
    // A Plastic task: its cloak file goes, so the update downloads the art (and a rewind no longer leaves it out).
    if (ws.plasticTask) {
      rmSync(path.join(ws.path, CLOAK), { force: true });
      await this.cm(ws.path, ['update'], undefined, { timeoutMs: downloadMs((await this.artWeightOf(ws.projectRoot)).art) });
    } else await fillIn(ws.path, ws.leftOut ?? []);
    this.patchRecord(id, { copy: undefined, leftOut: undefined });
  }

  /** Whether you allowed this exact command (from the project's own files) to run by itself. */
  isScriptApproved(projectId: string, command: string): boolean {
    const project = this.projects.find((p) => p.id === projectId);
    return Boolean(project?.root && this.config.approvedScripts?.[project.root]?.includes(commandHash(command)));
  }

  approveScript(projectId: string, command: string): void {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) return;
    const list = this.config.approvedScripts?.[project.root] ?? [];
    this.config = { ...this.config, approvedScripts: { ...(this.config.approvedScripts ?? {}), [project.root]: [...new Set([...list, commandHash(command)])].slice(-20) } };
    this.store.saveConfig(this.config);
  }

  // ---------------------------------------------------------------- handoff

  /** The project whose origin points at the same repository as `remote` (any URL style), or a Plastic project's with that identity ("plastic:<rep>"). */
  async projectForRemote(remote: string): Promise<Project | undefined> {
    const plastic = repOfIdentity(remote) !== undefined;
    const want = normalizeRemote(remote);
    const seen: string[] = [];
    for (const p of this.projects.filter((x) => x.root && Boolean(x.plastic?.native) === plastic)) {
      if (plastic) {
        const mine = await this.remoteOf(p.id);
        if (mine && sameRepo(mine, remote)) return p;
        if (mine) seen.push(mine);
        continue;
      }
      const url = await g.git(p.root, ['remote', 'get-url', 'origin']).then((s) => s.trim(), () => '');
      if (url && normalizeRemote(url) === want) return p;
    }
    // Both sides' words, so a server named two ways can be found and fixed.
    if (seen.length) console.warn(`[plastic] no project here for ${remote.trim()}; Plastic projects here: ${seen.join(', ')}`);
    return undefined;
  }

  /** Where the project lives, as another computer finds it: its origin's URL, or a Plastic project's identity ("plastic:<rep>"). */
  async remoteOf(projectId: string): Promise<string | undefined> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root) return undefined;
    if (project.plastic?.native) {
      const rep = await this.plasticRepOf(project.root).catch(() => undefined);
      return rep ? plasticIdentity(rep) : undefined;
    }
    return g.git(project.root, ['remote', 'get-url', 'origin']).then((s) => s.trim() || undefined, () => undefined);
  }

  /** A Plastic project's repository spec: as cm last said it, else asked now. */
  private async plasticRepOf(root: string): Promise<string> {
    const rep = this.plasticReps.get(root) ?? (await headOf(this.cm, root)).rep;
    if (!rep) throw new WorkspaceError('Couldn’t read the Plastic repository from cm status');
    this.plasticReps.set(root, rep);
    return rep;
  }

  /**
   * A Plastic project as team boards know it: keyed on its repository's GUID (the same for every
   * seat), else on its organisation and name; labelled with the repository's name ("game").
   */
  async plasticTeamRepo(projectId: string): Promise<{ readonly key: string; readonly label: string } | undefined> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project?.root || !project.plastic?.native) return undefined;
    const rep = await this.plasticRepOf(project.root).catch(() => undefined);
    if (!rep) return undefined;
    const guid = this.plasticGuids.get(rep) ?? (await repoGuid(this.cm, project.root, rep));
    if (guid) this.plasticGuids.set(rep, guid);
    const label = rep.split('@')[0]!.split('/').pop() || rep;
    return { key: guid ? `plastic-guid:${guid}` : repoKey(plasticIdentity(rep))!, label };
  }

  /** A new worktree on an existing branch (e.g. one fetched from a friend's handoff). A Plastic project's: a task on that branch, no new one. */
  async createWorktreeOn(projectId: string, name: string, branch: string, extra: Partial<WorkspaceRecord> = {}, opts: { copyEnv?: boolean; baseCs?: number } = {}): Promise<Workspace> {
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) throw new WorkspaceError('Project not found');
    if (project.plastic?.native) return this.plasticTaskOn(project, name, branch, extra, opts.baseCs, opts.copyEnv !== false);
    const dir = this.freeDir(project, slug(name));
    // A friend's or another computer's branch: an instant copy would bring this Mac's own files (.env, caches) along unasked.
    const copiedAt = Date.now();
    const made = await this.makeWorktree(project, { dir, add: [dir, branch], from: branch, source: project.root, fetch: false, ...(opts.copyEnv === false ? { want: 'full' as const } : {}) });
    const copy = made.kind;
    await g.excludeProjectDir(dir);
    if (opts.copyEnv !== false && copy !== 'cached') await copyEnvFiles(project.root, dir);
    const record: WorkspaceRecord = { id: freshId(), projectRoot: project.root, name: slug(name), path: dir, kind: 'worktree', branch, base: project.base, createdAt: Date.now(), envSnapshot: await envSnapshot(dir), ...copiedFields(made, copiedAt), ...extra };
    this.saveRecord(record);
    await this.refresh();
    return this.require(record.id);
  }

  /** A free local branch name like beluga/<name>, beluga/<name>-2… */
  freeBranchName(projectRoot: string, name: string): Promise<string> {
    return this.freeBranch(projectRoot, `${this.prefixFor(projectRoot)}${slug(name)}`);
  }

  forgetSession(id: string): void {
    this.patchRecord(id, { sessionId: undefined, forkFromSession: undefined, sessionRuntime: undefined });
  }

  rename(id: string, name: string, opts: { readonly automatic?: boolean } = {}): void {
    const ws = this.require(id);
    if (opts.automatic && ws.nameSetByUser) return;
    const clean = opts.automatic ? name.trim().slice(0, 40) || ws.name : name.trim();
    if (!clean || clean.length > 200) throw new WorkspaceError('A workspace name must contain 1 to 200 characters');
    this.patchRecord(id, { name: clean, ...(opts.automatic ? {} : { nameSetByUser: true }) });
  }

  /**
   * Give a just-made worktree its proper name (it was created under a quick one while a model
   * named it): the label and its own branch (beluga/…, or your prefix), unless the branch was pushed. The folder stays.
   */
  async renameWorktree(id: string, name: string): Promise<void> {
    const ws = this.require(id);
    const s = slug(name);
    // You named it meanwhile: yours stays.
    if (ws.kind !== 'worktree' || ws.nameSetByUser || !s || s === ws.name) return;
    if (ws.plasticTask) return void (await this.renamePlasticTask(ws, s, false));
    const prefix = this.prefixFor(ws.projectRoot);
    const branch = ws.branch && isOwnBranch(ws.branch, ws.name, prefix) && !(await this.onRemote(ws.path, ws.branch)) ? await this.freeBranch(ws.path, `${prefix}${s}`) : undefined;
    if (branch) await g.git(ws.path, ['branch', '-m', ws.branch!, branch]);
    this.patchRecord(id, { name: s, ...(branch ? { branch } : {}) });
    await this.refresh();
  }

  /**
   * You renamed a workspace. A worktree's branch takes the name too: beluga/<name> (or your prefix)
   * for one Beluga made, the same folder for one of yours (feature/<name>), or exactly what you typed
   * when it has a / in it. A branch already on a remote keeps its name (its pull request follows it),
   * and the folder stays where it is (sessions and terminals run in it).
   */
  async renameByUser(id: string, typed: string): Promise<RenameResult> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree') {
      this.rename(id, typed);
      return { name: this.require(id).name };
    }
    const text = typed.trim();
    if (ws.plasticTask) return this.renamePlasticTask(ws, text.slice(text.lastIndexOf('/') + 1), true);
    const exact = text.includes('/') ? await this.validBranch(ws.path, text) : undefined;
    const label = exact ? exact.slice(exact.lastIndexOf('/') + 1) : text;
    if (!/[a-z0-9]/i.test(label)) throw new WorkspaceError('A worktree needs a name with a letter or a digit in it');
    const s = slug(label);
    const old = ws.branch;
    const kept = !old ? undefined : (await this.onRemote(ws.path, old)) ? ('pushed' as const) : undefined;
    let branch = old;
    if (old && !kept) {
      const prefix = this.prefixFor(ws.projectRoot);
      const wanted = exact ?? (isOwnBranch(old, ws.name, prefix) ? `${prefix}${s}` : `${old.slice(0, old.lastIndexOf('/') + 1)}${s}`);
      branch = exact ? await this.takenOrFree(ws.path, exact, old) : await this.freeBranch(ws.path, wanted, old);
      if (branch !== old) await g.git(ws.path, ['branch', '-m', old, branch]);
    }
    this.patchRecord(id, { name: s, nameSetByUser: true, ...(branch ? { branch } : {}) });
    await this.refresh();
    return { name: s, ...(branch ? { branch } : {}), ...(kept ? { branchKept: kept } : {}) };
  }

  /**
   * Make a fork pull request's worktree a branch of your own (BLG-948), for a pull request of its
   * own when the fork can't be pushed to: it gets a name nothing here or on a remote has (beluga/<its
   * name>, so the fork's branch name never finds the fork's PR), and stops following the fork's
   * pull request. Its commits, the fork's and yours, all stay. → the branch's name now.
   */
  async leavePull(id: string): Promise<string> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || !ws.branch) throw new WorkspaceError('Only a worktree’s branch can have a pull request of its own');
    // A Plastic task follows no pull request: its branch keeps its name.
    if (ws.plasticTask) return ws.branch;
    if (!(await g.followsPull(ws.path, ws.branch))) return ws.branch;
    const wanted = `${this.prefixFor(ws.projectRoot)}${slug(ws.name) || 'pull-request'}`;
    let branch = wanted;
    for (let i = 2; (await g.isCommit(ws.path, `refs/heads/${branch}`)) || (await this.onRemote(ws.path, branch)); i++) branch = `${wanted}-${i}`;
    await g.git(ws.path, ['branch', '-m', ws.branch, branch]);
    await g.stopFollowingPull(ws.path, branch);
    this.patchRecord(id, { branch });
    await this.refresh();
    return branch;
  }

  /**
   * A Plastic task renamed: the label, and its branch too (`cm branch rename`) while that is safe:
   * Beluga named the branch after the task, nothing was started under it, it was never handed over or
   * continued on another computer, and no code review targets it (asked now). Else the branch keeps
   * its name, as a pushed git branch does. cm failing leaves the branch too: the label still changes.
   */
  /**
   * One at a time per task: what renames its branch and what lands it never cross (B2-99). A landing
   * that read the task while its branch was being renamed asked the server for the old name, found
   * no changeset and said "nothing to land".
   */
  private inTaskTurn<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (this.taskTurns.get(id) ?? Promise.resolve()).then(run, run);
    const tail: Promise<unknown> = next.catch(() => undefined).finally(() => {
      if (this.taskTurns.get(id) === tail) this.taskTurns.delete(id);
    });
    this.taskTurns.set(id, tail);
    return next;
  }

  private renamePlasticTask(ws: Workspace, label: string, byUser: boolean): Promise<RenameResult> {
    return this.inTaskTurn(ws.id, () => this.renamePlasticTaskNow(this.require(ws.id), label, byUser));
  }

  private async renamePlasticTaskNow(ws: Workspace, label: string, byUser: boolean): Promise<RenameResult> {
    if (!/[a-z0-9]/i.test(label)) throw new WorkspaceError('A worktree needs a name with a letter or a digit in it');
    const s = this.freeName(ws.projectRoot, slug(label), ws.id);
    const old = ws.branch;
    let branch = old;
    let kept = false;
    if (old) {
      const prefix = plasticPrefix(this.branchPrefix(ws.projectRoot)) || 'beluga-';
      const own = shareableBranch(old) && isOwnBranch(old.slice(old.lastIndexOf('/') + 1), ws.name, prefix);
      const moved = Boolean(ws.plasticReview || ws.handedFrom || ws.handedTo || ws.continuedFrom || ws.continuedOn);
      const parentOf = this.records.some((r) => r.id !== ws.id && r.projectRoot === ws.projectRoot && (r.base === old || r.branch?.startsWith(`${old}/`)));
      if (own && !moved && !parentOf && !old.endsWith(`/${prefix}${s}`)) {
        // In the task's own folder: cm then moves that workspace to the new name. Run anywhere else, the
        // folder stays on a name the server no longer has, and its next check-in fails (cm 11: "No checkout branch found").
        const at = existsSync(path.join(ws.path, '.plastic')) ? ws.path : ws.projectRoot;
        branch = await branchHasReview(this.cm, ws.projectRoot, old)
          .then((reviewed) => (reviewed ? old : renameTaskBranch(this.cm, at, old, `${prefix}${s}`)))
          .catch(() => old);
      }
      kept = branch === old && !old.endsWith(`/${prefix}${s}`);
    }
    this.patchRecord(ws.id, { name: s, ...(byUser ? { nameSetByUser: true } : {}), ...(branch ? { branch } : {}) });
    const status = this.taskStatuses.get(ws.id);
    if (status && branch) this.taskStatuses.set(ws.id, { ...status, branch });
    await this.refresh();
    return { name: s, ...(branch ? { branch } : {}), ...(kept ? { branchKept: 'plastic' as const } : {}) };
  }

  /** Is this branch on a remote already (a remote branch of the same name)? Its upstream alone says nothing: a new worktree's is origin/main. */
  private async onRemote(repo: string, branch: string): Promise<boolean> {
    return Boolean((await g.tryGit(repo, ['for-each-ref', '--count=1', `refs/remotes/*/${branch}`]))?.trim());
  }

  /** The branch name you typed, as git accepts it, or why not. */
  private async validBranch(repo: string, name: string): Promise<string> {
    const ok = (await g.tryGit(repo, ['check-ref-format', '--branch', name]))?.trim();
    if (!ok || ok !== name) throw new WorkspaceError(`“${name}” can’t be a branch name`);
    return ok;
  }

  /** An exact branch name you asked for: refused when another branch has it already. */
  private async takenOrFree(repo: string, wanted: string, mine: string): Promise<string> {
    if (wanted === mine || (await this.freeBranch(repo, wanted, mine)) === wanted) return wanted;
    throw new WorkspaceError(`A branch named ${wanted} is there already`);
  }

  /** `runtime`: the one that made `sessionId` (unset: Claude). */
  rememberSession(id: string, sessionId: string, runtime?: string, dir?: string): void {
    this.patchRecord(id, { sessionId, forkFromSession: undefined, sessionRuntime: runtime && runtime !== 'claude' ? runtime : undefined, ...(dir ? { sessionDir: dir } : {}) });
  }

  /** The folder a conversation's session is filed under now (after Beluga carried it there). */
  sessionMovedTo(id: string, dir: string): void {
    this.patchRecord(id, { sessionDir: dir });
  }

  // ------------------------------------------ local changes that came along (carried.ts, B2-57)

  /** A workspace's carried files that are still local only (`left`), and how many other files it has not committed or checked in (`own`). */
  private async carriedIn(ws: WorkspaceRecord): Promise<{ readonly left: string[]; readonly own: number }> {
    const live = !ws.archived && existsSync(ws.path);
    if (!ws.carried?.files.length || !live) return { left: [], own: 0 };
    const dirty: readonly { readonly path: string; readonly from?: string }[] = ws.plasticTask ? await pendingFiles(this.cm, ws.path) : [...new Set(changedFiles(await g.git(ws.path, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'])))].map((p) => ({ path: p }));
    const { left, own } = splitCarried(ws.path, ws.carried, dirty);
    return { left, own: own.length };
  }

  /** A task's numbers without what came along: `changed` is its own work, `carried` what is still local only. */
  private async ownStatus(ws: WorkspaceRecord, status: g.Status | undefined): Promise<g.Status | undefined> {
    if (!status || !ws.carried) return status;
    const now = await this.carriedIn(ws).catch(() => undefined);
    return now?.left.length ? { ...status, changed: now.own, carried: now.left.length } : status;
  }

  /** Where an archived Plastic task's carried files wait for Restore. */
  private carriedPack(id: string): string {
    return path.join(this.store.archivesDir, `${id.replace(/[^\w.-]/g, '_')}-carried`);
  }

  /**
   * The carried files bringParentIn set aside, back in the task's folder once nothing else is pending
   * there (its merge is checked in; `now`: whatever is pending). Archive and Restore keep the pack. → whether they came back.
   */
  async layCarriedBack(id: string, now = false): Promise<boolean> {
    const ws = this.find(id);
    if (!ws?.carriedAside || ws.archived || !existsSync(ws.path)) return false;
    const pack = this.carriedPack(id);
    if (existsSync(pack)) {
      if (!now && (await pendingFiles(this.cm, ws.path)).length) return false;
      const deleted = new Set((ws.carried?.files ?? []).filter((c) => !c.hash).map((c) => c.path));
      layAsideBack(ws.path, pack, ws.carriedAside, deleted);
      rmSync(pack, { recursive: true, force: true });
    }
    this.patchRecord(id, { carriedAside: undefined });
    await this.readTaskStatus(this.require(id));
    await this.refresh();
    return true;
  }

  /** Restore: the carried files an archive kept go back over the task's folder (a carried delete is deleted again). */
  private layCarriedPack(ws: WorkspaceRecord): void {
    const pack = this.carriedPack(ws.id);
    if (!ws.carried || !existsSync(pack)) return;
    const files = ws.carried.files.filter((c) => (c.hash ? existsSync(path.join(pack, c.path)) : true)).map((c) => ({ path: c.path, added: 0, removed: 0, state: c.hash ? ('modified' as const) : ('deleted' as const) }));
    layPending(files, pack, ws.path);
    rmSync(pack, { recursive: true, force: true });
  }

  /**
   * What starting a task with a workspace's local changes would bring (start_task's `localChanges`),
   * read before anything is made. `sourceId`: a workspace of the project (unset: its main folder).
   * Git: any worktree or the main folder. Plastic: the main folder, on the branch tasks start from
   * and at its head, so its files are laid over the same revisions. Throws why it can't: a source it
   * can't read, too large, or changes that don't apply where the task starts.
   * → `lay`: brings them into the new task `targetId` and keeps the list on its record; `drop`: forgets what was prepared.
   */
  async prepareCarry(projectId: string, sourceId?: string, pendingMode?: boolean): Promise<{ readonly from: string; readonly paths: readonly string[]; readonly skipped: readonly string[]; lay(targetId: string): Promise<readonly CarriedFile[]>; drop(): Promise<void> }> {
    const project = this.repoProject(projectId);
    const source = sourceId === undefined ? project.workspaces.find((w) => w.kind === 'main') : project.workspaces.find((w) => w.id === sourceId);
    if (!source || (source.kind !== 'main' && source.kind !== 'worktree')) throw new WorkspaceError('No such workspace in this project to take local changes from');
    if (source.archived || !existsSync(source.path)) throw new WorkspaceError(`${source.name} is archived or its folder is gone: its local changes can’t be read`);
    const from = source.kind === 'main' ? 'the main folder' : source.name;
    const keep = (target: string, files: readonly CarriedFile[]): readonly CarriedFile[] => {
      // What was pending as the folder was made (initialPending) stays on the list beside them.
      const had = (this.find(target)?.carried?.files ?? []).filter((f) => !files.some((n) => n.path === f.path));
      if (files.length) this.patchRecord(target, { carried: { from, files: [...had, ...files] } });
      return files;
    };
    const prints = (dir: string, paths: readonly string[]): CarriedFile[] => paths.map((p) => ({ path: p, hash: fingerprint(dir, p) }));

    if (project.plastic?.native) {
      // Pending changes mode (B2-55) starts with the main folder's pending changes by itself (bringPending): there is nothing to ask for.
      // `pendingMode`: asked for this task; unset, the project's default for new tasks (as createPlasticTask reads it).
      if (pendingMode ?? this.config.scripts?.[project.root]?.pendingChanges === true) throw new WorkspaceError('A task that keeps its work as pending changes in the main folder starts with the main folder’s pending changes already: leave localChanges out');
      const [head, on] = await Promise.all([headOf(this.cm, project.root), this.workedOn(project)]).catch((err: unknown) => {
        throw new WorkspaceError(`Couldn’t read the main folder: ${err instanceof Error ? err.message : String(err)}`);
      });
      if (source.kind === 'main') {
        if (head.branch !== on) throw new WorkspaceError(`The main folder is on ${head.branch ?? 'a changeset'}, but tasks start from ${on}: its pending changes can’t come along`);
        if (head.atHead === false) throw new WorkspaceError(`The main folder is behind ${on}: update it first, so its pending changes are laid over the same files`);
      }
      const all = (await pendingFiles(this.cm, source.path).catch((err: unknown) => {
        throw new WorkspaceError(`Couldn’t read what is pending in ${from}: ${err instanceof Error ? err.message : String(err)}`);
      })).filter((f) => f.path !== CLOAK);
      const pending = all.filter((f) => carriable(f.path));
      const paths = [...new Set(pending.flatMap((f) => [f.path, ...(f.from && carriable(f.from) ? [f.from] : [])]))];
      // From another task (B2-102): its files are whole files over its own changeset. One that differs
      // between there and where the new task starts would bring, or undo, a change that isn't pending.
      if (source.kind === 'worktree' && paths.length) {
        const differ = await Promise.all([headOf(this.cm, source.path), branchHead(this.cm, project.root, on)])
          .then(async ([at, start]) => (at.changeset === undefined || start === undefined || at.changeset === start ? [] : diffPaths(await this.cm(project.root, ['diff', `cs:${at.changeset}`, `cs:${start}`, '--format={path}']))))
          .catch((err: unknown) => {
            throw new WorkspaceError(`Couldn’t compare ${from} with ${on}: ${err instanceof Error ? err.message : String(err)}`);
          });
        const off = paths.filter((p) => differ.includes(p));
        if (off.length) throw new WorkspaceError(`${off.slice(0, 3).join(', ')}${off.length > 3 ? ` and ${off.length - 3} more` : ''} ${off.length === 1 ? 'is' : 'are'} not the same in ${from} and on ${on}, so ${from}’s pending changes can’t be laid over ${on}: fork ${from} instead, or check its work in and merge it first`);
      }
      try {
        checkCarrySize(source.path, paths);
      } catch (err) {
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      }
      return {
        from,
        paths,
        skipped: all.filter((f) => !carriable(f.path)).map((f) => f.path),
        lay: async (targetId) => {
          const target = this.require(targetId);
          layPending(pending, source.path, target.path);
          const files = keep(targetId, prints(target.path, paths));
          await this.readTaskStatus(this.require(targetId));
          await this.refresh();
          return files;
        },
        drop: async () => undefined,
      };
    }

    const operation = await sync.operationIn(source.path);
    if (operation) throw new WorkspaceError(`A ${operation} is in progress in ${from}. Finish or abort it first.`);
    const all = changedFiles(await g.git(source.path, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']).catch((err: unknown) => {
      throw new WorkspaceError(`Couldn’t read ${from}: ${err instanceof Error ? err.message : String(err)}`);
    }));
    const paths = [...new Set(all.filter(carriable))];
    const skipped = [...new Set(all.filter((p) => !carriable(p)))];
    try {
      checkCarrySize(source.path, paths);
    } catch (err) {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    }
    if (!paths.length) return { from, paths, skipped, lay: async () => [], drop: async () => undefined };
    // The source's work as one patch, taken without touching a file or the index there (a snapshot, as a fork's).
    const ref = forkRef(`carry-${freshId()}`);
    const patch = path.join(os.tmpdir(), `beluga-carry-${freshId()}.patch`);
    const index = `${patch}.index`;
    const drop = async (): Promise<void> => {
      rmSync(patch, { force: true });
      rmSync(index, { force: true });
      await g.git(source.path, ['update-ref', '-d', ref]).catch(() => undefined);
    };
    try {
      const snap = await snapshot(source.path, ref, 'Beluga: local changes, for a new task');
      // Never a secret nor Beluga's own folder: left out of the patch by name.
      await g.git(source.path, ['diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', `--output=${patch}`, `${snap}^`, snap, '--', '.', ...skipped.map((p) => `:(exclude,literal)${p}`)], 120_000);
      // Where the task starts: the patch must apply there (checked in an index of its own, nothing checked out).
      const base = (await g.tryGit(project.root, ['rev-parse', '--verify', '--quiet', `${project.base}^{commit}`]))?.trim();
      if (base) {
        const env = { GIT_INDEX_FILE: index };
        await g.git(project.root, ['read-tree', base], 60_000, env);
        await g.git(project.root, ['apply', '--cached', '--check', patch], 120_000, env).catch((err: unknown) => {
          throw new WorkspaceError(`The local changes in ${from} don’t apply where the task starts (${project.base}): ${(err instanceof Error ? err.message : String(err)).split('\n').slice(0, 4).join('; ')}`);
        });
      }
    } catch (err) {
      await drop();
      throw err instanceof WorkspaceError ? err : new WorkspaceError(`Couldn’t read the local changes in ${from}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return {
      from,
      paths,
      skipped,
      lay: async (targetId) => {
        try {
          const target = this.require(targetId);
          await g.git(target.path, ['apply', '--whitespace=nowarn', patch], 120_000).catch((err: unknown) => {
            throw new WorkspaceError(`${target.name} is made, but the local changes from ${from} didn’t apply there: ${err instanceof Error ? err.message : String(err)}`);
          });
          const files = keep(targetId, prints(target.path, paths));
          await this.refresh();
          return files;
        } finally {
          await drop();
        }
      },
      drop,
    };
  }

  // ---------------------------------------------------------- review & merge

  async review(id: string): Promise<g.Review> {
    const ws = this.require(id);
    // Pending changes mode: nothing is checked in, so the task's work is what its own folder has pending.
    if (ws.plasticTask?.pendingMode) return { base: ws.base ?? '', commits: [], files: ownChanges(ws.path, await pendingFiles(this.cm, ws.path), ws.plasticTask.pendingMode.came) };
    const review = ws.plasticTask ? await taskReview(this.cm, this.taskRef(ws)) : await g.review(ws.path, ownBase(ws.base ?? this.projectOf(ws).base, ws.landOnBase));
    if (!ws.carried) return review;
    // What came along: still local (left out of commits and check-ins), or the task's own now.
    const left = new Set((await this.carriedIn(ws)).left);
    const came = new Set(ws.carried.files.map((c) => c.path));
    return { ...review, files: review.files.map((f) => (came.has(f.path) ? { ...f, carried: left.has(f.path) ? ('local' as const) : ('taken' as const) } : f)) };
  }

  async fileDiff(id: string, file: string): Promise<string> {
    const ws = this.require(id);
    if (ws.plasticTask) return taskFileDiff(this.cm, this.taskRef(ws), file);
    return g.fileDiff(ws.path, ownBase(ws.base ?? this.projectOf(ws).base, ws.landOnBase), file);
  }

  /** `opts.orAsBeluga`: see git.ts commitAll. */
  async commitAll(id: string, message: string, opts: { readonly orAsBeluga?: boolean } = {}): Promise<boolean> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}: check its work in from the main folder (Check In…)`);
    // A Plastic task: checked in to its branch (new files too).
    // What came along and is still as it came stays local (carried.ts).
    const { left } = await this.carriedIn(ws);
    const done = ws.plasticTask ? await checkinTask(this.cm, ws.path, message, left) : await g.commitAll(ws.path, message, { ...opts, leave: left });
    if (ws.plasticTask) await this.readTaskStatus(ws);
    await this.refresh();
    return done;
  }

  /**
   * Merge a worktree's branch into the project's main checkout. `force` (git only): its uncommitted
   * changes are committed first. The main folder's own uncommitted changes never stop it unless they clash (mergeInto).
   */
  async merge(id: string, task?: string, force = false): Promise<KeptMergeResult> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}, so there is nothing to merge: check its work in from the main folder`);
    const branch = ws.branch;
    if (ws.kind !== 'worktree' || !branch) throw new WorkspaceError('Only worktrees can be merged');
    // A Plastic task's numbers are cm's last answer: what's pending is asked now (hand edits since count).
    const changed = ws.carried ? (await this.carriedIn(ws)).own : ws.plasticTask ? (await pendingFiles(this.cm, ws.path)).length : (ws.status?.changed ?? 0);
    if (changed > 0 && force && !ws.plasticTask) await g.commitAll(ws.path, task ?? `Work in ${ws.name}`, { leave: (await this.carriedIn(ws)).left });
    else if (changed > 0) throw new WorkspaceError(`${ws.name} has ${ws.plasticTask ? 'changes not checked in. Check them in' : 'uncommitted changes. Commit them'} first.`);
    if (ws.plasticTask) {
      const marked = this.stillMarked(ws);
      if (marked.length) throw new WorkspaceError(`${marked.slice(0, 3).join(', ')} still ${marked.length === 1 ? 'has' : 'have'} conflict markers. Solve them and check in, then merge.`);
      return this.mergePlasticTask(ws, task);
    }
    const target = this.mergeTarget(ws);
    // Main here behind where the branch started (BLG-1470): brought up first, so the squash holds only this worktree's work.
    const caught = await catchUpForMerge(ws.projectRoot, branch, ws.base ?? this.projectOf(ws).base);
    if (caught.kind === 'blocked') throw new WorkspaceError(caught.message);
    // Squashed (BLG-1234): one commit on main per worktree, as GitHub's Squash and Merge. A named task titles it (MP2-8).
    const squash = await squashMessage(ws.projectRoot, branch, target ?? 'HEAD');
    const message = task ? `${task}\n\n${squash}` : squash;
    // Carried files the branch took (B2-74) are its own: they never stand in the way.
    const taken = await this.takenInMain(ws, target);
    // The main folder's own changes stay, when they're in files the merge doesn't change.
    const result = await mergeKeepingChanges(ws.projectRoot, branch, target, () => g.mergeInto(ws.projectRoot, branch, target, { squash: message, taken }), taken);
    await this.refresh();
    return result;
  }

  /**
   * The files that came along which the branch changed, and which the main folder still has
   * uncommitted exactly as they came (B2-74): the branch's version holds that change, so a merge
   * replaces it and doesn't clash with it. One changed in the main folder since is a real clash.
   */
  private async takenInMain(ws: Workspace, target?: string): Promise<string[]> {
    if (!ws.carried?.files.length || !ws.branch) return [];
    const inBranch = new Set((await g.git(ws.projectRoot, ['diff', '--name-only', '-z', `${target ?? 'HEAD'}...${ws.branch}`])).split('\0'));
    const dirty = new Set(changedFiles(await g.git(ws.projectRoot, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'])));
    return carriedLeft(ws.projectRoot, ws.carried, dirty).filter((f) => inBranch.has(f));
  }

  /** Straight to main on or off for a worktree (see WorkspaceRecord.landOnBase). */
  async setLandOnBase(id: string, on: boolean): Promise<void> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}: it has no branch to merge. Start a new task for Straight to ${shortBranch(ws.base ?? '/main')}`);
    if (ws.kind !== 'worktree' || (!ws.branch && !ws.landOnBase)) throw new WorkspaceError('Only worktrees can go straight to main');
    // A Plastic task with no branch (B2-171) works on the branch itself: a branch can't be made under its pending work.
    if (!on && !ws.branch && ws.plasticTask) throw new WorkspaceError(`It works on ${shortBranch(ws.base ?? '/main')} itself, with no branch of its own: start a new task to work on a branch`);
    // Off for one with no branch (B2-164): it gets one at its HEAD first, so its work then stays there.
    if (!on && !ws.branch) {
      if (ws.archived || !existsSync(ws.path)) throw new WorkspaceError('Restore it first: its work gets a branch in its folder');
      const branch = await this.freeBranch(ws.projectRoot, `${this.prefixFor(ws.projectRoot)}${ws.name}`);
      await g.git(ws.path, ['switch', '-c', branch]);
      this.patchRecord(id, { branch, landOnBase: undefined });
      return this.refresh().then(() => undefined);
    }
    this.patchRecord(id, { landOnBase: on || undefined });
  }

  /**
   * Land a worktree's work on its base in the main folder (Straight to main, workspaces/land.ts):
   * what's left uncommitted is committed first, as `message`.
   */
  async land(id: string, message: string, task?: string, quiet = false): Promise<LandResult> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode && !ws.archived) {
      // A file that still has the markers Beluga wrote is never put in the main folder.
      const marked = this.stillMarked(ws);
      return marked.length ? { ok: false, reason: 'unsolved', files: marked } : this.landPendingTask(this.require(id), quiet);
    }
    // A Straight to main worktree may have no branch: its work is on a detached HEAD (B2-164).
    if (ws.kind !== 'worktree' || (!ws.branch && !ws.landOnBase) || ws.archived) throw new WorkspaceError('Only worktrees can land on main');
    // A task holds the main folder (turns): it's on that task's branch, so nothing lands until it's back.
    if (ws.plasticTask) return this.landPlasticTask(ws, message, task);
    const holder = this.turns.of(ws.projectRoot).holder;
    if (holder) return { ok: false, reason: 'turn', files: [], holder: this.records.find((r) => r.id === holder)?.name ?? 'a task' };
    await g.commitAll(ws.path, message, { leave: (await this.carriedIn(ws)).left });
    const result = await landOnto(ws.projectRoot, ws.path, this.mergeTarget(ws));
    await this.refresh();
    return result;
  }

  /** The branch a worktree merges into: its base, without the remote (undefined: whatever main is on). */
  mergeTarget(ws: Workspace): string | undefined {
    const base = ws.base ?? this.projectOf(ws).base;
    return base.startsWith('origin/') ? base.slice('origin/'.length) : base === 'HEAD' ? undefined : base;
  }

  /** What merging this worktree would do (see merge-preview.ts). */
  async mergePreview(id: string): Promise<MergePreview> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}, so there is nothing to merge: check its work in from the main folder`);
    if (ws.kind !== 'worktree' || !ws.branch) throw new WorkspaceError('Only worktrees can be merged');
    if (ws.plasticTask) {
      const [head, own] = await Promise.all([headOf(this.cm, ws.projectRoot), ws.carried ? this.carriedIn(ws).then((c) => c.own) : pendingFiles(this.cm, ws.path).then((p) => p.length)]);
      const into = ws.base ?? this.projectOf(ws).base;
      const workedOn = this.fixedBranch(ws.projectRoot);
      return taskMergePreview(this.cm, { ...this.taskRef(ws), into, root: ws.projectRoot, uncommitted: own, ...(head.branch !== into ? { mainOn: head.branch ?? '' } : {}), ...(workedOn ? { workedOn } : {}) });
    }
    const into = this.mergeTarget(ws);
    // A base that's gone (a branch it built on, merged and deleted) is said, never "0 commits, no conflicts".
    if (into && !(await g.tryGit(ws.projectRoot, ['rev-parse', '--verify', '--quiet', `${into}^{commit}`]))) throw new WorkspaceError(`${ws.name} merges into ${into}, which isn’t there any more (merged and deleted?): nothing to compare it with`);
    return mergePreview({ folder: ws.projectRoot, from: ws.branch, ...(into ? { into } : {}), uncommitted: ws.status?.changed ?? 0 });
  }

  // ------------------------------------------------- Plastic projects' tasks (plastic-tasks.ts)

  /** A Plastic task's side, for plastic-tasks.ts. */
  private taskRef(ws: Workspace): TaskRef {
    return { dir: ws.path, branch: ws.branch ?? '', base: ws.base ?? this.projectOf(ws).base, baseCs: ws.plasticTask?.baseCs ?? 0, rep: ws.plasticTask?.rep ?? '' };
  }

  /** A Plastic task's numbers, asked of cm now and kept for the refreshes until the next ask (cm failing: the last ones). */
  private async readTaskStatus(ws: WorkspaceRecord, round?: StatusRound, sameFolder = false): Promise<g.Status | undefined> {
    if (ws.plasticTask?.pendingMode && ws.base && !ws.archived && existsSync(ws.path)) {
      const mode = ws.plasticTask.pendingMode;
      // shortcut: "behind" isn't counted here (always 0); a message sent brings the folder up to date anyway (settlePending).
      // The main folder's pending files are the same for each pending changes task of a round: read once (B2-99).
      let main = round?.main.get(ws.projectRoot);
      if (round && !main) round.main.set(ws.projectRoot, (main = mainChanged(this.cm, ws.projectRoot)));
      const known = sameFolder ? this.ownPending.get(ws.id) : undefined;
      const own = known ? Promise.resolve(known) : mainChanged(this.cm, ws.path).then((files) => (this.ownPending.set(ws.id, files), files));
      const pending = await pendingState(this.cm, { root: ws.projectRoot, dir: ws.path, laid: mode.laid, came: mode.came, main, own }).then(
        (s): g.Status => ({ branch: ws.base!, changed: s.changed, ahead: 0, behind: 0, pendingMode: { waiting: s.waiting, inMain: s.inMain }, ...(s.checkedIn || (mode.checkedIn && !s.changed) ? { landed: true as const } : {}) }),
        () => this.taskStatuses.get(ws.id),
      );
      if (pending) this.taskStatuses.set(ws.id, pending);
      return pending;
    }
    if (!ws.plasticTask || !ws.branch || !ws.base || ws.archived || !existsSync(ws.path)) return undefined;
    const status = await taskStatus(this.cm, { dir: ws.path, branch: ws.branch, base: ws.base, baseCs: ws.plasticTask.baseCs }, round?.base).then((s) => this.ownStatus(ws, s)).catch(() => this.taskStatuses.get(ws.id));
    if (status) this.taskStatuses.set(ws.id, status);
    return status;
  }

  /** Ask cm where a Plastic project's main folder is (its branch, changeset, at head); a failure is kept as the line's error. */
  private async askPlasticHead(root: string): Promise<Omit<PlasticLine, 'toCheckIn'>> {
    const line = await headOf(this.cm, root).then(
      ({ rep, ...head }) => {
        if (rep) this.plasticReps.set(root, rep);
        return head;
      },
      (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
    );
    const state = { ...line, checkedAt: Date.now() };
    this.plasticState.set(root, state);
    return state;
  }

  /** What a Plastic project's files weigh, read once (a heavy project's tasks are code only). */
  private artWeightOf(root: string): Promise<ArtWeight> {
    const known = this.artWeights.get(root) ?? weighArt(root);
    this.artWeights.set(root, known);
    return known;
  }

  /** How long a new workspace of this Plastic project may take to download (its weight, the art left out when code only). */
  private async downloadMs(root: string, codeOnly: boolean): Promise<number> {
    const w = await this.artWeightOf(root);
    return downloadMs(codeOnly ? w.bytes - w.art : w.bytes);
  }

  /**
   * A Plastic project (no git): its main folder as cm last saw it (asked once when not known yet),
   * its tasks from Beluga's records, with their numbers as cm last gave them. Nothing to push: what
   * is checked in is on the server.
   */
  private async loadPlasticProject(root: string): Promise<Project> {
    const id = projectId(root);
    const name = path.basename(root);
    const line = this.plasticState.get(root) ?? (await this.askPlasticHead(root));
    const records = this.records.filter((r) => r.projectRoot === root);
    const on = line.branch ?? records.find((r) => r.kind === 'main')?.branch ?? '/main';
    const workedOn = this.fixedBranch(root);
    const base = workedOn ?? on;
    const round = newRound();
    await mapLimit(records.filter((r) => r.kind === 'worktree' && !r.archived && !this.taskStatuses.has(r.id)), TASKS_AT_ONCE, (r) => this.readTaskStatus(r, round));
    const main: WorkspaceRecord = records.find((r) => r.kind === 'main') ?? { id: mainId(root), projectRoot: root, name: 'main', path: root, kind: 'main', createdAt: 0 };
    const workspaces: Workspace[] = [{ ...main, branch: on, base, projectId: id, external: false, askOnly: true }];
    for (const rec of records) {
      // Chats in the main folder are questions only, as in any project: work happens in tasks.
      if (rec.kind === 'chat') workspaces.push({ ...rec, projectId: id, external: false, ...((real(rec.path) === real(root) && !this.worksInWorktrees(rec)) || rec.thread?.readOnly ? { askOnly: true } : {}) });
      else if (rec.kind === 'worktree') {
        const status = rec.archived ? undefined : this.taskStatuses.get(rec.id);
        workspaces.push({ ...rec, projectId: id, external: false, ...(status ? { status } : {}) });
      }
    }
    const sync: ProjectSync = { branch: on, local: true, ahead: 0, behind: 0, onDefault: true, dirty: 0, ...this.fetchState.get(root) };
    return { id, name, root, base, workspaces: workspaces.sort(order), scripts: resolveScripts(root, this.config.scripts?.[root]), sync, plastic: { ...line, toCheckIn: 0, native: true, ...(workedOn ? { workedOn } : {}), ...(this.config.scripts?.[root]?.pendingChanges ? { pendingChanges: true as const } : {}) } };
  }

  /**
   * Check, for a Plastic project: where its main folder is now, and each task's numbers (one a
   * teammate merged in Plastic shows as landed). → the tasks that landed since the last check, and cm's error.
   */
  async checkPlastic(projectId: string, idle?: (wsId: string) => boolean): Promise<{ readonly landed: readonly string[]; readonly error?: string }> {
    const project = this.repoProject(projectId);
    const state = await this.askPlasticHead(project.root);
    this.setPlastic(projectId, state);
    const tasks = project.workspaces.filter((w) => w.plasticTask && !w.archived);
    const was = new Map(tasks.map((w) => [w.id, this.taskStatuses.get(w.id)?.landed]));
    // Each task asks cm four things: two tasks at a time, so a project with many never starts dozens of cm at once.
    // The branch the tasks merge into is asked once for all of them (B2-99).
    const round = newRound();
    // A pending changes task nobody works in catches up with its branch first: work that reached the branch another way
    // (a check-in elsewhere, another computer) is then no longer listed as its own pending clash (B2-147).
    const read = (w: WorkspaceRecord): Promise<g.Status | undefined> =>
      w.plasticTask?.pendingMode && idle?.(w.id) ? this.settlePending(w.id, round).then(() => this.taskStatuses.get(w.id), () => this.readTaskStatus(w, round)) : this.readTaskStatus(w, round);
    const now = await mapLimit(tasks, TASKS_AT_ONCE, read);
    const landed = tasks.filter((w, n) => now[n]?.landed && !was.get(w.id)).map((w) => w.id);
    return { landed, ...(state.error ? { error: state.error } : {}) };
  }

  /** A Plastic project's new task: its own workspace on a child branch of the worked-on branch, or of `base` (a plan's branch, or one picked), code only when the project is heavy. */
  private async createPlasticTask(project: Project, name: string, opts: { readonly id?: string; readonly agent?: AgentRef; readonly thread?: ThreadRecord; readonly landOnBase?: boolean; readonly pendingMode?: boolean; readonly copy?: CopyKind; readonly base?: string }): Promise<Workspace> {
    // Pending changes mode: asked for, or the project's default for a task on its worked-on branch (never a plan's task, nor one going straight to main).
    const noBranch = opts.pendingMode ?? (opts.base === undefined && !opts.landOnBase && this.config.scripts?.[project.root]?.pendingChanges === true);
    // Straight to its branch (B2-171): no branch of its own either; its folder is on that branch, and each land checks in there.
    const straight = Boolean(opts.landOnBase) && !noBranch;
    // The main folder is read once, from the start (each cm call is about a second): its head for the branch and the task, and in this mode its pending files, while the workspace is made (B2-69).
    const head = headOf(this.cm, project.root);
    const main = noBranch ? readMainPending(this.cm, project.root, head) : undefined;
    for (const p of [head, main]) p?.catch(() => undefined);
    const kind = await this.copyKind(project, opts.copy);
    const instant = kind === 'instant' || kind === 'cached';
    const { s, dir, id, workspace, codeOnly } = await this.plasticSlot(project, name, { ...(opts.id ? { id: opts.id } : {}), kind });
    const on = opts.base ?? (await this.workedOn(project, head));
    const made = await createTask(this.cm, { root: project.root, dir, name: `${plasticPrefix(this.branchPrefix(project.root)) || 'beluga-'}${s}`, title: name, workspace, codeOnly, on, head, timeoutMs: await this.downloadMs(project.root, codeOnly), ...(instant ? { instant: this.plasticClone.copy } : {}), ...(noBranch || straight ? { noBranch: true } : {}) }).catch((err: unknown) => {
      this.unclaim(project.root, s, dir);
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    if (made.notInstant) console.warn(`[plastic] instant copy of ${project.name} not made (${made.notInstant}): making a ${codeOnly ? 'code-only' : 'full'} workspace`);
    // Read before any agent works there, so none of its edits can be taken for them.
    const [env, initial] = await Promise.all([this.copyPlasticEnv(project.root, id, dir), noBranch ? undefined : this.initialPending(dir)]);
    const ws = this.recordPlasticTask(project, { id, name: s, dir, workspace, codeOnly: codeOnly && !made.instant, made, ...(noBranch ? { noBranch: true } : {}), ...(straight ? { straight: true } : {}) }, {
      ...(made.instant ? { copy: 'instant' as const } : {}), ...env, ...(initial ? { carried: initial } : {}), ...agentFields(opts.agent), ...(opts.thread ? { thread: opts.thread } : {}), ...(opts.landOnBase && !noBranch ? { landOnBase: true } : {}) });
    if (!noBranch) return ws;
    const came = await this.bringMainPending(ws, main, { branch: made.branch, changeset: made.baseCs });
    if (came) this.patchRecord(id, { plasticTask: { ...ws.plasticTask!, pendingMode: { laid: {}, came } } });
    return this.find(id) ?? ws;
  }

  /**
   * What is already pending in a new task's folder (B2-145), kept as files that came along: not the
   * task's work, so its pending count, Merge and check-ins leave them out while they stay as they were.
   * Undefined when there are none, or cm can't say (the task then counts everything, as before).
   */
  private async initialPending(dir: string): Promise<Carried | undefined> {
    const files = await pendingFiles(this.cm, dir).catch(() => []);
    const paths = [...new Set(files.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])]))].filter((p) => p !== CLOAK && p.split('/')[0] !== '.beluga');
    return paths.length ? { from: 'the folder as it was made', files: paths.map((p) => ({ path: p, hash: fingerprint(dir, p) })) } : undefined;
  }

  /**
   * Pending changes mode: the main folder's pending changes into a task's folder that has no work of
   * its own (bringPending), so the agent works on the files as the owner has them. → each as it came;
   * undefined when there are none, or they can't be read or are too much to copy (the task then starts as the branch has it).
   */
  private async bringMainPending(ws: Pick<Workspace, 'projectRoot' | 'path' | 'name' | 'copy' | 'leftOut'>, main?: Promise<MainPending>, task?: PlasticHead): Promise<Readonly<Record<string, string>> | undefined> {
    const came = await bringPending(this.cm, { root: ws.projectRoot, dir: ws.path, main, task, ...(ws.copy === 'lean' ? { leftOut: ws.leftOut } : {}) }).catch((err: unknown) => {
      console.warn(`[plastic] ${ws.name} starts without the main folder's pending changes: ${err instanceof Error ? err.message : String(err)}`);
      return {};
    });
    return Object.keys(came).length ? came : undefined;
  }

  /**
   * A Plastic project's task for a conversation brought in from outside Beluga: a normal new task
   * on the worked-on branch, marked with the conversation it carries (brought in once).
   */
  async plasticTaskForConversation(projectId: string, name: string, id: string, sessionId: string): Promise<Workspace> {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError('Only a Plastic project brings a conversation into a Plastic task');
    const ws = await this.createPlasticTask(project, name, { id });
    this.patchRecord(ws.id, { importedSession: sessionId });
    await this.refresh();
    return this.find(ws.id) ?? ws;
  }

  /** A Plastic project's env files as Plastic sees them now: the ones its tasks get, and the ones it doesn't ignore (never copied). */
  plasticEnvFiles(projectId: string): Promise<PlasticEnv> {
    return plasticEnvFiles(this.repoProject(projectId).root, this.cm);
  }

  /** Env files a Plastic task wasn't given because Plastic doesn't ignore them, by task, until its chat has said so. */
  private readonly envNotCopied = new Map<string, readonly string[]>();

  /** The env files a new Plastic task wasn't given (Plastic doesn't ignore them), to say once in its chat. */
  takeEnvNotCopied(id: string): readonly string[] {
    const left = this.envNotCopied.get(id) ?? [];
    this.envNotCopied.delete(id);
    return left;
  }

  /**
   * The main folder's env files into a Plastic task's folder: only the ones Plastic ignores (any
   * other would be checked in with the task's work). cm failing copies none. → its record's snapshot.
   */
  private async copyPlasticEnv(root: string, id: string, dir: string): Promise<Pick<WorkspaceRecord, 'envSnapshot'>> {
    const env = await plasticEnvFiles(root, this.cm).catch(() => undefined);
    if (!env) return {};
    // The task's folder has its branch's ignore.conf: when the main folder's says something else, what it ignores isn't ignored there.
    const files = sameIgnoreList(root, dir) ? env.files : [];
    // One Plastic has (checked in) is in the task's folder already, from its branch: nothing to say about it.
    const left = [...env.notIgnored, ...env.files.filter((rel) => !files.includes(rel))].filter((rel) => !existsSync(path.join(dir, rel)));
    if (left.length) this.envNotCopied.set(id, left);
    await copyEnvFiles(root, dir, files);
    return files.length ? { envSnapshot: await envHashes(dir, files) } : {};
  }

  /** A Plastic task's record, saved and in its project. Its env files are its callers' (copyPlasticEnv). */
  /** The record has the name and the folder now (or the task was not made): the claim is over. */
  private unclaim(root: string, name: string, dir: string): void {
    this.claimed.delete(`${root}\n${name}`);
    this.claimed.delete(dir);
  }

  private recordPlasticTask(project: Project, t: { readonly id: string; readonly name: string; readonly dir: string; readonly workspace: string; readonly codeOnly: boolean; readonly made: { readonly branch: string; readonly base: string; readonly baseCs: number; readonly rep: string }; readonly from?: string; readonly noBranch?: boolean; readonly straight?: boolean }, extra: Partial<WorkspaceRecord> = {}): Workspace {
    const { made } = t;
    this.unclaim(project.root, t.name, t.dir);
    // Pending changes mode and Straight to its branch (B2-171): no `branch`, so nothing that renames, reviews, merges or deletes a task's branch can reach the worked-on one.
    const record: WorkspaceRecord = { id: t.id, projectRoot: project.root, name: t.name, path: t.dir, kind: 'worktree', ...(t.noBranch || t.straight ? {} : { branch: made.branch }), base: made.base, createdAt: Date.now(), plasticTask: { rep: made.rep, baseCs: made.baseCs, workspace: t.workspace, ...(t.from ? { from: t.from } : {}), ...(t.noBranch ? { pendingMode: { laid: {} } } : {}) }, ...(t.codeOnly ? { copy: 'lean' as const, leftOut: [...ART_TYPES] } : {}), ...extra };
    this.saveRecord(record);
    const status: g.Status = { branch: made.branch, changed: 0, ahead: 0, behind: 0, ...(t.noBranch ? { pendingMode: { waiting: 0, inMain: 0 } } : {}) };
    this.taskStatuses.set(t.id, status);
    return this.adopt(project, { ...record, projectId: project.id, external: false, status });
  }

  /**
   * Whether a Plastic workspace made the normal way leaves the art out. Where instant copies are
   * made, that's one made without a copy (the copy failed, a hand-off, a fork): what a disk that
   * can't clone gets, code only for a heavy project.
   */
  private async plasticCodeOnly(project: Project, kind: CopyKind | undefined): Promise<boolean> {
    return kind === 'lean' || ((kind === 'instant' || kind === 'cached') && plasticCopy('auto', 'default', await this.artWeightOf(project.root)).use === 'lean');
  }

  /** Where a new Plastic task goes: its folder, id (`want.id` when free), workspace name and whether code only (`want.kind`, else this project's choice). */
  private async plasticSlot(project: Project, name: string, want: { readonly id?: string; readonly kind?: CopyKind } = {}): Promise<{ readonly s: string; readonly dir: string; readonly id: string; readonly workspace: string; readonly codeOnly: boolean }> {
    const s = this.freeName(project.root, slug(name));
    // shortcut: a start that fails before its workspace is made keeps the name until Beluga restarts (the next try gets -2); release it there if that ever matters.
    this.claimed.add(`${project.root}\n${s}`);
    const id = want.id && !this.records.some((r) => r.id === want.id) ? want.id : freshId();
    const codeOnly = await this.plasticCodeOnly(project, want.kind ?? (await this.copyChoice(project.id)).use);
    try {
      ignoreScratch(this.plasticIgnore);
    } catch {
      // Unwritable: the scratch folder shows as a new file in Plastic, nothing worse.
    }
    const dir = this.freeDir(project, s);
    this.claimed.add(dir);
    return { s, dir, id, workspace: `beluga-${s}-${id.replace(/^wt-/, '').slice(0, 6)}`, codeOnly };
  }

  /**
   * A Plastic task on a branch the server has already (handed over by a friend, or continued from
   * another computer): a workspace switched to it, no new branch. It takes the branch over: the one
   * it came from is archived, so only one folder checks in there. `baseCs`: where the sender's task
   * began (for "behind"); an older Beluga sends none, and the changeset it opens at stands in.
   */
  private async plasticTaskOn(project: Project, name: string, branch: string, extra: Partial<WorkspaceRecord>, baseCs?: number, copyEnv = true): Promise<Workspace> {
    if (!shareableBranch(branch)) throw new WorkspaceError(branchWithSpace(branch));
    const rep = await this.plasticRepOf(project.root);
    const slot = await this.plasticSlot(project, name);
    const at = await openOnBranch(this.cm, { dir: slot.dir, workspace: slot.workspace, rep, branch, codeOnly: slot.codeOnly, timeoutMs: await this.downloadMs(project.root, slot.codeOnly) }).catch((err: unknown) => {
      this.unclaim(project.root, slot.s, slot.dir);
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    const made = { branch, base: parentBranch(branch) ?? project.base, baseCs: baseCs ?? at ?? 0, rep };
    const ws = this.recordPlasticTask(project, { id: slot.id, name: slot.s, dir: slot.dir, workspace: slot.workspace, codeOnly: slot.codeOnly, made }, { ...(copyEnv ? await this.copyPlasticEnv(project.root, slot.id, slot.dir) : {}), ...extra });
    await this.refresh();
    return this.find(ws.id) ?? ws;
  }

  /**
   * A Plastic task of yours started from someone else's task (a friend's): a new branch under the one
   * theirs began from, at changeset `at.cs` (else their branch's newest; nothing checked in there
   * yet: a plain new task). Their branch is never touched. `copyEnv`: your env files only when you fully trust them.
   */
  async plasticTaskFrom(projectId: string, name: string, at: { readonly branch: string; readonly base?: string; readonly baseCs?: number; readonly cs?: number }, extra: Partial<WorkspaceRecord> = {}, copyEnv = true): Promise<Workspace> {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError('Only a Plastic project starts a task from a Plastic changeset');
    const rep = await this.plasticRepOf(project.root);
    const cs = at.cs ?? (await branchHead(this.cm, project.root, at.branch));
    const base = at.base ?? parentBranch(at.branch) ?? project.base;
    if (cs === undefined) {
      const ws = await this.createPlasticTask(project, name, {});
      this.patchRecord(ws.id, { plasticTask: { ...ws.plasticTask!, from: at.branch }, ...extra });
      return this.find(ws.id) ?? ws;
    }
    const slot = await this.plasticSlot(project, name);
    const made = await createTask(this.cm, { root: project.root, dir: slot.dir, name: `${plasticPrefix(this.branchPrefix(project.root)) || 'beluga-'}${slot.s}`, title: name, workspace: slot.workspace, codeOnly: slot.codeOnly, timeoutMs: await this.downloadMs(project.root, slot.codeOnly), from: { base, baseCs: at.baseCs ?? cs, rep, cs } }).catch((err: unknown) => {
      this.unclaim(project.root, slot.s, slot.dir);
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    const ws = this.recordPlasticTask(project, { id: slot.id, name: slot.s, dir: slot.dir, workspace: slot.workspace, codeOnly: slot.codeOnly, made, from: at.branch }, { ...(copyEnv ? await this.copyPlasticEnv(project.root, slot.id, slot.dir) : {}), ...extra });
    await this.refresh();
    return this.find(ws.id) ?? ws;
  }

  /**
   * Merge a Plastic task's branch into the branch it began from, on the server (refused while the
   * main folder is on a changeset). The main folder follows when it's on that branch and none of
   * its own changes meet incoming ones; `mainFolder` in the result says how that went.
   */
  private async mergePlasticTask(ws: Workspace, task?: string): Promise<g.MergeResult> {
    const result = await this.mergeOnPlastic(ws.projectRoot, ws.branch ?? '', ws.base ?? this.projectOf(ws).base, ws.path, task);
    await this.readTaskStatus(ws);
    if (result.ok) {
      this.setPlastic(this.projectOf(ws).id, await this.askPlasticHead(ws.projectRoot));
      // What's merged now: a rewind never goes back past it.
      const at = await headOf(this.cm, ws.path).catch(() => undefined);
      const task = this.find(ws.id)?.plasticTask;
      if (task && at?.changeset !== undefined) this.patchRecord(ws.id, { plasticTask: { ...task, merged: at.changeset } });
    }
    await this.refresh();
    return result;
  }

  /**
   * Merge a Plastic branch into `into` on the server (refused while the main folder is on a
   * changeset, unless a worked-on branch is set); `dir`: a workspace cm runs in (else the main
   * folder); `task`: the board task it ships ("MP2-8 Its title"), added to the changeset comment.
   * The main folder follows (followBranch) when it was on `into`'s newest changeset, and the result says how in `mainFolder`.
   */
  private mergeOnPlastic(root: string, branch: string, into: string, dir = root, task?: string): Promise<g.MergeResult> {
    return this.mergeOnPlasticQueue(root, () => this.mergeOnPlasticNow(root, branch, into, dir, task));
  }

  /**
   * One at a time per main folder (B2-76): each merge reads where the main folder is only after the one before moved it,
   * so ten tasks merged at once leave it on the newest changeset.
   */
  private mergeOnPlasticQueue<T>(root: string, run: () => Promise<T>): Promise<T> {
    const next = (this.landings.get(root) ?? Promise.resolve()).then(run, run);
    this.landings.set(root, next.catch(() => undefined));
    return next;
  }

  /**
   * Straight to its branch with no branch of its own (B2-171): its folder is on that branch, so a check-in
   * there lands it. A folder behind the branch is a conflict (Beluga brings the branch in: bringParentIn).
   * The main folder follows, as after a merge, when it was on the branch's newest changeset.
   */
  private async checkInStraight(ws: Workspace, message: string, task?: string): Promise<LandResult> {
    const root = ws.projectRoot;
    const into = ws.base ?? this.projectOf(ws).base;
    const head = await headOf(this.cm, root).catch(() => undefined);
    const before = head?.branch === into ? await branchHead(this.cm, root, into).catch(() => undefined) : undefined;
    const behind = before !== undefined && head?.changeset !== undefined ? head.changeset !== before : head?.atHead === false;
    // Checked in on the branch since its folder was updated: a conflict, solved in its folder (bringParentIn), and it lands again.
    const [mine, newest] = await Promise.all([headOf(this.cm, ws.path).catch(() => undefined), branchHead(this.cm, ws.path, into).catch(() => undefined)]);
    if (mine?.changeset !== undefined && newest !== undefined && newest > mine.changeset && (await pendingFiles(this.cm, ws.path)).some((f) => f.path !== CLOAK)) return { ok: false, reason: 'conflict', files: [] };
    const done = await checkinTask(this.cm, ws.path, task ? `${message}: ${task}` : message, (await this.carriedIn(ws)).left).catch((err: unknown) => {
      if (MERGE_NEEDED.test(err instanceof Error ? err.message : String(err))) return 'behind' as const;
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    if (done === 'behind') return { ok: false, reason: 'conflict', files: [] };
    if (!done) return (await this.refresh(), { ok: true, landed: 0 });
    const at = await headOf(this.cm, ws.path).catch(() => undefined);
    const now = this.find(ws.id)?.plasticTask;
    if (now && at?.changeset !== undefined) this.patchRecord(ws.id, { plasticTask: { ...now, baseCs: at.changeset } });
    const mainFolder =
      head?.branch !== into
        ? undefined
        : behind
          ? { kind: 'skipped' as const, message: `The main folder was on cs:${head.changeset}, not the newest changeset of ${into}, so it stays there` }
          : await followBranch(this.cm, root, into, ws.carried?.files).then(({ kind, message, clash }) => ({ kind, message, ...(clash ? { clash } : {}) }));
    this.setPlastic(this.projectOf(ws).id, await this.askPlasticHead(root));
    await this.refresh();
    return { ok: true, landed: 1, ...(mainFolder ? { mainFolder } : {}) };
  }

  private async mergeOnPlasticNow(root: string, branch: string, into: string, dir: string, task?: string): Promise<g.MergeResult> {
    const head = await headOf(this.cm, root).catch(() => undefined);
    if (head && !head.branch && !this.fixedBranch(root)) throw new WorkspaceError(onChangeset(head, await startBranch(this.cm, root, head)));
    // B2-151: the branch's head before this merge, asked of the server; the status header's "head:" can count changesets on other branches (the task's own check-ins).
    const before = head?.branch === into ? await branchHead(this.cm, root, into).catch(() => undefined) : undefined;
    const behind = before !== undefined && head?.changeset !== undefined ? head.changeset !== before : head?.atHead === false;
    const result = await mergeTask(this.cm, { dir, branch, into, comment: `${mergeComment(branch, into)}${task ? `: ${task}` : ''}` }).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    if (!result.ok) return result;
    // It follows only from the branch's newest changeset: on an older one (your choice in Plastic) it stays there (B2-76).
    if (head?.branch === into && behind) return { ...result, mainFolder: { kind: 'skipped', message: `The main folder was on cs:${head.changeset}, not the newest changeset of ${into} before this merge${before !== undefined ? ` (cs:${before})` : ''}, so it stays there` } };
    // What came along into the merged task: still private here as it came, the merge's version takes its place.
    const came = this.records.find((r) => r.projectRoot === root && r.branch === branch)?.carried?.files;
    const { kind, message, clash } = await followBranch(this.cm, root, into, came);
    return { ...result, mainFolder: { kind, message, ...(clash ? { clash } : {}) } };
  }

  /** A plan's branch into the branch it was made under, on Plastic: the plan's last step. */
  async mergePlanOnPlastic(projectId: string, branch: string): Promise<g.MergeResult> {
    const project = this.repoProject(projectId);
    const result = await this.mergeOnPlastic(project.root, branch, parentBranch(branch) ?? project.base);
    if (result.ok) this.setPlastic(projectId, await this.askPlasticHead(project.root));
    await this.refresh();
    return result;
  }

  /** Straight to main for a Plastic task: what's left is checked in, then its branch merges on the server. */
  private landPlasticTask(ws: Workspace, message: string, task?: string): Promise<LandResult> {
    // The task as it is when its turn comes: a rename that was under way has given it its new branch.
    return this.inTaskTurn(ws.id, () => this.landPlasticTaskNow(this.require(ws.id), message, task));
  }

  private async landPlasticTaskNow(ws: Workspace, message: string, task?: string): Promise<LandResult> {
    // A conflict half solved (its agent stopped with a question): a check-in now would put the markers on the branch it lands on.
    const marked = this.stillMarked(ws);
    if (marked.length) return { ok: false, reason: 'unsolved', files: marked };
    if (!ws.branch) return this.mergeOnPlasticQueue(ws.projectRoot, () => this.checkInStraight(ws, message, task));
    await checkinTask(this.cm, ws.path, message, (await this.carriedIn(ws)).left);
    const status = await this.readTaskStatus(ws);
    if (!status?.ahead || status.landed) {
      await this.refresh();
      return { ok: true, landed: 0 };
    }
    const merged = await this.mergePlasticTask(ws, task);
    if (!merged.ok) return { ok: false, reason: 'conflict', files: merged.files };
    // What the main folder did, as merge_worktree reports it (B2-160).
    return { ok: true, landed: status.ahead, ...(merged.mainFolder ? { mainFolder: { kind: merged.mainFolder.kind, message: merged.mainFolder.message } } : {}) };
  }

  /** Of the files Beluga wrote conflict markers in for this task (bringParentIn), the ones that still have them. None left: the note is dropped. */
  private stillMarked(ws: Workspace): string[] {
    const noted = ws.plasticTask?.unsolved ?? [];
    const marked = noted.filter((rel) => {
      try {
        return /^<<<<<<< /m.test(readFileSync(path.join(ws.path, ...rel.split('/')), 'utf8'));
      } catch {
        return false;
      }
    });
    if (noted.length && !marked.length && ws.plasticTask) this.patchRecord(ws.id, { plasticTask: { ...ws.plasticTask, unsolved: undefined } as Workspace['plasticTask'] });
    return marked;
  }

  /** The main folder's pending files changed (a landing, a check-in): the other pending changes tasks' numbers are counted against it, so they are read again. */
  private async rereadPending(root: string, except: string, round = newRound()): Promise<void> {
    const others = this.records.filter((r) => r.projectRoot === root && r.id !== except && r.plasticTask?.pendingMode && !r.archived);
    // Their own folders didn't change: the list of each one's files is the one read last (B2-111).
    await mapLimit(others, TASKS_AT_ONCE, (r) => this.readTaskStatus(r, round, true));
  }

  /**
   * Each pending changes task's own pending files, as `cm status` last listed them in its folder.
   * A read of the other tasks after a landing or a check-in uses it: only the main folder changed
   * then, and a `cm status` in each of twenty task folders took 18 s (B2-111).
   */
  private readonly ownPending = new Map<string, Awaited<ReturnType<typeof mainChanged>>>();

  /** Landings in a Plastic project's main folder, one at a time per project: two tasks never write there at once. */
  private readonly landings = new Map<string, Promise<unknown>>();

  /**
   * Pending changes mode: put the task's pending files in the main folder (landPending), where they
   * are pending changes. Nothing is checked in. Refused, with the files named, when the main folder
   * has other changes in a file (the owner's, or another task's) or the branch moved in one.
   */
  private landPendingTask(ws: Workspace, quiet = false): Promise<LandResult> {
    const run = async (): Promise<LandResult> => {
      const task = this.find(ws.id)?.plasticTask;
      if (!task?.pendingMode || !existsSync(ws.path)) return { ok: true, landed: 0, pending: true };
      const out = await landPending(this.cm, { root: ws.projectRoot, dir: ws.path, laid: task.pendingMode.laid, came: task.pendingMode.came }).catch((err: unknown) => {
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      });
      if (!out.ok) return out;
      // New work since a check-in: the task isn't done any more.
      this.patchRecord(ws.id, { plasticTask: { ...task, pendingMode: { laid: out.laid, ...(task.pendingMode.came ? { came: task.pendingMode.came } : {}), ...(task.pendingMode.checkedIn && !out.total ? { checkedIn: true as const } : {}) } } });
      // `quiet`: a check-in comes next and reads the numbers after it, once.
      if (quiet) return { ok: true, landed: out.written, pending: true };
      const round = newRound();
      await this.readTaskStatus(this.require(ws.id), round);
      await this.rereadPending(ws.projectRoot, ws.id, round);
      await this.refresh();
      return { ok: true, landed: out.written, pending: true };
    };
    const next = (this.landings.get(ws.projectRoot) ?? Promise.resolve()).then(run, run);
    this.landings.set(ws.projectRoot, next.catch(() => undefined));
    return next;
  }

  /**
   * Pending changes mode: check in, from the main folder, the files this task put there (one
   * changeset, `comment`). What isn't there yet is put there first. The task's folder then starts
   * again from the branch's newest changeset. → the files checked in and the changeset.
   * `landed`: the caller put the work there just now (land with `quiet`), so it isn't done twice.
   */
  async checkInPending(id: string, comment: string, landed = false): Promise<{ readonly checkedIn: readonly string[]; readonly changeset?: number }> {
    const ws = this.require(id);
    if (!ws.plasticTask?.pendingMode || ws.archived) throw new WorkspaceError('Only a task that keeps its work as pending changes is checked in from the main folder');
    if (!comment.trim()) throw new WorkspaceError('A check-in needs a comment');
    const put: LandResult = landed ? { ok: true, landed: 0, pending: true } : await this.landPendingTask(ws, true);
    if (!put.ok) throw new WorkspaceError(`Its work isn’t all in the main folder (${put.files.slice(0, 3).join(', ') || put.reason}): put it there first`);
    const laid = this.require(id).plasticTask?.pendingMode?.laid ?? {};
    const out = await checkinLaid(this.cm, ws.projectRoot, laid, comment.trim()).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    const round = newRound();
    await this.settlePending(id, round);
    this.setPlastic(ws.projectId, await this.askPlasticHead(ws.projectRoot));
    await this.rereadPending(ws.projectRoot, id, round);
    await this.refresh();
    return out;
  }

  /**
   * Pending changes mode, between turns: once the task's work was checked in from the main folder
   * (here or in the Plastic client), its folder starts again from the branch's newest changeset
   * (startAgain). Otherwise it follows the branch when none of its own changes meet incoming ones.
   */
  private async settlePending(id: string, round?: StatusRound): Promise<void> {
    const ws = this.find(id);
    const task = ws?.plasticTask;
    if (!ws || !task?.pendingMode || ws.archived || !existsSync(ws.path)) return;
    // Nothing below changes the main folder's pending files: the round's later reads share this one.
    let main = round?.main.get(ws.projectRoot);
    if (round && !main) round.main.set(ws.projectRoot, (main = mainChanged(this.cm, ws.projectRoot)));
    const state = await pendingState(this.cm, { root: ws.projectRoot, dir: ws.path, laid: task.pendingMode.laid, came: task.pendingMode.came, main });
    if (state.checkedIn) {
      const cs = await startAgain(this.cm, { dir: ws.path, codeOnly: ws.copy === 'lean' });
      // Its folder is clean again: it gets what is pending in the main folder now, as a new task does.
      const came = await this.bringMainPending(ws);
      this.patchRecord(id, { plasticTask: { ...task, baseCs: cs ?? task.baseCs, pendingMode: { laid: {}, checkedIn: true, ...(came ? { came } : {}) } } });
    } else {
      const moved = await followBranch(this.cm, ws.path);
      const cs = moved.kind === 'updated' ? (await headOf(this.cm, ws.path).catch(() => undefined))?.changeset : undefined;
      if (cs !== undefined) this.patchRecord(id, { plasticTask: { ...task, baseCs: cs } });
    }
    await this.readTaskStatus(this.require(id), round);
  }

  /**
   * Fork a Plastic task: a new task on a branch under the one it began from, starting at its
   * changeset now (with what's pending copied over, leaving the source untouched) or at `atCs` (a
   * message's restore point), with its Scratch and conversation.
   */
  private async forkPlasticTask(source: Workspace, name: string, opts: { atCs?: number; atPoint?: string; session?: string | null; history?: readonly unknown[]; id?: string; copy?: CopyKind }): Promise<Workspace> {
    const project = this.projectOf(source);
    const task = source.plasticTask!;
    if (task.pendingMode && opts.atCs !== undefined) throw new WorkspaceError(`${NO_CHANGESETS}, so no message has a point to fork from: fork the task as it is now`);
    const s = slug(name);
    const dir = this.freeDir(project, s);
    const newId = opts.id && !this.records.some((r) => r.id === opts.id) ? opts.id : freshId();
    const live = existsSync(source.path);
    const cs = opts.atCs ?? (live ? (await headOf(this.cm, source.path)).changeset : undefined);
    if (cs === undefined || !source.base) throw new WorkspaceError('Couldn’t read which changeset this task is on');
    // A message's copy of a pending changes task's files, when Beluga kept one: those, not the ones it has now.
    const from = task.pendingMode && opts.atPoint ? this.pointOf(source.id, opts.atPoint) : undefined;
    const saved = from ? loadPoint(from) : undefined;
    const point = saved && !saved.tooBig ? saved : undefined;
    const pending = opts.atCs === undefined && live && !point ? await pendingFiles(this.cm, source.path) : [];
    const codeOnly = await this.plasticCodeOnly(project, opts.copy ?? source.copy);
    const workspace = `beluga-${s}-${newId.replace(/^wt-/, '').slice(0, 6)}`;
    const made = await createTask(this.cm, { root: project.root, dir, name: `${plasticPrefix(this.branchPrefix(project.root)) || 'beluga-'}${s}`, title: name, workspace, codeOnly, timeoutMs: await this.downloadMs(project.root, codeOnly), ...(task.pendingMode ? { on: source.base, noBranch: true } : { from: { base: source.base, baseCs: task.baseCs, rep: task.rep, cs } }) }).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    layPending(pending, source.path, dir);
    if (from) this.forkPoints.set(newId, point ? await this.layPointOn(dir, point, pointFile(from), made.baseCs) : { kind: saved ? 'too_big' : 'none' });
    if (live) await copyScratch(source.path, dir);
    // A fork of a task in pending changes mode is one too: no branch, on the branch's newest changeset, with the pending files laid on it.
    // What came from the main folder into the source came here with its pending files: still the owner's.
    const plasticTask = { rep: made.rep, baseCs: made.baseCs, workspace, ...(task.pendingMode ? { pendingMode: { laid: {}, ...(task.pendingMode.came ? { came: task.pendingMode.came } : {}) } } : {}) };
    return this.recordFork(source, { id: newId, name: s, dir, ...(task.pendingMode ? {} : { branch: made.branch }), base: made.base, root: project.root, plasticTask, ...(codeOnly ? { copy: 'lean' as const, leftOut: [...ART_TYPES] } : {}) }, opts);
  }

  /** A message's restore point in a Plastic task (see taskPoint), kept on its record; quiet when cm can't say. */
  async markPoint(id: string, requestId: string): Promise<void> {
    const ws = this.find(id);
    if (!ws?.plasticTask || ws.archived || !existsSync(ws.path)) return;
    // Pending changes mode has no changesets to go back to: the moment between turns is when its folder catches up instead.
    // Beluga keeps its own copy of its pending files instead (Rewind Here), once the folder has caught up.
    if (ws.plasticTask.pendingMode) {
      await this.settlePending(id);
      return this.savePendingPoint(id, requestId);
    }
    const cs = await taskPoint(this.cm, ws.path).catch(() => undefined);
    const task = this.find(id)?.plasticTask;
    if (cs === undefined || !task) return;
    // The latest hundred messages can go back.
    const points = Object.fromEntries(Object.entries({ ...task.points, [requestId]: cs }).slice(-100));
    this.patchRecord(id, { plasticTask: { ...task, points } });
  }

  /** Pending changes tasks' files bigger than this in all get no copy at a message (POINT_MAX_BYTES; a test makes it small). */
  pendingPointMax = POINT_MAX_BYTES;

  /** Where Beluga keeps a pending changes task's copies of its files, one folder per message: its own data folder, never the task's. */
  private pointsOf(id: string): string {
    return path.join(this.store.home, 'pending-points', folderName(id));
  }

  private pointOf(id: string, requestId: string): string {
    return path.join(this.pointsOf(id), folderName(requestId));
  }

  /** A pending changes task's files as a message starts, kept for Rewind Here (savePoint); the oldest past POINTS_KEPT go. */
  private async savePendingPoint(id: string, requestId: string): Promise<void> {
    const ws = this.find(id);
    if (!ws?.plasticTask?.pendingMode || ws.archived || !existsSync(ws.path)) return;
    await savePoint(this.cm, ws.path, this.pointOf(id, requestId), this.pendingPointMax);
    keepPoints(this.pointsOf(id), folderName(requestId), POINTS_KEPT);
  }

  /**
   * Rewind Here on a pending changes task: its folder's pending files back to Beluga's copy from as
   * that message started (rewindPending). Nothing is checked in. The main folder follows with the
   * task's next landing, as for a change its agent took back.
   */
  async rewindPendingTask(id: string, requestId: string): Promise<PendingRewind> {
    const ws = this.require(id);
    if (!ws.plasticTask?.pendingMode || ws.archived || !existsSync(ws.path)) throw new WorkspaceError('Only an open task that keeps its work as pending changes goes back to Beluga’s copy of its files');
    const out = await rewindPending(this.cm, ws.path, this.pointOf(id, requestId)).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    // What Beluga put in the main folder before follows the task back (landPending leaves a file the owner changed since).
    const laid = out.kind === 'done' && Object.keys(ws.plasticTask.pendingMode.laid).length > 0;
    const landed = laid ? await this.landPendingTask(this.require(id)).catch(() => undefined) : undefined;
    await this.readTaskStatus(this.require(id));
    await this.refresh();
    return out.kind === 'done' && laid && !landed?.ok ? { ...out, mainKept: true } : out;
  }

  /** How a fork at a message got a pending changes task's files (fork's `atPoint`), said once. */
  private readonly forkPoints = new Map<string, PendingRewind>();

  takeForkPoint(id: string): PendingRewind | undefined {
    const out = this.forkPoints.get(id);
    this.forkPoints.delete(id);
    return out;
  }

  /** A point's files laid on a new task's folder on changeset `cs`: one the branch changed since the point stays as the branch has it. */
  private async layPointOn(dir: string, point: PendingPoint, read: (rel: string) => Buffer, cs: number): Promise<PendingRewind & { readonly kind: 'done' }> {
    const moved = await movedBetween(this.cm, dir, point.cs, cs);
    layPoint(dir, point.files.filter((f) => !moved.has(f.path)), read);
    return { kind: 'done', left: point.files.filter((f) => moved.has(f.path)).map((f) => f.path) };
  }

  /**
   * A pending changes task continued here from another computer (core/worktree-move.ts): a new task
   * in the mode on `sent.base`, the files sent laid on it. Its folder opens at the branch's newest
   * changeset, so it is refused when Plastic here doesn't have the one the files were made on, or the
   * branch changed one of them since. Nothing is checked in.
   */
  async takePendingTask(projectId: string, name: string, sent: PendingPoint & { readonly base: string; readonly read: (rel: string) => Buffer }, extra: Partial<WorkspaceRecord> = {}): Promise<Workspace> {
    const project = this.repoProject(projectId);
    if (!project.plastic?.native) throw new WorkspaceError('A task with pending changes only continues in a Plastic project');
    const newest = await branchHead(this.cm, project.root, sent.base).catch(() => undefined);
    if (newest === undefined || newest < sent.cs) throw new WorkspaceError(`Plastic here has no changeset ${sent.cs} on ${sent.base}, which the task’s files were made on: check this project uses the same Plastic repository, update it, then continue the task here again`);
    const moved = await movedBetween(this.cm, project.root, sent.cs, newest);
    const clash = sent.files.filter((f) => moved.has(f.path)).map((f) => f.path);
    if (clash.length) throw new WorkspaceError(`${clash.slice(0, 3).join(', ')}${clash.length > 3 ? ` and ${clash.length - 3} more` : ''} changed on ${sent.base} since the task’s folder was updated: bring ${sent.base} into the task on the other computer first, then continue it here`);
    const ws = await this.createPlasticTask(project, name, { pendingMode: true, base: sent.base });
    try {
      layPoint(ws.path, sent.files, sent.read);
    } catch (err) {
      await this.remove(ws.id).catch(() => undefined);
      throw new WorkspaceError(`Couldn’t write the task’s files here: ${err instanceof Error ? err.message : String(err)}`);
    }
    // What came from the main folder here and the sent work goes over isn't the version the work was made from: never written over there.
    const task = this.require(ws.id).plasticTask!;
    const came = Object.fromEntries(Object.entries(task.pendingMode?.came ?? {}).filter(([rel]) => !sent.files.some((f) => f.path === rel)));
    this.patchRecord(ws.id, { ...extra, plasticTask: { ...task, pendingMode: { laid: {}, ...(Object.keys(came).length ? { came } : {}) } } });
    await this.readTaskStatus(this.require(ws.id));
    await this.refresh();
    return this.require(ws.id);
  }

  /** The changeset a message in a Plastic task can go back to. */
  plasticPoint(id: string, requestId: string): number | undefined {
    return this.find(id)?.plasticTask?.points?.[requestId];
  }

  /** Rewind a Plastic task to a message's changeset (rewindTask). → the branch what came after went to, if anything did. */
  async rewindPlasticTask(id: string, cs: number): Promise<string | undefined> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}, so there is no changeset to go back to: ask your agent to change the files back`);
    if (!ws.plasticTask || !ws.branch) throw new WorkspaceError('Only a Plastic task goes back by changeset');
    const merged = ws.plasticTask.merged;
    const undone = await rewindTask(this.cm, { dir: ws.path, branch: ws.branch, to: cs, codeOnly: ws.copy === 'lean', leave: (await this.carriedIn(ws)).left, ...(merged !== undefined ? { merged } : {}) }).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    await this.readTaskStatus(ws);
    await this.refresh();
    return undone;
  }

  /** The files that aren't text, changed in a Plastic task and on the branch it merges into: both sides, for the owner to pick one each (B2-108). None for a git worktree. */
  async binarySides(id: string): Promise<readonly BinarySides[]> {
    const ws = this.require(id);
    if (!ws.plasticTask) return [];
    const read = ws.plasticTask.pendingMode
      ? pendingBinarySides(this.cm, { dir: ws.path, rep: ws.plasticTask.rep })
      : ws.branch
      ? taskBinarySides(this.cm, { dir: ws.path, rep: ws.plasticTask.rep, from: ws.base ?? this.projectOf(ws).base })
      : Promise.resolve([]);
    return read.catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
  }

  /**
   * Solve a Plastic task's merge conflict, first half: the branch it merges into comes into its
   * folder, with conflict markers in each file both changed the same lines of (bringIntoTask). The
   * agent edits them and checks in. → the files with markers.
   */
  async bringParentIn(id: string, keep: KeepSides = {}): Promise<readonly string[]> {
    const ws = this.require(id);
    // Straight to its branch with no branch of its own (B2-171): its folder comes up to that branch, its pending work merged over it.
    if (ws.plasticTask && !ws.plasticTask.pendingMode && !ws.branch && ws.landOnBase) {
      const out = await bringIntoPendingTask(this.cm, { dir: ws.path, rep: ws.plasticTask.rep, name: ws.name }, keep).catch((err: unknown) => {
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      });
      const { unsolved: _was, ...rest } = ws.plasticTask;
      this.patchRecord(id, { plasticTask: { ...rest, ...(out.baseCs !== undefined ? { baseCs: out.baseCs } : {}), ...(out.conflicts.length ? { unsolved: out.conflicts } : {}) } });
      await this.refresh();
      return out.conflicts;
    }
    if (ws.plasticTask?.pendingMode) {
      // No branch of its own: its folder comes up to the worked-on branch, its pending work merged over it (nothing checked in).
      const pm = ws.plasticTask.pendingMode;
      const fail = (err: unknown): never => {
        throw new WorkspaceError(err instanceof Error ? err.message : String(err));
      };
      const out = await bringIntoPendingTask(this.cm, { dir: ws.path, rep: ws.plasticTask.rep, name: ws.name }, keep).catch(fail);
      // Then the owner's own pending edits in the files it changed, which Put in the Main Folder refused (B2-148).
      let refused: unknown;
      const main = await bringMainEditsIn(this.cm, { root: ws.projectRoot, dir: ws.path, rep: ws.plasticTask.rep, name: ws.name, laid: pm.laid, came: pm.came }).catch((err: unknown) => ((refused = err), { conflicts: [], came: pm.came ?? {} }));
      const conflicts = [...new Set([...out.conflicts, ...main.conflicts])];
      const { unsolved: _was, ...rest } = ws.plasticTask;
      const task = { ...rest, pendingMode: { ...pm, ...(main.came !== pm.came ? { came: main.came } : {}) }, ...(out.baseCs !== undefined ? { baseCs: out.baseCs } : {}), ...(conflicts.length ? { unsolved: conflicts } : {}) };
      // The folder update is kept even when the main folder's edits can't be merged in.
      this.patchRecord(id, { plasticTask: task });
      await this.readTaskStatus({ ...ws, plasticTask: task });
      await this.refresh();
      if (refused !== undefined) fail(refused);
      return conflicts;
    }
    if (!ws.plasticTask || !ws.branch) throw new WorkspaceError('Only a Plastic task can bring its branch’s changes in');
    const into = ws.base ?? this.projectOf(ws).base;
    // Local changes that came along step out while the merge is brought in and checked in (it checks in everything), and come back after (layCarriedBack, B2-147).
    const { left } = await this.carriedIn(ws);
    if (left.length) this.patchRecord(id, { carriedAside: { ...ws.carriedAside, ...(await setAside(this.cm, ws.path, left, this.carriedPack(id))) } });
    const out = await bringIntoTask(this.cm, { dir: ws.path, branch: ws.branch, rep: ws.plasticTask.rep, from: into }, keep).catch(async (err: unknown) => {
      // Nothing to check in: they go back now.
      await this.layCarriedBack(id, true).catch(() => undefined);
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    const { unsolved: _before, ...kept } = ws.plasticTask;
    const plasticTask = { ...kept, ...(out.baseCs !== undefined ? { baseCs: out.baseCs } : {}), ...(out.conflicts.length ? { unsolved: out.conflicts } : {}) };
    this.patchRecord(id, { plasticTask });
    await this.readTaskStatus({ ...ws, plasticTask });
    await this.refresh();
    return out.conflicts;
  }

  /** A Plastic code review on a task's own branch (no second workspace, no patch): its later check-ins are in it by themselves. */
  async reviewPlasticTask(id: string, title: string): Promise<{ readonly review: PlasticReview; readonly opened: boolean }> {
    const ws = this.require(id);
    if (ws.plasticTask?.pendingMode) throw new WorkspaceError(`${NO_CHANGESETS}, so there is no branch to review: check its work in first`);
    if (!ws.plasticTask || !ws.branch) throw new WorkspaceError('Only a Plastic task can go to a review this way');
    if (ws.plasticReview) return { review: ws.plasticReview, opened: false };
    const reviewId = await reviewTask(this.cm, this.taskRef(ws), title).catch((err: unknown) => {
      throw new WorkspaceError(err instanceof Error ? err.message : String(err));
    });
    // `head` is git's: a Plastic task's review has every check-in on its branch.
    const review: PlasticReview = { id: reviewId, branch: ws.branch, head: '', status: 'Under review', checkedAt: Date.now() };
    this.setPlasticReview(id, review);
    return { review, opened: true };
  }

  // --------------------------------------------------------------- env files

  /**
   * Env keys/files changed in a worktree compared with the main folder (key names only), without
   * blocking the daemon (BLG-1322). Files you kept in the worktree are left out, unless `withKept`
   * (archiving or deleting it lists them all). `files`: the worktree's env files, just listed.
   */
  async envChanges(id: string, withKept = false, files?: readonly string[]): Promise<EnvChange[]> {
    const ws = this.require(id);
    if (ws.kind !== 'worktree' || ws.archived || !existsSync(ws.path)) return [];
    return envChangesAsync(ws.path, ws.projectRoot, ws.envSnapshot, withKept ? {} : ws.envKept, files);
  }

  /** The checks that run on their own: kept files left out, with the worktree's env files as just listed. */
  envChangesAsync(id: string, files?: readonly string[]): Promise<EnvChange[]> {
    return this.envChanges(id, false, files);
  }

  /** Copy a worktree's env changes back into the main folder; they're in step again, so nothing is asked. */
  async applyEnvBack(id: string, opts: { readonly removed?: boolean } = {}): Promise<number> {
    const ws = this.require(id);
    const changes = await this.envChanges(id, true);
    await applyEnvChanges(ws.path, ws.projectRoot, changes, opts);
    const files = changes.map((c) => c.file);
    const hashes = await envHashes(ws.path, files);
    const now = this.require(id);
    this.patchRecord(id, { envSnapshot: { ...now.envSnapshot, ...hashes }, envKept: dropKeys(now.envKept, files) });
    return changes.length;
  }

  /**
   * Only the keys a worktree added that the main folder's file doesn't have at all (BLG-369): what
   * the code there needs to run, so the next worktree has it too. Changed and removed ones stay
   * for you to decide. Files you kept in the worktree are left alone. → the keys added, by file.
   */
  async applyNewEnvKeys(id: string, changes?: readonly EnvChange[]): Promise<{ file: string; keys: string[] }[]> {
    const ws = this.require(id);
    const fresh = (changes ?? (await this.envChanges(id))).filter((c) => !c.binary && c.added.length && existsSync(path.join(ws.projectRoot, c.file)));
    if (!fresh.length) return [];
    await applyEnvChanges(ws.path, ws.projectRoot, fresh.map((c) => ({ ...c, changed: [], removed: [] })));
    // A file with nothing but new keys is in step now: it follows the main folder's again.
    const whole = fresh.filter((c) => !c.changed.length && !c.removed.length).map((c) => c.file);
    if (whole.length) {
      const hashes = await envHashes(ws.path, whole);
      this.patchRecord(id, { envSnapshot: { ...this.require(id).envSnapshot, ...hashes } });
    }
    return fresh.map((c) => ({ file: c.file, keys: [...c.added] }));
  }

  /** The values of the keys a worktree added or changed in its .env-style files (for Save in Beluga). */
  async envValues(id: string): Promise<Record<string, string>> {
    const ws = this.require(id);
    const out: Record<string, string> = {};
    for (const c of await this.envChanges(id, true)) {
      if (c.binary) continue;
      const vars = envRecord(parseEnvText(await readFile(path.join(ws.path, c.file), 'utf8')).vars);
      for (const key of [...c.added, ...c.changed]) if (key in vars) out[key] = vars[key]!;
    }
    return out;
  }

  /** Keep a worktree's env changes there only: not asked about again until they change again. */
  async keepEnvHere(id: string): Promise<number> {
    const ws = this.require(id);
    const files = (await this.envChanges(id)).map((c) => c.file);
    if (files.length) {
      const hashes = await envHashes(ws.path, files);
      this.patchRecord(id, { envKept: { ...this.require(id).envKept, ...hashes } });
    }
    return files.length;
  }

  /**
   * The main folder's env files an open worktree may follow. A Plastic task whose ignore.conf differs
   * from the main folder's (an older changeset, or an edit not checked in) gets no new file: there it
   * would be a private file, and the agent's check-in would take it. Files it has still follow.
   */
  private envFilesFor(ws: Workspace, mainFiles: readonly string[]): readonly string[] {
    if (!isPlasticWorkspace(ws.path) || sameIgnoreList(ws.projectRoot, ws.path)) return mainFiles;
    return mainFiles.filter((rel) => existsSync(path.join(ws.path, rel)));
  }

  /** Bring the main folder's env changes into a worktree's untouched copies → the files updated. `mainFiles`: as just listed. */
  async followMainEnv(id: string, mainFiles?: readonly string[]): Promise<string[]> {
    const ws = this.find(id);
    if (!ws) return [];
    return this.followMainEnvAsync(id, mainFiles ?? (await scanEnvFiles(ws.projectRoot)));
  }

  /** followMainEnv without blocking the daemon, with the main folder's env files as just listed. */
  async followMainEnvAsync(id: string, mainFiles: readonly string[]): Promise<string[]> {
    const ws = this.find(id);
    if (!ws || ws.kind !== 'worktree' || ws.archived || ws.external || !existsSync(ws.path) || !existsSync(ws.projectRoot)) return [];
    const before = ws.envSnapshot ?? {};
    const { updated, snapshot } = await followMainEnvAsync(ws.path, ws.projectRoot, before, this.envFilesFor(ws, mainFiles));
    if (isDeepStrictEqual(snapshot, before)) return updated;
    // Only what this changed, onto the record as it is now (a keep or a copy back may have landed meanwhile).
    const now = (this.find(id) ?? this.records.find((r) => r.id === id))?.envSnapshot ?? {};
    const changed = Object.fromEntries(Object.entries(snapshot).filter(([rel, h]) => before[rel] !== h));
    this.patchRecord(id, { envSnapshot: { ...now, ...changed } });
    return updated;
  }

  // ------------------------------------------------------------------ misc

  contextDir(id: string): string {
    const ws = this.require(id);
    return path.join(ws.path, PROJECT_DIR);
  }

  openInFinder(id: string): void {
    const ws = this.require(id);
    systemOpen(ws.path);
  }

  loadHistory<T>(id: string): T[] {
    return this.store.loadHistory<T>(id);
  }

  saveHistory(id: string, items: readonly unknown[]): void {
    this.store.saveHistory(id, items);
  }

  saveHistoryAsync(id: string, items: readonly unknown[], current?: () => boolean): Promise<void> {
    return this.store.saveHistoryAsync(id, items, current);
  }
}

const commandHash = (command: string): string => createHash('sha256').update(command.trim()).digest('hex').slice(0, 16);

/** github.com/kay/api for https://github.com/kay/api.git, git@github.com:kay/api, ssh://git@github.com:22/kay/api… */
export function normalizeRemote(url: string): string {
  const raw = url.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(raw);
  const hostPath = scp
    ? `${scp[1]}/${scp[2]}`
    : raw
        .replace(/^[a-z+]+:\/\//i, '')
        .replace(/^[^@/]+@/, '')
        .replace(/^([^/:]+):\d+(?=\/)/, '$1');
  return hostPath.replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase();
}

/** "a, b, c and 2 more": workspaces' names. */
const names = (ws: readonly Pick<Workspace, 'name'>[]): string => ws.slice(0, 3).map((w) => w.name).join(', ') + (ws.length > 3 ? ` and ${ws.length - 3} more` : '');

function stripLive(ws: Workspace): WorkspaceRecord {
  const { projectId: _p, external: _e, status: _s, askOnly: _a, turnAt: _t, inChat: _c, ...record } = ws;
  return record;
}

/** A listed workspace with its record as saved now, when that changed since `seen`: what git read (branch, status) stays. */
function withRecord(ws: Workspace, now: WorkspaceRecord | undefined, seen: WorkspaceRecord | undefined): Workspace {
  if (!now || now === seen) return ws;
  const { projectId, external, status, askOnly, turnAt, inChat } = ws;
  const branch = ws.kind === 'chat' ? (now.turn?.branch ?? now.branch) : (ws.branch ?? now.branch);
  return {
    ...now,
    projectId,
    external,
    ...(branch ? { branch } : {}),
    base: now.turn?.base ?? now.base ?? ws.base,
    ...(status ? { status } : {}),
    ...(askOnly ? { askOnly } : {}),
    ...(turnAt !== undefined ? { turnAt } : {}),
    ...(inChat ? { inChat } : {}),
  };
}

/** Delete what is in a folder, and the folder, but not the folders in `keep` (their real paths) nor the way down to them. */
function clearFolder(dir: string, keep: readonly string[]): void {
  const at = real(dir);
  if (keep.includes(at)) return;
  if (!keep.some((k) => k.startsWith(at + path.sep))) return rmSync(dir, { recursive: true, force: true });
  for (const name of readdirSync(dir)) clearFolder(path.join(dir, name), keep);
}

const KIND_ORDER = { main: 0, worktree: 1, chat: 2 } as const;
const order = (a: Workspace, b: Workspace): number =>
  Number(a.archived ?? false) - Number(b.archived ?? false) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.createdAt - a.createdAt || a.name.localeCompare(b.name);

/** A record without these keys (undefined when nothing's left). */
function dropKeys(record: Readonly<Record<string, string>> | undefined, keys: readonly string[]): Record<string, string> | undefined {
  if (!record) return undefined;
  const out = Object.fromEntries(Object.entries(record).filter(([k]) => !keys.includes(k)));
  return Object.keys(out).length ? out : undefined;
}

/** A squash commit's message: a lone commit keeps its own; several are titled from the branch, their subjects listed. */
async function squashMessage(repo: string, branch: string, into: string): Promise<string> {
  const subjects = ((await g.tryGit(repo, ['log', '--format=%s', `${into}..${branch}`])) ?? '').split('\n').filter((l) => l.trim());
  if (subjects.length === 1) return (await g.tryGit(repo, ['log', '-1', '--format=%B', branch]))?.trim() || subjects[0]!;
  const { title, body } = prFromCommits(branch, subjects);
  return body ? `${title}\n\n${body}` : title;
}
