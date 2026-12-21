import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm } from './fake-cm.js';
import { waitFor } from './helpers.js';

/**
 * A Plastic project with no git (Plastic mode), from add to Done: each task a Plastic workspace on
 * its own branch, merged on the server, continued on another computer and forked by a friend, with
 * a fake cm and never git or gh.
 */

// git and gh are written down if anything runs them (nothing should).
const ran = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async (importReal) => {
  const real = await importReal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const watched = (cmd: string): boolean => /^(git|gh)(\.exe)?$/i.test(path.basename(String(cmd)));
  const execFile = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.execFile as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  const realP = (real.execFile as unknown as Record<symbol, (...a: unknown[]) => Promise<unknown>>)[promisify.custom]!;
  Object.assign(execFile, { [promisify.custom]: (cmd: string, ...rest: unknown[]) => (watched(cmd) && ran.push(cmd), realP(cmd, ...rest)) });
  const spawn = (cmd: string, ...rest: unknown[]): unknown => {
    if (watched(cmd)) ran.push(cmd);
    return (real.spawn as (...a: unknown[]) => unknown)(cmd, ...rest);
  };
  return { ...real, default: { ...real, execFile, spawn }, execFile, spawn };
});
// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

// Never read the developer's real ~/.claude: a fake Claude Code home for this file.
const CLAUDE_HOME = mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-claude-'));
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
afterAll(() => rmSync(CLAUDE_HOME, { recursive: true, force: true }));

const { encodeProjectDir } = await import('../src/agent/runtime/claude/claude-sessions.js');
const { otherTools } = await import('../src/agent/other-tools.js');
const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { isPlasticProject } = await import('../src/workspaces/discovery.js');
const { branchState, boardOptions } = await import('../src/core/branch-state.js');
const { reviewMerge } = await import('../src/workspaces/merge-review.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');
const { worktreeMover } = await import('../src/core/worktree-move.js');
const { continueOn } = await import('../src/machines/move.js');
const { API } = await import('../src/ipc/api.js');
const { packFork, placeFork, unpackFork } = await import('../src/core/friend-share/fork.js');
const { WorkspaceController } = await import('../src/core/workspace-controller.js');
const { ShareService } = await import('../src/core/shares.js');
type WorkspaceController = import('../src/core/workspace-controller.js').WorkspaceController;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REP = 'Cloud Repositories/game@team@example.com';

describe('a Plastic-mode project (no git)', () => {
  it('only a folder with .plastic and no .git, outside Beluga’s own folders, is one', () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-kind-')));
    dirs.push(base);
    const at = (...p: string[]): string => {
      const dir = path.join(base, ...p);
      mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      return dir;
    };
    expect(isPlasticProject(at('game'))).toBe(true);
    const both = at('both');
    mkdirSync(path.join(both, '.git'));
    expect(isPlasticProject(both)).toBe(false);
    expect(isPlasticProject(at('.beluga', 'workspaces', 'task'))).toBe(false);
    expect(isPlasticProject(path.join(base, 'none'))).toBe(false);
  });

  it('is added, makes a task on a child branch, merges it on the server, its board task is Done, and its tasks go to a laptop or a friend', async () => {
    ran.length = 0;
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-native-')));
    dirs.push(base);
    const root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');

    // What the server knows: the task's changesets, and whether its branch is merged.
    let checkedIn: string[] = [];
    let merged = false;
    const { cm, calls } = fakeCm((args, cwd) => {
      // After the merge the server's /main is at cs:9; the main folder is still on cs:7 until cm update.
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - ${merged ? 'head:9' : 'head'})\n` : `/main/beluga-jump-higher@${REP} (cs:7 - head)\n`;
      if (args[0] === 'status') return 'STATUS 7 game\n';
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args.some((a) => a.startsWith('--format=cs:'))) return /beluga-jump-higher/.test(args[2]!) ? checkedIn.map((n) => `cs:${n} 2026-12-06T02:18:08 kay Jump higher`).join('\n') : '';
      if (args[0] === 'find') return /beluga-jump-higher/.test(args[2]!) ? checkedIn.join('\n') : '';
      if (args[0] === 'diff' && args.includes('--integration')) return merged ? '' : 'C|"Jump.cs"\n';
      if (args[0] === 'merge' && args.includes('--merge')) {
        merged = true;
        return `Created changeset cs:9@/main@${REP} (mount:'/')\n`;
      }
      if (args[0] === 'merge') return 'The file /Jump.cs#cs:8 was added on source and will be added as result of the merge\n';
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');

    // Added as it is: no git anywhere, the main folder's branch read from cm.
    expect(await mgr.plasticCantAdd(root)).toBeUndefined();
    mgr.addProject(root);
    await mgr.refresh();
    const project = () => mgr.list.find((p) => p.root === root)!;
    expect(project().plastic).toMatchObject({ native: true, branch: '/main', toCheckIn: 0 });
    expect(project().base).toBe('/main');

    // Git worktrees can't come in while a task is open (Project Settings › Tasks use).
    const task = await mgr.createWorktree(project().id, 'Jump higher');
    expect(task).toMatchObject({ branch: '/main/beluga-jump-higher', base: '/main', plasticTask: { rep: REP, baseCs: 7 } });
    expect(existsSync(path.join(task.path, '.plastic'))).toBe(true);
    const gitBefore = ran.length;
    await expect(mgr.setTasksUse(project().id, 'git')).rejects.toThrow();
    // Choosing Git worktrees asks once if there is a git, before anything else (B2-116): the only start of git here.
    expect(ran.splice(gitBefore)).toEqual(['git']);

    // Its agent checked in once: one changeset ahead, Merge leads (a Plastic review when its board says so).
    writeFileSync(path.join(task.path, 'Jump.cs'), 'class Jump {}\n');
    checkedIn = ['8'];
    await mgr.checkPlastic(project().id);
    await mgr.refresh();
    const live = () => project().workspaces.find((w) => w.id === task.id)!;
    expect(live().status).toMatchObject({ ahead: 1, changed: 0 });
    const state = { projects: mgr.list, gh: true, prs: {}, conflicts: {} };
    expect(branchState(state, live())!.steps.map((s) => s.id)).toEqual(['merge', 'plastic_review', 'land_on']);
    const review = boardOptions({ projects: { [project().id]: { plasticFinish: 'review' } } }, live());
    expect(branchState(state, live(), review)!.steps.map((s) => s.id)).toEqual(['plastic_review', 'merge', 'land_on']);
    // Under review with nothing on its branch (rewound to its start): no Merge is offered.
    const rewound = { ...live(), plasticReview: { id: 12, branch: live().branch!, head: 'x' }, status: { ...live().status!, ahead: 0, changed: 0 } };
    expect(branchState(state, rewound)).toMatchObject({ kind: 'clean', steps: [] });
    expect(branchState(state, { ...rewound, status: { ...rewound.status, ahead: 1 } })!.steps[0]!.id).toBe('merge');
    expect(branchState(state, { ...rewound, status: { ...rewound.status, changed: 1 } })!.steps.map((s) => s.id)).toEqual(['commit']);

    // The merge sheet: on Plastic, into the branch it began from.
    const sheet = reviewMerge(await mgr.mergePreview(task.id));
    expect(sheet).toMatchObject({ canMerge: true, confirm: 'Merge into /main' });

    const boardStore = new Store(initialState('room'));
    boardStore.dispatch({ type: 'projects', projects: mgr.list });
    const board = new Board({ store: boardStore, dir: null, projectName: (id) => boardStore.getState().projects.find((p) => p.id === id)?.name });
    const work = new BoardWork({ store: boardStore, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const issue = board.create({ projectId: project().id, title: 'Jump higher', status: 'in_progress' }, work.me());
    board.linkWorktree(issue.key, task.id, { branch: task.branch, name: task.name }, work.me());
    board.worktreeInReview(task.id);
    expect(board.need(issue.key).status).toBe('in_review');

    expect(await mgr.merge(task.id, `${issue.key} ${issue.title}`)).toMatchObject({ ok: true, mainFolder: { kind: 'updated' } });
    const merge = calls.find((c) => c.args.includes('--merge'))!.args;
    expect(merge.slice(0, 3)).toEqual(['merge', 'br:/main/beluga-jump-higher', '--to=br:/main']);
    expect(merge).toContain(`-c=Merge /beluga-jump-higher into /main: ${issue.key} Jump higher`);
    // The main folder was on /main with nothing pending: it follows.
    expect(calls.some((c) => c.cwd === root && c.args[0] === 'update')).toBe(true);
    expect(live().status?.landed).toBe(true);
    expect(branchState({ ...state, projects: mgr.list }, live())).toMatchObject({ kind: 'merged' });
    board.worktreeMerged(task.id);
    expect(board.need(issue.key).status).toBe('done');
    work.stop();

    // A fork starts under /main at the task's changeset; a message's restore point is that changeset,
    // and going back to it is refused now that the task landed (a rewind can't take a merge back).
    const forked = await mgr.fork(task.id, 'Try another way');
    expect(forked).toMatchObject({ branch: '/main/beluga-try-another-way', base: '/main', forkedFrom: task.id, plasticTask: { rep: REP, baseCs: 7 } });
    expect(calls.find((c) => c.args[0] === 'branch' && c.args[2] === 'br:/main/beluga-try-another-way')!.args).toContain('--changeset=cs:7');
    await mgr.markPoint(task.id, 'req-1');
    expect(mgr.plasticPoint(task.id, 'req-1')).toBe(7);
    await expect(mgr.rewindPlasticTask(task.id, 7)).rejects.toThrow(/merged already/);
    expect(calls.some((c) => c.cwd === task.path && c.args[0] === 'changeset')).toBe(false);

    // The same project on a laptop, found by its repository, never by git.
    const laptopRoot = path.join(base, 'laptop', 'game');
    mkdirSync(path.join(laptopRoot, '.plastic'), { recursive: true });
    const there = fakeCm((args) => {
      if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:9 - head)\n`;
      if (args[0] === 'status') return 'STATUS 9 game\n';
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args[1] === 'branch') return '/main/beluga-try-another-way\n';
      if (args[0] === 'find') return '8\n';
      return '';
    });
    const laptopStore = new WorkspaceStore(path.join(base, 'laptop-home'));
    laptopStore.saveConfig({ roots: [], projects: [], hidden: [] });
    const laptop = new WorkspaceManager(laptopStore);
    laptop.cm = there.cm;
    laptop.plasticIgnore = path.join(base, 'laptop-ignore.conf');
    laptop.addProject(laptopRoot);
    await laptop.refresh();
    const there1 = () => laptop.list.find((p) => p.root === laptopRoot)!;
    expect(await mgr.remoteOf(project().id)).toBe(`plastic:${REP}`);
    expect((await laptop.projectForRemote(`plastic:${REP}`))?.id).toBe(there1().id);

    // Continue On: the fork goes to the laptop on its own branch, from the server; the desk's folder is archived after.
    const mover = (m: InstanceType<typeof WorkspaceManager>) => {
      const s = new Store(initialState('room'));
      const publish = (): void => void s.dispatch({ type: 'projects', projects: m.list });
      publish();
      const controller = { manager: m, refresh: async () => (await m.refresh(), publish()), archive: async (id: string) => (await m.archive(id), publish(), true) } as unknown as WorkspaceController;
      const w = worktreeMover(s, controller);
      const fns: Record<string, (...a: unknown[]) => unknown> = { 'workspaces.moveCheck': w.check, 'workspaces.movePack': w.packOut, 'workspaces.moveChunk': w.chunk, 'workspaces.moveReceive': w.receive, 'workspaces.moveLand': w.landIn, 'workspaces.moveDone': w.done, 'workspaces.moveUndo': w.undo } as never;
      return { call: async (method: string, ...args: unknown[]) => fns[method]!.apply(w, API[method as keyof typeof API].args.parse(args) as unknown[]) };
    };
    const moved = await continueOn({ from: mover(mgr), to: mover(laptop), workspaceId: forked.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => there1().id, sleep: async () => undefined });
    // It began at cs:7 on the desk, though the laptop's folder opens at cs:9: "behind" counts from 7.
    expect(laptop.find(moved)).toMatchObject({ branch: '/main/beluga-try-another-way', continuedFrom: 'desk', plasticTask: { rep: REP, baseCs: 7 } });
    expect(there.calls.some((c) => c.args[0] === 'branch')).toBe(false);
    expect(mgr.find(forked.id)?.archived).toBe(true);

    // A friend's fork of the task: their pending work as a pack, their task on a new branch at its changeset.
    const out = path.join(base, 'outbox');
    const packed = await packFork({ id: 'f1', dir: task.path, name: task.name, branch: task.branch!, history: [], have: [], out, plastic: { cm, rep: REP, base: '/main', baseCs: 7, cs: 8 } });
    const got = await unpackFork(await readFile(path.join(out, packed.file)), path.join(base, 'unpacked'));
    const friendFork = await laptop.plasticTaskFrom(there1().id, 'Their take', { branch: got.meta.branch, ...got.meta.plastic! });
    await placeFork(friendFork.path, got, 'kay');
    expect(there.calls.find((c) => c.args[0] === 'branch')!.args).toContain('--changeset=cs:8');
    // Run here: their task's newest changeset, on a branch of yours, found again next time.
    const helping = await laptop.plasticTaskFrom(there1().id, 'Help', { branch: '/main/beluga-jump-higher' });
    expect(helping.plasticTask).toMatchObject({ from: '/main/beluga-jump-higher' });
    expect(there.calls.filter((c) => c.args[0] === 'branch').at(-1)!.args).toContain('--changeset=cs:8');

    expect(ran).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(['.plastic', 'Main.cs']);
  });

  it('where the disk clones, a new task is an instant copy of the main folder; where it can’t, no copy is tried', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-instant-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    for (const d of ['.plastic', 'Library']) mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ['Main.cs', 'Library/cache']) writeFileSync(path.join(root, f), f);
    const { cm } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `/main/beluga-x@${REP} (cs:7 - head)\n`;
      if (args[0] === 'status') return 'STATUS 7 game\n';
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    let clones = true;
    let copies = 0;
    mgr.plasticClone = {
      can: async () => ({ ok: clones }),
      copy: async (from, to, entries) => {
        copies++;
        for (const e of entries) cpSync(path.join(from, e), path.join(to, e), { recursive: true, preserveTimestamps: true });
        return { ok: true };
      },
    };
    mgr.addProject(root);
    await mgr.refresh();
    const project = () => mgr.list.find((p) => p.root === root)!;

    expect(await mgr.copyChoice(project().id)).toMatchObject({ use: 'instant', instantPossible: true, plastic: true });
    const fast = await mgr.createWorktree(project().id, 'Jump');
    expect(fast).toMatchObject({ copy: 'instant', branch: '/main/beluga-jump', plasticTask: { rep: REP } });
    expect(['Main.cs', 'Library/cache', '.plastic'].map((f) => existsSync(path.join(fast.path, f)))).toEqual([true, true, true]);
    // A full copy asked for this one task is a normal workspace.
    expect((await mgr.createWorktree(project().id, 'Slow', undefined, { copy: 'full' })).copy).toBeUndefined();
    expect(copies).toBe(1);

    clones = false;
    expect(await mgr.copyChoice(project().id)).toMatchObject({ use: 'full', instantPossible: false });
    const plain = await mgr.createWorktree(project().id, 'Run');
    expect(plain.copy).toBeUndefined();
    expect(existsSync(path.join(plain.path, 'Main.cs'))).toBe(false);
    expect(copies).toBe(1);

    // Two tasks never show the same name (B2-107): started alike, or named alike afterwards.
    const again = await mgr.createWorktree(project().id, 'Run');
    expect([plain.name, again.name]).toEqual(['run', 'run-2']);
    await mgr.renameWorktree(again.id, 'Jump');
    expect(mgr.find(again.id)?.name).toBe('jump-2');
  });

  it('a worked-on branch: tasks start from it and merge into it wherever the main folder is; one task can start from another branch', async () => {
    ran.length = 0;
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-worked-on-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    const server = ['/main/beluga-old', '/main/dev', '/main/art', '/main', '/main/release'];
    let header = `/main/art@${REP} (cs:7 - head)\n`;
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? header : `/main/dev/beluga-x@${REP} (cs:9 - head)\n`;
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args[1] === 'branch' && args[2]!.startsWith('order by')) return `${server.join('\n')}\n`;
      if (args[0] === 'find' && args[1] === 'branch') {
        const parent = /parent='br:(.*)'/.exec(args[2]!)?.[1];
        return server.filter((b) => b.startsWith(`${parent}/`) && !b.slice(parent!.length + 1).includes('/')).join('\n');
      }
      if (args[0] === 'find' && args.some((a) => a.startsWith('--format=cs:'))) return /beluga-x/.test(args[2]!) ? 'cs:10 2026-12-06T02:18:08 kay X' : '';
      if (args[0] === 'find') return /beluga-x/.test(args[2]!) ? '10\n' : '';
      if (args[0] === 'diff' && args.includes('--integration')) return 'C|"X.cs"\n';
      if (args[0] === 'merge' && args.includes('--merge')) return `Created changeset cs:11@/main/dev@${REP} (mount:'/')\n`;
      if (args[0] === 'merge') return 'The file /X.cs#cs:10 was added on source and will be added as result of the merge\n';
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');

    // Before it's added: the branch it's on, and the server's list for the picker.
    expect(await mgr.plasticBranchesAt(root)).toEqual({ current: '/main/art', branches: server });
    mgr.addProject(root);
    await mgr.refresh();
    const project = () => mgr.list.find((p) => p.root === root)!;
    expect(project().base).toBe('/main/art');

    // Only a branch the server has, with a name Beluga reads back.
    await expect(mgr.setWorkedOn(project().id, '/main/gone')).rejects.toThrow(/no branch \/main\/gone/);
    // The refusal says what to do next (B2-81).
    await expect(mgr.setWorkedOn(project().id, "/main/has'quote")).rejects.toThrow(/Rename it in Plastic, or pick another branch/);
    await mgr.setWorkedOn(project().id, '/main/dev');
    await mgr.refresh();
    expect(project()).toMatchObject({ base: '/main/dev', sync: { branch: '/main/art' }, plastic: { workedOn: '/main/dev', branch: '/main/art' } });
    expect(project().workspaces.find((w) => w.kind === 'main')?.branch).toBe('/main/art');
    expect(await mgr.branches(project().id)).toEqual({ base: '/main/dev', branches: ['/main/dev', '/main/beluga-old', '/main/art', '/main', '/main/release'] });

    // The main folder on a changeset: a fixed branch still makes tasks and plans.
    header = `cs:7@${REP} (head:8)\n`;
    const task = await mgr.createWorktree(project().id, 'X');
    expect(task).toMatchObject({ branch: '/main/dev/beluga-x', base: '/main/dev' });
    expect(await mgr.planBranchOnPlastic(project().id, 'plan/ship')).toEqual({ made: true, branch: '/main/dev/beluga-plan-ship' });

    // The setting changes: the open task keeps its branch, and the merge sheet names both.
    await mgr.setWorkedOn(project().id, '/main/release');
    await mgr.refresh();
    expect(mgr.find(task.id)?.base).toBe('/main/dev');
    const sheet = reviewMerge(await mgr.mergePreview(task.id));
    expect(sheet.confirm).toBe('Merge into /dev');
    expect(sheet.checks.find((c) => c.id === 'branch')?.text).toMatch(/\/main\/dev.*\/main\/release/);

    // Merge goes into the branch it began from; the main folder isn't on it, so it isn't updated.
    await mgr.checkPlastic(project().id);
    expect(await mgr.merge(task.id)).toMatchObject({ ok: true });
    expect(calls.find((c) => c.args.includes('--merge'))!.args.slice(0, 3)).toEqual(['merge', 'br:/main/dev/beluga-x', '--to=br:/main/dev']);
    expect(calls.some((c) => c.cwd === root && c.args[0] === 'update')).toBe(false);

    // The base picker: one task from another branch.
    expect(await mgr.createWorktree(project().id, 'Y', '/main/art')).toMatchObject({ branch: '/main/art/beluga-y', base: '/main/art' });

    // Current branch again: the main folder on a changeset refuses, as before.
    await mgr.setWorkedOn(project().id, null);
    await expect(mgr.createWorktree(project().id, 'Z')).rejects.toThrow(/Switch the main folder/);
    // The main folder switched since the project was read: the draft's default is the branch a task would start from now (B2-110).
    const onChangeset = header;
    header = `/main/release@${REP} (cs:7 - head)\n`;
    expect((await mgr.branches(project().id)).base).toBe('/main/release');
    header = onChangeset;

    // A fixed branch gone from the server: a new task says so.
    await mgr.setWorkedOn(project().id, '/main/release');
    server.pop();
    await expect(mgr.createWorktree(project().id, 'W')).rejects.toThrow(/no branch \/main\/release now/);
    expect(ran).toEqual([]);
  });

  /** A Plastic project at <tmp>/game with a manager on a fake cm; `server`: what else cm answers. */
  const plasticProject = async (server: (args: readonly string[], cwd: string) => string | undefined) => {
    ran.length = 0;
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-gaps-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    const fake = fakeCm((args, cwd) => {
      const said = server(args, cwd);
      if (said !== undefined) return said;
      if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:7 - head)\n`;
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = fake.cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    // Normal workspaces, whatever disk the temp folder is on (an APFS one clones).
    mgr.plasticClone = { ...mgr.plasticClone, can: async () => ({ ok: false }) };
    mgr.addProject(root);
    await mgr.refresh();
    return { base, root, mgr, calls: fake.calls, project: () => mgr.list.find((p) => p.root === root)! };
  };

  it('a renamed task renames its branch while nothing depends on the name; after a review or a hand-off only the label changes', async () => {
    const reviewed = new Set<string>();
    const { mgr, calls, project } = await plasticProject((args) => {
      if (args[0] === 'find' && args[1] === 'review') return [...reviewed].some((b) => args[2]!.includes(`'br:${b}'`)) ? '12\n' : '';
      if (args[0] === 'branch' && args[1] === 'rename' && args[3] === 'beluga-taken') throw new Error('The branch /main/beluga-taken already exists.');
      return undefined;
    });
    const renames = () => calls.filter((c) => c.args[0] === 'branch' && c.args[1] === 'rename').map((c) => c.args.slice(2));

    // The name a model gave it, then yours: the branch follows both, and a taken name gets a number.
    const task = await mgr.createWorktree(project().id, 'quick');
    await mgr.renameWorktree(task.id, 'Jump higher');
    expect(mgr.find(task.id)).toMatchObject({ name: 'jump-higher', branch: '/main/beluga-jump-higher' });
    expect(await mgr.renameByUser(task.id, 'Taken')).toEqual({ name: 'taken', branch: '/main/beluga-taken-2' });
    expect(renames()).toEqual([['br:/main/beluga-quick', 'beluga-jump-higher'], ['br:/main/beluga-jump-higher', 'beluga-taken'], ['br:/main/beluga-jump-higher', 'beluga-taken-2']]);
    expect(project().workspaces.find((w) => w.id === task.id)).toMatchObject({ branch: '/main/beluga-taken-2', status: { branch: '/main/beluga-taken-2' } });
    // cm moves a workspace to the new name only when the rename runs in it (B2-81): from the main folder, the task's next check-in finds no branch.
    expect(calls.filter((c) => c.args[0] === 'branch' && c.args[1] === 'rename').map((c) => c.cwd)).toEqual([task.path, task.path, task.path]);

    // A teammate opened a review on it in Plastic: asked each time, so the branch stays.
    reviewed.add('/main/beluga-taken-2');
    expect(await mgr.renameByUser(task.id, 'Later')).toEqual({ name: 'later', branch: '/main/beluga-taken-2', branchKept: 'plastic' });

    // Beluga's own review, a task handed over, and one with a task started under it.
    const mine = await mgr.createWorktree(project().id, 'mine');
    mgr.setPlasticReview(mine.id, { id: 3, branch: mine.branch!, head: '', status: 'Under review', checkedAt: 0 });
    const theirs = await mgr.createWorktreeOn(project().id, 'theirs', '/main/beluga-theirs', { handedFrom: 'kay' });
    const parent = await mgr.createWorktree(project().id, 'parent');
    await mgr.createWorktree(project().id, 'child', parent.branch);
    const before = renames().length;
    // The same name asked for three tasks: each shows its own (B2-107).
    for (const [n, ws] of [mine, theirs, parent].entries()) expect(await mgr.renameByUser(ws.id, 'Other')).toMatchObject({ name: n ? `other-${n + 1}` : 'other', branch: ws.branch, branchKept: 'plastic' });
    expect(renames().length).toBe(before);
    expect(ran).toEqual([]);
  });

  it('tasks started at the same moment with the same words each get a name and a folder of their own (B2-99)', async () => {
    const { mgr, project } = await plasticProject(() => undefined);
    const made = await Promise.all(['Same words', 'Same words', 'Same words', 'Same words'].map((name) => mgr.createWorktree(project().id, name)));
    expect(new Set(made.map((w) => w.name)).size).toBe(4);
    expect(new Set(made.map((w) => w.path)).size).toBe(4);
    expect(new Set(made.map((w) => w.branch)).size).toBe(4);
    // A start that failed gives its name back.
    const one = await mgr.createWorktree(project().id, 'after');
    expect(one.name).toBe('after');
  });

  it('a landing that meets a rename of the task’s branch waits for it, and merges the branch under its new name (B2-99)', async () => {
    const renamed = '/main/beluga-better-name';
    const { mgr, project, calls } = await plasticProject((args) => {
      if (args[0] === 'find' && args[1] === 'changeset') return args[2]!.includes(`branch='${renamed}'`) ? '9\n' : '';
      if (args[0] === 'diff' && args.includes('--integration')) return 'a.gd\n';
      return undefined;
    });
    const ws = await mgr.createWorktree(project().id, 'first words');
    let release = (): void => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const cm = mgr.cm;
    mgr.cm = async (dir, args, ...rest) => {
      if (args[0] === 'branch' && args[1] === 'rename') await gate;
      return cm(dir, args, ...rest);
    };
    const rename = mgr.renameByUser(ws.id, 'Better name');
    await waitFor(() => calls.some((c) => c.args[0] === 'find' && c.args[1] === 'review'));
    const land = mgr.land(ws.id, 'First words');
    release();
    expect(await rename).toMatchObject({ branch: renamed });
    expect(await land).toMatchObject({ ok: true, landed: 1 });
    expect(calls.filter((c) => c.args[0] === 'merge').every((c) => c.args[1] === `br:${renamed}`)).toBe(true);
    expect(calls.some((c) => c.args[0] === 'merge')).toBe(true);
  });

  it('a plan’s branch asked for again by its own name is that branch, not a second one (B2-99)', async () => {
    const { mgr, project, calls } = await plasticProject(() => undefined);
    const first = await mgr.planBranchOnPlastic(project().id, 'plan/hud');
    expect((await mgr.planBranchOnPlastic(project().id, first.branch)).branch).toBe(first.branch);
    expect(new Set(calls.filter((c) => c.args[0] === 'branch' && c.args[1] === 'create').map((c) => c.args[2]))).toEqual(new Set([`br:${first.branch}`]));
  });

  it('Tasks use › Git worktrees is refused while a Plastic task is left, and says when it is in the Archive (B2-81)', async () => {
    const { mgr, project } = await plasticProject(() => undefined);
    const open = await mgr.createWorktree(project().id, 'open one');
    await expect(mgr.setTasksUse(project().id, 'git')).rejects.toThrow(/delete its Plastic task first \(open-one\)/);
    await mgr.archive(open.id);
    // The project's page says "0 active" then: the refusal says where the task is.
    await expect(mgr.setTasksUse(project().id, 'git')).rejects.toThrow(/open-one; it is in the Archive/);
    expect(project().plastic?.native).toBe(true);
  });

  it('nothing lands or merges while a file still has the conflict markers Beluga wrote; once they are gone it does (B2-82)', async () => {
    const { mgr, project, calls } = await plasticProject(() => undefined);
    const ws = await mgr.createWorktree(project().id, 'same scene');
    const scene = path.join(ws.path, 'main.tscn');
    writeFileSync(scene, '<<<<<<< /main/same-scene\ntext = "A"\n=======\ntext = "B"\n>>>>>>> /main\n');
    // As bringParentIn leaves it: the files it wrote markers in are noted on the task.
    (mgr as unknown as { patchRecord(id: string, patch: object): void }).patchRecord(ws.id, { plasticTask: { ...mgr.find(ws.id)!.plasticTask, unsolved: ['main.tscn'] } });
    const before = calls.length;
    expect(await mgr.land(ws.id, 'Same scene')).toEqual({ ok: false, reason: 'unsolved', files: ['main.tscn'] });
    await expect(mgr.merge(ws.id)).rejects.toThrow(/main\.tscn still has conflict markers/);
    expect(calls.slice(before).some((c) => c.args[0] === 'checkin' || c.args[0] === 'merge')).toBe(false);
    writeFileSync(scene, 'text = "A and B"\n');
    expect(await mgr.land(ws.id, 'Same scene')).toMatchObject({ ok: true });
    expect(mgr.find(ws.id)!.plasticTask?.unsolved).toBeUndefined();
  });

  it('what a delete would lose is read from Plastic, never from git: the pending files in the task’s folder (B2-82)', async () => {
    let dir = '';
    const { mgr, project } = await plasticProject((args, cwd) => (args[0] === 'status' && args[1] !== '--header' && cwd === dir ? `CH ${path.join(dir, 'player.gd')} False NO_MERGES\nPR ${path.join(dir, 'new.png')} False NO_MERGES\n` : undefined));
    const ws = await mgr.createWorktree(project().id, 'two pending');
    dir = ws.path;
    expect(await mgr.deleteLoss(ws.id)).toEqual({ files: 2, unpushed: 0 });
  });

  it('Archive checks in what is pending in the task’s folder first, then the folder goes: nothing of the owner’s is left behind (B2-82)', async () => {
    let dir = '';
    let pending = true;
    const { mgr, project, calls } = await plasticProject((args, cwd) => {
      if (args[0] === 'checkin' && cwd === dir) pending = false;
      return args[0] === 'status' && args[1] !== '--header' && cwd === dir && pending ? `CH ${path.join(dir, 'player.gd')} False NO_MERGES\n` : undefined;
    });
    const ws = await mgr.createWorktree(project().id, 'hand edit');
    dir = ws.path;
    await mgr.archive(ws.id);
    expect(mgr.find(ws.id)?.archived).toBe(true);
    const mine = calls.filter((c) => c.cwd === dir).map((c) => c.args[0]);
    expect(mine).toContain('checkin');
    expect(calls.find((c) => c.args[0] === 'checkin' && c.cwd === dir)!.args.join(' ')).toContain('Work in progress');
  });

  it('a chat in a Plastic project works in a Plastic task of its own, and forks into one, with no git (B2-102)', async () => {
    const { mgr, project, calls } = await plasticProject(() => undefined);
    const chat = await mgr.createChat(project().id, 'talk first');
    const { wt } = await mgr.attachWorktree(chat.id, 'now build it', { base: project().base });
    expect(wt).toMatchObject({ chat: chat.id, kind: 'worktree', branch: '/main/beluga-now-build-it', plasticTask: { rep: REP } });
    expect(mgr.find(chat.id)).toMatchObject({ kind: 'chat', worktrees: [wt.id] });
    expect(mgr.list.flatMap((p) => p.workspaces).filter((w) => w.name === 'now-build-it')).toHaveLength(1);
    const other = await mgr.createChat(project().id, 'second talk');
    const fork = await mgr.fork(other.id, 'try it', { base: project().base });
    expect(fork).toMatchObject({ kind: 'worktree', branch: '/main/beluga-try-it', forkedFrom: other.id, plasticTask: { rep: REP } });
    expect(calls.filter((c) => c.args[0] === 'workspace' && c.args[1] === 'create')).toHaveLength(2);
    expect(ran).toEqual([]);
  });

  /** A controller on a manager, as the daemon makes one; what it posts is in `store`. */
  const controllerOn = async (manager: InstanceType<typeof WorkspaceManager>, base: string) => {
    const store = new Store(initialState('room'));
    const ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), otherTools });
    await ctl.refresh();
    const said = (id: string): string[] => store.getState().log.flatMap((l) => (l.type === 'system' && l.channel === `ws:${id}` ? [l.text] : []));
    return { ctl, said };
  };

  it('a new task gets the env files Plastic ignores; one Plastic would check in stays behind, and the task says so', async () => {
    const ignored = ['Library', '.env', 'secrets.json', path.join('tools', 'local.cfg')];
    const { base, root, mgr, calls, project } = await plasticProject((args, cwd) => {
      if (args[0] === 'status' && args.includes('--ignored')) return ignored.map((rel) => `IG ${path.join(cwd, rel)} ${rel === 'Library' ? 'True' : 'False'}`).join('\n');
      // Plastic has .env.shared (checked in): the task's folder gets it from its branch.
      if (args[0] === 'switch') writeFileSync(path.join(cwd, '.env.shared'), 'SHARED=1\n');
      return undefined;
    });
    const put = (rel: string, text: string): void => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
    };
    put('.env', 'API=1\n');
    put('.env.local', 'LOCAL=1\n');
    put('.env.shared', 'SHARED=1\n');
    put(path.join('Library', 'cache', 'big.bin'), 'cached\n');
    put('secrets.json', '{}\n');
    put(path.join('tools', 'local.cfg'), 'a=1\n');
    put('.worktreeinclude', '# what else a task needs\nsecrets.json\n/tools/*.cfg\n');
    const { ctl, said } = await controllerOn(mgr, base);

    const task = (await ctl.newWorktree(project().id, 'Env', { quiet: true }))!;
    const has = (rel: string): boolean => existsSync(path.join(task.path, rel));
    expect(['.env', 'secrets.json', path.join('tools', 'local.cfg')].map(has)).toEqual([true, true, true]);
    expect([has('.env.local'), has('Library')]).toEqual([false, false]);
    expect(said(task.id).filter((t) => t.includes('.env.local'))).toHaveLength(1);
    // A checked-in env file is there, so the chat never says it wasn't copied (B2-81).
    expect([has('.env.shared'), said(task.id).some((t) => t.includes('.env.shared'))]).toEqual([true, false]);
    // Asked with the folders cut, so an ignored Library is one line.
    expect(calls.find((c) => c.args.includes('--ignored'))).toMatchObject({ cwd: root, args: ['status', '--ignored', '--cutignored', '--machinereadable'] });
    // The new task's copy and the check right after it walk the main folder once.
    const walks = (): number => calls.filter((c) => c.args.includes('--ignored')).length;
    await ctl.checkEnv(project().id);
    expect(walks()).toBe(1);
    // A friend's task you don't fully trust: their changeset comes without your env files.
    const theirs = await mgr.plasticTaskFrom(project().id, 'Theirs', { branch: '/main/beluga-theirs', base: '/main', cs: 3 }, {}, false);
    expect(existsSync(path.join(theirs.path, '.env'))).toBe(false);

    // A check a while later asks again and follows the same list: a file Plastic ignores now comes in, the other still never does.
    ignored.push('.envrc');
    put('.envrc', 'export A=1\n');
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await ctl.checkEnv(project().id).finally(() => vi.restoreAllMocks());
    expect(walks()).toBe(2);
    expect([has('.envrc'), has('.env.local')]).toEqual([true, false]);

    // The main folder's ignore.conf moved on (B2-81): the task's branch doesn't ignore that file yet, so there it
    // would be a private file its check-in takes. It comes once both folders say the same.
    ignored.push('.env.late');
    put('.env.late', 'LATE=1\n');
    put('ignore.conf', '.env.late\n');
    vi.spyOn(Date, 'now').mockReturnValue(later + 120_000);
    await ctl.checkEnv(project().id).finally(() => vi.restoreAllMocks());
    expect(has('.env.late')).toBe(false);
    // A task made while they differ gets none of the ignored files, and its chat names them.
    const apart = (await ctl.newWorktree(project().id, 'Apart', { quiet: true }))!;
    expect(existsSync(path.join(apart.path, '.env'))).toBe(false);
    expect(said(apart.id).some((t) => t.includes('.env.late') && t.includes('ignore.conf'))).toBe(true);
    writeFileSync(path.join(task.path, 'ignore.conf'), '.env.late\r\n');
    vi.spyOn(Date, 'now').mockReturnValue(later + 240_000);
    await ctl.checkEnv(project().id).finally(() => vi.restoreAllMocks());
    expect(has('.env.late')).toBe(true);

    // Nothing to check: cm isn't asked at all.
    const plain = await plasticProject(() => undefined);
    await plain.mgr.createWorktree(plain.project().id, 'Plain');
    expect(plain.calls.some((c) => c.args.includes('--ignored'))).toBe(false);
    expect(ran).toEqual([]);
  });

  it('a Claude Code conversation from outside comes in as a normal task on the worked-on branch, with no git', async () => {
    const { base, root, mgr, calls, project } = await plasticProject((args) => (args[0] === 'find' && args[1] === 'branch' ? '/main/dev\n' : undefined));
    await mgr.setWorkedOn(project().id, '/main/dev');
    await mgr.refresh();
    // A conversation had in the main folder, filed the way Claude Code files it.
    const sessionId = '00000000-0000-4000-8000-000000000001';
    const filed = path.join(CLAUDE_HOME, 'projects', encodeProjectDir(root));
    mkdirSync(filed, { recursive: true });
    const line = (type: 'user' | 'assistant', content: unknown, i: number): string =>
      JSON.stringify({ parentUuid: i ? `${sessionId}-${i - 1}` : null, isSidechain: false, type, message: { role: type, content }, uuid: `${sessionId}-${i}`, timestamp: new Date(Date.parse('2026-10-01T10:00:00Z') + i * 1000).toISOString(), cwd: root, sessionId, version: '2.1.257', userType: 'external' });
    writeFileSync(path.join(filed, `${sessionId}.jsonl`), `${line('user', 'Why does the jump feel floaty?', 0)}\n${line('assistant', [{ type: 'text', text: 'Gravity is too low.' }], 1)}\n`);
    const { ctl, said } = await controllerOn(mgr, base);

    const id = await ctl.importOutside(project().id, root, sessionId, 'floaty jump');
    const ws = mgr.find(id!)!;
    expect(ws).toMatchObject({ kind: 'worktree', name: 'floaty-jump', branch: '/main/dev/beluga-floaty-jump', base: '/main/dev', plasticTask: { rep: REP }, importedSession: sessionId, sessionId });
    expect(calls.some((c) => c.args[0] === 'branch' && c.args[1] === 'create' && c.args[2] === 'br:/main/dev/beluga-floaty-jump')).toBe(true);
    // Claude Code finds the conversation under the task's folder, and the task shows it.
    expect(existsSync(path.join(CLAUDE_HOME, 'projects', encodeProjectDir(realpathSync(ws.path)), `${sessionId}.jsonl`))).toBe(true);
    expect(said(ws.id).some((t) => t.includes('/main/dev'))).toBe(true);
    // Brought in once: again opens the same task.
    expect(await ctl.importOutside(project().id, root, sessionId)).toBe(ws.id);
    expect(project().workspaces.filter((w) => w.importedSession)).toHaveLength(1);
    expect(ran).toEqual([]);
  });

  it('Bring Them In on a code-only task takes its cloak away before the update, and the task is whole from then on', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-art-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    let cloakedAtUpdate: boolean | undefined;
    const { cm } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:7 - head)
`;
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'update') cloakedAtUpdate = existsSync(path.join(cwd, 'cloaked.conf'));
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    mgr.addProject(root);
    await mgr.refresh();
    const task = await mgr.createWorktree(mgr.list.find((p) => p.root === root)!.id, 'Art', undefined, { copy: 'lean' });
    expect(task.copy).toBe('lean');
    expect(existsSync(path.join(task.path, 'cloaked.conf'))).toBe(true);
    await mgr.fillIn(task.id);
    expect(cloakedAtUpdate).toBe(false);
    expect(mgr.find(task.id)?.copy).toBeUndefined();
  });
});
