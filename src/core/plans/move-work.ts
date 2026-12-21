import { z } from 'zod';
import { carryProofFiles, prepareMoved } from '../board/moved.js';
import { MoveTransfers } from '../move-transfer.js';
import { type Actor, type Issue, isOwnBoard } from '../board/model.js';
import type { Board } from '../board/board.js';
import type { LogItem, Store } from '../store.js';
import type { WorkspaceController } from '../workspace-controller.js';
import { commitAll, tryGit } from '../../workspaces/git.js';
import { packScratch, packWip } from '../worktree-carry.js';
import { type CarriedWork, CarriedWorks, type PlanCarry } from './carry.js';
import { boardFor } from './apply.js';
import { fromLegacy } from './legacy.js';
import { type Plan, type PlanMove, allTasks, filedUnder, planPlaces } from './model.js';
import { NO_PROJECT } from './own-folder.js';
import { type MoveCheck, type MoveProject, type PlanBranches, type PlanPackage, landHistory, landPlan, moveBlocked, moveRunning, planBranches, planIssueIds } from './move.js';
import { dropBranches, sendBranches, takeBranches } from './move-git.js';
import type { Plans } from './plans.js';
import type { PlanView } from './progress.js';

/**
 * A plan moving between your computers (BLG-806), each daemon's part. Your app runs the move
 * (src/machines/move-plan.ts): check → pack here → land there → done here. Landing either takes
 * everything in or leaves nothing behind there; this side changes only once the copy is in.
 */

export interface PlanMoverDeps {
  readonly store: Store;
  readonly plans: Plans;
  readonly board: Board;
  readonly controller?: WorkspaceController;
  readonly view: (plan: Plan) => PlanView;
  readonly busy: (channel: string) => boolean;
  /** The plan's epics brought up to date, and the pilot told. */
  readonly settle: (planId: string) => void;
  readonly me: () => Actor;
  /** What its open milestones' worktrees carried, kept here until their next agents start (BLG-1447). */
  readonly carry: PlanCarry;
  readonly now?: () => number;
}

const WS = 'ws:';

const PROJECT = z.object({ name: z.string(), origin: z.string().optional() });
const GIT = z.union([z.object({ branches: z.array(z.string().regex(/^[\w./-]+$/)).max(200), via: z.literal('origin') }), z.object({ branches: z.array(z.string().regex(/^[\w./-]+$/)).max(200), via: z.literal('bundle'), bundle: z.string() })]);

/** What a landing package must look like (it's from your own computer, but it's checked like any input). */
const Package = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    plan: z.object({ id: z.string().min(1).max(60), projectId: z.string(), home: z.string(), status: z.enum(['draft', 'active', 'done']), runs: z.record(z.string(), z.unknown()), activity: z.array(z.unknown()) }).passthrough(),
    home: z.object({ name: z.string().max(200), items: z.array(z.object({ id: z.string(), channel: z.string(), type: z.string() }).passthrough()).max(50_000) }),
    issues: z.array(z.object({ id: z.string(), key: z.string(), number: z.number(), status: z.string(), blockedBy: z.array(z.string()), related: z.array(z.string()), proof: z.array(z.unknown()), activity: z.array(z.unknown()) }).passthrough()).max(2000),
    files: z.record(z.string(), z.object({ name: z.string().max(255), data: z.string() })),
    project: PROJECT,
    git: GIT.optional(),
    others: z.array(z.object({ id: z.string().min(1).max(200), project: PROJECT, git: GIT.optional() })).max(100).optional(),
    carry: CarriedWorks.optional(),
  })
  .passthrough();

export class PlanMover {
  private readonly transfers: MoveTransfers;

  constructor(private readonly deps: PlanMoverDeps) {
    this.transfers = new MoveTransfers(deps.now);
  }

  /** Packed to go, kept for your app to fetch in pieces → its token and how many pieces. */
  async packOut(id: string, opts: { readonly commit?: boolean; readonly to: string }): Promise<{ readonly token: string; readonly chunks: number }> {
    return this.transfers.send(await this.pack(id, opts), 'This plan');
  }

  /** One piece of a package going out (the last one lets it go). */
  chunk = (token: string, n: number): string => this.transfers.chunk(token, n);

  /** One piece of a package coming in. */
  receive = (token: string, n: number, total: number, data: string): void => this.transfers.receive(token, n, total, data);

  /** Every piece is in: the package landed here (see land). */
  async landIn(token: string, projectId: string, from: PlanMove, projects?: Readonly<Record<string, string>>): Promise<Plan> {
    const pkg = Package.safeParse(this.transfers.take(token));
    if (!pkg.success) throw new Error('What came over isn’t a plan this Beluga can read (update Beluga on both computers)');
    return this.land(pkg.data as unknown as PlanPackage, projectId, from, projects);
  }

  private now = (): number => (this.deps.now ?? Date.now)();

  /** Whether it can move now, what's at work in it, and which worktrees have changes not committed. */
  async check(id: string): Promise<MoveCheck> {
    const plan = this.deps.plans.need(id);
    const blocked = moveBlocked(plan);
    const running = moveRunning(this.deps.view(plan), this.deps.busy);
    const dirty: string[] = [];
    for (const { dir, name } of this.worktrees(plan)) if ((await tryGit(dir, ['--no-optional-locks', 'status', '--porcelain']))?.trim()) dirty.push(name);
    const projects = await Promise.all(this.places(plan).map(async (id) => ({ id, ...(await this.project(id)) })));
    const { id: _id, ...first } = projects[0] ?? { id: NO_PROJECT, name: 'Chats' };
    return { ...(blocked ? { blocked } : {}), running, dirty, paused: plan.paused, project: first, projects };
  }

  /**
   * Packed to go: nothing here changes. Its open milestones' worktrees' changes not committed and
   * scratch folders go along as they are (BLG-1447, like a worktree's BLG-1413); `commit` (from an older
   * app) commits them on their branches first. Refused while anything runs in it.
   */
  async pack(id: string, opts: { readonly commit?: boolean; readonly to: string }): Promise<PlanPackage> {
    const plan = this.deps.plans.need(id);
    const c = await this.check(id);
    if (c.blocked) throw new Error(c.blocked);
    if (c.running.length) throw new Error(`${upFirst(c.running.join(', '))} ${c.running.length === 1 ? 'is' : 'are'} at work: pause the plan and let ${c.running.length === 1 ? 'it' : 'them'} finish first`);
    if (opts.commit) for (const w of this.worktrees(plan)) await commitAll(w.dir, `Work in progress, before the plan moved to ${opts.to}`, { orAsBeluga: true }).catch(() => false);
    const carry = await this.carryOut(plan);
    const issues = planIssueIds(plan).flatMap((i) => this.deps.board.get(i) ?? []);
    const git = async (project: string): Promise<{ readonly git?: PlanBranches }> => {
      const root = this.root(project);
      const sent = plan.body && root ? await sendBranches(root, planBranches(plan, issues, project)) : undefined;
      return sent ? { git: sent } : {};
    };
    const [first, ...rest] = this.places(plan);
    const others: Array<{ readonly id: string; readonly project: MoveProject; readonly git?: PlanBranches }> = [];
    for (const id of rest) others.push({ id, project: await this.project(id), ...(await git(id)) });
    const ws = plan.home.startsWith(WS) ? this.deps.controller?.manager.find(plan.home.slice(WS.length)) : undefined;
    return {
      version: 1,
      plan,
      home: { name: ws?.name ?? 'Plan', items: this.history(plan.home) },
      issues,
      files: carryProofFiles(issues),
      project: c.project,
      ...(first ? await git(first) : {}),
      ...(others.length ? { others } : {}),
      ...(carry.length ? { version: 2 as const, carry } : {}),
    };
  }

  /** Each open milestone worktree's changes not committed and scratch folder, as they are. */
  private async carryOut(plan: Plan): Promise<CarriedWork[]> {
    const out: CarriedWork[] = [];
    for (const w of this.worktrees(plan)) {
      // Only a worktree git sees changes in (a missing folder has none to lose).
      const changed = (await tryGit(w.dir, ['--no-optional-locks', 'status', '--porcelain']))?.trim();
      const wip = changed ? await packWip(w.dir) : undefined;
      const scratch = packScratch(w.dir);
      if (!wip && !scratch.files.length) continue;
      out.push({ milestone: w.milestone, project: w.project, ...(wip ? { wip } : {}), ...(scratch.files.length ? { scratch: scratch.files } : {}), ...(scratch.left ? { scratchLeft: scratch.left } : {}) });
    }
    return out;
  }

  /**
   * Landed here in `projectId` (its first project's match; Chats: a plan in no project) and `projects`
   * (each of its projects' ids there → here), paused: its branches, its conversation, its tasks, then the plan.
   * Anything that fails takes back what was done here, so nothing is left half moved.
   */
  async land(pkg: PlanPackage, projectId: string, from: PlanMove, projects: Readonly<Record<string, string>> = {}): Promise<Plan> {
    const ctl = this.deps.controller;
    if (!ctl) throw new Error('Plans need a project folder');
    const there = this.deps.plans.get(pkg.plan.id);
    if (there && !there.movedTo) throw new Error('This plan is here already');
    const plan = fromLegacy(pkg.plan);
    // From an older Beluga only the first project is known here: work in another one lands with it.
    const places = this.places(plan);
    const map = new Map(places.map((p, i) => [p, (i ? projects[p] : undefined) ?? projectId] as const));
    if (projectId === NO_PROJECT ? places.length : [...map.values()].some((p) => !this.root(p))) throw new Error('That project isn’t here');
    const work = [...(pkg.git ? [{ project: projectId, git: pkg.git }] : []), ...(pkg.others ?? []).flatMap((o) => (o.git && map.has(o.id) ? [{ project: map.get(o.id)!, git: o.git }] : []))];
    const made: Array<{ readonly root: string; readonly branches: readonly string[] }> = [];
    let chat: string | undefined;
    let tasks: readonly Issue[] = [];
    let board: string | undefined;
    const boards = new Set(Object.keys(this.deps.board.state().projects));
    const by = this.deps.me();
    try {
      for (const w of work) made.push({ root: this.root(w.project)!, branches: await takeBranches(this.root(w.project)!, w.git) });
      const home = plan.defaultProject ? map.get(plan.defaultProject) : undefined;
      const ws = await ctl.newChat(home ?? NO_PROJECT, pkg.home.name.slice(0, 40), undefined, { quiet: true });
      if (!ws) throw new Error('Couldn’t make the plan’s conversation here');
      chat = ws.id;
      const at = this.now();
      ctl.manager.saveHistory(ws.id, landHistory(pkg.home.items, pkg.plan.home, `${WS}${ws.id}`, from.name, at));
      board = plan.body && boardFor(allTasks(plan.body).flatMap(({ task }) => map.get(task.project ?? '') ?? []), plan.body.title, this.deps.board);
      const on = board ?? projectId;
      const moved = prepareMoved(this.deps.board.state(), pkg.issues, { projectOf: (i) => map.get(i.projectId) ?? projectId, board: on, ...(pkg.issues.length ? this.deps.board.keysFor(on) : { prefix: '', next: 1 }), from: from.name, by, at });
      this.deps.board.putMoved(moved.issues, pkg.files);
      tasks = moved.issues;
      const branches = new Map(work.map((w) => [w.project, w.git.branches] as const));
      const landed = this.deps.plans.adopt(landPlan(plan, { ...(home ? { projectId: home } : {}), projects: map, ...(board ? { board } : {}), home: `${WS}${ws.id}`, ids: moved.ids, branches, from, by }));
      // Kept for each milestone's next agent, in the project it lands in here.
      this.deps.carry.put(landed.id, (pkg.carry ?? []).flatMap((c) => (map.has(c.project) ? [{ ...c, project: map.get(c.project)! }] : [])));
      this.deps.settle(landed.id);
      return this.deps.plans.need(landed.id);
    } catch (err) {
      if (this.deps.plans.get(pkg.plan.id)?.movedFrom) {
        this.deps.plans.remove(pkg.plan.id);
        this.deps.carry.drop(pkg.plan.id);
      }
      this.deps.board.dropMoved(tasks.map((t) => t.id));
      if (chat) await ctl.archive(chat, false, { quiet: true }).catch(() => undefined);
      if (board && isOwnBoard(board) && !boards.has(board)) this.deps.board.removeBoard(board, by);
      for (const m of made) await dropBranches(m.root, m.branches);
      throw err;
    }
  }

  /** The copy runs on `to`: this one is its record from now on, its tasks archived, its conversations and worktrees put away. */
  async done(id: string, to: PlanMove): Promise<Plan> {
    const plan = this.deps.plans.need(id);
    if (plan.movedTo) return plan;
    const by = this.deps.me();
    const after = this.deps.plans.movedAway(id, to, by);
    this.deps.board.movedAway(planIssueIds(plan), to.name, by);
    const ctl = this.deps.controller;
    if (ctl) {
      const put = [plan.home, ...Object.values(plan.runs).flatMap((r) => [...(r.agent ? [r.agent.worktree, ...(r.agent.along ?? []).map((a) => a.worktree)].map((w) => `${WS}${w}`) : []), r.checker ? `${WS}${r.checker}` : ''])].filter((c) => c.startsWith(WS));
      for (const c of new Set(put)) await ctl.retire(c.slice(WS.length)).catch(() => undefined);
    }
    return after;
  }

  /** A landed copy whose move didn't finish (the old one couldn't be put away): taken back off here. */
  async undo(id: string): Promise<void> {
    const plan = this.deps.plans.get(id);
    if (!plan?.movedFrom || plan.movedTo) throw new Error('That plan didn’t move here');
    this.deps.plans.remove(id);
    this.deps.carry.drop(id);
    this.deps.board.dropMoved(planIssueIds(plan));
    if (plan.home.startsWith(WS)) await this.deps.controller?.archive(plan.home.slice(WS.length), false, { quiet: true }).catch(() => undefined);
  }

  // ------------------------------------------------------------------ inside

  /** Every project the plan has to do with, the one it's filed under first. */
  private places(plan: Plan): string[] {
    const first = filedUnder(plan);
    return [...new Set([...(first ? [first] : []), ...planPlaces(plan)])];
  }

  private root(projectId: string): string | undefined {
    return this.deps.store.getState().projects.find((p) => p.id === projectId)?.root || undefined;
  }

  private async project(projectId: string): Promise<{ readonly name: string; readonly origin?: string }> {
    const name = this.deps.store.getState().projects.find((p) => p.id === projectId)?.name ?? 'project';
    const root = this.root(projectId);
    const origin = root ? (await tryGit(root, ['remote', 'get-url', 'origin']))?.trim() : undefined;
    return { name, ...(origin ? { origin } : {}) };
  }

  /** The worktrees of its milestones not passed yet that are here: their folders, what they're called, their milestone and project. */
  private worktrees(plan: Plan): Array<{ readonly dir: string; readonly name: string; readonly milestone: string; readonly project: string }> {
    const m = this.deps.controller?.manager;
    if (!m || !plan.body) return [];
    return plan.body.milestones.flatMap((ms) => {
      const run = plan.runs[ms.id];
      if (!run?.agent || run.passedAt) return [];
      return [run.agent.worktree, ...(run.agent.along ?? []).map((a) => a.worktree)].flatMap((id, i) => {
        const ws = m.find(id);
        if (!ws || ws.archived) return [];
        const where = i ? ` in ${this.deps.store.getState().projects.find((p) => p.id === ws.projectId)?.name ?? 'another project'}` : '';
        return [{ dir: ws.path, name: `“${ms.title}”${where}`, milestone: ms.id, project: ws.projectId }];
      });
    });
  }

  /** What was said in a conversation: saved, and said since. */
  private history(channel: string): LogItem[] {
    if (!channel.startsWith(WS)) return [];
    const saved = this.deps.controller?.manager.loadHistory<LogItem>(channel.slice(WS.length)) ?? [];
    const known = new Set(saved.map((l) => l.id));
    return [...saved, ...this.deps.store.getState().log.filter((l) => l.channel === channel && !known.has(l.id))];
  }
}

const upFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
