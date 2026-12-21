import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchState } from '../src/external/adapters/session-reads.js';
import { readTools } from '../src/external/adapters/tools/read.js';
import type { ChatRead, WatchState } from '../src/external/ports/chat-read.js';
import { ExternalService } from '../src/external/service.js';
import { type DomainState, initialState } from '../src/core/store.js';

/** B2-157: beluga_watch returns on the first task or chat change in the grant's projects, and only those. */

type Task = WatchState['tasks'][number];
type Chat = WatchState['chats'][number];
let tasks: Task[];
let chats: Chat[];
const reads = { projects: () => [{ id: 'p1', name: 'api' }, { id: 'p2', name: 'web' }], chats: () => [], watch: () => ({ tasks, chats }), runtimes: async () => [] } as unknown as ChatRead;

let dir: string;
let service: ExternalService;
let client: Client | undefined;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'external-watch-'));
  tasks = [{ key: 'A-1', projectId: 'p1', status: 'todo', updatedAt: 1 }, { key: 'W-1', projectId: 'p2', status: 'todo', updatedAt: 1 }];
  chats = [{ id: 'c1', projectId: 'p1', state: 'idle', lastAt: 1 }, { id: 'c2', projectId: 'p2', state: 'idle', lastAt: 1 }];
  service = new ExternalService({ configFile: path.join(dir, 'c.json'), grantFile: path.join(dir, 'g.json'), auditFile: path.join(dir, 'a.jsonl'), port: 0, tools: readTools(reads, { waitPollMs: 5 }), ask: async () => 'yes' });
  await service.setEnabled(true);
  const { token } = service.grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: '127.0.0.1', route: 'local', level: 'trusted', projects: ['p1'], expiresAt: Date.now() + 60_000 });
  client = new Client({ name: 'watch-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(service.status().url!), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
});
afterEach(async () => {
  await client?.close();
  client = undefined;
  await service.stop();
  rmSync(dir, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => JSON.parse(((await client!.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text);
const setTask = (key: string, over: Partial<Task>) => (tasks = tasks.map((t) => (t.key === key ? { ...t, ...over } : t)));
const setChat = (id: string, over: Partial<Chat>) => (chats = chats.map((c) => (c.id === id ? { ...c, ...over } : c)));

describe('beluga_watch', () => {
  it('returns on the first change in the grant\'s projects, and on timeout with none', async () => {
    const first = await call('beluga_watch', { timeoutMs: 0 });
    expect(first).toMatchObject({ events: [], timedOut: true });
    const waiting = call('beluga_watch', { cursor: first.cursor, timeoutMs: 10_000 });
    setChat('c1', { state: 'working', lastAt: 2 });
    const woke = await waiting;
    expect(woke).toMatchObject({ timedOut: false, events: [{ kind: 'chat', chat: 'c1', project: 'p1', state: 'working', lastAt: 2 }] });
    // A change between two calls is in the next answer, from the cursor.
    setTask('A-1', { status: 'done', updatedAt: 2 });
    expect((await call('beluga_watch', { cursor: woke.cursor, timeoutMs: 0 })).events).toEqual([{ kind: 'task', key: 'A-1', project: 'p1', status: 'done', updatedAt: 2 }]);
  });

  it('gives no events from projects outside the grant', async () => {
    const { cursor } = await call('beluga_watch', { timeoutMs: 0 });
    setTask('W-1', { status: 'done', updatedAt: 9 });
    setChat('c2', { state: 'working', lastAt: 9 });
    tasks = [...tasks, { key: 'W-2', projectId: 'p2', status: 'todo', updatedAt: 9 }];
    const out = await call('beluga_watch', { cursor, timeoutMs: 50 });
    expect(out).toMatchObject({ events: [], timedOut: true });
  });

  it('says reset for a cursor it does not know', async () => {
    expect(await call('beluga_watch', { cursor: 'nope', timeoutMs: 10_000 })).toMatchObject({ events: [], reset: true, timedOut: false });
  });

  it('beluga_capabilities lists it and keeps every feature name', async () => {
    const caps = await call('beluga_capabilities');
    expect(caps.tools).toContain('beluga_watch');
    expect(caps.features).toEqual(expect.arrayContaining(['taskData', 'wakeOnUnblock', 'startAsync', 'watch']));
  });
});

describe('watchState', () => {
  const ws = { id: 'w1', name: 'w1', path: '/p/w1', kind: 'worktree', createdAt: 0 };
  const turn = (status: string, ts: number) => ({ id: `a${ts}`, type: 'agent', channel: 'ws:w1', status, steps: [], subagents: [], text: '', ts });
  const state = (over: Partial<DomainState>): DomainState => ({ ...initialState('room', 'ask'), projects: [{ id: 'p1', name: 'api', root: '/p', workspaces: [ws] }], ...over }) as unknown as DomainState;
  const stateOf = (s: DomainState) => watchState(s).chats[0]!.state;

  it('a message that joined a running turn and says it finished does not make the chat idle', () => {
    // The turn still runs; the joined message's own run reports done (seen on B2-156).
    expect(stateOf(state({ log: [turn('started', 1), turn('done', 2)] as never }))).toBe('working');
    expect(stateOf(state({ log: [turn('done', 1), turn('done', 2)] as never }))).toBe('idle');
  });

  it('a card waiting in the chat is waiting, and a private task is left out', () => {
    expect(stateOf(state({ log: [turn('started', 1)] as never, questions: [{ qid: 'q', channel: 'ws:w1', question: { kind: 'question', questions: [] } }] as never }))).toBe('waiting');
    const board = { ...initialState('room', 'ask').board, issues: [{ key: 'A-1', projectId: 'p1', status: 'todo', updatedAt: 1 }, { key: 'A-2', projectId: 'p1', status: 'todo', updatedAt: 1, private: true }] };
    expect(watchState(state({ board } as never)).tasks.map((t) => t.key)).toEqual(['A-1']);
  });
});
