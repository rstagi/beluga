import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * A project shared only on Plastic, from start to merge: added, a task's worktree made,
 * merged into main, Check In offered, the task Done and on the phone, with gh never run.
 */

// gh (or its stand-in) is written down and fails as if missing; every other program runs for real.
const ghRan = vi.hoisted(() => {
  // Tests run with their own OS home: git's commits here need a name.
  for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(process.env, { [`GIT_${who}_NAME`]: 'Tess', [`GIT_${who}_EMAIL`]: 't@example.com' });
  return [] as string[][];
});
vi.mock('node:child_process', async (importReal) => {
  const real = await importReal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const isGh = (cmd: string): boolean => /^gh(\.exe)?$/i.test(path.basename(cmd)) || cmd === process.env.BELUGA_GH;
  const missing = (cmd: string) => Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
  const execFile = (cmd: string, ...rest: unknown[]): unknown => {
    if (!isGh(cmd)) return (real.execFile as (...a: unknown[]) => unknown)(cmd, ...rest);
    ghRan.push([cmd, ...((Array.isArray(rest[0]) ? rest[0] : []) as string[])]);
    const done = rest.find((r): r is (err: Error) => void => typeof r === 'function');
    queueMicrotask(() => done?.(missing(cmd)));
    return { on: () => undefined, kill: () => undefined };
  };
  const realP = (real.execFile as unknown as Record<symbol, (...a: unknown[]) => Promise<unknown>>)[promisify.custom]!;
  Object.assign(execFile, { [promisify.custom]: (cmd: string, ...rest: unknown[]) => (isGh(cmd) ? (ghRan.push([cmd]), Promise.reject(missing(cmd))) : realP(cmd, ...rest)) });
  const spawn = (cmd: string, ...rest: unknown[]): unknown => {
    if (isGh(cmd)) ghRan.push([cmd]);
    return (real.spawn as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  return { ...real, default: { ...real, execFile, spawn }, execFile, spawn };
});

const { execFileSync } = await import('node:child_process');
const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { onPlastic } = await import('../src/core/main-sync.js');
const { branchState, onGitHub, pushMainStep } = await import('../src/core/branch-state.js');
const { findPr, forgetGh, listPrs } = await import('../src/workspaces/pr.js');
const { reviewPrFor } = await import('../src/core/board/review-pr.js');
const { plasticCheckin } = await import('../src/workspaces/plastic.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');
const { tasksView, taskPageView } = await import('../src/companion/views.js');
const { TasksView } = await import('../src/companion/protocol.js');

const { gitEnv } = await import('../src/workspaces/git.js');
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe', env: { ...process.env, ...gitEnv(cwd) } }).toString().trim();

// One project for the whole story, each step's real git done once in a hook (a test here only looks, so a retry sees the same).
describe('a project shared only on Plastic', () => {
  let base: string;
  let root: string;
  let mgr: InstanceType<typeof WorkspaceManager>;
  let tree: Awaited<ReturnType<InstanceType<typeof WorkspaceManager>['createWorktree']>>;
  let addedPlastic: unknown;
  const project = () => mgr.list.find((p) => p.root === root)!;
  const live = () => project().workspaces.find((w) => w.id === tree.id)!;

  beforeAll(async () => {
    ghRan.length = 0;
    forgetGh();
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-only-')));
    root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    writeFileSync(path.join(root, '.plastic', 'plastic.workspace'), 'game\n');
    writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
    // Added in one step (projects.add): its git is kept in Beluga's folder.
    const ws = new WorkspaceStore(path.join(base, 'home'));
    ws.saveConfig({ roots: [], projects: [], hidden: [] });
    mgr = new WorkspaceManager(ws);
    mgr.addProject(await mgr.setUpSideGit(root));
    await mgr.refresh();
    addedPlastic = project().plastic;
    // A task's worktree, with one commit of its agent's.
    tree = await mgr.createWorktree(project().id, 'ABC-1 Jump higher');
    writeFileSync(path.join(tree.path, 'Jump.cs'), 'class Jump {}\n');
    git(tree.path, 'add', '.');
    git(tree.path, 'commit', '-qm', 'Jump higher');
    await mgr.refresh();
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('is added with its git kept aside, and the project list sees it as on Plastic', () => {
    expect(addedPlastic).toMatchObject({ toCheckIn: 0 });
    expect(onPlastic(project())).toBe(true);
  });

  it('runs a task in its own worktree, one Plastic level, offering merge and a Plastic review, never a pull request', () => {
    expect(tree.branch).not.toContain('/');
    const state = { projects: mgr.list, gh: true, prs: {}, conflicts: {} };
    expect(onGitHub(state, live())).toBe(false);
    // The branch control (Mac and phone) offers merge and a Plastic review, never a pull request.
    expect(branchState(state, live())!.steps.map((s) => s.id)).toEqual(['merge', 'plastic_review', 'land_on']);
  });

  describe('merged into main', () => {
    let merged: unknown;
    beforeAll(async () => {
      merged = await mgr.mergeBranchIntoMain(project().id, tree.branch!);
    });

    it('lands on main, and Push main is Check In', () => {
      expect(merged).toMatchObject({ ok: true });
      expect(git(root, 'log', '-1', '--format=%s', 'main')).toMatch(/Jump higher|Merge/);
      // Main now has a commit Plastic lacks: Push main is Check In.
      expect(project().plastic?.toCheckIn).toBeGreaterThan(0);
      expect(pushMainStep(project().sync!, 'main', project().plastic)).toMatchObject({ step: { id: 'push_main', label: 'Check In main to Plastic' } });
    });

    it("on the board asks for no draft PR on In Review, is Done when its worktree merges, and shows so on the phone", () => {
      const store = new Store(initialState('room'));
      store.dispatch({ type: 'projects', projects: mgr.list });
      const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
      const work = new BoardWork({ store, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
      const task = board.create({ projectId: project().id, title: 'Jump higher', status: 'in_progress' }, work.me());
      board.linkWorktree(task.key, tree.id, { branch: tree.branch, name: tree.name }, work.me());
      const inReview = board.update(task.key, { status: 'in_review' }, work.me());
      expect(reviewPrFor({ ...store.getState(), prefs: { ...store.getState().prefs, prOnReview: true }, gh: true }, inReview, 'in_progress')).toBeUndefined();
      const phoneBefore = TasksView.parse(tasksView(store.getState()));
      expect(phoneBefore.projects.find((p) => p.id === project().id)?.groups.find((g) => g.status === 'in_review')?.tasks.map((t) => t.key)).toEqual([task.key]);
      board.worktreeMerged(tree.id);
      expect(board.need(task.key).status).toBe('done');
      const phone = TasksView.parse(tasksView(store.getState()));
      expect(phone.projects.find((p) => p.id === project().id)?.groups.find((g) => g.status === 'done')?.tasks.map((t) => t.key)).toEqual([task.key]);
      expect(taskPageView(store.getState(), task.id)).toMatchObject({ key: task.key, status: 'done' });
      work.stop();
    });

    describe('checked in', () => {
      const sent: string[] = [];
      let checkin: unknown;
      beforeAll(async () => {
        const cm = async (_cwd: string, args: readonly string[], input?: string): Promise<string> => {
          if (args[0] === 'checkin') sent.push(...(input ?? '').split('\n'));
          return args[0] === 'status' ? '/main@game@cloud (cs:5 - head)\n' : 'Created changeset cs:6@game@cloud';
        };
        checkin = await plasticCheckin(root, 'main', '/main', cm);
      });

      it("sends the task's work to Plastic's /main, and nothing else", () => {
        expect(checkin).toMatchObject({ kind: 'pushed' });
        expect(sent.map((f) => path.basename(f))).toEqual(['Jump.cs']);
      });

      it("never asks gh, and nothing of git's is written into the Plastic workspace", async () => {
        // PR polling and the Done sweep find nothing, without asking gh.
        expect(await findPr(root, tree.branch!)).toBeUndefined();
        expect(await listPrs(root)).toEqual({ prs: new Map(), full: false });
        expect(ghRan).toEqual([]);
        expect(readdirSync(root).sort()).toEqual(['.plastic', 'Jump.cs', 'Main.cs']);
      });
    });
  });
});

describe('a Plastic workspace whose git has a remote main doesn’t track', () => {
  it('keeps its git: its tasks can’t move to Plastic', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-remote-')));
    try {
      const root = path.join(base, 'game');
      mkdirSync(path.join(root, '.plastic'), { recursive: true });
      writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', 'Main.cs');
      git(root, 'commit', '-qm', 'first');
      git(root, 'remote', 'add', 'origin', 'https://example.com/team/game.git');
      const store = new WorkspaceStore(path.join(base, 'home'));
      store.saveConfig({ roots: [], projects: [], hidden: [] });
      const mgr = new WorkspaceManager(store);
      mgr.addProject(root);
      await mgr.refresh();
      const project = mgr.list.find((p) => p.root === root)!;
      expect(onPlastic(project)).toBe(true);
      await expect(mgr.setTasksUse(project.id, 'plastic')).rejects.toThrow();
      expect(readdirSync(root)).toContain('.git');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
