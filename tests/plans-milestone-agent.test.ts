import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { milestoneAgent } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { taskAgentSeen } from '../src/core/plans/task-agent.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { AgentRef } from '../src/protocol.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-1558: each milestone can have its own builder (agent and model); none: the plan's. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5' };
const LOCAL: AgentRef = { runtime: 'local', label: 'Local model', model: 'http://factory:11434/qwen3' };
const ANTIGRAVITY: AgentRef = { runtime: 'antigravity', label: 'Antigravity' };

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

const body = (safe?: AgentRef): BodyInput => ({
  title: 'Payments',
  goal: 'Take card payments safely.',
  milestones: [
    { id: 'safe', title: 'Safe payments', criteria: ['Nobody pays twice'], ...(safe ? { agent: safe } : {}), tasks: [{ id: 'auth', title: 'Auth on payment routes' }] },
    { id: 'admin', title: 'Admin page', criteria: ['drawn'], dependsOn: [], tasks: [{ id: 'page', title: 'Admin page' }] },
  ],
});

async function running(opts: { safe?: AgentRef; plan?: AgentRef; cantRun?: string; workers?: 'milestone' | 'task'; autonomy?: 'step' | 'gated' } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api', [ws('main', 'api', 'bob-api', 'chat', { askOnly: true } as Partial<Workspace>)])] });
  const made: Array<{ name: string; agent?: AgentRef }> = [];
  let n = 0;
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string, o: { agent?: AgentRef; failed?: (why: string) => void } = {}) => {
      // An agent this Mac can't run: the worktree isn't made, and it says why.
      if (opts.cantRun && o.agent?.runtime === opts.cantRun) {
        o.failed?.(`${o.agent.label} isn’t set up on this Mac`);
        return undefined;
      }
      made.push({ name, ...(o.agent ? { agent: o.agent } : {}) });
      const w = ws(`w${++n}`, projectId, name);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      return w;
    },
    newWorktreeFor: async (projectId: string, name: string, o: { agent?: AgentRef } = {}) => {
      made.push({ name, ...(o.agent ? { agent: o.agent } : {}) });
      const w = ws(`w${++n}`, projectId, name);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      return w;
    },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const work = new PlansWork({ store, plans, board: boardWork, controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, ...(opts.workers ? { workers: opts.workers } : {}) });
  const plan = plans.create({ projectId: 'api', home: 'ws:main', autonomy: opts.autonomy ?? 'gated', ...(opts.plan ? { agent: opts.plan } : {}) }, boardWork.myClaude());
  plans.setMaxParallel(plan.id, 3, boardWork.me());
  const tools = work.forRun('ws:main', 'p-me')!.tools!;
  tools.write(body(opts.safe));
  return { store, plans, work, plan, made, tools, approve: async () => (work.approve(plan.id), await tick(10)) };
}

const madeFor = (made: ReadonlyArray<{ name: string; agent?: AgentRef }>, title: string) => made.find((m) => m.name.includes(title.toLowerCase().replace(/ /g, '-')));

describe('a milestone’s own builder (BLG-1558)', () => {
  it('a milestone’s own builder wins over the plan’s; one with none takes the plan’s', async () => {
    const t = await running({ safe: LOCAL, plan: CODEX });
    await t.approve();
    expect(madeFor(t.made, 'Safe payments')?.agent).toEqual(LOCAL);
    expect(madeFor(t.made, 'Admin page')?.agent).toEqual(CODEX);
    const now = t.plans.need(t.plan.id);
    expect(milestoneAgent(now, 'safe')).toEqual(LOCAL);
    expect(milestoneAgent(now, 'admin')).toEqual(CODEX);
  });

  it('with no builder anywhere, a milestone starts on your default, as before', async () => {
    const t = await running();
    await t.approve();
    expect(t.made).toHaveLength(2);
    expect(t.made.every((m) => !m.agent)).toBe(true);
  });

  it('an agent that can’t run keeps the pick and says why; the other milestone goes on', async () => {
    const t = await running({ safe: ANTIGRAVITY, plan: CODEX, cantRun: 'antigravity' });
    await t.approve();
    const now = t.plans.need(t.plan.id);
    expect(now.body!.milestones.find((m) => m.id === 'safe')!.agent).toEqual(ANTIGRAVITY);
    expect(now.runs.safe?.agent).toBeUndefined();
    const problem = now.activity.find((a) => a.text.startsWith('couldn’t start the agent for “Safe payments”'))?.text;
    expect(problem).toContain('on Antigravity');
    expect(problem).toContain('Antigravity isn’t set up on this Mac');
    expect(problem).toContain('it stays on Antigravity');
    expect(madeFor(t.made, 'Admin page')?.agent).toEqual(CODEX);
  });

  it('you set it on one milestone, and back to the plan’s; the planner’s tools set it, and a rewrite keeps it', async () => {
    const t = await running({ plan: CODEX, autonomy: 'step' });
    expect(t.work.setRoleAgent(t.plan.id, 'builder', LOCAL, 'safe')).toBe('Qwen3 builds “Safe payments”');
    expect(t.plans.need(t.plan.id).draft!.milestones[0]!.agent).toEqual(LOCAL);
    // The plan's own builder didn't move.
    expect(t.plans.need(t.plan.id).agent).toEqual(CODEX);
    // A whole new draft that doesn't name it keeps it.
    t.tools.write(body());
    expect(t.plans.need(t.plan.id).draft!.milestones[0]!.agent).toEqual(LOCAL);
    t.work.setRoleAgent(t.plan.id, 'builder', null, 'safe');
    expect(t.plans.need(t.plan.id).draft!.milestones[0]!.agent).toBeUndefined();
    expect(() => t.work.setRoleAgent(t.plan.id, 'builder', LOCAL, 'nope')).toThrow(/no milestone/);
  });

  it('a task run on its own: its own agent, else its milestone’s, else the plan’s', async () => {
    const t = await running({ safe: LOCAL, plan: CODEX, workers: 'task' });
    await t.approve();
    expect(t.made.find((m) => m.name.includes('auth'))?.agent).toEqual(LOCAL);
    expect(t.made.find((m) => m.name.includes('admin'))?.agent).toEqual(CODEX);
  });

  it('a task card names its milestone’s builder before it starts', () => {
    const plan = { agent: CODEX, body: { title: 'x', goal: '', milestones: [{ id: 'safe', title: 'Safe', criteria: [], agent: LOCAL, tasks: [{ id: 'auth', title: 'Auth', acceptance: [], blockedBy: [] }] }, { id: 'admin', title: 'Admin', criteria: [], tasks: [{ id: 'page', title: 'Page', acceptance: [], blockedBy: [] }] }] } };
    const st = { projects: [], prefs: {} };
    expect(taskAgentSeen(plan as never, { task: { id: 'auth' } }, st).agent).toEqual(LOCAL);
    expect(taskAgentSeen(plan as never, { task: { id: 'page' } }, st).agent).toEqual(CODEX);
    expect(taskAgentSeen(plan as never, { task: { id: 'auth' }, issue: { agent: ANTIGRAVITY } }, st).agent).toEqual(ANTIGRAVITY);
  });
});
