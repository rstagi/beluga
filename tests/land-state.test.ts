import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeIntoMainPrompt } from '../src/agent/sync-main.js';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { Lander } from '../src/core/land-on-base.js';
import { type LogItem, Store, initialState } from '../src/core/store.js';
import { type LandResult, landOnto } from '../src/workspaces/land.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/** B2-160: how a task's own land went is a field on the task, and a git main folder's own changes go to its agent, kept. */

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const ws = { id: 'w1', projectId: 'api', name: 'w1', path: '/tmp/w1', kind: 'worktree', projectRoot: '/tmp/api', branch: 'beluga/fix', landOnBase: true, createdAt: 0, external: false } as unknown as Workspace;

/** A board with one task in w1, a clock you move, and a Lander that reports to it; `land` answers each land. */
function setup(land: (n: number) => Promise<LandResult> | LandResult, solveDirty?: (files: readonly string[]) => Promise<string | undefined>) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: [ws] } as Project] });
  let clock = 1000;
  const board = new Board({ store, dir: null, projectName: () => 'api', now: () => clock });
  const work = new BoardWork({ store, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const me = work.me();
  const blocker = board.create({ projectId: 'api', title: 'Blocker' }, me);
  const task = board.create({ projectId: 'api', title: 'Lands itself' }, me);
  board.linkWorktree(task.id, 'w1', { branch: 'beluga/fix', name: 'w1' }, me);
  type Card = Extract<LogItem, { type: 'agent' }>;
  let n = 0;
  const card = (status: Card['status']): LogItem => ({ id: `r${n}`, type: 'agent', owner: 'me', requestId: `r${n}`, requester: 'me', status, text: '', ts: 0, channel: 'ws:w1', subagents: [] }) as unknown as LogItem;
  let state = { log: [] as LogItem[], selfId: 'me' };
  const listeners: Array<() => void> = [];
  const said: string[] = [];
  const asked: string[] = [];
  const dirtyAsks: (readonly string[])[] = [];
  let tries = 0;
  const lander = new Lander({
    store: { getState: () => state, subscribe: (l: () => void) => (listeners.push(l), () => undefined), dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')) } as unknown as Store,
    find: () => ws,
    land: async () => land(tries++),
    target: () => 'main',
    hasPr: () => false,
    toast: () => undefined,
    askClaude: (prompt) => void asked.push(prompt),
    ensureLoaded: () => undefined,
    landed: () => undefined,
    held: (id) => work.landHold(id),
    keep: async () => undefined,
    solveDirty: async (_id, files) => (dirtyAsks.push(files), solveDirty ? solveDirty(files) : undefined),
    went: (id, l) => work.landWent(id, l),
  });
  const set = async (log: LogItem[]): Promise<void> => {
    state = { ...state, log };
    for (const l of listeners) l();
    await tick();
  };
  /** One turn of yours in w1 runs and ends; the clock moves on first. */
  const turn = async (): Promise<void> => {
    clock += 1000;
    n++;
    await set([...state.log, card('started')]);
    await set([...state.log.slice(0, -1), card('done')]);
    await tick();
  };
  const got = () => board.get(task.id)!;
  return { board, me, blocker, task, turn, got, said, asked, dirtyAsks, block: () => board.relate(task.key, 'blocked_by', blocker.key, true, me) };
}

describe('how a task’s own land went, on the task (B2-160)', () => {
  it('held, solving a conflict, gave up after a second one, then landed; each change moves updatedAt', async () => {
    const results: LandResult[] = [
      { ok: false, reason: 'conflict', files: ['a.ts'] },
      { ok: false, reason: 'conflict', files: ['a.ts'] },
      { ok: true, landed: 1 },
    ];
    const s = setup((n) => results[n]!);
    s.block();
    await s.turn();
    expect(s.got().land).toMatchObject({ state: 'held', reason: 'blockers' });
    const held = s.got().updatedAt;
    s.board.update(s.blocker.id, { status: 'done' }, s.me);
    await s.turn();
    expect(s.got().land).toEqual({ state: 'solving', reason: 'conflict', files: ['a.ts'], tries: 1 });
    expect(s.got().updatedAt).toBeGreaterThan(held);
    expect(s.asked).toHaveLength(1);
    const solving = s.got().updatedAt;
    await s.turn();
    expect(s.got().land).toMatchObject({ state: 'stopped', reason: 'conflict', files: ['a.ts'], tries: 1 });
    expect(s.got().updatedAt).toBeGreaterThan(solving);
    expect(s.asked).toHaveLength(1);
    await s.turn();
    expect(s.got().land).toEqual({ state: 'landed', why: 'Committed to main in the main folder · not pushed yet' });
  });

  it('a landed Plastic task says what the main folder did, as merge_worktree’s mainFolder', async () => {
    const mainFolder = { kind: 'skipped', message: 'The main folder was on cs:4, so it stays there' } as const;
    const s = setup(() => ({ ok: true, landed: 1, mainFolder }));
    await s.turn();
    expect(s.got().land).toMatchObject({ state: 'landed', mainFolder });
  });

  it('a git main folder with your own changes: its agent gets one turn to merge it in; a second refusal in a row stops', async () => {
    const dirty: LandResult = { ok: false, reason: 'dirty', files: ['b.ts'] };
    const s = setup(() => dirty);
    await s.turn();
    expect(s.got().land).toEqual({ state: 'solving', reason: 'dirty', files: ['b.ts'], tries: 1 });
    expect(s.dirtyAsks).toEqual([['b.ts']]);
    await s.turn();
    expect(s.got().land).toMatchObject({ state: 'stopped', reason: 'dirty', files: ['b.ts'] });
    expect(s.dirtyAsks).toHaveLength(1);
    expect(s.said.at(-1)).toContain('your own changes in the main folder');
  });

  it('an unchanged state leaves updatedAt alone', async () => {
    const s = setup(() => ({ ok: true, landed: 0 }));
    s.board.setLand(s.task.id, { state: 'landed' });
    const at = s.got().updatedAt;
    s.board.setLand(s.task.id, { state: 'landed' });
    expect(s.got().updatedAt).toBe(at);
  });
});

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const read = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8');

describe('a git main folder with the owner’s own changes in the same file (B2-160)', () => {
  it('its agent merges the work in with the merge_worktree force steps; the owner’s change is still there, uncommitted, and the task landed', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-land-dirty-'));
    const main = path.join(base, 'app');
    mkdirSync(main);
    sh(main, 'init', '-q', '-b', 'main');
    sh(main, 'config', 'user.email', 't@t');
    sh(main, 'config', 'user.name', 'Tess');
    writeFileSync(path.join(main, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n');
    sh(main, 'add', '.');
    sh(main, 'commit', '-qm', 'init');
    const tree = path.join(base, 'tree');
    sh(main, 'worktree', 'add', '-q', '-b', 'beluga/fix', tree, 'main');
    writeFileSync(path.join(tree, 'a.txt'), 'ONE\ntwo\nthree\nfour\nfive\n');
    sh(tree, 'commit', '-qam', 'task work');
    // The owner's own edit in the same file, another line, not committed.
    writeFileSync(path.join(main, 'a.txt'), 'one\ntwo\nthree\nfour\nFIVE\n');

    const prompts: string[] = [];
    const s = setup(
      () => landOnto(main, tree, 'main'),
      async (files) => {
        // What askClaudeToMerge asks; the "agent" does its steps.
        prompts.push(mergeIntoMainPrompt({ branch: 'beluga/fix', mainFolder: main, conflicts: [], dirty: files }));
        sh(main, 'stash', 'push', '-m', 'before merging beluga/fix');
        sh(main, 'merge', '--no-edit', 'beluga/fix');
        sh(main, 'stash', 'apply');
        sh(main, 'stash', 'drop');
        return undefined;
      },
    );
    await s.turn();
    await waitFor(() => s.got().land?.state === 'solving');
    expect(prompts[0]).toContain('git stash apply');
    expect(prompts[0]).toContain('a.txt');
    await s.turn();
    await waitFor(() => s.got().land?.state === 'landed');
    expect(read(main, 'a.txt').replace(/\r\n/g, '\n')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n');
    expect(sh(main, 'status', '--porcelain')).toContain('a.txt');
    expect(sh(main, 'merge-base', '--is-ancestor', 'beluga/fix', 'main')).toBe('');
    expect(s.said.at(-1)).toMatch(/main/);
  });
});
