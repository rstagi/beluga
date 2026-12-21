import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Lander } from '../src/core/land-on-base.js';
import type { LogItem, Store } from '../src/core/store.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/** Straight to <branch> with no branch of its own (B2-164): a detached HEAD at the base, landed by commit. */

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const ok = (cwd: string, ...args: string[]): boolean => {
  try {
    sh(cwd, ...args);
    return true;
  } catch {
    return false;
  }
};
const read = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');

function commit(dir: string, file: string, text: string, message = `change ${file}`): void {
  writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', message);
}

type Card = Extract<LogItem, { type: 'agent' }>;

async function setup(held?: () => string | undefined) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-nobranch-'));
  const dir = path.join(base, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 'Tess');
  sh(dir, 'config', 'core.autocrlf', 'false');
  commit(dir, 'a.txt', 'one\ntwo\nthree\n', 'init');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const manager = new WorkspaceManager(store);
  await manager.refresh();
  const projectId = manager.list.find((p) => p.root)!.id;

  // A turn ends in the worktree's chat: the Lander, wired to the real manager.
  let n = 0;
  let state = { log: [] as LogItem[], selfId: 'me' };
  const listeners: Array<() => void> = [];
  const asked: string[] = [];
  const said: string[] = [];
  const store2 = {
    getState: () => state,
    subscribe: (l: () => void) => (listeners.push(l), () => undefined),
    dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')),
  } as unknown as Store;
  const lander = new Lander({
    store: store2,
    find: (id) => manager.find(id),
    land: (id, message) => manager.land(id, message),
    target: (ws) => manager.mergeTarget(ws),
    hasPr: () => false,
    toast: () => undefined,
    askClaude: (prompt) => void asked.push(prompt),
    ensureLoaded: () => undefined,
    landed: () => undefined,
    ...(held ? { held } : {}),
    keep: (id, message) => manager.commitAll(id, message),
  });
  const turn = (id: string): void => {
    const card = (status: Card['status']): LogItem => ({ id: `r${n}`, type: 'agent', owner: 'me', requestId: `r${n}`, requester: 'me', status, text: '', ts: 0, channel: `ws:${id}`, subagents: [] }) as unknown as LogItem;
    n++;
    state = { ...state, log: [card('started')] };
    for (const l of listeners) l();
    state = { ...state, log: [card('done')] };
    for (const l of listeners) l();
  };
  return { dir, manager, projectId, lander, turn, asked, said };
}

describe('a new Straight to main worktree with no branch', () => {
  it('makes no branch, works on a detached HEAD at the base, and each turn’s end lands on main in the main folder', async () => {
    const { dir, manager, projectId, turn, lander } = await setup();
    const ws = await manager.createWorktree(projectId, 'fix typo', 'main', { landOnBase: true });
    expect(ws.branch).toBeUndefined();
    expect(sh(dir, 'branch', '--format=%(refname:short)')).toBe('main');
    expect(ok(ws.path, 'symbolic-ref', '-q', 'HEAD')).toBe(false);
    expect(sh(ws.path, 'rev-parse', 'HEAD')).toBe(sh(dir, 'rev-parse', 'main'));

    writeFileSync(path.join(ws.path, 'b.txt'), 'new\n');
    turn(ws.id);
    await waitFor(() => ok(dir, 'cat-file', '-e', 'main:b.txt') && !lander.busy(ws.id));
    expect(read(dir, 'b.txt')).toBe('new\n');
    expect(sh(dir, 'rev-list', '--merges', '--count', 'main')).toBe('0');

    // The next turn lands from where the last one left it.
    writeFileSync(path.join(ws.path, 'c.txt'), 'more\n');
    turn(ws.id);
    await waitFor(() => ok(dir, 'cat-file', '-e', 'main:c.txt'));
    expect(sh(dir, 'branch', '--format=%(refname:short)')).toBe('main');
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 0, ahead: 0 });
  });

  it('a change landed on main meanwhile in the same lines is a land conflict: the agent rebases its detached work, and it lands', async () => {
    const { dir, manager, projectId, turn, asked, lander } = await setup();
    const ws = await manager.createWorktree(projectId, 'edit', 'main', { landOnBase: true });
    commit(dir, 'a.txt', 'one\nTWO\nthree\n', 'meanwhile on main');
    writeFileSync(path.join(ws.path, 'a.txt'), 'one\n2\nthree\n');
    turn(ws.id);
    await waitFor(() => asked.length === 1 && !lander.busy(ws.id));
    expect(asked[0]).toContain('git rebase main');
    // Its work is kept, committed on its HEAD; main has only its own change.
    expect(sh(ws.path, 'show', 'HEAD:a.txt')).toBe('one\n2\nthree');
    expect(read(dir, 'a.txt')).toBe('one\nTWO\nthree\n');

    // The agent does what it was asked, on the detached HEAD.
    expect(ok(ws.path, 'rebase', 'main')).toBe(false);
    writeFileSync(path.join(ws.path, 'a.txt'), 'one\nTWO 2\nthree\n');
    sh(ws.path, 'add', 'a.txt');
    execFileSync('git', ['rebase', '--continue'], { cwd: ws.path, stdio: 'pipe', env: { ...process.env, GIT_EDITOR: 'true' } });
    turn(ws.id);
    await waitFor(() => read(dir, 'a.txt') === 'one\nTWO 2\nthree\n');
    expect(sh(dir, 'log', '-2', '--format=%s', 'main').split('\n')[1]).toBe('meanwhile on main');
  });

  it('held work is committed on its HEAD, warned about on Delete, kept by Archive and Restore, and lands later', async () => {
    let why: string | undefined = 'B2-1 is not Done';
    const { dir, manager, projectId, turn, said } = await setup(() => why);
    const ws = await manager.createWorktree(projectId, 'held', 'main', { landOnBase: true });
    writeFileSync(path.join(ws.path, 'b.txt'), 'held\n');
    turn(ws.id);
    await waitFor(() => sh(ws.path, 'status', '--porcelain') === '');
    expect(said.some((s) => s.startsWith('Not landed on main yet'))).toBe(true);
    const work = sh(ws.path, 'rev-parse', 'HEAD');
    expect(ok(dir, 'merge-base', '--is-ancestor', work, 'main')).toBe(false);
    expect((await manager.deleteLoss(ws.id)).unpushed).toBe(1);

    await manager.archive(ws.id);
    expect(manager.find(ws.id)?.archived).toBe(true);
    // No branch has it, yet git still does: the archive's ref keeps it.
    const refs = sh(dir, 'for-each-ref', '--format=%(refname)', 'refs/klaud/archive').split('\n').filter(Boolean);
    expect(refs.some((r) => ok(dir, 'merge-base', '--is-ancestor', work, r))).toBe(true);

    await manager.restore(ws.id);
    expect(sh(ws.path, 'rev-parse', 'HEAD')).toBe(work);
    why = undefined;
    turn(ws.id);
    await waitFor(() => ok(dir, 'cat-file', '-e', 'main:b.txt'));
    expect(sh(dir, 'rev-parse', 'main')).toBe(work);
  });

  it('a stopped land keeps the work on its HEAD: main folder changes of your own in its file stop it, and nothing is lost', async () => {
    const { dir, manager, projectId } = await setup();
    const ws = await manager.createWorktree(projectId, 'stopped', 'main', { landOnBase: true });
    writeFileSync(path.join(ws.path, 'a.txt'), 'task\n');
    writeFileSync(path.join(dir, 'a.txt'), 'mine\n');
    expect(await manager.land(ws.id, 'Task')).toEqual({ ok: false, reason: 'dirty', files: ['a.txt'] });
    expect(sh(ws.path, 'show', 'HEAD:a.txt')).toBe('task');
    expect(read(dir, 'a.txt')).toBe('mine\n');
  });

  it('Work on a Branch gives it a branch at its HEAD, and it stops landing by itself', async () => {
    const { dir, manager, projectId } = await setup();
    const ws = await manager.createWorktree(projectId, 'branch later', 'main', { landOnBase: true });
    commit(ws.path, 'b.txt', 'x\n');
    const head = sh(ws.path, 'rev-parse', 'HEAD');
    await manager.setLandOnBase(ws.id, false);
    const now = manager.find(ws.id)!;
    expect(now.landOnBase).toBeUndefined();
    expect(now.branch).toMatch(/branch-later$/);
    expect(sh(dir, 'rev-parse', now.branch!)).toBe(head);
    expect(sh(ws.path, 'symbolic-ref', '--short', 'HEAD')).toBe(now.branch);
  });
});

describe('a Straight to main worktree made before B2-164, with its branch', () => {
  it('keeps its branch and still lands when its turn ends', async () => {
    const { dir, manager, projectId, turn } = await setup();
    const ws = await manager.createWorktree(projectId, 'old one', 'main');
    await manager.setLandOnBase(ws.id, true);
    expect(manager.find(ws.id)).toMatchObject({ landOnBase: true, branch: ws.branch });
    writeFileSync(path.join(ws.path, 'b.txt'), 'old\n');
    turn(ws.id);
    await waitFor(() => ok(dir, 'cat-file', '-e', 'main:b.txt'));
    expect(sh(dir, 'rev-parse', 'main')).toBe(sh(dir, 'rev-parse', ws.branch!));
  });
});
