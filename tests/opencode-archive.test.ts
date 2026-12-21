import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveOpenCodeSessions, restoreOpenCodeSessions } from '../src/agent/runtime/opencode/archive.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** B2-168: archiving an OpenCode chat archives it in OpenCode too, with every subagent's session under it. */

interface FakeSession {
  id: string;
  parentID?: string;
  directory: string;
  time: { created: number; updated: number; archived?: number };
}

let home: string;
let server: Server;
let sessions: FakeSession[];
let url: string;

/** OpenCode's server, as much as archiving uses: list, children and update. */
beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-oc-archive-'));
  const t = { created: 1, updated: 1 };
  sessions = [
    { id: 'ses_chat', directory: home, time: { ...t } },
    { id: 'ses_sub1', parentID: 'ses_chat', directory: home, time: { ...t } },
    { id: 'ses_sub2', parentID: 'ses_chat', directory: home, time: { ...t } },
    { id: 'ses_subsub', parentID: 'ses_sub1', directory: home, time: { ...t } },
    { id: 'ses_other', directory: home, time: { ...t } },
    { id: 'ses_wt', directory: path.join(home, 'wt'), time: { ...t } },
    { id: 'ses_wtsub', parentID: 'ses_wt', directory: path.join(home, 'wt'), time: { ...t } },
  ];
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const json = (body: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const kids = /^\/session\/([^/]+)\/children$/.exec(u.pathname);
    const one = /^\/session\/([^/]+)$/.exec(u.pathname);
    if (req.method === 'GET' && u.pathname === '/session') return json(sessions);
    if (req.method === 'GET' && kids) return json(sessions.filter((s) => s.parentID === kids[1]));
    if (req.method === 'PATCH' && one) {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const s = sessions.find((x) => x.id === one[1]);
        if (!s) return void res.writeHead(404).end();
        Object.assign(s.time, (JSON.parse(body) as { time: object }).time);
        json(s);
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  rmSync(home, { recursive: true, force: true });
});

const archived = (): string[] => sessions.filter((s) => s.time.archived).map((s) => s.id).sort();

describe('archiving in OpenCode', () => {
  it('archives a chat and every subagent session under it, and nothing else', async () => {
    const stop = vi.fn(async () => undefined);
    const n = await archiveOpenCodeSessions({ sessionIds: ['ses_chat'], cwd: home }, { bin: 'opencode', generation: 1, serve: async () => ({ url, stop }), now: 42 });
    expect(archived()).toEqual(['ses_chat', 'ses_sub1', 'ses_sub2', 'ses_subsub']);
    expect(n).toBe(4);
    expect(sessions.find((s) => s.id === 'ses_sub1')?.time.archived).toBe(42);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("archives every session that ran in an archived worktree's folder, with its subagents", async () => {
    await archiveOpenCodeSessions({ sessionIds: [], cwd: home, folder: path.join(home, 'wt') }, { bin: 'opencode', generation: 1, serve: async () => ({ url, stop: async () => undefined }) });
    expect(archived()).toEqual(['ses_wt', 'ses_wtsub']);
  });

  it('starts no server without OpenCode or a session of its own', async () => {
    const serve = vi.fn();
    expect(await archiveOpenCodeSessions({ sessionIds: ['not-a-session'], cwd: home }, { bin: 'opencode', generation: 1, serve })).toBe(0);
    expect(await archiveOpenCodeSessions({ sessionIds: ['ses_chat'], cwd: path.join(home, 'gone') }, { bin: 'opencode', generation: 1, serve })).toBe(0);
    expect(serve).not.toHaveBeenCalled();
  });
});

describe('archiving a Beluga chat that ran on OpenCode', () => {
  it("archives its OpenCode session too, and leaves other agents' chats to themselves", async () => {
    const store = new WorkspaceStore(path.join(home, 'beluga'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const manager = new WorkspaceManager(store);
    await manager.refresh();
    const asked = vi.fn(async () => 1);
    manager.archiveOpenCode = asked;
    const oc = await manager.createChat('chats', 'on OpenCode');
    manager.rememberSession(oc.id, 'ses_chat', 'opencode');
    const claude = await manager.createChat('chats', 'on Claude');
    manager.rememberSession(claude.id, 'claude-session');
    await manager.archive(oc.id);
    await manager.archive(claude.id);
    expect(manager.find(oc.id)?.archived).toBe(true);
    await vi.waitFor(() => expect(manager.find(oc.id)?.inOpenCode).toBe('archived'));
    expect(asked).toHaveBeenCalledOnce();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ sessionIds: ['ses_chat'] }));
    // Restore brings back in OpenCode only what Beluga archived there.
    const back = vi.fn(async () => true);
    manager.restoreOpenCode = back;
    await manager.restore(oc.id);
    await manager.restore(claude.id);
    await vi.waitFor(() => expect(manager.find(oc.id)?.inOpenCode).toBeUndefined());
    expect(back).toHaveBeenCalledOnce();
    expect(back).toHaveBeenCalledWith(expect.objectContaining({ sessionIds: ['ses_chat'] }));
  });

  const openCodeChat = async (): Promise<{ manager: WorkspaceManager; id: string; restart: () => Promise<WorkspaceManager> }> => {
    const at = path.join(home, 'beluga');
    const store = new WorkspaceStore(at);
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const manager = new WorkspaceManager(store);
    await manager.refresh();
    const chat = await manager.createChat('chats', 'on OpenCode');
    manager.rememberSession(chat.id, 'ses_chat', 'opencode');
    const restart = async (): Promise<WorkspaceManager> => {
      const again = new WorkspaceManager(new WorkspaceStore(at));
      await again.refresh();
      return again;
    };
    return { manager, id: chat.id, restart };
  };

  it('a restore right after an archive waits for it, so OpenCode ends with the chat active', async () => {
    const { manager, id } = await openCodeChat();
    const order: string[] = [];
    let archived!: () => void;
    manager.archiveOpenCode = () => new Promise<number>((resolve) => (archived = () => (order.push('archived'), resolve(1))));
    manager.restoreOpenCode = async () => (order.push('restored'), true);
    await manager.archive(id);
    await manager.restore(id);
    // OpenCode is still archiving: the restore has not gone to it.
    expect(order).toEqual([]);
    archived();
    await vi.waitFor(() => expect(order).toEqual(['archived', 'restored']));
    await vi.waitFor(() => expect(manager.find(id)?.inOpenCode).toBeUndefined());
  });

  it('asks OpenCode once more after a restart when it could not be told of an archive or a restore, then lets it be', async () => {
    const { manager, id, restart } = await openCodeChat();
    const down = vi.fn(async () => Promise.reject(new Error('OpenCode’s server didn’t start')));
    manager.archiveOpenCode = down;
    await manager.archive(id);
    await vi.waitFor(() => expect(down).toHaveBeenCalledOnce());
    expect(manager.find(id)?.inOpenCode).toBe('archiving');

    // The next start asks again, and OpenCode takes it.
    const second = await restart();
    const up = vi.fn(async () => 1);
    second.archiveOpenCode = up;
    await second.finishOpenCode();
    expect(up).toHaveBeenCalledOnce();
    expect(second.find(id)?.inOpenCode).toBe('archived');

    // A restore OpenCode could not be told of: once more at the next start, and never after.
    second.restoreOpenCode = down as unknown as typeof second.restoreOpenCode;
    await second.restore(id);
    await vi.waitFor(() => expect(down).toHaveBeenCalledTimes(2));
    expect(second.find(id)?.inOpenCode).toBe('restoring');
    const third = await restart();
    third.restoreOpenCode = down as unknown as typeof third.restoreOpenCode;
    await third.finishOpenCode();
    expect(down).toHaveBeenCalledTimes(3);
    expect(third.find(id)?.inOpenCode).toBeUndefined();
    await third.finishOpenCode();
    expect(down).toHaveBeenCalledTimes(3);
  });
});

describe('restoring in OpenCode', () => {
  it('makes a chat and its subagent sessions active again on OpenCode 1, through `opencode db`', async () => {
    const rows = [
      { id: 'ses_chat', parent_id: null, directory: home },
      { id: 'ses_sub1', parent_id: 'ses_chat', directory: home },
      { id: 'ses_subsub', parent_id: 'ses_sub1', directory: home },
      { id: 'ses_other', parent_id: null, directory: home },
    ];
    const run = vi.fn(async (_bin: string, args: readonly string[]) => (args[1]!.startsWith('SELECT') ? JSON.stringify(rows) : ''));
    expect(await restoreOpenCodeSessions({ sessionIds: ['ses_chat'], cwd: home }, { bin: 'opencode', generation: 1, run })).toBe(true);
    const update = run.mock.calls[1]![1][1]!;
    expect(update).toContain('time_archived = NULL');
    for (const id of ['ses_chat', 'ses_sub1', 'ses_subsub']) expect(update).toContain(`'${id}'`);
    expect(update).not.toContain('ses_other');
  });
});

describe('OpenCode 2', () => {
  /** `opencode api` over the sessions above: a list by parent or directory (two to a page), and an update. */
  const api = vi.fn(async (_bin: string, args: readonly string[]) => {
    const [, method, target, , body] = args;
    const u = new URL(target!, 'http://x');
    if (method === 'get') {
      const all = sessions.filter((s) => (u.searchParams.has('parentID') ? s.parentID === u.searchParams.get('parentID') : s.directory === u.searchParams.get('directory')));
      const from = Number(u.searchParams.get('cursor') ?? 0);
      return JSON.stringify({ data: all.slice(from, from + 2), cursor: { previous: null, next: from + 2 < all.length ? String(from + 2) : null } });
    }
    const s = sessions.find((x) => x.id === u.pathname.split('/').pop());
    if (!s) return undefined;
    if ((JSON.parse(body!) as { archived: boolean }).archived) s.time.archived = 7;
    else delete s.time.archived;
    return '';
  });

  it("archives a chat with every subagent session under it, and its worktree folder's, then brings them back", async () => {
    sessions.push({ id: 'ses_sub3', parentID: 'ses_chat', directory: home, time: { created: 1, updated: 1 } });
    const req = { sessionIds: ['ses_chat'], cwd: home, folder: path.join(home, 'wt') };
    expect(await archiveOpenCodeSessions(req, { bin: 'opencode', generation: 2, run: api })).toBe(7);
    expect(archived()).toEqual(['ses_chat', 'ses_sub1', 'ses_sub2', 'ses_sub3', 'ses_subsub', 'ses_wt', 'ses_wtsub']);
    expect(await restoreOpenCodeSessions(req, { bin: 'opencode', generation: 2, run: api })).toBe(true);
    expect(archived()).toEqual([]);
  });
});
