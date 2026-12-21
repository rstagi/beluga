import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CARRIED_PATCH, PlanCarry, landCarried } from '../src/core/plans/carry.js';
import { packWip } from '../src/core/worktree-carry.js';
import { boardOf } from '../src/core/board/model.js';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { landPlan } from '../src/core/plans/move.js';
import { Plans } from '../src/core/plans/plans.js';
import { planView } from '../src/core/plans/progress.js';
import { attachPlans } from '../src/core/plans/registry.js';
import { PlansWork } from '../src/core/plans/work.js';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import { PLANS_API } from '../src/ipc/plans-api.js';
import { PLANS_HANDLERS } from '../src/ipc/plans-handlers.js';
import { MoveAsk, type MoveCaller, movePlan } from '../src/machines/move-plan.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-806: a plan moves to another computer with its chat, tasks and progress, and nothing is dropped when it fails. */

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'chat'): Workspace => ({ id, projectId, name, path: `/tmp/nowhere-${id}`, kind, projectRoot: '/tmp/nowhere', createdAt: 0, external: false }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/tmp/nowhere-${name}`, base: 'main', workspaces: [] });

/** One computer: its store, board, plans and a fake controller (chats and their saved history). */
function computer(projectId: string, projectName: string, more: readonly Project[] = []) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project(projectId, projectName), ...more] });
  const histories = new Map<string, readonly unknown[]>();
  const archived: string[] = [];
  let n = 0;
  const find = (id: string): Workspace | undefined => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
  const made: Array<{ name: string; base?: string }> = [];
  const listeners: Array<(e: WorktreeEvent) => void> = [];
  const controller = {
    onWorktree: (l: (e: WorktreeEvent) => void) => (listeners.push(l), () => undefined),
    newWorktree: async (pid: string, name: string, o: { base?: string } = {}) => {
      made.push({ name, ...(o.base ? { base: o.base } : {}) });
      const w = { ...ws(`${projectId}-w${++n}`, pid, name, 'worktree'), branch: `beluga/${name}` } as Workspace;
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === pid ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      listeners.forEach((l) => l({ kind: 'created', ws: w }));
      return w;
    },
    newChat: async (pid: string, name: string) => {
      const w = ws(`${projectId}-c${++n}`, pid, name);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === pid ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      return w;
    },
    archive: async (id: string) => (archived.push(id), true),
    retire: async (id: string) => (archived.push(id), true),
    manager: { find, loadHistory: (id: string) => histories.get(id) ?? [], saveHistory: (id: string, items: readonly unknown[]) => void histories.set(id, items), setAgent: () => undefined },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const plansWork = new PlansWork({ store, plans, board: work, controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0 });
  const session = {};
  attachPlans(session, plansWork);
  // Its daemon as your app calls it: each call checked against the API, then handled.
  const caller: MoveCaller & { fail?: string } = {
    async call(method: string, ...args: unknown[]) {
      if (caller.fail === method) throw new Error(`${method} failed`);
      const spec = PLANS_API[method as keyof typeof PLANS_API];
      const parsed = spec.args.parse(args) as unknown[];
      return (PLANS_HANDLERS[method as keyof typeof PLANS_HANDLERS] as (s: object, ...a: unknown[]) => unknown)(session, ...parsed);
    },
  };
  return { store, board, plans, plansWork, controller, histories, archived, caller, projectId, made };
}

const BODY: BodyInput = {
  title: 'Parser',
  goal: 'A faster parser.',
  milestones: [
    { id: 'm1', title: 'Fast', criteria: ['fast'], tasks: [{ id: 'a', title: 'Lexer' }, { id: 'b', title: 'Grammar', blockedBy: ['a'] }] },
    { id: 'm2', title: 'Ship', criteria: ['shipped'], tasks: [{ id: 'c', title: 'Release', blockedBy: ['b'] }] },
  ],
};

/** A running plan on `c`: approved, its first task in review, a conversation with what was said. */
async function runningPlan(c: ReturnType<typeof computer>): Promise<Plan> {
  const chat = await c.controller.newChat(c.projectId, 'Plan: Parser');
  const home = `ws:${chat!.id}`;
  const plan = c.plans.create({ projectId: c.projectId, home }, c.board.state().issues[0]?.createdBy ?? { kind: 'beluga' });
  c.plans.writeDraft(plan.id, BODY, { kind: 'beluga' });
  c.plansWork.approve(plan.id);
  const first = c.plans.need(plan.id).body!.milestones[0]!.tasks[0]!;
  c.board.update(first.issueId!, { status: 'in_review' }, { kind: 'beluga' });
  c.board.editBrief(first.issueId!, 'handoff', 'Lexer done, grammar next.', { kind: 'beluga' });
  const said: LogItem[] = [
    { id: 'h1', type: 'chat', channel: home, from: 'p-me', name: 'Kay', text: 'make the parser faster', ts: 1, byAgent: false },
    { id: 'h2', type: 'chat', channel: home, from: 'p-me', name: 'Claude', text: 'Here is the plan.', ts: 2, byAgent: true },
  ] as unknown as LogItem[];
  c.histories.set(chat!.id, said);
  return c.plans.need(plan.id);
}

const move = (a: ReturnType<typeof computer>, b: ReturnType<typeof computer>, planId: string, extra: Partial<Parameters<typeof movePlan>[0]> = {}) =>
  movePlan({ from: a.caller, to: b.caller, planId, fromPlace: { name: 'This Mac' }, toPlace: { id: '0123456789abcdef', name: 'build-box' }, projectThere: async () => b.projectId, sleep: async () => undefined, ...extra });

const progress = (c: ReturnType<typeof computer>, id: string) => {
  const v = planView(c.plans.need(id), c.board.state());
  return { done: v.done, total: v.total, milestones: v.milestones.map((m) => [m.milestone.title, m.state, m.tasks.map((t) => [t.task.title, t.state, t.issue?.key])]) };
};

describe('Move To another computer (BLG-806)', () => {
  it('moves the plan with its chat, board tasks and progress, and it carries on there', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    const before = progress(a, plan.id);
    const keys = a.board.state().issues.map((i) => i.key).sort();

    const moved = await move(a, b, plan.id);
    expect(moved.planId).toBe(plan.id);

    // There: the same plan, running (not paused), in that project, with the same progress and task keys.
    const there = b.plans.need(plan.id);
    expect(there.defaultProject).toBe('api2');
    expect(there.paused).toBe(false);
    expect(there.movedFrom?.name).toBe('This Mac');
    expect(there.body?.title).toBe('Parser');
    expect(progress(b, plan.id)).toEqual(before);
    expect(b.board.state().issues.map((i) => i.key).sort()).toEqual(keys);
    const lexer = b.board.get(there.body!.milestones[0]!.tasks[0]!.issueId!)!;
    expect(lexer.brief.handoff).toBe('Lexer done, grammar next.');
    expect(lexer.projectId).toBe('api2');
    expect(there.epics).toBeDefined();
    // Its chat came along, in its new conversation there.
    const said = b.histories.get(there.home.slice(3)) as LogItem[];
    expect(said.filter((l) => l.type === 'chat').map((l) => (l as { text: string }).text)).toEqual(['make the parser faster', 'Here is the plan.']);
    expect(said.every((l) => l.channel === there.home)).toBe(true);

    // Here: only its record, paused, off the lists; its tasks in the Archive; its conversation put away.
    const record = a.plans.need(plan.id);
    expect(record.movedTo).toMatchObject({ id: '0123456789abcdef', name: 'build-box', planId: plan.id });
    expect(record.paused).toBe(true);
    expect(a.board.state().issues.every((i) => i.archivedAt && i.movedTo === 'build-box')).toBe(true);
    expect(a.archived).toContain(plan.home.slice(3));
    await expect(a.plansWork.startTask(plan.id, 'b')).rejects.toThrow(/moved to build-box/);
  });

  it('keeps old keys as aliases where the board there names them differently', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('core', 'api-core');
    b.board.create({ projectId: 'core', title: 'Something already there' }, { kind: 'beluga' });
    const plan = await runningPlan(a);
    const oldKey = a.board.get(plan.body!.milestones[0]!.tasks[0]!.issueId!)!.key;
    await move(a, b, plan.id);
    const moved = b.board.get(oldKey);
    expect(moved?.title).toBe('Lexer');
    expect(moved?.key).not.toBe(oldKey);
    expect(moved?.aliases).toEqual([oldKey]);
    // The plan there links its tasks there.
    expect(b.plans.need(plan.id).body!.milestones[0]!.tasks[0]!.issueId).toBe(moved?.id);
  });

  it('a move that fails on the way leaves the plan where it was, working', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    // Landing there fails (that project isn't there): nothing is left there, and it runs again here.
    await expect(move(a, b, plan.id, { projectThere: async () => 'missing' })).rejects.toThrow(/project isn’t here/);
    expect(a.plans.need(plan.id)).toMatchObject({ paused: false });
    expect(a.plans.need(plan.id).movedTo).toBeUndefined();
    expect(a.board.state().issues.some((i) => i.archivedAt)).toBe(false);
    expect(b.plans.list()).toEqual([]);
    expect(b.board.state().issues).toEqual([]);
  });

  it('when the old copy can’t be put away, the new one is taken back off', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    a.caller.fail = 'plans.moveDone';
    await expect(move(a, b, plan.id)).rejects.toThrow(/moveDone failed/);
    expect(b.plans.list()).toEqual([]);
    expect(b.board.state().issues).toEqual([]);
    expect(a.plans.need(plan.id)).toMatchObject({ paused: false });
    expect(a.plans.need(plan.id).movedTo).toBeUndefined();
    // And it can move once that works.
    a.caller.fail = undefined;
    await move(a, b, plan.id);
    expect(b.plans.need(plan.id).paused).toBe(false);
  });

  it('moves back again over its own record', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    const before = progress(a, plan.id);
    await move(a, b, plan.id);
    await movePlan({ from: b.caller, to: a.caller, planId: plan.id, fromPlace: { id: '0123456789abcdef', name: 'build-box' }, toPlace: { name: 'This Mac' }, projectThere: async () => 'api' });
    const back = a.plans.need(plan.id);
    expect(back.movedTo).toBeUndefined();
    expect(back.paused).toBe(false);
    expect(progress(a, plan.id)).toEqual(before);
    expect(a.board.state().issues.filter((i) => !i.archivedAt)).toHaveLength(a.board.state().issues.length);
  });

  it('a paused plan stays paused where it lands', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    a.plansWork.setPaused(plan.id, true);
    await move(a, b, plan.id);
    expect(b.plans.need(plan.id).paused).toBe(true);
  });
});

describe('a plan across projects moves with all of them', () => {
  it('each task lands in its own project there, each project’s state too, and they stay on one board', async () => {
    const a = computer('api', 'bob-api', [project('web', 'bob-web')]);
    const b = computer('api2', 'bob-api', [project('web2', 'bob-web')]);
    // Its chat is in no project: both come from its tasks.
    const chat = await a.controller.newChat('api', 'Plan');
    const plan = a.plans.create({ home: `ws:${chat!.id}` }, { kind: 'beluga' });
    a.plans.writeDraft(plan.id, { title: 'P', goal: 'g', milestones: [{ id: 'm1', title: 'M', criteria: ['c'], tasks: [{ id: 'x', title: 'Server', project: 'api' }, { id: 'y', title: 'Client', project: 'web' }] }] }, { kind: 'beluga' });
    a.plansWork.approve(plan.id);
    a.plansWork.setPaused(plan.id, true);
    a.plans.setAlong(plan.id, 'web', { shipped: { at: 1, how: 'pr', number: 8 } });
    const asked: string[] = [];
    await move(a, b, plan.id, { projectThere: async (p) => (asked.push(p.name), b.store.getState().projects.find((x) => x.name === p.name)!.id) });
    expect(asked.sort()).toEqual(['bob-api', 'bob-web']);
    const there = b.plans.need(plan.id);
    expect(there.body!.milestones[0]!.tasks.map((t) => t.project)).toEqual(['api2', 'web2']);
    expect(there.along).toEqual({ web2: { shipped: { at: 1, how: 'pr', number: 8 } } });
    const issues = there.body!.milestones[0]!.tasks.map((t) => b.board.need(t.issueId!));
    expect(issues.map((i) => i.projectId)).toEqual(['api2', 'web2']);
    expect(new Set(issues.map(boardOf)).size).toBe(1);
  });
});

describe('what Move To asks first (BLG-806)', () => {
  const check = (over: object = {}) => ({ running: [], dirty: [], paused: false, project: { name: 'bob-api' }, ...over });
  const fake = (answers: Array<Record<string, unknown>>) => {
    const calls: string[] = [];
    let i = 0;
    const from: MoveCaller = {
      async call(method: string, ...args: unknown[]) {
        calls.push(args.length && typeof args[1] === 'boolean' ? `${method}:${args[1]}` : method);
        if (method === 'plans.moveCheck') return answers[Math.min(i++, answers.length - 1)];
        if (method === 'plans.movePack') return { token: 't', chunks: 1 };
        if (method === 'plans.moveChunk') return '{}';
        return null;
      },
    };
    const to: MoveCaller = { call: async (method: string) => (calls.push(`to:${method}`), method === 'plans.moveLand' ? { id: 'pl_1' } : null) };
    return { from, to, calls };
  };
  const run = (f: ReturnType<typeof fake>, opts: { pause?: boolean } = {}) =>
    movePlan({ from: f.from, to: f.to, planId: 'pl_1', fromPlace: { name: 'This Mac' }, toPlace: { name: 'build-box' }, projectThere: async () => 'p', sleep: async () => undefined, ...opts });

  it('Move To when nothing runs; Pause and Move when something does', async () => {
    const busy = fake([check({ running: ['the agent doing “Fast”'] })]);
    const asked = await run(busy).catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(MoveAsk);
    expect((asked as MoveAsk).kind).toBe('running');
    // Nothing changed: it wasn't even paused.
    expect(busy.calls).toEqual(['plans.moveCheck']);

    const waits = fake([check({ running: ['the agent doing “Fast”'] }), check({ running: ['the agent doing “Fast”'], paused: true }), check({ paused: true })]);
    await run(waits, { pause: true });
    expect(waits.calls).toEqual(['plans.moveCheck', 'plans.setPaused:true', 'plans.moveCheck', 'plans.moveCheck', 'plans.movePack', 'plans.moveChunk', 'to:plans.moveReceive', 'to:plans.moveLand', 'plans.moveDone', 'to:plans.setPaused']);
  });

  it('never asks about changes not committed: they go along as they are (BLG-1447)', async () => {
    const dirty = fake([check({ dirty: ['“Fast”'], paused: true })]);
    const steps: string[] = [];
    await run(dirty, { onStep: (_s: string, words: string) => steps.push(words) } as object);
    expect(dirty.calls).toEqual(['plans.moveCheck', 'plans.movePack', 'plans.moveChunk', 'to:plans.moveReceive', 'to:plans.moveLand', 'plans.moveDone']);
    expect(steps.join(' ')).toContain('changes not committed');
  });

  it('a plan that can’t move says why and changes nothing', async () => {
    const f = fake([check({ blocked: '“Fast” is merging into the plan’s branch' })]);
    await expect(run(f)).rejects.toThrow(/merging/);
    expect(f.calls).toEqual(['plans.moveCheck']);
  });

  it('waiting too long gives up and resumes it here', async () => {
    let t = 0;
    const f = fake([check({ running: ['BLG-1'] })]);
    await expect(run(f, { pause: true, ...({ waitMs: 10, now: () => (t += 6) } as object) })).rejects.toThrow(/didn’t finish in time/);
    expect(f.calls.at(-1)).toBe('plans.setPaused:false');
  });
});

describe('landing a plan (BLG-806)', () => {
  it('the pilot there starts a moved milestone’s agent from the branch it left, once', async () => {
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(b);
    b.plansWork.setPaused(plan.id, true);
    // As it lands: its first milestone was under way on beluga/old over there.
    const p = b.plans.need(plan.id);
    b.plans.movedAway(plan.id, { name: 'elsewhere', at: 1 }, { kind: 'beluga' });
    b.plans.adopt({ ...landPlan(p, { projectId: 'api2', projects: new Map(), home: p.home, ids: new Map(), branches: new Map(), from: { name: 'This Mac', at: 2 }, by: { kind: 'beluga' } }), runs: { m1: { resumeFrom: 'beluga/old' } } });
    b.plansWork.setPaused(plan.id, false);
    for (let i = 0; i < 20 && !b.made.length; i++) await new Promise((r) => setTimeout(r, 5));
    expect(b.made[0]).toMatchObject({ base: 'beluga/old' });
    expect(b.plans.need(plan.id).runs.m1?.resumeFrom).toBeUndefined();
    expect(b.plans.need(plan.id).runs.m1?.agent).toBeDefined();
  });

  it('an open milestone’s next agent starts from the branch its agent left; checks not answered are asked again', () => {
    const plan = {
      id: 'pl_1',
      defaultProject: 'api',
      home: 'ws:old',
      status: 'active',
      draftRev: 1,
      autonomy: 'gated',
      maxParallel: 3,
      testsAt: 'milestone',
      paused: false,
      body: { title: 'P', goal: '', milestones: [{ id: 'm1', title: 'A', criteria: [], tasks: [{ id: 'a', title: 'x', acceptance: [], blockedBy: [], issueId: 'i_old', project: 'api' }] }] },
      runs: { m1: { agent: { worktree: 'w9', branch: 'beluga/a-thing', at: 1, tasks: ['a'] }, checker: 'c9', checkAsked: 5 } },
      watch: { a: { at: 1, reason: 'x', line: 'x' } },
      activity: [],
      createdAt: 0,
      updatedAt: 0,
    } as unknown as Plan;
    const landed = landPlan(plan, { projectId: 'api2', projects: new Map([['api', 'api2']]), home: 'ws:new', ids: new Map([['i_old', 'i_new']]), branches: new Map([['api2', ['beluga/a-thing']]]), from: { name: 'This Mac', at: 9 }, by: { kind: 'beluga' } });
    expect(landed.runs.m1).toEqual({ resumeIn: { api2: 'beluga/a-thing' } });
    expect(landed.body!.milestones[0]!.tasks[0]!.issueId).toBe('i_new');
    expect(landed.watch).toBeUndefined();
    expect(landed.paused).toBe(true);
    expect(landed.home).toBe('ws:new');
  });
});

describe('a moved plan carries its worktrees’ changes, never committed (BLG-1447)', () => {
  const sh = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const temp: string[] = [];
  afterEach(() => temp.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  /** A repo on one commit, and a copy of it: the milestone's worktree there, and its new one here. */
  const repos = () => {
    const a = mkdtempSync(path.join(tmpdir(), 'carry-a-'));
    temp.push(a);
    sh(a, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(a, 'lexer.ts'), 'export const lex = 1;\n');
    sh(a, 'add', '-A');
    sh(a, 'commit', '-q', '-m', 'lexer');
    const b = mkdtempSync(path.join(tmpdir(), 'carry-b-'));
    temp.push(b);
    sh(b, 'clone', '-q', a, '.');
    return { a, b };
  };

  it('packs each open milestone worktree’s changes and scratch files, lands them for its next agent, who gets them as they were', async () => {
    const a = computer('api', 'bob-api');
    const b = computer('api2', 'bob-api');
    const plan = await runningPlan(a);
    // Its pilot has started “Fast”'s agent; paused, it starts nothing more while we stand in for that worktree.
    for (let i = 0; i < 20 && !a.made.length; i++) await new Promise((r) => setTimeout(r, 5));
    a.plansWork.setPaused(plan.id, true);
    const dirs = repos();
    // “Fast” is under way in a worktree here, with work not committed and a screenshot in its scratch folder.
    writeFileSync(path.join(dirs.a, 'lexer.ts'), 'export const lex = 2;\n');
    writeFileSync(path.join(dirs.a, 'grammar.ts'), 'export const g = 1;\n');
    mkdirSync(path.join(dirs.a, '.beluga', 'scratch'), { recursive: true });
    writeFileSync(path.join(dirs.a, '.beluga', 'scratch', '01-lexer.png'), 'png');
    const w = { ...ws('api-m1', 'api', 'Fast', 'worktree'), path: dirs.a, branch: 'beluga/fast' } as Workspace;
    a.store.dispatch({ type: 'projects', projects: a.store.getState().projects.map((p) => (p.id === 'api' ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
    a.plans.setAgent(plan.id, 'm1', { worktree: w.id, branch: 'beluga/fast', at: 1, tasks: ['a', 'b'] });

    expect((await a.plansWork.mover.check(plan.id)).dirty).toEqual(['“Fast”']);
    const pkg = await a.plansWork.mover.pack(plan.id, { to: 'build-box' });
    expect(pkg.version).toBe(2);
    expect(pkg.carry).toHaveLength(1);
    expect(pkg.carry![0]).toMatchObject({ milestone: 'm1', project: 'api' });
    // Nothing was committed there.
    expect(sh(dirs.a, 'log', '--format=%s')).toBe('lexer');
    expect(sh(dirs.a, 'status', '--porcelain')).toContain('lexer.ts');

    await b.plansWork.mover.land(pkg, 'api2', { name: 'This Mac', at: 5 });
    // Its next agent's worktree here (on the branch it left): the work is in it, not committed.
    const landedWords = await (b.plansWork as unknown as { landCarried: (p: string, m: string, pr: string, d: string) => Promise<string | undefined> }).landCarried(plan.id, 'm1', 'api2', dirs.b);
    expect(landedWords).toBe('brought its changes not committed and its scratch folder from This Mac');
    expect(readFileSync(path.join(dirs.b, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\n');
    expect(readFileSync(path.join(dirs.b, 'grammar.ts'), 'utf8')).toBe('export const g = 1;\n');
    expect(readFileSync(path.join(dirs.b, '.beluga', 'scratch', '01-lexer.png'), 'utf8')).toBe('png');
    expect(sh(dirs.b, 'log', '--format=%s')).toBe('lexer');
    // Taken once: a later agent of that milestone starts from its branch alone.
    expect(await (b.plansWork as unknown as { landCarried: (p: string, m: string, pr: string, d: string) => Promise<string | undefined> }).landCarried(plan.id, 'm1', 'api2', dirs.b)).toBeUndefined();
  });

  it('a patch that no longer applies is kept in the new worktree’s scratch folder, never lost', async () => {
    const dirs = repos();
    writeFileSync(path.join(dirs.a, 'lexer.ts'), 'export const lex = 2;\n');
    const wip = await packWip(dirs.a);
    // The branch here went on differently.
    writeFileSync(path.join(dirs.b, 'lexer.ts'), 'export const lex = 9;\n');
    sh(dirs.b, 'commit', '-q', '-am', 'other');
    const said = await landCarried(dirs.b, { milestone: 'm1', project: 'p', wip: wip! }, 'Gaming PC');
    expect(said).toMatch(/didn’t apply/);
    expect(said).toContain(`.beluga/scratch/${CARRIED_PATCH}`);
    expect(readFileSync(path.join(dirs.b, '.beluga', 'scratch', CARRIED_PATCH)).toString('base64')).toBe(wip);
  });

  it('changes from a Mac land on a Windows checkout (CRLF line endings) as they were', async () => {
    const dirs = repos();
    writeFileSync(path.join(dirs.a, 'lexer.ts'), 'export const lex = 2;\n');
    const wip = await packWip(dirs.a);
    // The PC checks files out with CRLF (core.autocrlf), as Git for Windows does.
    sh(dirs.b, 'config', 'core.autocrlf', 'true');
    writeFileSync(path.join(dirs.b, 'lexer.ts'), 'export const lex = 1;\r\n');
    expect(await landCarried(dirs.b, { milestone: 'm1', project: 'p', wip: wip! }, 'This Mac')).toBe('brought its changes not committed from This Mac');
    expect(readFileSync(path.join(dirs.b, 'lexer.ts'), 'utf8')).toBe('export const lex = 2;\r\n');
  });

  it('keeps what a plan carried on disk until it’s taken, and drops it with the plan', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'carry-store-'));
    temp.push(dir);
    new PlanCarry(dir).put('pl_1', [
      { milestone: 'm1', project: 'p', wip: 'AAAA' },
      { milestone: 'm2', project: 'p' },
    ]);
    // A daemon that restarts still has it; what carried nothing isn't kept.
    const again = new PlanCarry(dir);
    expect(again.list('pl_1')).toEqual([{ milestone: 'm1', project: 'p', wip: 'AAAA' }]);
    expect(again.take('pl_1', 'm1', 'other')).toBeUndefined();
    expect(again.take('pl_1', 'm1', 'p')).toMatchObject({ wip: 'AAAA' });
    expect(new PlanCarry(dir).list('pl_1')).toEqual([]);
    again.put('pl_2', [{ milestone: 'm1', project: 'p', wip: 'BBBB' }]);
    again.drop('pl_2');
    expect(new PlanCarry(dir).list('pl_2')).toEqual([]);
  });
});
