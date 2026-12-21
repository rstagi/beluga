import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm } from './fake-cm.js';
import { waitFor } from './helpers.js';

/**
 * A plan on a Plastic-mode project (no git), end to end with a fake cm server: the plan's branch
 * under the main folder's, its tasks under that, a passed milestone merged on the server (a
 * conflict fixed in a hidden workspace), then the plan merged into the main folder's branch or sent
 * to a Plastic review. Nothing runs git or gh.
 */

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

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');
const { Plans } = await import('../src/core/plans/plans.js');
const { PlansWork } = await import('../src/core/plans/work.js');
type WorkspaceController = import('../src/core/workspace-controller.js').WorkspaceController;
type Workspace = import('../src/workspaces/types.js').Workspace;

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REP = 'Cloud Repositories/game@team@example.com';
const BASE = 'l1\nl2\nl3\nl4\nl5\n';

/**
 * A Plastic server with one text file, m.txt, as cm 11 answers (tests/plastic-tasks.test.ts and
 * the plan check on a real Cloud repo): branches with their changesets, merge-to (a conflict when
 * both sides changed m.txt differently), merges in a workspace, check-ins, reviews.
 */
function plasticServer(root: string) {
  let next = 7;
  const text = new Map<number, string>([[7, BASE]]);
  const branches = new Map<string, { head: number; cs: number[]; parent?: string }>([['/main', { head: 7, cs: [7] }]]);
  // "src>dst" → src's head when it was merged.
  const merged = new Map<string, number>();
  const on = new Map<string, string>([[root, '/main']]);
  // The changeset the main folder is on: behind its branch's head after a merge-to, until cm update.
  let rootCs = 7;
  const merging = new Map<string, string>();
  const reviews: string[] = [];
  const at = (b: string): string => text.get(branches.get(b)!.head)!;
  const checkIn = (branch: string, content: string, from?: string): number => {
    const b = branches.get(branch)!;
    text.set(++next, content);
    b.head = next;
    b.cs.push(next);
    if (from) merged.set(`${from}>${branch}`, branches.get(from)!.head);
    return next;
  };
  const upToDate = (src: string, dst: string): boolean => !branches.get(src)!.cs.length || merged.get(`${src}>${dst}`) === branches.get(src)!.head;
  const { cm, calls } = fakeCm((args, cwd) => {
    const br = (a: string | undefined): string => a!.replace(/^(--to=)?br:/, '');
    switch (args[0]) {
      case 'status': {
        if (args[1] === '--header') {
          const head = branches.get(on.get(cwd)!)!.head;
          const mine = cwd === root ? rootCs : head;
          return `${on.get(cwd)}@${REP} (cs:${mine} - ${mine === head ? 'head' : `head:${head}`})\n`;
        }
        return `STATUS 1 game\n${merging.has(cwd) ? `CO ${path.join(cwd, 'm.txt')} False Merge from 1\n` : ''}`;
      }
      case 'branch': {
        const name = br(args[2]);
        if (branches.has(name)) throw new Error(`The branch ${name.split('/').at(-1)} already exists.`);
        const parent = name.slice(0, name.lastIndexOf('/'));
        const from = args.find((a) => a.startsWith('--changeset=cs:'));
        branches.set(name, { head: from ? Number(from.slice('--changeset=cs:'.length)) : branches.get(parent)!.head, cs: [], parent });
        return '';
      }
      case 'workspace':
        if (args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
        if (args[1] === 'delete') on.delete(args[2]!);
        return '';
      case 'switch':
        on.set(cwd, br(args[1]));
        if (cwd === root) rootCs = branches.get(br(args[1]))!.head;
        writeFileSync(path.join(cwd, 'm.txt'), at(br(args[1])));
        return '';
      case 'find': {
        if (args[1] === 'review') return reviews.includes(/'br:(.+)'/.exec(args[2]!)![1]!) ? `${29 + reviews.indexOf(/'br:(.+)'/.exec(args[2]!)![1]!)}\n` : '';
        const b = /branch='([^']+)'/.exec(args[2]!)?.[1];
        const after = Number(/changesetid > (\d+)/.exec(args[2]!)?.[1] ?? -1);
        return (branches.get(b ?? '')?.cs ?? []).filter((n) => n > after).join('\n');
      }
      case 'diff': {
        const b = branches.get(br(args[1]))!;
        return b.parent && !upToDate(br(args[1]), b.parent) ? '"m.txt"\n' : '';
      }
      case 'merge': {
        const src = br(args[1]);
        const to = args.find((a) => a.startsWith('--to='));
        const dst = to ? br(to) : on.get(cwd)!;
        if (upToDate(src, dst)) return 'No merges detected\n';
        const both = at(src) !== BASE && at(dst) !== BASE && at(src) !== at(dst);
        const line = `The file /m.txt needs to be merged from cs:${branches.get(src)!.head} to cs:${branches.get(dst)!.head} base cs:7. Changed by both contributors.\n`;
        if (!args.includes('--merge')) return both ? line : `The file /m.txt#cs:${branches.get(src)!.head} was modified on source and will replace the destination version\n`;
        if (to) {
          if (both) return `${line}There are pending file conflicts that must be resolved before processing the merge-to.\n`;
          return `Created changeset cs:${checkIn(dst, at(src) !== BASE ? at(src) : at(dst), src)}@${dst}@${REP} (mount:'/')\n`;
        }
        merging.set(cwd, src);
        if (!both) writeFileSync(path.join(cwd, 'm.txt'), at(src));
        return both ? `${line}Merging ${path.join(cwd, 'm.txt')}\nMerge done\n` : 'Merge done\n';
      }
      case 'cat':
        return text.get(Number(/#cs:(\d+)@/.exec(args[1]!)![1]));
      case 'checkin': {
        const b = on.get(cwd)!;
        const cs = checkIn(b, readFileSync(path.join(cwd, 'm.txt'), 'utf8'), merging.get(cwd));
        merging.delete(cwd);
        if (cwd === root) rootCs = cs;
        return `Created changeset cs:${cs}@br:${b}@${REP} (mount:'/')\n`;
      }
      case 'update':
        if (cwd === root) rootCs = branches.get(on.get(root)!)!.head;
        return '';
      case 'codereview':
        reviews.push(br(args[1]));
        return `${28 + reviews.length}\n`;
      default:
        return '';
    }
  });
  return { cm, calls, branches, at, checkIn, on };
}

const BODY = {
  title: 'Payments',
  goal: 'Take payments',
  milestones: [{ id: 'safe', title: 'Safe payments', criteria: ['401 without a session'], tasks: [{ id: 'auth', title: 'Auth on payment routes' }, { id: 'retries', title: 'Idempotent webhooks' }] }],
};

async function plasticPlan() {
  ran.length = 0;
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plan-plastic-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  const server = plasticServer(root);
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(wsStore);
  mgr.cm = server.cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  const project = mgr.list.find((p) => p.root === root)!;

  const store = new Store(initialState('room'));
  const publish = (): void => void store.dispatch({ type: 'projects', projects: mgr.list });
  publish();
  const asked: Array<{ prompt: string; channel: string }> = [];
  const controller = {
    manager: mgr,
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string, opts: { base?: string } = {}) => {
      const ws = await mgr.createWorktree(projectId, name, opts.base);
      publish();
      return ws;
    },
    newChat: async (projectId: string, title: string) => ({ id: `chat-${title}`, projectId, name: title, kind: 'chat', path: root, projectRoot: root, createdAt: 0, external: false }) as unknown as Workspace,
    archive: async (id: string) => {
      if (mgr.find(id)) await mgr.archive(id);
      publish();
      return true;
    },
    // A checker's conversation put away once its milestone passed (WorkspaceController.retire).
    retire: async (id: string) => {
      if (mgr.find(id)) await mgr.archive(id);
      publish();
      return true;
    },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel) => void asked.push({ prompt, channel }), intend: () => undefined, delayMs: 0, workers: 'task' });
  const home = `ws:${project.workspaces.find((w) => w.kind === 'main')!.id}`;
  const plan = plans.create({ projectId: project.id, home, autonomy: 'gated' }, boardWork.myClaude());
  work.forRun(home, 'p-me')!.tools!.write(BODY);
  work.approve(plan.id);
  const issue = (title: string) => store.getState().board.issues.find((i) => i.title === title)!;
  await waitFor(() => Boolean(issue('Auth on payment routes').branch && issue('Idempotent webhooks').branch));
  const run = (status: 'started' | 'done', id: string): void => store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: id, requester: 'p-me', event: status, text: '', ts: Date.now(), channel: home });
  return { ...server, root, mgr, project, store, board, boardWork, plans, work, plan, issue, asked, run, home };
}

describe('a plan on a Plastic-mode project', () => {
  it('has its branch under the main folder’s and its tasks under that; a passed milestone merges on the server, a conflict fixed in a hidden workspace; then it merges into /main', async () => {
    const t = await plasticPlan();
    const planBranch = '/main/beluga-plan-payments';
    expect(t.plans.need(t.plan.id).branch).toBe(planBranch);
    expect(t.branches.get(planBranch)).toMatchObject({ parent: '/main', head: 7 });
    const auth = t.issue('Auth on payment routes');
    const retries = t.issue('Idempotent webhooks');
    // Two levels under /main: each task's branch is a child of the plan's.
    expect(auth.branch).toMatch(new RegExp(`^${planBranch}/beluga-`));
    expect(t.mgr.find(auth.worktrees[0]!)).toMatchObject({ base: planBranch, plasticTask: { rep: REP, baseCs: 7 } });

    // Both agents changed the same line, and checked in.
    t.checkIn(auth.branch!, 'l1\nAUTH\nl3\nl4\nl5\n');
    t.checkIn(retries.branch!, 'l1\nRETRIES\nl3\nl4\nl5\n');
    for (const i of [auth, retries]) t.board.update(i.id, { status: 'in_review' }, t.boardWork.myClaude());
    await new Promise((r) => setTimeout(r, 10));
    t.work.pass(t.plan.id, 'safe');
    await waitFor(() => Boolean(t.plans.need(t.plan.id).merging?.safe?.conflict));

    // The first merged on the server; the second conflicted, so it's in a hidden workspace on the plan's branch with Beluga's markers.
    expect(t.at(planBranch)).toBe('l1\nAUTH\nl3\nl4\nl5\n');
    const conflict = t.plans.need(t.plan.id).merging!.safe!.conflict!;
    expect(conflict).toMatchObject({ merging: retries.branch, files: ['m.txt'] });
    expect(t.on.get(conflict.dir)).toBe(planBranch);
    expect(readFileSync(path.join(conflict.dir, 'm.txt'), 'utf8')).toBe(`l1\n<<<<<<< ${planBranch}\nAUTH\n=======\nRETRIES\n>>>>>>> ${retries.branch}\nl3\nl4\nl5\n`);
    const fixup = t.asked.filter((a) => a.channel === t.home && a.prompt.includes(conflict.dir));
    expect(fixup).toHaveLength(1);
    expect(fixup[0]!.prompt).toContain('in a Plastic workspace only for this');
    expect(fixup[0]!.prompt).toContain("don't run git or cm: when no markers are left, Beluga checks the merge in,");

    // The agent fixes it; once its run is done, Beluga checks the merge in and the milestone passes.
    t.run('started', 'fix-1');
    writeFileSync(path.join(conflict.dir, 'm.txt'), 'l1\nAUTH and RETRIES\nl3\nl4\nl5\n');
    t.run('done', 'fix-1');
    await waitFor(() => Boolean(t.plans.need(t.plan.id).runs.safe?.passedAt));
    expect(t.at(planBranch)).toBe('l1\nAUTH and RETRIES\nl3\nl4\nl5\n');
    expect(existsSync(conflict.dir)).toBe(false);
    expect(t.issue('Idempotent webhooks').status).toBe('in_plan');
    // Their folders go; Plastic keeps their branches.
    // Archiving first stops what runs in each folder (processes, containers), which takes seconds on Windows.
    await waitFor(() => [auth, retries].every((i) => t.mgr.find(i.worktrees[0]!)?.archived), 10_000);
    expect(t.calls.some((c) => c.args[0] === 'branch' && c.args[1] === 'delete')).toBe(false);

    // The last step: the plan's branch merges into /main on the server, and the main folder follows.
    await t.work.mergeLocal(t.plan.id);
    expect(t.at('/main')).toBe('l1\nAUTH and RETRIES\nl3\nl4\nl5\n');
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'update')).toBe(true);
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'local' });
    expect(t.issue('Auth on payment routes').status).toBe('done');
    expect(ran).toEqual([]);
  });

  it('with Finished tasks: Request a Plastic review, the last step opens a review on the plan’s branch; its tasks are Done once it’s merged', async () => {
    const t = await plasticPlan();
    const planBranch = t.plans.need(t.plan.id).branch!;
    t.checkIn(t.issue('Auth on payment routes').branch!, 'l1\nAUTH\nl3\nl4\nl5\n');
    t.checkIn(t.issue('Idempotent webhooks').branch!, 'l1\nl2\nl3\nRETRIES\nl5\n');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.boardWork.myClaude());
    await new Promise((r) => setTimeout(r, 10));
    t.work.pass(t.plan.id, 'safe');
    await waitFor(() => Boolean(t.plans.need(t.plan.id).runs.safe?.passedAt));

    t.board.setFinish(t.project.id, 'review');
    await t.work.mergeLocal(t.plan.id);
    expect(t.calls.find((c) => c.args[0] === 'codereview')!.args.slice(0, 2)).toEqual(['codereview', `br:${planBranch}`]);
    expect(t.plans.need(t.plan.id).along?.[t.project.id]?.pr).toMatchObject({ number: 29, state: 'OPEN', review: 'REVIEW_REQUIRED' });
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    expect(t.at('/main')).toBe(BASE);
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/merged in Plastic/);

    // A reviewer merges it in Plastic: the next look sees the branch in /main.
    await t.work.pilot.pollPrs('now');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    await t.cm(t.root, ['merge', `br:${planBranch}`, '--to=br:/main', '--merge']);
    await t.work.pilot.pollPrs('now');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 29 });
    expect(t.issue('Idempotent webhooks').status).toBe('done');
    expect(ran).toEqual([]);
  });

  it('a task built on two unmerged tasks starts from a branch made at the first one’s head, the other merged into it on the server', async () => {
    const t = await plasticPlan();
    const planBranch = t.plans.need(t.plan.id).branch!;
    const [a, b] = [t.issue('Auth on payment routes').branch!, t.issue('Idempotent webhooks').branch!];
    const at = t.checkIn(a, 'l1\nAUTH\nl3\nl4\nl5\n');
    t.checkIn(b, 'l1\nl2\nl3\nRETRIES\nl5\n');
    const res = await t.mgr.combineBase(t.project.id, 'GM-3', [a, b], planBranch);
    expect(res).toEqual({ ok: true, branch: `${planBranch}/beluga-gm-3-base` });
    expect(t.calls.find((c) => c.args[0] === 'branch' && c.args[2] === `br:${planBranch}/beluga-gm-3-base`)!.args).toContain(`--changeset=cs:${at}`);
    expect(t.calls.filter((c) => c.args[0] === 'merge' && c.args.includes('--merge') && c.args.includes(`--to=br:${planBranch}/beluga-gm-3-base`)).map((c) => c.args[1])).toEqual([`br:${b}`]);
    // Run again (a conflict fixed since): the branch is there, and what's in already brings nothing.
    expect(await t.mgr.combineBase(t.project.id, 'GM-3', [a, b], planBranch)).toEqual(res);
    // One branch: itself.
    expect(await t.mgr.combineBase(t.project.id, 'GM-4', [a], planBranch)).toEqual({ ok: true, branch: a });
  });
});
