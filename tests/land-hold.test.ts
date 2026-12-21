import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { Lander } from '../src/core/land-on-base.js';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import { noteBlockers } from '../src/external/adapters/tools/workspace.js';
import type { LandResult } from '../src/workspaces/land.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** B2-156: a task that lands on its own waits for its open blockers and criteria; a person's merge never does. */

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const ws = { id: 'w1', projectId: 'api', name: 'w1', path: '/tmp/w1', kind: 'worktree', projectRoot: '/tmp/api', branch: 'beluga/fix', landOnBase: true, createdAt: 0, external: false } as unknown as Workspace;

function boardSetup(opts: { wake?: boolean } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: [ws] } as Project] });
  const board = new Board({ store, dir: null, projectName: () => 'api' });
  const woke: string[] = [];
  const work = new BoardWork({ store, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, ...(opts.wake === false ? {} : { wake: (_p: string, channel: string) => void woke.push(channel) }) });
  const me = work.me();
  const blocker = board.create({ projectId: 'api', title: 'Blocker' }, me);
  const task = board.create({ projectId: 'api', title: 'Lands itself', blockedBy: [blocker.id] }, me);
  board.linkWorktree(task.id, 'w1', { branch: 'beluga/fix', name: 'w1' }, me);
  const done = (id: string): void => void board.update(id, { status: 'done' }, me);
  return { store, board, work, me, blocker, task, woke, done };
}

/** A Lander over a log where each `turn()` runs and ends one turn of yours in w1. */
function landerSetup(held: (id: string) => string | undefined) {
  type Card = Extract<LogItem, { type: 'agent' }>;
  let n = 0;
  const card = (status: Card['status']): LogItem => ({ id: `r${n}`, type: 'agent', owner: 'me', requestId: `r${n}`, requester: 'me', status, text: '', ts: 0, channel: 'ws:w1', subagents: [] }) as unknown as LogItem;
  let state = { log: [] as LogItem[], selfId: 'me' };
  const listeners: Array<() => void> = [];
  const said: string[] = [];
  const lands: string[] = [];
  const kept: string[] = [];
  const store = {
    getState: () => state,
    subscribe: (l: () => void) => (listeners.push(l), () => undefined),
    dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')),
  } as unknown as Store;
  const lander = new Lander({
    store,
    find: () => ws,
    land: async (id): Promise<LandResult> => (lands.push(id), { ok: true, landed: 1 }),
    target: () => 'main',
    hasPr: () => false,
    toast: () => undefined,
    askClaude: () => undefined,
    ensureLoaded: () => undefined,
    landed: () => undefined,
    held,
    keep: async (id) => void kept.push(id),
  });
  const set = async (log: LogItem[]): Promise<void> => {
    state = { ...state, log };
    for (const l of listeners) l();
    await tick();
  };
  const turn = async (): Promise<void> => {
    n++;
    await set([...state.log, card('started')]);
    await set([...state.log.slice(0, -1), card('done')]);
  };
  return { lander, turn, said, lands, kept };
}

describe('holding a task’s own land while something is open (B2-156)', () => {
  it('an open blocker holds the turn’s land: committed in the worktree, the reason on the task and in its chat', async () => {
    const b = boardSetup();
    const l = landerSetup((id) => b.work.landHold(id));
    await l.turn();
    expect(l.lands).toEqual([]);
    expect(l.kept).toEqual(['w1']);
    expect(l.said.join('\n')).toContain(`Not landed on main yet: it waits on ${b.blocker.key}`);
    const task = b.board.get(b.task.id)!;
    expect(task.land?.why).toContain(b.blocker.key);
    expect(task.activity.at(-1)?.text).toContain('not landed yet');
  });

  it('an open or not-done criterion holds; a deferred or ticked one does not', async () => {
    const b = boardSetup();
    b.done(b.blocker.id);
    const l = landerSetup((id) => b.work.landHold(id));
    b.board.editBrief(b.task.id, 'acceptance', '- [x] One\n- [ ] Two', b.me);
    await l.turn();
    b.board.editBrief(b.task.id, 'acceptance', '- [x] One\n- [ ] Two — not done: no time', b.me);
    await l.turn();
    expect(l.lands).toEqual([]);
    expect(b.board.get(b.task.id)!.land?.why).toContain('1 acceptance criterion is not met');
    b.board.editBrief(b.task.id, 'acceptance', '- [x] One\n- [ ] Two — deferred: runs with the plan', b.me);
    await l.turn();
    expect(l.lands).toEqual(['w1']);
    expect(b.board.get(b.task.id)!.land).toBeUndefined();
  });

  it('the blocker reaching Done wakes the task, and that turn’s end lands it', async () => {
    const b = boardSetup();
    const l = landerSetup((id) => b.work.landHold(id));
    await l.turn();
    expect(l.lands).toEqual([]);
    b.done(b.blocker.id);
    await tick();
    expect(b.woke).toEqual(['ws:w1']);
    await l.turn();
    expect(l.lands).toEqual(['w1']);
    expect(b.board.get(b.task.id)!.land).toBeUndefined();
  });

  it('a person’s land is never held, and merge_worktree’s answer names the open blockers', async () => {
    const l = landerSetup(() => 'it waits on B2-1 (In Progress)');
    await l.lander.land('w1');
    expect(l.lands).toEqual(['w1']);
    expect(noteBlockers({ openBlockers: () => ['B2-1'] }, 'w1', { merged: true })).toMatchObject({ merged: true, openBlockers: ['B2-1'] });
    expect(noteBlockers({ openBlockers: () => [] }, 'w1', { merged: true })).toEqual({ merged: true });
  });

  it('a blocker reaching Done while the task’s chat is busy wakes it when that turn ends, once', async () => {
    const b = boardSetup();
    const event = (e: string): void => void b.store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: 'r1', requester: 'p-me', event: e, text: '', ts: 1, channel: 'ws:w1' } as never);
    event('started');
    b.done(b.blocker.id);
    await tick();
    expect(b.woke).toEqual([]);
    event('done');
    await tick();
    expect(b.woke).toEqual(['ws:w1']);
    event('started');
    event('done');
    await tick();
    expect(b.woke).toEqual(['ws:w1']);
  });

  it('after a restart, an edit to a blocker that was already Done wakes nothing', async () => {
    const before = boardSetup({ wake: false });
    before.done(before.blocker.id);
    await tick();
    const woke: string[] = [];
    new BoardWork({ store: before.store, board: before.board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, wake: (_p, channel) => void woke.push(channel) });
    await tick();
    before.board.update(before.blocker.id, { title: 'Blocker, renamed' }, before.me);
    await tick();
    expect(woke).toEqual([]);
  });

  it('on start, a held task whose blockers are all Done is woken once; an open blocker wakes nothing', async () => {
    // Before the restart: held, then its blocker reached Done with nobody to wake it.
    const before = boardSetup({ wake: false });
    before.work.landHold('w1');
    before.done(before.blocker.id);
    await tick();
    const woke: string[] = [];
    const after = new BoardWork({ store: before.store, board: before.board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, wake: (_p, channel) => void woke.push(channel) });
    await tick();
    after.wakeHeld();
    before.store.dispatch({ type: 'projects', projects: before.store.getState().projects });
    await tick();
    expect(woke).toEqual(['ws:w1']);

    const open = boardSetup({ wake: false });
    open.work.landHold('w1');
    const none: string[] = [];
    new BoardWork({ store: open.store, board: open.board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, wake: (_p, channel) => void none.push(channel) });
    await tick();
    expect(none).toEqual([]);
  });

  it('on start, a task held only by its criteria (its blockers Done before) is not woken', async () => {
    const before = boardSetup({ wake: false });
    before.done(before.blocker.id);
    await tick();
    before.board.editBrief(before.task.id, 'acceptance', '- [ ] Two', before.me);
    before.work.landHold('w1');
    expect(before.board.get(before.task.id)!.land?.reason).toBe('criteria');
    const woke: string[] = [];
    const after = new BoardWork({ store: before.store, board: before.board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, wake: (_p, channel) => void woke.push(channel) });
    await tick();
    after.wakeHeld();
    await tick();
    expect(woke).toEqual([]);
  });
});
