import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { MoveTransfers } from '../src/core/move-transfer.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { takeBranches, sendBranches } from '../src/core/plans/move-git.js';
import { Plans } from '../src/core/plans/plans.js';
import { type AwayBrief, type AwayWork, type MilestonePlaces, awayWork } from '../src/core/plans/remote-milestone.js';
import { landHome } from '../src/core/plans/remote-milestone-git.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { LogItem } from '../src/core/store.js';
import { packScratch, packWip } from '../src/core/worktree-carry.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { WorktreePackage } from '../src/core/worktree-move.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-1559: a milestone built on another computer or a factory, its work brought home and merged here. */

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function repo(dir: string, files: Record<string, string> = {}): void {
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 'Tess');
  sh(dir, 'config', 'core.autocrlf', 'false');
  for (const [f, text] of Object.entries({ 'shared.txt': 'one\ntwo\n', ...files })) writeFileSync(path.join(dir, f), text);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', 'init');
}

/** The other computer's daemon, as far as a milestone there needs it: real git in its own clone. */
class There {
  readonly root: string;
  readonly made = new Map<string, { readonly dir: string; readonly branch: string }>();
  readonly prompts: Array<{ readonly prompt: string; readonly channel: string }> = [];
  readonly archived: string[] = [];
  busy = false;
  dropOnce = false;
  private readonly incoming = new MoveTransfers();
  private readonly out = new MoveTransfers();

  constructor(readonly base: string) {
    this.root = path.join(base, 'there');
    repo(this.root);
  }

  dir(id: string): string {
    return this.made.get(id)!.dir;
  }

  async call(method: string, ...args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'workspaces.moveReceive':
        return this.incoming.receive(args[0] as string, args[1] as number, args[2] as number, args[3] as string);
      case 'workspaces.moveLand': {
        const pkg = this.incoming.take(args[0] as string) as WorktreePackage;
        await takeBranches(this.root, pkg.git, { force: true });
        const id = `there-${this.made.size + 1}`;
        const dir = path.join(this.base, id);
        sh(this.root, 'worktree', 'add', '-q', dir, pkg.ws.branch);
        this.made.set(id, { dir, branch: pkg.ws.branch });
        return id;
      }
      case 'session.submit':
        this.prompts.push({ prompt: args[0] as string, channel: (args[1] as { channel: string }).channel });
        return undefined;
      case 'workspaces.moveCheck':
        return { busy: this.busy };
      case 'workspaces.movePack': {
        const { dir, branch } = this.made.get(args[0] as string)!;
        const wip = await packWip(dir);
        const scratch = packScratch(dir);
        const git = await sendBranches(this.root, [branch]);
        const history = [{ id: 'h1', type: 'chat', channel: `ws:${args[0]}`, text: 'Did the auth task.' }];
        return this.out.send({ version: 2, ws: { name: 'BLG-1 Safe payments', branch }, history, git, project: { name: 'app' }, ...(wip ? { wip } : {}), ...(scratch.files.length ? { scratch: scratch.files } : {}) });
      }
      case 'workspaces.moveChunk':
        if (this.dropOnce) {
          this.dropOnce = false;
          throw new Error('The link to build-box dropped');
        }
        return this.out.chunk(args[0] as string, args[1] as number);
      case 'workspaces.moveDone':
        this.archived.push(args[0] as string);
        return undefined;
      default:
        throw new Error(`no ${method}`);
    }
  }
}

function gitSetup(files: Record<string, string> = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-spread-'));
  const here = path.join(base, 'here');
  repo(here, files);
  sh(here, 'checkout', '-q', '-b', 'plan/p');
  writeFileSync(path.join(here, 'plan.txt'), 'c1\n');
  sh(here, 'add', '.');
  sh(here, 'commit', '-qm', 'C1 on the plan');
  sh(here, 'checkout', '-q', 'main');
  const there = new There(base);
  let online = true;
  const made: string[] = [];
  const histories = new Map<string, LogItem[]>();
  const work = awayWork({
    link: (_id, fn) => (online ? fn(there) : Promise.reject(new Error('build-box is offline'))),
    readyThere: async () => 'p-there',
    project: () => ({ root: here, name: 'app' }),
    hereName: () => 'Kayra’s MacBook',
    makeWorktree: async (_p, name, branch) => {
      const id = `here-${made.length + 1}`;
      const dir = path.join(base, id);
      sh(here, 'worktree', 'add', '-q', dir, branch);
      made.push(id);
      return { id, path: dir };
    },
    dropWorktree: async (id) => {
      sh(here, 'worktree', 'remove', '--force', path.join(base, id));
      made.splice(made.indexOf(id), 1);
    },
    saveHistory: (id, items) => histories.set(id, items),
  });
  const place = { id: 'bb', name: 'build-box', online: true };
  const brief: AwayBrief = { project: 'api', name: 'BLG-1 Safe payments', branch: 'beluga/blg-1-safe-payments', base: 'plan/p', prompt: 'Build Safe payments.', tasks: ['auth'], issues: ['i1'] };
  return { base, here, there, work, place, brief, made, histories, setOnline: (v: boolean) => (online = v) };
}

const commitThere = (dir: string, file: string, text: string, author = 'Ada Lovelace <ada@example.com>'): void => {
  writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '.');
  sh(dir, '-c', 'user.name=Tess', '-c', 'user.email=t@t', 'commit', '-qm', `work on ${file}`, `--author=${author}`);
};

describe('a milestone built on another computer: out and home (BLG-1559)', () => {
  it('gets the plan’s branch as it is then, and starts its agent there with the brief', async () => {
    const t = gitSetup();
    const c1 = sh(t.here, 'rev-parse', 'plan/p');
    const ws = await t.work.out(t.place, t.brief);
    expect(sh(t.there.root, 'rev-parse', 'beluga/blg-1-safe-payments')).toBe(c1);
    expect(t.there.prompts).toEqual([{ prompt: 'Build Safe payments.', channel: `ws:${ws}` }]);
    // The plan's branch moves on here: what went there stays as it was then.
    sh(t.here, 'checkout', '-q', 'plan/p');
    writeFileSync(path.join(t.here, 'later.txt'), 'c2\n');
    sh(t.here, 'add', '.');
    sh(t.here, 'commit', '-qm', 'C2');
    expect(sh(t.there.root, 'rev-parse', 'beluga/blg-1-safe-payments')).toBe(c1);
  });

  it('comes home whole: commits keep their authors, changes not committed arrive, scratch files and proof open here, its conversation says where it ran', async () => {
    const t = gitSetup();
    const ws = await t.work.out(t.place, t.brief);
    const dir = t.there.dir(ws);
    commitThere(dir, 'auth.ts', 'export const auth = 1;\n');
    writeFileSync(path.join(dir, 'shared.txt'), 'one\ntwo\nthree\n');
    mkdirSync(path.join(dir, '.beluga/scratch'), { recursive: true });
    writeFileSync(path.join(dir, '.beluga/scratch/proof-auth.md'), '# Auth\n401 without a session: ok\n');
    writeFileSync(path.join(dir, '.beluga/scratch/.env'), 'KEY=secret\n');
    const landed = await t.work.home(t.place, { place: 'bb', name: 'build-box', state: 'working', worktree: ws, branch: 'beluga/blg-1-safe-payments', at: 0 }, 'api', 'plan/p');
    expect(sh(t.here, 'log', '-1', '--format=%an <%ae>|%s', 'beluga/blg-1-safe-payments')).toBe('Ada Lovelace <ada@example.com>|work on auth.ts');
    const home = path.join(t.base, landed.worktree);
    expect(readFileSync(path.join(home, 'shared.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(sh(home, 'status', '--porcelain')).toContain('shared.txt');
    expect(readFileSync(path.join(home, '.beluga/scratch/proof-auth.md'), 'utf8')).toContain('401 without a session');
    expect(existsSync(path.join(home, '.beluga/scratch/.env'))).toBe(false);
    const history = t.histories.get(landed.worktree)!;
    expect(history[0]).toMatchObject({ id: 'h1', channel: `ws:${landed.worktree}` });
    expect(history.at(-1)!).toMatchObject({ type: 'system' });
    expect((history.at(-1) as { text: string }).text).toMatch(/^Built on build-box/);
    expect(landed.formOnly).toEqual([]);
  });

  it('changes not committed that no longer apply are kept as a patch in its scratch folder', async () => {
    const t = gitSetup();
    const ws = await t.work.out(t.place, t.brief);
    commitThere(t.there.dir(ws), 'auth.ts', 'x\n');
    const sent = (await t.there.call('workspaces.movePack', ws, { to: 'here', snapshot: true })) as { token: string };
    const pkg = JSON.parse((await t.there.call('workspaces.moveChunk', sent.token, 0)) as string) as WorktreePackage;
    const stale = Buffer.from('diff --git a/gone.txt b/gone.txt\n--- a/gone.txt\n+++ b/gone.txt\n@@ -1 +1 @@\n-was\n+now\n').toString('base64');
    const landed = await landHome({ root: t.here, makeWorktree: async (_n, branch) => (sh(t.here, 'worktree', 'add', '-q', path.join(t.base, 'stale'), branch), { id: 'stale', path: path.join(t.base, 'stale') }), dropWorktree: async () => undefined, saveHistory: () => undefined }, { ...pkg, wip: stale }, 'build-box');
    expect(landed.said).toContain('kept as .beluga/scratch/carried-changes.patch');
    expect(readFileSync(path.join(t.base, 'stale/.beluga/scratch/carried-changes.patch'), 'utf8')).toContain('gone.txt');
  });

  it('a link that drops halfway leaves nothing half here, and the next try finishes', async () => {
    const t = gitSetup();
    const ws = await t.work.out(t.place, t.brief);
    commitThere(t.there.dir(ws), 'auth.ts', 'x\n');
    sh(t.here, 'branch', '-D', 'beluga/blg-1-safe-payments');
    const away = { place: 'bb', name: 'build-box', state: 'working' as const, worktree: ws, branch: 'beluga/blg-1-safe-payments', at: 0 };
    t.there.dropOnce = true;
    await expect(t.work.home(t.place, away, 'api', 'plan/p')).rejects.toThrow(/dropped/);
    expect(sh(t.here, 'branch', '--list', 'beluga/blg-1-safe-payments')).toBe('');
    expect(t.made).toEqual([]);
    const landed = await t.work.home(t.place, away, 'api', 'plan/p');
    expect(t.made).toEqual([landed.worktree]);
    expect(sh(t.here, 'log', '-1', '--format=%s', 'beluga/blg-1-safe-payments')).toBe('work on auth.ts');
    // Archived there only when asked (after the merge here: the pilot test below).
    expect(t.there.archived).toEqual([]);
    await t.work.archive(t.place, ws);
    expect(t.there.archived).toEqual([ws]);
  });

  it('two systems: line endings only, or a lockfile rewritten without a real change, are listed for the check; a real change is not', async () => {
    const lock = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' } } }, null, 2);
    const t = gitSetup({ 'package-lock.json': `${lock}\n`, 'real.txt': 'a\n' });
    sh(t.here, 'branch', '-f', 'plan/p', 'main');
    const ws = await t.work.out(t.place, t.brief);
    const dir = t.there.dir(ws);
    writeFileSync(path.join(dir, 'shared.txt'), 'one\r\ntwo\r\n');
    writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, name: 'app', packages: { '': { name: 'app' } } }, null, 4));
    writeFileSync(path.join(dir, 'real.txt'), 'b\n');
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-qm', 'on Linux');
    const landed = await t.work.home(t.place, { place: 'bb', name: 'build-box', state: 'working', worktree: ws, branch: 'beluga/blg-1-safe-payments', at: 0 }, 'api', 'plan/p');
    expect([...landed.formOnly].sort()).toEqual(['package-lock.json', 'shared.txt']);
  });

  it('file names that differ only by case are refused, naming them', async () => {
    const t = gitSetup();
    const ws = await t.work.out(t.place, t.brief);
    const dir = t.there.dir(ws);
    commitThere(dir, 'README.md', 'a\n');
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'b\n' }).toString().trim();
    sh(dir, 'update-index', '--add', '--cacheinfo', `100644,${blob},readme.md`);
    sh(dir, 'commit', '-qm', 'both');
    const landed = await t.work.home(t.place, { place: 'bb', name: 'build-box', state: 'working', worktree: ws, branch: 'beluga/blg-1-safe-payments', at: 0 }, 'api', 'plan/p');
    expect(landed.clashes).toEqual(['README.md and readme.md']);
    expect(t.made).toEqual([]);
  });
});

// ---------------------------------------------------------------- the pilot: one milestone there, one here

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `beluga/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;

const BODY: BodyInput = {
  title: 'Payments',
  goal: 'Take card payments safely.',
  milestones: [
    { id: 'safe', title: 'Safe payments', criteria: ['Nobody pays twice'], runsOn: 'build-box', agent: { runtime: 'local', label: 'Local model', model: 'http://bb:11434/qwen3' }, tasks: [{ id: 'auth', title: 'Auth on payment routes' }, { id: 'hooks', title: 'Idempotent webhooks' }] },
    { id: 'admin', title: 'Admin page', criteria: ['drawn'], dependsOn: [], tasks: [{ id: 'page', title: 'Admin page' }] },
  ],
};

function pilotSetup() {
  const store = new Store(initialState('room'));
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  store.dispatch({ type: 'projects', projects: [{ id: 'api', name: 'bob-api', root: '/tmp/bob-api', base: 'main', workspaces: [ws('main', 'api', 'bob-api', 'chat', { askOnly: true } as Partial<Workspace>)] } as Project] });
  const made: string[] = [];
  let n = 0;
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string) => {
      made.push(name);
      const w = ws(`w${++n}`, projectId, name);
      add(w);
      return w;
    },
  } as unknown as WorkspaceController;
  const asked: Array<{ prompt: string; channel: string }> = [];
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const box = { online: false, busy: false, briefs: [] as AwayBrief[], archived: [] as string[], homes: 0 };
  const places: MilestonePlaces = {
    resolve: (r) => (r === 'here' ? 'here' : r === 'build-box' || r === 'bb' ? { id: 'bb', name: 'build-box', online: box.online } : undefined),
    names: () => ['here', 'best', 'build-box'],
    hereName: () => 'Kayra’s MacBook',
  };
  const work: AwayWork = {
    out: async (_p, b) => (box.briefs.push(b), 'there-1'),
    busy: async () => {
      if (!box.online) throw new Error('offline');
      return box.busy;
    },
    home: async () => {
      box.homes++;
      const w = ws('home-1', 'api', 'safe-home', 'worktree', { branch: 'beluga/blg-1-safe-payments' } as Partial<Workspace>);
      add(w);
      return { worktree: 'home-1', said: 'brought it home from build-box with its branch', formOnly: ['package-lock.json'] };
    },
    archive: async (_p, id) => void box.archived.push(id),
  };
  const pw = new PlansWork({ store, plans, board: boardWork, controller, git: null, askClaude: (prompt, channel) => (asked.push({ prompt, channel }), `ask-${asked.length}`), intend: () => undefined, delayMs: 0, away: { places, work, pollMs: 0 } });
  const plan = plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'gated' }, boardWork.myClaude());
  plans.setMaxParallel(plan.id, 3, boardWork.me());
  pw.forRun('ws:main', 'p-me')!.tools!.write(BODY);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      pw.pilot.schedule();
      await tick(5);
    }
  };
  const run = () => plans.need(plan.id).runs;
  const notes = () => plans.need(plan.id).activity.map((a) => a.text);
  const issue = (title: string) => store.getState().board.issues.find((i) => i.title === title)!;
  return { store, plans, pw, plan, made, asked, box, settle, run, notes, issue, me: boardWork.me() };
}

describe('a plan with one milestone on build-box and one here (BLG-1559)', () => {
  it('while build-box is offline its milestone waits, the rest goes on; back, it starts there with its builder and the brief', async () => {
    const t = pilotSetup();
    t.pw.approve(t.plan.id);
    await t.settle();
    expect(t.made).toEqual([expect.stringMatching(/admin-page/)]);
    expect(t.run().safe?.away).toMatchObject({ state: 'waiting', name: 'build-box' });
    expect(t.run().safe?.agent).toBeUndefined();
    expect(t.notes().some((x) => x.startsWith('“Safe payments” waits for build-box'))).toBe(true);
    expect(t.notes().some((x) => x.includes('went quiet') || x.startsWith('Stuck on'))).toBe(false);
    t.box.online = true;
    await t.settle();
    expect(t.box.briefs).toHaveLength(1);
    const brief = t.box.briefs[0]!;
    expect(brief.agent).toEqual({ runtime: 'local', label: 'Local model', model: 'http://bb:11434/qwen3' });
    expect(brief.tasks).toEqual(['auth', 'hooks']);
    expect(brief.prompt).toContain('This milestone runs on build-box');
    expect(t.run().safe?.away).toMatchObject({ state: 'working', worktree: 'there-1' });
    expect(t.issue('Auth on payment routes').status).toBe('in_progress');
    // Still only the one local worktree: Safe payments has none here.
    expect(t.made).toHaveLength(1);
  });

  it('its work comes home once its agent there ends its turn; it is checked here, and the worktree there goes only after it passed here', async () => {
    const t = pilotSetup();
    t.box.online = true;
    t.pw.approve(t.plan.id);
    await t.settle();
    // Not seen at work yet: nothing comes home.
    expect(t.box.homes).toBe(0);
    t.box.busy = true;
    await t.settle();
    expect(t.run().safe?.away?.ran).toBe(true);
    // Offline while at work: it waits, nothing is lost or stuck.
    t.box.online = false;
    await t.settle();
    expect(t.run().safe?.away).toMatchObject({ state: 'working', offline: true });
    t.box.online = true;
    t.box.busy = false;
    await t.settle();
    expect(t.box.homes).toBe(1);
    expect(t.run().safe?.away).toMatchObject({ state: 'home', home: 'home-1', formOnly: ['package-lock.json'] });
    expect(t.run().safe?.agent?.worktree).toBe('home-1');
    expect(t.issue('Auth on payment routes').status).toBe('in_review');
    expect(t.issue('Idempotent webhooks').status).toBe('in_review');
    const check = t.asked.find((a) => a.prompt.includes('## Built on build-box'));
    expect(check?.prompt).toContain('package-lock.json');
    // Checked here, not passed yet: the worktree on build-box stays.
    expect(t.box.archived).toEqual([]);
    t.pw.pilot.pass(t.plan.id, 'safe', t.me);
    await t.settle();
    expect(t.box.archived).toEqual(['there-1']);
    expect(t.run().safe?.away?.archived).toBe(true);
  });

  it('a plan that sets nothing per milestone runs as before', async () => {
    const t = pilotSetup();
    t.pw.forRun('ws:main', 'p-me')!.tools!.write({ ...BODY, milestones: BODY.milestones.map(({ runsOn: _r, ...m }) => ({ ...m, runsOn: 'here' })) });
    t.pw.approve(t.plan.id);
    await t.settle();
    expect(t.made).toHaveLength(2);
    expect(t.run().safe?.away).toBeUndefined();
    expect(t.box.briefs).toEqual([]);
  });
});
