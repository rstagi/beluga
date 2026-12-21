import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import type { Issue } from '../src/core/board/model.js';
import { BoardWork } from '../src/core/board/work.js';
import type { GateCheck } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import type { MilestoneView, PlanView, TaskView } from '../src/core/plans/progress.js';
import { checkInputs, checkedBranch, suiteRunOf } from '../src/core/plans/prompt.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project } from '../src/workspaces/types.js';

/** B2-125: a milestone's check goes cheap first, stops at a failure, and a re-check repeats only what it must. */

const HEAD = '3f2a9c1d7e5b4a6f8c0d2e4f6a8b0c1d2e3f4a5b';
const OTHER = '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d';
const record = (commit: string, exit = 0): string => `commit: ${commit}\ncommand: npx vitest run\ncounts: 812 passed, 0 failed\nexit: ${exit}`;

const issue = (key: string, more: Partial<Issue> = {}): Issue => ({ key, projectId: 'api', brief: {}, proof: [], ...more }) as unknown as Issue;
const task = (id: string, i: Issue): TaskView => ({ task: { id, title: id, acceptance: [], blockedBy: [] }, milestoneId: 'm0', state: 'review', waitsOn: [], issue: i }) as unknown as TaskView;
const milestone = (index: number, tasks: TaskView[], run: MilestoneView['run'] = {}): MilestoneView =>
  ({ milestone: { id: `m${index}`, title: `M${index}`, criteria: ['works'], tasks: [] }, index, state: 'checking', tasks, finished: tasks.length, total: tasks.length, autonomy: 'autopilot', run, dependsOn: [] }) as unknown as MilestoneView;
const view = (testsAt: 'milestone' | 'end', milestones: MilestoneView[]): PlanView => ({ plan: { testsAt }, milestones, open: [], ready: [], active: [], done: 0, total: 0 }) as unknown as PlanView;

describe('the check’s order', () => {
  it('goes cheap first (state, files, typecheck, named tests), then the UI proof, and whole suites last', () => {
    const m = milestone(0, []);
    expect(checkInputs(view('milestone', [m]), m).order).toEqual(['state', 'files', 'typecheck', 'named', 'ui', 'suites']);
  });

  it('a plan that runs its suites at the end leaves them out of every check but the last', () => {
    const [a, b] = [milestone(0, []), milestone(1, [])];
    const v = view('end', [a, b]);
    expect(checkInputs(v, a).order).not.toContain('suites');
    expect(checkInputs(v, b).order.at(-1)).toBe('suites');
  });
});

describe('a suite run recorded on a task', () => {
  it('is read from a text proof with its commit, command, counts and exit code', () => {
    expect(suiteRunOf('K-1', record(HEAD))).toEqual({ task: 'K-1', commit: HEAD, command: 'npx vitest run', counts: '812 passed, 0 failed', exit: 0 });
    expect(suiteRunOf('K-1', 'All tests pass, trust me')).toBeUndefined();
    expect(suiteRunOf('K-1', 'commit: not-a-sha\ncommand: x\nexit: 0')).toBeUndefined();
  });

  it('is given to the check only when its commit is the one checked; another commit’s is ignored', () => {
    const proofs = [
      { id: 'p1', kind: 'text', title: 'Unit suite', body: record(HEAD.slice(0, 10)) },
      { id: 'p2', kind: 'text', title: 'Old e2e', body: record(OTHER) },
    ];
    const m = milestone(0, [task('a', issue('K-1', { proof: proofs } as unknown as Partial<Issue>))]);
    const v = view('milestone', [m]);
    expect(checkInputs(v, m, HEAD).runs.map((r) => r.commit)).toEqual([HEAD.slice(0, 10)]);
    expect(checkInputs(v, m, OTHER).runs.map((r) => r.commit)).toEqual([OTHER]);
    // No commit known (several branches to combine): no record counts.
    expect(checkInputs(v, m).runs).toEqual([]);
  });

  it('the commit checked is the one branch the milestone’s work is on', () => {
    const one = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-1' }))]);
    expect(checkedBranch(one)).toEqual({ projectId: 'api', branch: 'beluga/k-1' });
    const two = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-2' }))]);
    expect(checkedBranch(two)).toBeUndefined();
    const agent = milestone(0, [task('a', issue('K-1', { branch: 'beluga/k-1' })), task('b', issue('K-2', { branch: 'beluga/k-2' }))], { agent: { worktree: 'w1', branch: 'beluga/m0', at: 0, tasks: ['a', 'b'] } });
    expect(checkedBranch(agent)).toEqual({ projectId: 'api', branch: 'beluga/m0' });
  });
});

describe('a re-check', () => {
  function setup() {
    const store = new Store(initialState('room'));
    const project: Project = { id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: [{ id: 'main', projectId: 'api', name: 'api', path: '/tmp/api', kind: 'chat', projectRoot: '/tmp/api', createdAt: 0, external: false } as never] };
    store.dispatch({ type: 'projects', projects: [project] });
    const controller = { onWorktree: () => () => undefined, newWorktree: async () => undefined } as unknown as WorkspaceController;
    const board = new Board({ store, dir: null, projectName: () => 'api' });
    const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const plans = new Plans({ store, dir: null });
    const plansWork = new PlansWork({ store, plans, board: work, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0 });
    const plan = plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, work.myClaude());
    const tools = plansWork.forRun('ws:main', 'p-me')!.tools!;
    tools.write({ title: 'P', goal: 'g', milestones: [{ id: 'm1', title: 'One', criteria: ['works'], tasks: [{ id: 'a', title: 'A' }] }] });
    plansWork.approve(plan.id);
    return { plans, tools, id: plan.id };
  }

  it('is given the earlier check’s notes, commit and worktree', () => {
    const t = setup();
    t.tools.gate('m1', 'fail', '1. ✗ not on origin/main\n2. not checked: e2e', { commit: HEAD, worktree: '/tmp/check-m1' });
    expect(t.plans.need(t.id).runs.m1?.check).toMatchObject({ verdict: 'fail', commit: HEAD, worktree: '/tmp/check-m1' });
    // The fix tasks came back: a new round, which keeps the check before it.
    t.plans.newRound(t.id, 'm1');
    const run = t.plans.need(t.id).runs.m1!;
    expect(run.check).toBeUndefined();
    expect(run.earlier).toMatchObject<Partial<GateCheck>>({ verdict: 'fail', commit: HEAD, worktree: '/tmp/check-m1', notes: '1. ✗ not on origin/main\n2. not checked: e2e' });
    const m = milestone(0, [], run);
    expect(checkInputs(view('milestone', [m]), m, OTHER).earlier).toEqual(run.earlier);
  });

  it('a first check has no earlier one', () => {
    const t = setup();
    const m = milestone(0, [], t.plans.need(t.id).runs.m1 ?? {});
    expect(checkInputs(view('milestone', [m]), m).earlier).toBeUndefined();
  });
});
