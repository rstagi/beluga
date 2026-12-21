import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import { onRemote } from '../src/workspaces/git.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

// BLG-1391: a merge into main kept on this Mac is not shipped. Its task waits In Review until the
// remote has the work (main pushed, from Beluga or by hand), or its pull request merges on GitHub.

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();
let base: string | undefined;
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true });
  base = undefined;
});

describe('onRemote: only what the remote has counts, never local main', () => {
  it('a branch merged (or squashed) into local main is not on origin/main until main is pushed', async () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-origin-')));
    const origin = path.join(base, 'app.git');
    const repo = path.join(base, 'app');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
    execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' });
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-u', 'origin', 'main');
    sh(repo, 'switch', '-c', 'task');
    writeFileSync(path.join(repo, 'a.txt'), 'two\n');
    sh(repo, 'commit', '-am', 'task');
    const tip = sh(repo, 'rev-parse', 'HEAD').trim();
    sh(repo, 'switch', 'main');
    sh(repo, 'merge', '--squash', 'task');
    sh(repo, 'commit', '-m', 'squashed');
    expect(await onRemote(repo, tip, 'origin/main')).toBe(false);
    sh(repo, 'push', 'origin', 'main');
    expect(await onRemote(repo, tip, 'origin/main')).toBe(true);
  });
});

describe('a task merged on this Mac goes Done only once origin has it', () => {
  const wsOf = (id: string, name: string): Workspace => ({ id, projectId: 'api', name, path: `/tmp/${name}`, kind: 'worktree', projectRoot: '/tmp/api', branch: `beluga/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
  const projectWith = (sync: { ahead: number; fetchedAt: number }): Project => ({ id: 'api', name: 'api', root: '/tmp/api', base: 'main', workspaces: [wsOf('w1', 'a'), wsOf('w2', 'b'), wsOf('w3', 'c')], sync: { branch: 'main', upstream: 'origin/main', local: true, behind: 0, onDefault: true, dirty: 0, ...sync } }) as Project;
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  function setup() {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [projectWith({ ahead: 0, fetchedAt: 1 })] });
    const listeners: Array<(e: WorktreeEvent) => void> = [];
    const controller = { onWorktree: (l: (e: WorktreeEvent) => void) => (listeners.push(l), () => undefined) } as unknown as WorkspaceController;
    const board = new Board({ store, dir: null, projectName: () => 'api' });
    /** The commits origin/main has. */
    const remote = new Set<string>();
    const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, onOrigin: async (_root, tip) => remote.has(tip) });
    const doing = (id: string): string => {
      const t = board.create({ projectId: 'api', title: id, status: 'in_progress' }, work.me());
      board.linkWorktree(t.id, id, { branch: `beluga/${id}` }, work.me());
      return t.key;
    };
    const emit = (e: WorktreeEvent): void => listeners.forEach((l) => l(e));
    const sync = (s: { ahead: number; fetchedAt: number }): void => store.dispatch({ type: 'projects', projects: [projectWith(s)] });
    return { board, work, doing, emit, sync, remote };
  }

  it('Merge without push holds it In Review with a line; pushing main afterwards makes it Done', async () => {
    const { board, work, doing, emit, sync, remote } = setup();
    const key = doing('w1');
    emit({ kind: 'merged', id: 'w1', unpushed: { tip: 'abc', upstream: 'origin/main' } });
    expect(board.need(key)).toMatchObject({ status: 'in_review', unpushed: { tip: 'abc' } });
    expect(board.need(key).activity.at(-1)?.text).toBe('merged into main on this Mac, not pushed: it goes Done once origin/main has it: moved this from In Progress to In Review');
    // Main moved, but its remote doesn't have it yet: it waits.
    sync({ ahead: 1, fetchedAt: 2 });
    await tick();
    expect(board.need(key).status).toBe('in_review');
    // Pushed (by Beluga or by hand, seen on the next refresh or fetch).
    remote.add('abc');
    sync({ ahead: 0, fetchedAt: 3 });
    await tick();
    expect(board.need(key)).toMatchObject({ status: 'done' });
    expect(board.need(key).unpushed).toBeUndefined();
    expect(board.need(key).activity.map((a) => a.text)).toContain('its merge is on origin/main now');
    work.stop();
  });

  it('Merge and Push, and a pull request merged on GitHub, still make it Done at once', () => {
    const { board, work, doing, emit } = setup();
    const pushed = doing('w2');
    emit({ kind: 'merged', id: 'w2' });
    expect(board.need(pushed).status).toBe('done');
    // Kept here first, then its pull request merged on GitHub: Done without waiting for main.
    const viaPr = doing('w3');
    emit({ kind: 'merged', id: 'w3', unpushed: { tip: 'def', upstream: 'origin/main' } });
    board.prChanged('w3', { number: 9, url: 'u', state: 'MERGED', title: 't', draft: false, checks: 'passing' });
    expect(board.need(viaPr).status).toBe('done');
    expect(board.need(viaPr).unpushed).toBeUndefined();
    work.stop();
  });

  it('its worktree deleted while it waits: no "what next?" question, and the sweep finds the push', async () => {
    const { board, work, doing, emit, remote } = setup();
    const key = doing('w1');
    emit({ kind: 'merged', id: 'w1', unpushed: { tip: 'abc', upstream: 'origin/main' } });
    emit({ kind: 'removed', id: 'w1' });
    expect(board.need(key).worktreeGone).toBeUndefined();
    await tick();
    remote.add('abc');
    expect(await work.sweepShipped()).toBe(1);
    expect(board.need(key).status).toBe('done');
    work.stop();
  });
});
