import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { briefPrompt } from '../src/core/board/prompt.js';
import { BoardWork, wakePrompt } from '../src/core/board/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** B2-154: a task's idle chat gets one turn from Beluga when its last blocker reaches Done. */

const ws = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'api', name: id, path: `/tmp/${id}`, kind: 'worktree', projectRoot: '/tmp/api', branch: `beluga/${id}`, createdAt: 0, external: false, ...more }) as unknown as Workspace;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function setup(worktrees: Workspace[] = [ws('wt')]) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: worktrees } as Project] });
  const board = new Board({ store, dir: null, projectName: () => 'api' });
  const woke: Array<{ prompt: string; channel: string; notice: string }> = [];
  const work = new BoardWork({ store, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, wake: (prompt, channel, notice) => void woke.push({ prompt, channel, notice }) });
  const me = work.me();
  const a = board.create({ projectId: 'api', title: 'Blocker A' }, me);
  const b = board.create({ projectId: 'api', title: 'Blocker B' }, me);
  const task = board.create({ projectId: 'api', title: 'Blocked', blockedBy: [a.id, b.id] }, me);
  board.linkWorktree(task.id, 'wt', { branch: 'beluga/wt', name: 'wt' }, me);
  const done = (id: string): void => void board.update(id, { status: 'done' }, me);
  return { store, board, work, me, a, b, task, woke, done };
}

describe('waking a blocked task’s agent when its blockers are Done (B2-154)', () => {
  it('the last blocker reaching Done queues one turn in the task’s idle chat; an open one wakes nothing', async () => {
    const { a, b, task, woke, done } = setup();
    done(a.id);
    await tick();
    expect(woke).toEqual([]);
    done(b.id);
    await tick();
    expect(woke.map((w) => w.channel)).toEqual(['ws:wt']);
    expect(woke[0]!.prompt).toContain(`Every task blocking ${task.key} is Done`);
    expect(woke[0]!.prompt).toMatch(/^\[Beluga: an automatic notice/);
    expect(woke[0]!.prompt).not.toContain('Blocker A');
  });

  it('once per unblock: a later change to a Done blocker, or both closing at once, wakes it once', async () => {
    const { board, me, a, b, woke, done } = setup();
    done(a.id);
    done(b.id);
    await tick();
    board.update(b.id, { title: 'Blocker B, renamed' }, me);
    await tick();
    expect(woke).toHaveLength(1);
  });

  it('no wake while a turn runs or a card waits in its chat', async () => {
    const busy = setup();
    busy.store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: 'r1', requester: 'p-me', event: 'started', text: '', ts: 1, channel: 'ws:wt' } as never);
    busy.done(busy.a.id);
    busy.done(busy.b.id);
    await tick();
    expect(busy.woke).toEqual([]);

    const card = setup();
    card.store.dispatch({ type: 'approval_add', approval: { id: 'ap', kind: 'tool', title: 'Run it', detail: '', channel: 'ws:wt' } });
    card.done(card.a.id);
    card.done(card.b.id);
    await tick();
    expect(card.woke).toEqual([]);
  });

  it('no wake for an archived worktree, a task with no worktree, or a task that is closed', async () => {
    const archived = setup([ws('wt', { archived: true })]);
    archived.done(archived.a.id);
    archived.done(archived.b.id);

    const none = setup([]);
    none.done(none.a.id);
    none.done(none.b.id);

    const closed = setup();
    closed.board.update(closed.task.id, { status: 'canceled' }, closed.me);
    closed.done(closed.a.id);
    closed.done(closed.b.id);
    await tick();
    expect([...archived.woke, ...none.woke, ...closed.woke]).toEqual([]);
  });

  it('says how to bring the work in the way the folder takes main', () => {
    const two = { done: ['B2-2'], other: [] };
    expect(wakePrompt('B2-1', two, {}, 'origin/main')).toContain('rebase onto origin/main or merge it');
    expect(wakePrompt('B2-1', two, { base: 'develop' })).toContain('from develop');
    expect(wakePrompt('B2-1', two, { plasticTask: {} as never })).toContain('Plastic update (cm update)');
  });
});

describe('waking it when its last open blocker is Canceled, deleted or unlinked (B2-159)', () => {
  it('the last open blocker becoming Canceled wakes it once, with nothing to bring in', async () => {
    const { board, me, a, b, task, woke } = setup();
    board.update(a.id, { status: 'canceled' }, me);
    await tick();
    expect(woke).toEqual([]);
    board.update(b.id, { status: 'canceled' }, me);
    await tick();
    board.update(b.id, { title: 'Still canceled' }, me);
    await tick();
    expect(woke).toHaveLength(1);
    expect(woke[0]!.prompt).toContain(`No task blocks ${task.key} any more`);
    expect(woke[0]!.prompt).toContain('done or no longer blocking');
    expect(woke[0]!.prompt).not.toMatch(/merged|git fetch/);

    // One Done, one Canceled: bring the Done one's work in.
    const mixed = setup();
    mixed.done(mixed.a.id);
    mixed.board.update(mixed.b.id, { status: 'canceled' }, mixed.me);
    await tick();
    expect(mixed.woke).toHaveLength(1);
    expect(mixed.woke[0]!.prompt).toContain(`The work of ${mixed.a.key} is merged`);
    expect(mixed.woke[0]!.prompt).toContain('git fetch');
  });

  it('deleting the last open blocker wakes it once', async () => {
    const { board, a, b, woke, done } = setup();
    done(a.id);
    await tick();
    board.remove(b.id);
    await tick();
    expect(woke).toHaveLength(1);
  });

  it('removing the last open blocked_by link wakes it once; removing one of two wakes nothing', async () => {
    const { board, me, a, b, task, woke } = setup();
    board.relate(task.id, 'blocked_by', a.id, false, me);
    await tick();
    expect(woke).toEqual([]);
    board.relate(task.id, 'blocked_by', b.id, false, me);
    await tick();
    board.update(task.id, { title: 'Blocked no more' }, me);
    await tick();
    expect(woke).toHaveLength(1);
    expect(woke[0]!.prompt).toContain(`No task blocks ${task.key} any more.`);
  });
});

describe('a blocked task’s first prompt (B2-159)', () => {
  it('tells its agent to work beside an open blocker; a task with none hears nothing of it', () => {
    const { board, me, task } = setup();
    const free = board.create({ projectId: 'api', title: 'Free' }, me);
    expect(briefPrompt(board.state(), board.get(task.id)!)).toContain('Don’t wait for them and don’t do their work');
    expect(briefPrompt(board.state(), free)).not.toContain('Don’t wait for them');
  });
});
