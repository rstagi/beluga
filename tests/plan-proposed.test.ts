import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { Autonomy } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { planView } from '../src/core/plans/progress.js';
import { milestonePrompt, workerNote } from '../src/core/plans/prompt.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { Project } from '../src/workspaces/types.js';

/** B2-127: a task an agent working a plan's task opens is that task's proposal: the plan's chat hears of it, and its milestone holds for it. */

function setup(autonomy: Autonomy) {
  const store = new Store(initialState('room'));
  const project: Project = { id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: [{ id: 'main', projectId: 'api', name: 'api', path: '/tmp/api', kind: 'chat', projectRoot: '/tmp/api', createdAt: 0, external: false } as never] };
  store.dispatch({ type: 'projects', projects: [project] });
  const controller = { onWorktree: () => () => undefined, newWorktree: async () => undefined } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'api' });
  const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null });
  const asked: Array<{ prompt: string; channel: string }> = [];
  const plansWork = new PlansWork({ store, plans, board: work, git: null, askClaude: (prompt, channel) => void asked.push({ prompt, channel }), intend: () => undefined, delayMs: 0 });
  const plan = plans.create({ projectId: 'api', home: 'ws:main', autonomy }, work.myClaude());
  const head = plansWork.forRun('ws:main', 'p-me')!.tools!;
  head.write({ title: 'P', goal: 'g', milestones: [{ id: 'm1', title: 'One', criteria: ['works'], tasks: [{ id: 'a', title: 'A' }] }] });
  plansWork.approve(plan.id);
  // The plan's task "a" at work in worktree w1, its agent with the board tools.
  const a = board.list().find((i) => i.plan?.task === 'a')!;
  board.linkWorktree(a.id, 'w1', {}, work.myClaude());
  const agent = work.forRun('ws:w1', 'p-me')!.tools!;
  const view = () => planView(plans.need(plan.id), board.state());
  return { board, plans, plansWork, work, head, agent, asked, view, a, id: plan.id };
}

describe('a task a plan’s task agent opens', () => {
  it('carries the plan, milestone and task that proposed it, and wakes the plan’s chat once with it', () => {
    const t = setup('gated');
    t.agent.create({ title: 'Fix the login race', goal: 'Logins never fail twice', acceptance: 'two logins at once both pass' });
    const made = t.board.list().find((i) => i.title === 'Fix the login race')!;
    expect(made.proposedBy).toEqual({ id: t.id, milestone: 'm1', task: 'a' });
    expect(made.plan).toBeUndefined();
    const woke = t.asked.filter((x) => x.prompt.includes(made.key));
    expect(woke).toHaveLength(1);
    expect(woke[0]!.channel).toBe('ws:main');
    expect(woke[0]!.prompt).toContain('Fix the login race');
    expect(woke[0]!.prompt).toContain('Logins never fail twice');
    expect(woke[0]!.prompt).toContain(t.a.key);
    // Backlog is still open on the board: the milestone would wait on it forever.
    expect(woke[0]!.prompt).toContain('status canceled;');
  });

  it('holds its milestone open (not checked) until it is in the plan or closed', () => {
    const t = setup('gated');
    t.board.update(t.a.id, { status: 'in_review' }, t.work.myClaude());
    expect(t.view().milestones[0]!.state).toBe('gate');
    t.agent.create({ title: 'Fix the login race' });
    const made = t.board.list().find((i) => i.title === 'Fix the login race')!;
    const m = t.view().milestones[0]!;
    expect(m.state).toBe('running');
    expect(m.proposed?.map((i) => i.key)).toEqual([made.key]);
    expect(m.total).toBe(2);
    expect(t.view().next).toMatchObject({ kind: 'waiting' });
    expect((t.view().next as { why: string }).why).toContain(made.key);
    // Closed on the board: the milestone goes on to its check.
    t.board.update(made.id, { status: 'canceled' }, t.work.myClaude());
    expect(t.view().milestones[0]!.state).toBe('gate');
  });

  it('off autopilot, the head agent’s add waits for the user’s approval; approved, it is in the plan', () => {
    const t = setup('gated');
    t.agent.create({ title: 'Fix the login race' });
    const made = t.board.list().find((i) => i.title === 'Fix the login race')!;
    t.head.update([{ op: 'add_task', milestone: 'm1', task: { id: 'race', title: 'Fix the login race', issue: made.key } as never }]);
    expect(t.plans.need(t.id).draft).toBeDefined();
    expect(t.view().next.kind).toBe('review_changes');
    expect(t.board.get(made.id)!.plan).toBeUndefined();
    expect(t.view().milestones[0]!.proposed?.map((i) => i.key)).toEqual([made.key]);
    t.plansWork.approve(t.id);
    expect(t.board.get(made.id)!.plan).toMatchObject({ id: t.id, milestone: 'm1', task: 'race' });
    expect(t.view().milestones[0]!.proposed).toBeUndefined();
  });

  it('on autopilot, the head agent’s add applies at once, with no user step', () => {
    const t = setup('autopilot');
    t.agent.create({ title: 'Fix the login race' });
    const made = t.board.list().find((i) => i.title === 'Fix the login race')!;
    t.head.update([{ op: 'add_task', milestone: 'm1', task: { id: 'race', title: 'Fix the login race', issue: made.key } as never }]);
    expect(t.plans.need(t.id).draft).toBeUndefined();
    expect(t.board.get(made.id)!.plan).toMatchObject({ id: t.id, milestone: 'm1', task: 'race' });
    expect(t.view().milestones[0]!.proposed).toBeUndefined();
  });

  it('opened outside a plan’s task, it is no proposal and wakes no plan', () => {
    const t = setup('gated');
    const chat = t.work.forRun('ws:other', 'p-me')!.tools!;
    chat.create({ title: 'Unrelated', project: 'api' });
    expect(t.board.list().find((i) => i.title === 'Unrelated')!.proposedBy).toBeUndefined();
    expect(t.asked.some((x) => x.prompt.includes('Unrelated'))).toBe(false);
  });
});

describe('a plan’s task agent is told', () => {
  it('to propose a fix too big for its task with task_create, and to go on', () => {
    const t = setup('gated');
    const v = t.view();
    for (const brief of [workerNote(v, 'a'), milestonePrompt(v, v.milestones[0]!, v.milestones[0]!.tasks)]) expect(brief).toMatch(/task_create[\s\S]*go on with your own task/);
  });
});
