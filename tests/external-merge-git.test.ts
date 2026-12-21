import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { otherTools } from '../src/agent/other-tools.js';
import type { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { callTool } from '../src/external/adapters/mcp-tools.js';
import { sessionWorkspace } from '../src/external/adapters/session-workspace.js';
import { workspaceTools } from '../src/external/adapters/tools/workspace.js';
import type { Grant } from '../src/external/domain/grant.js';
import type { ChatControl } from '../src/external/ports/chat-control.js';
import type { ChatRead } from '../src/external/ports/chat-read.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/**
 * B2-74: merge_worktree from an external agent, over a real git project. A board (Carina) starts a
 * task with the main folder's uncommitted files and asks for the merge when its agent ends: the
 * files the task changed are still uncommitted in the main folder, and that must not stop the merge.
 * What does stop it is said to the caller.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trimEnd();
const write = (dir: string, rel: string, text: string): void => writeFileSync(path.join(dir, rel), text);
const read = (dir: string, rel: string): string => readFileSync(path.join(dir, rel), 'utf8');

/** A git project whose main folder has uncommitted work, and a task started with it, as start_task with localChanges does. */
async function setup() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-external-merge-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'app');
  mkdirSync(root, { recursive: true });
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.email', 't@example.com');
  sh(root, 'config', 'user.name', 'Tess');
  sh(root, 'config', 'core.autocrlf', 'false');
  write(root, 'rules.txt', 'one\ntwo\nthree\n');
  write(root, 'notes.txt', 'notes\n');
  sh(root, 'add', '.');
  sh(root, 'commit', '-qm', 'init');
  // Yours, uncommitted: an edit, a new card, and an edit the task never touches.
  write(root, 'rules.txt', 'ONE\ntwo\nthree\n');
  write(root, 'card.json', '{"status":"todo"}\n');
  write(root, 'notes.txt', 'notes of mine\n');

  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(wsStore);
  await mgr.refresh();
  const projectId = mgr.list.find((p) => p.root)!.id;
  const store = new Store(initialState('room'));
  const ctl = new WorkspaceController({ manager: mgr, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), otherTools });
  const carry = await mgr.prepareCarry(projectId);
  const ws = await mgr.createWorktree(projectId, 'the task', 'main');
  await carry.lay(ws.id);
  await ctl.refresh();

  const reads = {
    projects: () => [{ id: projectId, name: 'app' }],
    chats: () => [{ id: ws.id, kind: 'project', title: ws.name, projectId, projectName: 'app', status: 'idle', createdBy: 'you', creationSource: 'beluga' }],
    runtimes: async () => [],
  } as unknown as ChatRead;
  const tools = workspaceTools(reads, sessionWorkspace({ store, workspaces: ctl } as unknown as Session), {} as ChatControl);
  const deps = { audit: { append: () => undefined, recent: () => [] }, ask: async () => 'yes' as const, now: Date.now, always: new Set<string>(), live: () => true, cards: new Map() };
  const grant: Grant = { id: 'g', name: 'Board', clientId: 'c', redirectHost: 'h', route: 'local', level: 'full', projects: 'all', chats: { dms: false, groups: false }, createdAt: 0, expiresAt: Date.now() + 60_000, lastSeen: 0 };
  /** The call as the MCP server makes it: what the caller reads, and whether it came as an error. */
  const merge = async (): Promise<{ isError: boolean; said: Record<string, unknown> }> => {
    const out = await callTool(tools.find((t) => t.name === 'merge_worktree')!, { worktree: ws.id }, grant, deps as never);
    return { isError: Boolean(out.isError), said: JSON.parse((out.content[0] as { text: string }).text) };
  };
  return { root, mgr, ws, merge, ctl };
}

describe('merge_worktree on a git task started with the main folder’s uncommitted files (B2-74)', () => {
  it('merges: what the task changed replaces your uncommitted copy of it, and your other changes stay', async () => {
    const { root, mgr, ws, merge } = await setup();
    write(ws.path, 'rules.txt', 'ONE\ntwo\nthree\nfour\n');
    write(ws.path, 'card.json', '{"status":"done"}\n');
    await mgr.commitAll(ws.id, 'The task’s work');

    expect(await merge()).toEqual({ isError: false, said: { merged: true } });
    expect(sh(root, 'show', 'HEAD:rules.txt')).toBe('ONE\ntwo\nthree\nfour');
    expect(sh(root, 'show', 'HEAD:card.json')).toBe('{"status":"done"}');
    // Only what the task never took is still uncommitted, as it was; nothing is left in the stash.
    expect(sh(root, 'status', '--porcelain')).toBe(' M notes.txt');
    expect(read(root, 'notes.txt')).toBe('notes of mine\n');
    expect(sh(root, 'stash', 'list')).toBe('');
  });

  it('a file you changed again since is a clash: nothing is merged, it is named, and the main folder is as it was', async () => {
    const { root, mgr, ws, merge } = await setup();
    write(ws.path, 'card.json', '{"status":"done"}\n');
    await mgr.commitAll(ws.id, 'The task’s work');
    write(root, 'card.json', '{"status":"doing"}\n');
    const head = sh(root, 'rev-parse', 'HEAD');
    const before = sh(root, 'status', '--porcelain');

    expect(await merge()).toEqual({ isError: false, said: { merged: false, reason: 'dirty', files: ['card.json'] } });
    expect(sh(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(root, 'status', '--porcelain')).toBe(before);
    expect(read(root, 'card.json')).toBe('{"status":"doing"}\n');
    expect(read(root, 'rules.txt')).toBe('ONE\ntwo\nthree\n');
    expect(sh(root, 'stash', 'list')).toBe('');
  });

  it('a merge that can’t be tried is an error that says why', async () => {
    const { root, ws, merge } = await setup();
    write(ws.path, 'own.txt', 'not committed\n');
    const head = sh(root, 'rev-parse', 'HEAD');

    const got = await merge();
    expect(got.isError).toBe(true);
    expect(String(got.said.message)).toMatch(/uncommitted changes/);
    expect(sh(root, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('an archive asked for while its merge runs waits for the merge, and a merge asked for while it is archived is refused (B2-131)', async () => {
    const { root, mgr, ws, ctl } = await setup();
    write(ws.path, 'card.json', '{"status":"done"}\n');
    await mgr.commitAll(ws.id, 'The task’s work');
    const merging = ctl.merge(ws.id);
    const archiving = ctl.archive(ws.id);
    expect(await merging).toMatchObject({ ok: true });
    expect(await archiving).toBe(true);
    expect(sh(root, 'show', 'HEAD:card.json')).toBe('{"status":"done"}');
    expect(existsSync(ws.path)).toBe(false);

    const next = await mgr.createWorktree(mgr.find(ws.id)!.projectId, 'next task', 'main');
    await ctl.refresh();
    let why = '';
    const gone = ctl.archive(next.id);
    expect(await ctl.merge(next.id, { failed: (w) => (why = w) })).toBeUndefined();
    expect(why).toMatch(/being archived/);
    expect(await gone).toBe(true);
  });

  it('two merges of one task at once (the UI and an agent) make one merge, and both hear it went (B2-131)', async () => {
    const { root, mgr, ws, ctl } = await setup();
    write(ws.path, 'card.json', '{"status":"both"}\n');
    await mgr.commitAll(ws.id, 'The task’s work');
    const before = sh(root, 'rev-list', '--count', 'HEAD');
    const [a, b] = await Promise.all([ctl.merge(ws.id), ctl.merge(ws.id, { force: true })]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(sh(root, 'show', 'HEAD:card.json')).toBe('{"status":"both"}');
    expect(Number(sh(root, 'rev-list', '--count', 'HEAD')) - Number(before)).toBeLessThanOrEqual(2);
  });
});
