import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentRef } from '../protocol.js';
import { commitAll, tryGit } from '../workspaces/git.js';
import { carriable } from '../workspaces/carried.js';
import { readPoint } from '../workspaces/plastic-pending.js';
import { branchWithSpace, pendingFiles, shareableBranch } from '../workspaces/plastic-tasks.js';
import type { Workspace } from '../workspaces/types.js';
import { currentAsker } from './client-context.js';
import { MoveTransfers } from './move-transfer.js';
import { ScratchFiles, type ScratchFile, applyWip, landScratch, packScratch, packWip } from './worktree-carry.js';
import { type PlanBranches } from './plans/move.js';
import { dropBranches, sendBranches, takeBranches } from './plans/move-git.js';
import { liveFrom } from './plans/progress.js';
import type { LogItem, Store } from './store.js';
import { familyHolds } from './threads/family.js';
import type { WorkspaceController } from './workspace-controller.js';
import { CHATS_PROJECT } from '../workspaces/manager.js';

/**
 * Continue On (BLG-808): a worktree moves between your computers with its branch and its
 * conversation, each daemon's part. Your app runs it (src/machines/move.ts): check → pack here
 * (nothing committed unless you said so) → a new worktree there on that branch, its conversation
 * saved and handed to its agent with your next message, its .env asked about as for any new one →
 * the old one archived here, only once the new one is there.
 *
 * A Plastic task in pending changes mode has no branch of its own: its pending files go in the
 * package themselves (version 3), with the changeset its folder is on, and a task in the same mode
 * is made there with them. Nothing is checked in, and nothing goes to the Plastic server.
 */

export interface WorktreeCheck {
  readonly name: string;
  readonly branch?: string;
  /** Files with changes not committed (the first few): asked about, never dropped. */
  readonly dirty: readonly string[];
  /** Its agent is at work now: it moves once that turn ends. */
  readonly busy: boolean;
  readonly project: { readonly name: string; readonly origin?: string };
  /** A chat with no worktree (BLG-1616): only its conversation and scratch folder go, as a chat (no project needed there). */
  readonly chat?: true;
}

export interface WorktreePackage {
  /** 2: it carries changes not committed or scratch files (an older Beluga there refuses it rather than drop them). 3: a pending changes task's, with `pending` (a Beluga that reads only 1 and 2 would make a task on the worked-on branch itself, whose agent checks in there). */
  /** 4: a chat with no worktree (BLG-1616), `chat` set and its branch ''. */
  readonly version: 1 | 2 | 3 | 4;
  /** `baseCs`: a Plastic task's, the changeset of its base it began at (for "behind"). */
  readonly ws: { readonly name: string; readonly branch: string; readonly agent?: AgentRef; readonly model?: string; readonly baseCs?: number };
  readonly history: readonly LogItem[];
  readonly git: PlanBranches;
  readonly project: { readonly name: string; readonly origin?: string };
  /** Its changes not committed: a binary patch on its branch, base64 (BLG-1413). */
  readonly wip?: string;
  /** Its .beluga/scratch files, newest first; `scratchLeft` stayed in its archive (too many or too big). */
  readonly scratch?: readonly ScratchFile[];
  readonly scratchLeft?: number;
  /** A pending changes task's: the changeset its folder is on, and its own pending files (`data`: base64; none for a deleted one). `ws.branch` is the branch it works on. */
  readonly pending?: { readonly cs: number; readonly files: readonly { readonly path: string; readonly gone: boolean; readonly data?: string }[] };
  /** A chat with no worktree: it lands as a chat. */
  readonly chat?: true;
}

/** A pending changes task's files go along whole, at most this much in all (the package is at most MAX_MOVE, and base64 adds a third). */
export const PENDING_MOVE_MAX = 100 * 1024 * 1024;

/** A git branch name, or a Plastic one ("/main/beluga-çiz"). */
const Branch = z
  .string()
  .max(250)
  .refine((b) => /^[\w./-]+$/.test(b) || shareableBranch(b));

const Package = z
  .object({
    version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    ws: z.object({ name: z.string().min(1).max(200), branch: z.union([Branch, z.literal('')]), agent: z.unknown().optional(), model: z.string().max(100).optional(), baseCs: z.number().int().min(0).optional() }),
    history: z.array(z.object({ id: z.string(), channel: z.string(), type: z.string() }).passthrough()).max(50_000),
    git: z.union([z.object({ branches: z.array(Branch).max(1), via: z.literal('origin') }), z.object({ branches: z.array(Branch).max(1), via: z.literal('bundle'), bundle: z.string() })]),
    project: z.object({ name: z.string(), origin: z.string().optional() }),
    wip: z.string().optional(),
    scratch: ScratchFiles.optional(),
    scratchLeft: z.number().int().min(0).optional(),
    pending: z.object({ cs: z.number().int().min(0), files: z.array(z.object({ path: z.string().min(1).max(1000), gone: z.boolean(), data: z.string().optional() })).max(100_000) }).optional(),
    chat: z.literal(true).optional(),
  })
  .passthrough()
  // Only a chat goes without a branch.
  .refine((p) => p.chat === true || p.ws.branch !== '');

const WS = 'ws:';
const DIRTY_SHOWN = 8;

export interface WorktreeMoverDeps {
  readonly store: Store;
  readonly controller: WorkspaceController;
  readonly now?: () => number;
  /** PENDING_MOVE_MAX (a test makes it small). */
  readonly pendingMax?: number;
}

export class WorktreeMover {
  private readonly transfers: MoveTransfers;

  constructor(private readonly deps: WorktreeMoverDeps) {
    this.transfers = new MoveTransfers(deps.now);
  }

  /**
   * What moves: the conversation (`talk`), and the worktree whose branch and folder go with it
   * (`tree`). A worktree is both. A chat (BLG-1616: a Slack mention's chat on a factory) goes with
   * its own worktree (its agent's working folder), or alone when it has none.
   */
  private need(id: string): { readonly talk: Workspace; readonly tree?: Workspace } {
    const ws = this.deps.controller.manager.find(id);
    if (!ws || ws.archived) throw new Error('That worktree isn’t here any more');
    if (ws.kind === 'chat' && !ws.thread) {
      const tree = this.deps.controller.manager.primaryOf(ws);
      return tree ? { talk: ws, tree } : { talk: ws };
    }
    if (ws.plasticTask?.pendingMode && ws.base) return { talk: ws, tree: ws };
    if (ws.kind !== 'worktree' || !ws.branch) throw new Error('Only a worktree (its own branch) continues on another computer');
    return { talk: ws, tree: ws };
  }

  async check(id: string): Promise<WorktreeCheck> {
    const { talk, tree: ws } = this.need(id);
    const busy = this.busy(talk.id) || (ws !== undefined && ws !== talk && this.busy(ws.id));
    if (!ws) return { name: talk.name, dirty: [], busy, project: { name: talk.name }, chat: true };
    // A Plastic task: what isn't checked in yet. A pending changes task's pending files go along as they are.
    const dirty = ws.plasticTask?.pendingMode ? [] : ws.plasticTask ? (await pendingFiles(this.deps.controller.manager.cm, ws.path)).map((f) => f.path) : ((await tryGit(ws.path, ['--no-optional-locks', 'status', '--porcelain'])) ?? '').split('\n').filter(Boolean).map((l) => l.slice(3));
    return { name: ws.name, branch: ws.branch ?? ws.base!, dirty: dirty.slice(0, DIRTY_SHOWN).concat(dirty.length > DIRTY_SHOWN ? [`${dirty.length - DIRTY_SHOWN} more`] : []), busy, project: await this.project(ws) };
  }

  /**
   * Packed to go: its branch sent where the other side can fetch it, its conversation, its scratch
   * folder. Changes not committed go along as they are (BLG-1413), or are committed first with `commit`.
   */
  async packOut(id: string, opts: { readonly commit?: boolean; readonly to: string; readonly snapshot?: boolean }): Promise<{ readonly token: string; readonly chunks: number }> {
    const { talk, tree: ws } = this.need(id);
    // A snapshot (run_there) copies it as it is now, its agent still at work; nothing is committed for it.
    if (opts.snapshot && opts.commit) throw new Error('A copy to run a command on is never committed first');
    if (!opts.snapshot && (await this.check(id)).busy) throw new Error(`Its agent, or a thread of it, is at work: let it finish its turn, then continue it on ${opts.to}`);
    if (!ws) {
      if (opts.snapshot) throw new Error('This chat has no worktree to run a command in');
      return this.transfers.send(this.chatPackage(talk), 'This chat');
    }
    const plastic = ws.plasticTask ? this.deps.controller.manager.cm : undefined;
    if (plastic && !shareableBranch(ws.branch ?? ws.base!)) throw new Error(branchWithSpace(ws.branch ?? ws.base!));
    const c = await this.check(id);
    if (ws.plasticTask?.pendingMode) return this.transfers.send(await this.pendingPackage(ws, c.project, talk.id), 'This task');
    const message = `Work in progress, before continuing on ${opts.to}`;
    // A Plastic task's can't go as a patch: they are checked in to its branch, and the other computer takes them from the server.
    if (c.dirty.length && plastic && !opts.commit) throw new Error(`It has changes not committed (${c.dirty.join(', ')})`);
    // Through the manager: what came along as the task started stays out of it (workspaces/carried.ts).
    if (c.dirty.length && opts.commit) await (plastic || ws.carried ? this.deps.controller.manager.commitAll(id, message, { orAsBeluga: true }) : commitAll(ws.path, message, { orAsBeluga: true }));
    // After a commit too: files that came along stay uncommitted, and go as they are (a Plastic task's never go as a patch).
    const wip = c.dirty.length && !plastic ? await packWip(ws.path) : undefined;
    const scratch = packScratch(ws.path);
    const root = this.deps.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === id))?.root ?? ws.projectRoot;
    const git = await sendBranches(root, [ws.branch!], plastic);
    if (!git) throw new Error(`Its branch ${ws.branch} isn’t here`);
    const carries = Boolean(wip || scratch.files.length);
    const pkg: WorktreePackage = {
      version: carries ? 2 : 1,
      ws: { name: ws.name, branch: ws.branch!, ...(ws.agent ? { agent: ws.agent } : {}), ...(ws.model ? { model: ws.model } : {}), ...(ws.plasticTask ? { baseCs: ws.plasticTask.baseCs } : {}) },
      history: this.history(talk.id),
      git,
      project: c.project,
      ...(wip ? { wip } : {}),
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
    };
    return this.transfers.send(pkg, 'This worktree');
  }

  /** A pending changes task's package: its own pending files themselves (not what still is as it came from the main folder, nor a secret), read once whole. */
  /** A chat with no worktree: its conversation and its scratch folder (BLG-1616). */
  private chatPackage(chat: Workspace): WorktreePackage {
    const scratch = packScratch(chat.path);
    return {
      version: 4,
      chat: true,
      ws: { name: chat.name, branch: '', ...(chat.agent ? { agent: chat.agent } : {}), ...(chat.model ? { model: chat.model } : {}) },
      history: this.history(chat.id),
      git: { branches: [], via: 'origin' },
      project: { name: chat.name },
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
      ...(scratch.left ? { scratchLeft: scratch.left } : {}),
    };
  }

  private async pendingPackage(ws: Workspace, project: WorktreeCheck['project'], talk: string): Promise<WorktreePackage> {
    const point = await readPoint(this.deps.controller.manager.cm, ws.path, ws.plasticTask!.pendingMode!.came);
    const files = point.files.filter((f) => carriable(f.path));
    const at = (rel: string): string => path.join(ws.path, ...rel.split('/'));
    const bytes = files.reduce((n, f) => (f.gone ? n : n + statSync(at(f.path)).size), 0);
    const max = this.deps.pendingMax ?? PENDING_MOVE_MAX;
    if (bytes > max) throw new Error(`Its pending files are ${Math.ceil(bytes / (1024 * 1024))} MB, and at most ${Math.floor(max / (1024 * 1024))} MB go to another computer: put its work in the main folder and check some of it in first`);
    // shortcut: scratch files too many or too big to go are lost (its archive here keeps no folder), not counted; say so if that happens.
    const scratch = packScratch(ws.path);
    return {
      version: 3,
      ws: { name: ws.name, branch: ws.base!, ...(ws.agent ? { agent: ws.agent } : {}), ...(ws.model ? { model: ws.model } : {}) },
      history: this.history(talk),
      git: { branches: [], via: 'origin' },
      project,
      pending: { cs: point.cs, files: files.map((f) => (f.gone ? f : { ...f, data: readFileSync(at(f.path)).toString('base64') })) },
      ...(scratch.files.length ? { scratch: scratch.files } : {}),
    };
  }

  chunk = (token: string, n: number): string => this.transfers.chunk(token, n);
  receive = (token: string, n: number, total: number, data: string): void => this.transfers.receive(token, n, total, data);

  /**
   * A worktree here on its branch, in `projectId`: its conversation saved (its agent gets it with
   * your next message), its .env copied from this project's folder as for any new one. → its id.
   */
  async landIn(token: string, projectId: string, from: string): Promise<string> {
    const parsed = Package.safeParse(this.transfers.take(token));
    if (!parsed.success) throw new Error('What came over isn’t a worktree this Beluga can read (update Beluga on both computers)');
    const pkg = parsed.data as unknown as WorktreePackage;
    if (pkg.chat) return this.landChat(pkg, from);
    const m = this.deps.controller.manager;
    const project = this.deps.store.getState().projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new Error('That project isn’t here');
    // A Plastic project's branch is on its server: only checked, and the folder made here takes it over. A pending changes task has none.
    const made = pkg.pending ? [] : await takeBranches(project.root, pkg.git, { force: true, ...(project.plastic?.native ? { cm: m.cm } : {}) });
    try {
      // On a factory (BLG-1536): the member who moved it owns it there (their link says who, never the caller).
      const asker = currentAsker();
      const extra = { continuedFrom: from, carryFrom: `your agent on ${from}`, ...(asker ? { askedBy: asker } : {}), ...(pkg.ws.agent ? { agent: pkg.ws.agent as AgentRef } : {}), ...(pkg.ws.model ? { model: pkg.ws.model } : {}) };
      const sent = pkg.pending ? new Map(pkg.pending.files.map((f) => [f.path, f.data ?? ''])) : undefined;
      const ws =
        pkg.pending && sent
          ? await m.takePendingTask(projectId, pkg.ws.name, { base: pkg.ws.branch, cs: pkg.pending.cs, files: pkg.pending.files.map((f) => ({ path: f.path, gone: f.gone })), read: (rel) => Buffer.from(sent.get(rel) ?? '', 'base64') }, extra)
          : await m.createWorktreeOn(projectId, pkg.ws.name, pkg.ws.branch, extra, pkg.ws.baseCs !== undefined ? { baseCs: pkg.ws.baseCs } : {});
      try {
        if (pkg.wip) await applyWip(ws.path, pkg.wip);
        if (pkg.scratch?.length) landScratch(ws.path, pkg.scratch);
      } catch (err) {
        await this.deps.controller.archive(ws.id, true, { quiet: true }).catch(() => undefined);
        throw err;
      }
      const carried = [pkg.wip ? 'its changes not committed' : '', pkg.scratch?.length ? 'its scratch folder' : ''].filter(Boolean).join(' and ');
      const left = pkg.scratchLeft ? ` ${pkg.scratchLeft} scratch file${pkg.scratchLeft === 1 ? '' : 's'} too big to bring stay in its archive on ${from}.` : '';
      const channel = `${WS}${ws.id}`;
      const at = (this.deps.now ?? Date.now)();
      m.saveHistory(ws.id, [
        ...pkg.history.map((l) => ({ ...l, channel }) as LogItem),
        { id: `continued-${at}`, type: 'system', channel, text: `Continued here from ${from} ${pkg.pending ? `with its pending changes, on ${pkg.ws.branch}` : `on ${pkg.ws.branch}`}${carried ? `, with ${carried}` : ''}. Its agent here starts fresh: your next message takes this conversation along.${left}`, ts: at, level: 'info' } as LogItem,
      ]);
      await this.deps.controller.refresh();
      return ws.id;
    } catch (err) {
      await dropBranches(project.root, made);
      throw err;
    }
  }

  /** A chat with no worktree, here as a chat of its own (no project): its conversation and scratch folder. → its id. */
  private async landChat(pkg: WorktreePackage, from: string): Promise<string> {
    const m = this.deps.controller.manager;
    const asker = currentAsker();
    const chat = await m.createChat(CHATS_PROJECT, pkg.ws.name, undefined, asker ? { askedBy: asker } : {});
    try {
      m.markContinuedFrom(chat.id, from, `your agent on ${from}`);
      if (pkg.ws.agent) m.setAgent(chat.id, pkg.ws.agent as AgentRef);
      if (pkg.ws.model) m.setModel(chat.id, pkg.ws.model);
      if (pkg.scratch?.length) landScratch(chat.path, pkg.scratch);
    } catch (err) {
      await this.deps.controller.archive(chat.id, true, { quiet: true }).catch(() => undefined);
      throw err;
    }
    const left = pkg.scratchLeft ? ` ${pkg.scratchLeft} scratch file${pkg.scratchLeft === 1 ? '' : 's'} too big to bring stay in its archive on ${from}.` : '';
    const channel = `${WS}${chat.id}`;
    const at = (this.deps.now ?? Date.now)();
    m.saveHistory(chat.id, [
      ...pkg.history.map((l) => ({ ...l, channel }) as LogItem),
      { id: `continued-${at}`, type: 'system', channel, text: `Continued here from ${from}${pkg.scratch?.length ? ', with its scratch folder' : ''}. Its agent here starts fresh: your next message takes this conversation along.${left}`, ts: at, level: 'info' } as LogItem,
    ]);
    await this.deps.controller.refresh();
    return chat.id;
  }

  /** The new one is there: this one is archived, saying where it went (its branch stays). A chat's own worktree goes with it. */
  async done(id: string, to: string): Promise<void> {
    const ws = this.deps.controller.manager.find(id);
    if (!ws || ws.archived) return;
    const tree = ws.kind === 'chat' ? this.deps.controller.manager.primaryOf(ws) : undefined;
    this.deps.controller.manager.markContinuedOn(id, to);
    if (tree) this.deps.controller.manager.markContinuedOn(tree.id, to);
    await this.deps.controller.archive(id, false, { quiet: true });
    if (tree && !this.deps.controller.manager.find(tree.id)?.archived) await this.deps.controller.archive(tree.id, false, { quiet: true });
  }

  /** A worktree landed here whose move didn't finish: archived again (its branch stays). */
  async undo(id: string): Promise<void> {
    const ws = this.deps.controller.manager.find(id);
    if (!ws?.continuedFrom) throw new Error('That worktree didn’t come from another computer');
    // A pending changes task's work is still on the computer it came from: archived here without it.
    if (!ws.archived && ws.plasticTask?.pendingMode) this.deps.controller.manager.markContinuedOn(id, ws.continuedFrom);
    if (!ws.archived) await this.deps.controller.archive(id, true, { quiet: true });
  }

  private busy(id: string): boolean {
    const live = liveFrom(this.deps.store.getState());
    // Its threads are archived with it here, so one at work holds it too.
    return live.busy(`${WS}${id}`) || live.asking(`${WS}${id}`) || familyHolds(this.deps.store.getState(), id);
  }

  private history(id: string): LogItem[] {
    const channel = `${WS}${id}`;
    const saved = this.deps.controller.manager.loadHistory<LogItem>(id);
    const known = new Set(saved.map((l) => l.id));
    return [...saved, ...this.deps.store.getState().log.filter((l) => l.channel === channel && !known.has(l.id))];
  }

  private async project(ws: Workspace): Promise<{ readonly name: string; readonly origin?: string }> {
    const p = this.deps.store.getState().projects.find((x) => x.workspaces.some((w) => w.id === ws.id));
    const root = p?.root ?? ws.projectRoot;
    // A Plastic project's identity stands where the origin does.
    const origin = ws.plasticTask ? await this.deps.controller.manager.remoteOf(ws.projectId) : (await tryGit(root, ['remote', 'get-url', 'origin']))?.trim();
    return { name: p?.name ?? 'project', ...(origin ? { origin } : {}) };
  }
}

const movers = new WeakMap<WorkspaceController, WorktreeMover>();
/** The daemon's worktree mover (one per controller: it keeps packages between pieces). */
export function worktreeMover(store: Store, controller: WorkspaceController): WorktreeMover {
  let m = movers.get(controller);
  if (!m) movers.set(controller, (m = new WorktreeMover({ store, controller })));
  return m;
}
