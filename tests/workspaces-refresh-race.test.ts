import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** Runs once while a refresh reads git status (after it read the workspace records). */
let duringStatus: (() => void) | undefined;
/** One project's git status waits on `gate` (a project read slower than the others). */
let slowStatus: { readonly root: string; readonly gate: Promise<void> } | undefined;
vi.mock('../src/workspaces/git.js', async (importOriginal) => {
  const git = await importOriginal<typeof import('../src/workspaces/git.js')>();
  return {
    ...git,
    status: async (...args: Parameters<typeof git.status>) => {
      const hook = duringStatus;
      duringStatus = undefined;
      hook?.();
      if (slowStatus && realpathSync(args[0]) === slowStatus.root) await slowStatus.gate;
      return git.status(...args);
    },
  };
});

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function repo(parent: string): string {
  const origin = path.join(parent, 'app.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  const dir = path.join(parent, 'code', 'app');
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), '# hi\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', 'init');
  sh(dir, 'remote', 'add', 'origin', origin);
  sh(dir, 'push', '-u', 'origin', 'main');
  sh(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}

describe('a refresh reading git while a workspace changes (BLG-499)', () => {
  it('never puts back the agent, or the name, a workspace had when it began', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-ws-race-')));
    repo(base);
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const project = mgr.list.find((p) => p.root)!;
    const ws = await mgr.createWorktree(project.id, 'on-codex');
    const chat = await mgr.createChat(project.id, 'Quick question');
    mgr.setAgent(ws.id, { runtime: 'codex', label: 'Codex' });
    mgr.setAgent(chat.id, { runtime: 'codex', label: 'Codex' });
    // Handed back to your default (and the chat renamed) while a refresh is reading git status.
    duringStatus = () => {
      mgr.setAgent(ws.id, undefined);
      mgr.setAgent(chat.id, undefined);
      mgr.rename(chat.id, 'Renamed meanwhile');
    };
    await mgr.refresh();
    expect(duringStatus).toBeUndefined();
    expect(mgr.find(ws.id)?.agent).toBeUndefined();
    expect(mgr.find(ws.id)).toMatchObject({ branch: 'beluga/on-codex', base: 'origin/main', kind: 'worktree', status: expect.objectContaining({ changed: 0 }) });
    expect(mgr.find(chat.id)?.agent).toBeUndefined();
    expect(mgr.find(chat.id)?.name).toBe('Renamed meanwhile');
  });

  it('never puts back a record that changed after its project was read, while another project is still read', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-ws-race-')));
    const fast = repo(base);
    const slowParent = path.join(base, 'other');
    mkdirSync(slowParent);
    const slow = repo(slowParent);
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [slow], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const project = mgr.list.find((p) => p.root === fast)!;
    const ws = await mgr.createWorktree(project.id, 'a-thread');
    const before = { parent: 'ws:chat-1', parentTitle: 'Chat', root: 'ws:chat-1', depth: 1, task: 'Do it', by: 'r1', startedAt: 1, owed: ['r2'] };
    mgr.setThread(ws.id, before);
    // The slow project's git status waits; the fast one is read in full meanwhile.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    slowStatus = { root: slow, gate };
    const refreshing = mgr.refresh();
    await new Promise((r) => setTimeout(r, 300));
    // A thread's turn ends now: its result is saved after the fast project was read.
    const after = { ...before, owed: [], outcome: { state: 'done' as const, summary: 'Round 3', at: 2, delivered: false } };
    mgr.setThread(ws.id, after);
    release();
    await refreshing;
    expect(mgr.find(ws.id)?.thread).toEqual(after);
  });

  it('keeps a chat’s worktrees, their link back, and where its session went when that changes during a refresh (#892 with #893)', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-ws-race-')));
    const fast = repo(base);
    const slowParent = path.join(base, 'other');
    mkdirSync(slowParent);
    const slow = repo(slowParent);
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [slow], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const project = mgr.list.find((p) => p.root === fast)!;
    const chat = await mgr.createChat(project.id, 'Fix it');
    const { wt } = await mgr.attachWorktree(chat.id, 'fix-it');
    let release!: () => void;
    slowStatus = { root: slow, gate: new Promise<void>((r) => (release = r)) };
    const refreshing = mgr.refresh();
    await new Promise((r) => setTimeout(r, 300));
    // Its agent ran in the worktree: its session is filed there now, saved while the slow project is read.
    mgr.rememberSession(chat.id, 'sess-1', 'claude', wt.path);
    release();
    await refreshing;
    expect(mgr.find(chat.id)).toMatchObject({ worktrees: [wt.id], sessionId: 'sess-1', sessionDir: wt.path });
    expect(mgr.find(wt.id)?.chat).toBe(chat.id);
    expect(mgr.primaryOf(mgr.find(chat.id)!)?.id).toBe(wt.id);
  });
});
