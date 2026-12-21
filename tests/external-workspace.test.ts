import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeIntoMainPrompt } from '../src/agent/sync-main.js';
import type { MacTools, PhoneTools } from '../src/agent/types.js';
import { Board } from '../src/core/board/board.js';
import { actorName } from '../src/core/board/model.js';
import { describeIssue } from '../src/core/board/prompt.js';
import { BoardWork } from '../src/core/board/work.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { Session } from '../src/core/session.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { sessionWorkspace } from '../src/external/adapters/session-workspace.js';
import { workspaceTools } from '../src/external/adapters/tools/workspace.js';
import { ToolRefusal, type Level } from '../src/external/domain/decide.js';
import { STANDALONE_CHATS } from '../src/external/domain/grant.js';
import { WORKSPACE_TOOLS } from '../src/external/domain/tools.js';
import type { ChatControl } from '../src/external/ports/chat-control.js';
import type { ChatRead, ChatRef } from '../src/external/ports/chat-read.js';
import type { WorkspacePort, WorktreeRef } from '../src/external/ports/workspace.js';
import { ExternalService } from '../src/external/service.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** What port.startTask answers: the quick part, and its worktree (`ready`) made at once. */
const made = (more: object = {}) => ({ ready: Promise.resolve({ chatId: 'w9', message: 'Work on BOB-1.' }), ...more });
const chat = (id: string, projectId: string, status: ChatRef['status'] = 'idle'): ChatRef => ({ id, kind: 'project', title: id, projectId, projectName: projectId, status, createdBy: 'you', creationSource: 'beluga' });

describe('worktree, merge and phone look tools', () => {
  let dir: string;
  let service: ExternalService;
  let client: Client | undefined;
  let cards: Array<{ title: string; detail: string; once: boolean }>;
  let answer: 'yes' | 'no' | 'always';
  let worktrees: Record<string, WorktreeRef>;
  let phoneOff: boolean;
  let phoneUse: 'off' | 'ask' | 'use' | 'full';
  /** The worktrees an agent works in now. */
  let working: Set<string>;
  let onCard: (() => void) | undefined;
  const tapped = vi.fn(async () => 'Tapped');
  const reads = {
    projects: () => [{ id: 'p1', name: 'api' }, { id: 'p2', name: 'other' }],
    chats: () => [chat('w1', 'p1', working.has('w1') ? 'running' : 'idle'), chat('w2', 'p1'), ...(working.has('w3') ? [chat('w3', 'p1', 'running')] : []), chat('t1', 'p2')],
    runtimes: async () => [],
  } as unknown as ChatRead;
  const port = {
    family: () => [],
    worktree: (ref: string) => worktrees[ref],
    task: (key: string) => ({ 'BOB-1': { key: 'BOB-1', projectId: 'p1' }, 'BOB-2': { key: 'BOB-2', projectId: 'p1', workingIn: 'w2' }, 'BOB-3': { key: 'BOB-3', projectId: 'p1', starting: { state: 'preparing' } }, 'THEIR-1': { key: 'THEIR-1', projectId: 'p2' } })[key],
    startTask: vi.fn(async () => made()),
    startSettled: vi.fn(async () => undefined),
    starts: () => [{ key: 'BOB-3', projectId: 'p1', state: 'preparing' }, { key: 'THEIR-1', projectId: 'p2', state: 'failed', why: 'no room' }],
    startPlan: vi.fn(async () => ({ id: 'pl1', chatId: 'c7' })),
    archive: vi.fn(async () => true),
    restore: vi.fn(async () => true),
    merge: vi.fn(async () => ({ merged: true as const })),
    // Git projects here: the Plastic ones are in tests/external-plastic.test.ts.
    plastic: { projectOf: () => undefined, pendingTask: () => undefined },
    mac: () => ({ screenshot: async () => ({ text: 'A shot', image: { data: 'aGk=', mimeType: 'image/png' } }), deviceInfo: async () => 'A Mac' }) as unknown as MacTools,
    phone: () => ({ tap: tapped, status: async () => 'A phone', screenshot: async () => ({ text: 'Phone shot' }), screen: async () => '#1 OK', apps: async () => 'apps', info: async () => 'info', notifications: async () => 'Bank: API_TOKEN=abc123' }) as unknown as PhoneTools,
    phoneOff: () => phoneOff || phoneUse === 'off',
    phoneUse: () => phoneUse,
  } as unknown as WorkspacePort;
  const control = {
    launch: vi.fn(async () => ({ chatId: 'w8', runId: 'r1', delivery: 'started' })),
    send: vi.fn(async () => ({ runId: 'r2', delivery: 'started' })),
  } as unknown as ChatControl;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'external-workspace-'));
    vi.clearAllMocks();
    cards = [];
    answer = 'yes';
    phoneOff = false;
    phoneUse = 'use';
    working = new Set(['w1']);
    onCard = undefined;
    worktrees = {
      w1: { id: 'w1', projectId: 'p1', name: 'one', archived: false, kind: 'worktree' },
      w2: { id: 'w2', projectId: 'p1', name: 'two', archived: true, kind: 'worktree' },
      w3: { id: 'w3', projectId: 'p1', name: 'three', archived: false, kind: 'worktree' },
      s1: { id: 's1', projectId: STANDALONE_CHATS, name: 'loose', archived: false, kind: 'chat' },
      s2: { id: 's2', projectId: STANDALONE_CHATS, name: 'loose too', archived: false, kind: 'chat' },
      t1: { id: 't1', projectId: 'p2', name: 'theirs', archived: false, kind: 'worktree' },
      c1: { id: 'c1', projectId: 'p1', name: 'a chat', archived: false, kind: 'chat' },
    };
    service = await open();
  });
  /** Also Beluga started again: the same files, and nothing of what the last one held in memory. */
  const open = async (): Promise<ExternalService> => {
    const made = new ExternalService({
      configFile: path.join(dir, 'c.json'),
      grantFile: path.join(dir, 'g.json'),
      auditFile: path.join(dir, 'a.jsonl'),
      port: 0,
      tools: workspaceTools(reads, port, control),
      ask: async (title, detail, once) => {
        cards.push({ title, detail, once });
        onCard?.();
        return answer;
      },
    });
    await made.setEnabled(true);
    return made;
  };
  afterEach(async () => {
    await client?.close();
    client = undefined;
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  let token: string;
  let grantId: string;
  const connect = async (level: Level = 'full', projects = ['p1'], route: 'local' | 'remote' = 'local'): Promise<Client> => {
    const made = service.grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: '127.0.0.1', route, level, projects, expiresAt: Date.now() + 60_000, ...(route === 'remote' ? { allowRemoteFull: true } : {}) });
    token = made.token;
    grantId = made.grant.id;
    return attach();
  };
  /** The agent that connected last, again: as after Beluga started again. */
  const attach = async (): Promise<Client> => {
    await client?.close();
    client = new Client({ name: 'workspace-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(service.status().url!), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return client;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const res = (await c.callTool({ name, arguments: args })) as { content: Array<{ text: string }> };
    return JSON.parse(res.content[0]!.text);
  };

  it('serves each workspace tool, also each phone tool that acts', async () => {
    const names = (await (await connect()).listTools()).tools.map((t) => t.name);
    expect(names.sort()).toEqual([...WORKSPACE_TOOLS].sort());
    expect(names.filter((n) => /phone_(tap|swipe|type|key|scroll|open|install|shell|push|macro|pull|logcat|setup)/.test(n))).toHaveLength(16);
  });

  it('a secret file does not go to the phone, at full too', async () => {
    const c = await connect('full');
    expect(await call(c, 'phone_push', { path: '/tmp/project/.env' })).toMatchObject({ error: 'capability_denied' });
  });

  it('acting on the phone follows its own setting: off refuses, ask shows a card, use and full run', async () => {
    const c = await connect('full');
    phoneUse = 'off';
    expect(await call(c, 'phone_tap', { x: 1, y: 2 })).toMatchObject({ error: 'needs_person' });
    expect(tapped).not.toHaveBeenCalled();
    phoneUse = 'ask';
    answer = 'no';
    expect(await call(c, 'phone_tap', { x: 1, y: 2 })).toMatchObject({ error: 'declined' });
    expect(cards.at(-1)).toMatchObject({ once: true });
    expect(tapped).not.toHaveBeenCalled();
    answer = 'yes';
    await call(c, 'phone_tap', { x: 1, y: 2 });
    expect(tapped).toHaveBeenCalledTimes(1);
    const before = cards.length;
    for (const use of ['use', 'full'] as const) {
      phoneUse = use;
      await call(c, 'phone_tap', { x: 1, y: 2 });
    }
    expect(tapped).toHaveBeenCalledTimes(3);
    expect(cards).toHaveLength(before);
  });

  it.each(['ask', 'trusted'] as const)('at %s, merge offers Always for the project', async (level) => {
    const c = await connect(level);
    answer = 'no';
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toMatchObject({ error: 'declined' });
    expect(port.merge).not.toHaveBeenCalled();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ once: false, title: expect.stringContaining('Always: for api') });
    // An Always holds for the project: the next merge there has no card.
    answer = 'always';
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toEqual({ merged: true });
    await call(c, 'merge_worktree', { worktree: 'w3' });
    expect(cards).toHaveLength(2);
  });

  it('an Always on a merge holds until Beluga quits: not after a start, and an older saved list is not used (B2-137)', async () => {
    let c = await connect('trusted');
    answer = 'always';
    await call(c, 'merge_worktree', { worktree: 'w3' });
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toEqual({ merged: true });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.title).toContain('(Always: for api, until Beluga quits)');
    expect(readFileSync(path.join(dir, 'c.json'), 'utf8')).not.toContain('always');
    // A list an older Beluga saved: the file still loads, and the list means nothing now.
    const file = path.join(dir, 'c.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), always: [`${grantId} merge_worktree project:p1`] }));
    await client?.close();
    client = undefined;
    await service.stop();
    service = await open();
    expect(service.status().url).toBeDefined();
    c = await attach();
    await call(c, 'merge_worktree', { worktree: 'w3' });
    expect(cards).toHaveLength(2);
    expect(readFileSync(file, 'utf8')).not.toContain('"always"');
  });

  it('a merge refused for uncommitted changes names the tools that fix it (B2-131)', async () => {
    const c = await connect('full');
    vi.mocked(port.merge).mockRejectedValueOnce(new Error('w3 has uncommitted changes. Commit them first.'));
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/worktree_commit.*force: true/) });
  });

  it('an Always on a merge covers a forced merge where an agent works', async () => {
    const c = await connect('trusted');
    answer = 'always';
    await call(c, 'merge_worktree', { worktree: 'w1', force: true });
    expect(cards[0]).toMatchObject({ once: false });
    expect(cards[0]!.detail).not.toContain('stops it');
    expect(await call(c, 'merge_worktree', { worktree: 'w1', force: true })).toEqual({ merged: true });
    expect(cards).toHaveLength(1);
  });

  it('a merge that cannot go says why', async () => {
    vi.mocked(port.merge).mockResolvedValueOnce({ merged: false, reason: 'conflict', files: ['a.ts'] });
    expect(await call(await connect(), 'merge_worktree', { worktree: 'w3' })).toEqual({ merged: false, reason: 'conflict', files: ['a.ts'] });
    expect(port.merge).toHaveBeenLastCalledWith('w3', false, false);
  });

  it('with force, it merges while an agent works, with no second ask, and conflicts go to its agent', async () => {
    const c = await connect('trusted');
    expect(await call(c, 'merge_worktree', { worktree: 'w1', force: true })).toEqual({ merged: true });
    expect(port.merge).toHaveBeenLastCalledWith('w1', true, true);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.detail).toContain('Forced');
    // The agent goes on while the card waits: forced, it still merges.
    onCard = () => working.add('w3');
    expect(await call(c, 'merge_worktree', { worktree: 'w3', force: true })).toEqual({ merged: true });
    expect(port.merge).toHaveBeenCalledTimes(2);
  });

  it('a merge does not go while an agent works there: busy, with no card, and it is no refusal', async () => {
    const c = await connect('trusted');
    const busy = await call(c, 'merge_worktree', { worktree: 'w1' });
    expect(busy).toMatchObject({ merged: false, reason: 'busy' });
    expect(busy.error).toBeUndefined();
    expect(cards).toEqual([]);
    // The agent goes on while the card waits: what the caller saw before no longer counts.
    onCard = () => working.add('w3');
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toMatchObject({ merged: false, reason: 'busy' });
    expect(cards).toHaveLength(1);
    expect(port.merge).not.toHaveBeenCalled();
    // Its turn ended with nothing going: it merges.
    onCard = undefined;
    working.clear();
    expect(await call(c, 'merge_worktree', { worktree: 'w3' })).toEqual({ merged: true });
    expect(await call(c, 'merge_worktree', { worktree: 'w1' })).toEqual({ merged: true });
  });

  it('with handleConflicts, the card says so and the worktree\'s agent gets the conflict', async () => {
    vi.mocked(port.merge).mockResolvedValueOnce({ merged: false, reason: 'conflict', files: ['a.ts'], resolving: true, note: 'Its agent resolves the conflicts.' });
    expect(await call(await connect(), 'merge_worktree', { worktree: 'w3', handleConflicts: true })).toMatchObject({ merged: false, reason: 'conflict', resolving: true });
    expect(port.merge).toHaveBeenLastCalledWith('w3', true, false);
    expect(cards[0]!.detail).toContain('its agent resolves it');
  });

  it('force goes through to the port, off unless set', async () => {
    const c = await connect();
    await call(c, 'merge_worktree', { worktree: 'w3', force: true });
    expect(port.merge).toHaveBeenLastCalledWith('w3', true, true);
    await call(c, 'merge_worktree', { worktree: 'w3' });
    expect(port.merge).toHaveBeenLastCalledWith('w3', false, false);
  });

  it.each(['ask', 'trusted'] as const)('at %s, archive offers Always for the project, also where an agent works, and the card says it stops it', async (level) => {
    const c = await connect(level);
    answer = 'always';
    await call(c, 'archive_worktree', { worktree: 'w1' });
    expect(cards[0]).toMatchObject({ once: false, title: expect.stringContaining('Always: for api'), detail: expect.stringContaining('an agent works there now') });
    await call(c, 'archive_worktree', { worktree: 'w1' });
    await call(c, 'archive_worktree', { worktree: 'w3' });
    expect(cards).toHaveLength(1);
    expect(port.archive).toHaveBeenCalledTimes(3);
    // An archive's Always is its own: a merge there still gets its card.
    await call(c, 'merge_worktree', { worktree: 'w3' });
    expect(cards).toHaveLength(2);
  });

  it.each(['merge_worktree', 'archive_worktree'] as const)('at local full, %s offers Always for this project, and it holds only there', async (tool) => {
    const c = await connect('full', ['p1', 'p2']);
    answer = 'yes';
    await call(c, tool, { worktree: 'w3' });
    await call(c, tool, { worktree: 'w3' });
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ once: false, title: expect.stringContaining('Always: for api') });
    answer = 'always';
    await call(c, tool, { worktree: 'w3' });
    await call(c, tool, { worktree: 'w3' });
    expect(cards).toHaveLength(3);
    await call(c, tool, { worktree: 't1' });
    expect(cards).toHaveLength(4);
    expect(cards[3]!.title).toContain('Always: for other');
    // Where an agent works now, the Always holds too. A merge there is busy.
    await call(c, tool, { worktree: 'w1' });
    expect(cards).toHaveLength(4);
  });

  it('at local full, an Always does not cover every standalone chat', async () => {
    const c = await connect('full', [STANDALONE_CHATS]);
    answer = 'always';
    await call(c, 'archive_worktree', { worktree: 's1' });
    await call(c, 'archive_worktree', { worktree: 's2' });
    expect(cards.map((x) => x.once)).toEqual([true, true]);
    expect(cards[0]!.title).not.toContain('Always');
  });

  it('at remote full, merge and archive ask once, with no Always', async () => {
    const c = await connect('full', ['p1'], 'remote');
    answer = 'always';
    for (const tool of ['merge_worktree', 'archive_worktree', 'merge_worktree']) await call(c, tool, { worktree: 'w3' });
    expect(cards.map((x) => x.once)).toEqual([true, true, true]);
  });

  it('restore brings back an archived worktree, and only one', async () => {
    const c = await connect();
    expect(await call(c, 'restore_worktree', { worktree: 'w2' })).toEqual({ restored: true });
    expect(port.restore).toHaveBeenCalledWith('w2');
    expect(await call(c, 'restore_worktree', { worktree: 'w1' })).toMatchObject({ error: 'invalid_request' });
    expect(await call(c, 'archive_worktree', { worktree: 'w2' })).toMatchObject({ error: 'invalid_request' });
  });

  it('a chat archives as a worktree does, but has no branch to merge', async () => {
    const c = await connect();
    expect(await call(c, 'archive_worktree', { worktree: 'c1' })).toEqual({ archived: true });
    expect(port.archive).toHaveBeenCalledWith('c1');
    expect(await call(c, 'merge_worktree', { worktree: 'c1' })).toMatchObject({ error: 'invalid_request' });
    expect(port.merge).not.toHaveBeenCalled();
  });

  it('a worktree in another project is refused before any card', async () => {
    const c = await connect('trusted');
    for (const tool of ['merge_worktree', 'archive_worktree']) expect(await call(c, tool, { worktree: 't1' })).toMatchObject({ error: 'project_denied' });
    expect(await call(c, 'merge_worktree', { worktree: 'nope' })).toMatchObject({ error: 'not_found' });
    expect(cards).toEqual([]);
  });

  it.each([['ask', 1], ['trusted', 1], ['full', 0]] as const)('at %s, a screenshot shows %i cards', async (level, count) => {
    const c = await connect(level);
    const res = (await c.callTool({ name: 'screenshot', arguments: {} })) as { content: Array<{ type: string; data?: string; text?: string }> };
    expect(cards).toHaveLength(count);
    expect(res.content.map((x) => x.type)).toEqual(['text', 'image']);
    expect(res.content[1]!.data).toBe('aGk=');
    expect(JSON.parse(res.content[0]!.text!).result.text).toBe('A shot');
  });

  it('a declined screenshot takes none', async () => {
    const c = await connect('trusted');
    answer = 'no';
    expect(await call(c, 'screenshot')).toMatchObject({ error: 'declined' });
  });

  it('start_worktree runs as the agent, through the chat port', async () => {
    const c = await connect();
    await call(c, 'start_worktree', { project: 'api', message: 'Fix it', name: 'fix-it' });
    expect(control.launch).toHaveBeenCalledWith(expect.objectContaining({ by: expect.objectContaining({ name: 'GrokBot' }), projectId: 'p1', message: 'Fix it', strategy: 'worktree', name: 'fix-it' }));
    expect(await call(c, 'start_worktree', { project: 'other', message: 'x' })).toMatchObject({ error: 'project_denied' });
  });

  it('start_task sends its first message as the agent', async () => {
    const c = await connect();
    // Left out, wait is on: it answers as before, once the first message went in, and the start is settled.
    expect(await call(c, 'start_task', { key: 'BOB-1' })).toMatchObject({ chatId: 'w9', delivery: 'started' });
    expect(port.startSettled).toHaveBeenCalledWith('BOB-1');
    expect(control.send).toHaveBeenCalledWith(expect.objectContaining({ by: expect.objectContaining({ name: 'GrokBot' }), chatId: 'w9', message: 'Work on BOB-1.' }));
    expect(await call(c, 'start_task', { key: 'THEIR-1' })).toMatchObject({ error: 'project_denied' });
  });

  it('a start that fails while it waits says why to the caller, and on the task (B2-155)', async () => {
    const c = await connect();
    vi.mocked(control.send).mockRejectedValueOnce(new Error('No room'));
    expect(JSON.stringify(await call(c, 'start_task', { key: 'BOB-1' }))).toMatch(/No room/);
    expect(port.startSettled).toHaveBeenCalledWith('BOB-1', { why: 'No room', chatId: 'w9' });
  });

  it('start_task with wait: false answers before the worktree is made; it settles once its agent starts (B2-155)', async () => {
    const c = await connect();
    let made!: (v: { chatId: string; message: string }) => void;
    vi.mocked(port.startTask).mockResolvedValueOnce({ ready: new Promise((r) => (made = r)) });
    const said = await call(c, 'start_task', { key: 'BOB-1', wait: false });
    expect(said).toMatchObject({ key: 'BOB-1', state: 'preparing' });
    expect(said).not.toHaveProperty('chatId');
    expect(control.send).not.toHaveBeenCalled();
    expect(port.startSettled).not.toHaveBeenCalled();
    made({ chatId: 'w9', message: 'Work on BOB-1.' });
    await vi.waitFor(() => expect(port.startSettled).toHaveBeenCalledWith('BOB-1'));
    expect(control.send).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'w9' }));
  });

  it('a second start_task while one prepares is refused, before any card (B2-155)', async () => {
    const c = await connect('full');
    expect(await call(c, 'start_task', { key: 'BOB-3', then: 'land' })).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/being started already/) });
    expect(cards).toHaveLength(0);
    expect(port.startTask).not.toHaveBeenCalled();
  });

  it('a failed start shows on the task, with the worktree it made, so it is cleaned up (B2-155)', async () => {
    const c = await connect();
    // The worktree could not be made: nothing to clean up, the reason goes on the task.
    const ready = Promise.reject(new Error('Disk full'));
    ready.catch(() => undefined);
    vi.mocked(port.startTask).mockResolvedValueOnce({ ready });
    expect(await call(c, 'start_task', { key: 'BOB-1', wait: false })).toMatchObject({ state: 'preparing' });
    await vi.waitFor(() => expect(port.startSettled).toHaveBeenCalledWith('BOB-1', { why: 'Disk full' }));
    // It was made, but its first message could not go: that worktree goes too.
    vi.mocked(control.send).mockRejectedValueOnce(new Error('No room'));
    expect(await call(c, 'start_task', { key: 'BOB-1', wait: false })).toMatchObject({ state: 'preparing' });
    await vi.waitFor(() => expect(port.startSettled).toHaveBeenCalledWith('BOB-1', { why: 'No room', chatId: 'w9' }));
  });

  it('start_task with localChanges names the workspace they come from and lists what came along; left out, it starts as before', async () => {
    const c = await connect();
    await call(c, 'start_task', { key: 'BOB-1' });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)).toEqual(['BOB-1', expect.anything(), undefined, undefined, undefined]);
    vi.mocked(port.startTask).mockResolvedValueOnce(made({ carried: { from: 'w2', count: 1, paths: ['a.txt'] } }));
    worktrees = { ...worktrees, w2: { id: 'w2', projectId: 'p1', name: 'w2', archived: false, kind: 'worktree' } };
    expect(await call(c, 'start_task', { key: 'BOB-1', localChanges: true, from: 'w2' })).toMatchObject({ chatId: 'w9', delivery: 'started', carried: { from: 'w2', count: 1, paths: ['a.txt'] } });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)).toEqual(['BOB-1', expect.anything(), undefined, { from: 'w2' }, undefined]);
    await call(c, 'start_task', { key: 'BOB-1', localChanges: true });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)![3]).toEqual({});
    // `from` alone asks for nothing, and a workspace of another project is not found.
    expect(await call(c, 'start_task', { key: 'BOB-1', from: 'w2' })).toMatchObject({ error: 'invalid_request' });
    worktrees = { ...worktrees, t1: { id: 't1', projectId: 'p2', name: 't1', archived: false, kind: 'worktree' } };
    expect(await call(c, 'start_task', { key: 'BOB-1', localChanges: true, from: 't1' })).toMatchObject({ error: 'not_found' });
    // The task's own mode is picked per task: pending changes, or its own branch. Pending changes never starts with the main folder's.
    // On a git project it is refused before anything is asked or started.
    const calls = vi.mocked(port.startTask).mock.calls.length;
    expect(await call(c, 'start_task', { key: 'BOB-1', then: 'pending' })).toMatchObject({ error: 'invalid_request' });
    expect(vi.mocked(port.startTask).mock.calls.length).toBe(calls);
    const plastic = port.plastic as { projectOf: (id: string) => unknown };
    const gitOnly = plastic.projectOf;
    plastic.projectOf = () => ({ id: 'p1', name: 'api' });
    await call(c, 'start_task', { key: 'BOB-1', then: 'pending' });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)).toEqual(['BOB-1', expect.anything(), undefined, undefined, 'pending']);
    plastic.projectOf = gitOnly;
    await call(c, 'start_task', { key: 'BOB-1', then: 'branch', localChanges: true });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)).toEqual(['BOB-1', expect.anything(), undefined, {}, 'branch']);
    expect(await call(c, 'start_task', { key: 'BOB-1', then: 'pending', localChanges: true })).toMatchObject({ error: 'invalid_request' });
    // Straight to main merges with no merge step: a person is asked at full too, and a no starts nothing.
    const started = vi.mocked(port.startTask).mock.calls.length;
    cards = [];
    answer = 'no';
    expect(await call(c, 'start_task', { key: 'BOB-1', then: 'land' })).toMatchObject({ error: 'declined' });
    expect(cards).toHaveLength(1);
    expect(vi.mocked(port.startTask).mock.calls).toHaveLength(started);
    answer = 'yes';
    await call(c, 'start_task', { key: 'BOB-1', then: 'land' });
    expect(vi.mocked(port.startTask).mock.calls.at(-1)![4]).toBe('land');
    // A refusal says why.
    vi.mocked(port.startTask).mockRejectedValueOnce(new Error('Too large: 900 files have local changes there, and at most 500 come along.'));
    expect(JSON.stringify(await call(c, 'start_task', { key: 'BOB-1', localChanges: true }))).toMatch(/Too large/);
  });

  it('start_task with checkinPaths asks a person at full too, with an Always for the project, and says what was checked in', async () => {
    const c = await connect();
    // A git project has nothing to check in: refused with what to do instead, and no card.
    expect(await call(c, 'start_task', { key: 'BOB-1', checkinPaths: ['board/c1.md'] })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('localChanges') });
    expect(cards).toHaveLength(0);
    const plastic = port.plastic as { projectOf: (id: string) => unknown };
    const gitOnly = plastic.projectOf;
    plastic.projectOf = () => ({ root: '/api' });
    // No paths: start_task runs with no card, as before.
    await call(c, 'start_task', { key: 'BOB-1' });
    expect(cards).toHaveLength(0);
    // A secret file never goes in, as with plastic_checkin: refused before any card.
    expect(await call(c, 'start_task', { key: 'BOB-1', checkinPaths: ['board/c1.md', '.env'] })).toMatchObject({ error: 'capability_denied' });
    expect(cards).toHaveLength(0);
    vi.mocked(port.startTask).mockImplementation(async () => made({ checkedIn: { paths: ['board/c1.md'], changeset: 42 } }));
    answer = 'no';
    expect(await call(c, 'start_task', { key: 'BOB-1', checkinPaths: ['board/c1.md'] })).toMatchObject({ error: 'declined' });
    expect(port.startTask).toHaveBeenCalledTimes(1);
    expect(cards[0]).toMatchObject({ once: false, detail: 'board/c1.md' });
    expect(cards[0]!.title).toMatch(/main folder.*Always: for api/);
    answer = 'always';
    expect(await call(c, 'start_task', { key: 'BOB-1', checkinPaths: ['board/c1.md'] })).toMatchObject({ chatId: 'w9', checkedIn: { paths: ['board/c1.md'], changeset: 42 } });
    expect(port.startTask).toHaveBeenLastCalledWith('BOB-1', expect.anything(), ['board/c1.md'], undefined, undefined);
    // Always holds for the project: the next one has no card.
    await call(c, 'start_task', { key: 'BOB-1', checkinPaths: ['board/c2.md'] });
    expect(cards).toHaveLength(2);
    // That Always is for check-ins only: a start straight to main still has its own card, and the other way round.
    await call(c, 'start_task', { key: 'BOB-1', then: 'land' });
    expect(cards).toHaveLength(3);
    vi.mocked(port.startTask).mockReset();
    vi.mocked(port.startTask).mockImplementation(async () => made());
    plastic.projectOf = gitOnly;
  });

  it('start_task checks a model before the worktree is made and sends it with the task\'s run', async () => {
    const c = await connect();
    const order: string[] = [];
    control.checkPick = vi.fn(async () => void order.push('check'));
    vi.mocked(port.startTask).mockImplementationOnce(async () => (order.push('start'), made()));
    await call(c, 'start_task', { key: 'BOB-1', model: 'opus', effort: 'low' });
    expect(order).toEqual(['check', 'start']);
    expect(control.send).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'w9', model: 'opus', effort: 'low' }));
    control.checkPick = vi.fn(async () => {
      throw new ToolRefusal('invalid_request', 'claude has no model "nope".');
    });
    vi.mocked(port.startTask).mockClear();
    expect(await call(c, 'start_task', { key: 'BOB-1', model: 'nope' })).toMatchObject({ error: 'invalid_request' });
    expect(port.startTask).not.toHaveBeenCalled();
  });

  it('start_plan is a state write and returns its id', async () => {
    const c = await connect('trusted');
    expect(await call(c, 'start_plan', { project: 'api', goal: 'Ship' })).toEqual({ plan: 'pl1' });
    expect(cards).toHaveLength(1);
    expect(control.send).not.toHaveBeenCalled();
  });

  it('start_plan takes the New Plan sheet\'s picks, and with plan: true the planner cuts it as the agent\'s run', async () => {
    const c = await connect('full');
    const claude = { runtime: 'claude', label: 'Claude' };
    expect(await call(c, 'start_plan', { project: 'api', goal: 'Ship', autonomy: 'gated', testsAt: 'end', planner: claude, plan: true })).toEqual({ plan: 'pl1', chatId: 'c7', runId: 'r2', delivery: 'started' });
    expect(port.startPlan).toHaveBeenCalledWith('p1', 'Ship', { id: expect.any(String), name: 'GrokBot' }, expect.objectContaining({ autonomy: 'gated', testsAt: 'end', planner: claude }));
    expect(control.send).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'c7', message: 'Ship', by: expect.objectContaining({ name: 'GrokBot' }) }));
  });

  it('start_task on a task already being worked on says which chat, before any card', async () => {
    const c = await connect('full');
    vi.mocked(port.startTask).mockClear();
    expect(await call(c, 'start_task', { key: 'BOB-2', then: 'land' })).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/chat w2.*beluga_chat_send.*archive_worktree/) });
    expect(cards).toHaveLength(0);
    expect(port.startTask).not.toHaveBeenCalled();
  });

  it('start_plan with an agent that cannot run here makes no plan', async () => {
    const c = await connect('full');
    control.checkReady = vi.fn(async (runtime: string) => {
      if (runtime === 'codex') throw new ToolRefusal('invalid_request', 'codex is not installed on this computer.');
    });
    vi.mocked(port.startPlan).mockClear();
    expect(await call(c, 'start_plan', { project: 'api', goal: 'Ship', checker: { runtime: 'codex', label: 'Codex' } })).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('codex') });
    expect(port.startPlan).not.toHaveBeenCalled();
    delete control.checkReady;
  });

  it('list_work shows only what it reaches', async () => {
    const got = await call(await connect(), 'list_work');
    expect(got.projects.map((p: { id: string }) => p.id)).toEqual(['p1']);
    expect(got.projects[0].work.map((w: { id: string }) => w.id)).toEqual(['w1', 'w2']);
    // A start in flight shows on its project's row, never on one it does not reach (B2-155).
    expect(got.projects[0].starting).toEqual([{ key: 'BOB-3', state: 'preparing' }]);
  });

  it('phone looks: scrubbed data, card below full, and off stops them', async () => {
    const c = await connect();
    expect((await call(c, 'phone_notifications')).result.text).not.toContain('abc123');
    expect(cards).toEqual([]);
    phoneOff = true;
    expect(await call(c, 'phone_screen')).toMatchObject({ error: 'needs_person' });
    expect((await call(c, 'phone_status')).result.text).toBe('A phone');
    phoneOff = false;
    const trusted = await connect('trusted');
    await call(trusted, 'phone_screenshot');
    expect(cards).toHaveLength(1);
  });
});

describe('the session adapter archives a chat, never a main folder', () => {
  it('archive_worktree on a chat goes through manager.archive; the main folder is not found', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'external-chat-archive-'));
    const root = path.join(base, 'code', 'app');
    mkdirSync(root, { recursive: true });
    const sh = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    sh('init', '-q', '-b', 'main');
    sh('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wsStore = new WorkspaceStore(path.join(base, 'home'));
    wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(wsStore);
    await mgr.refresh();
    const projectId = mgr.list.find((p) => p.root)!.id;
    const chatWs = await mgr.createChat(projectId, 'Notes');
    const main = mgr.list.flatMap((p) => p.workspaces).find((w) => w.kind === 'main')!;
    const session = {
      store: { getState: () => ({ ...initialState('room'), projects: mgr.list }) },
      workspaces: { archive: async (id: string) => (await mgr.archive(id), true) },
    } as unknown as Session;
    const reads = { projects: () => [{ id: projectId, name: 'app' }], chats: () => [], runtimes: async () => [] } as unknown as ChatRead;
    const service = new ExternalService({
      configFile: path.join(base, 'c.json'),
      grantFile: path.join(base, 'g.json'),
      auditFile: path.join(base, 'a.jsonl'),
      port: 0,
      tools: workspaceTools(reads, sessionWorkspace(session), {} as ChatControl),
      ask: async () => 'yes',
    });
    await service.setEnabled(true);
    const { token } = service.grants.create({ name: 'GrokBot', clientId: 'c', redirectHost: '127.0.0.1', route: 'local', level: 'full', projects: [projectId], expiresAt: Date.now() + 60_000 });
    const client = new Client({ name: 'chat-archive-test', version: '1' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(service.status().url!), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
      const call = async (worktree: string) => JSON.parse(((await client.callTool({ name: 'archive_worktree', arguments: { worktree } })) as { content: Array<{ text: string }> }).content[0]!.text);
      expect(await call(chatWs.id)).toEqual({ archived: true });
      expect(mgr.find(chatWs.id)?.archived).toBe(true);
      expect(await call(main.id)).toMatchObject({ error: 'not_found' });
      await expect(mgr.archive(main.id)).rejects.toThrow("main folder can't be archived");
      expect(mgr.find(main.id)?.archived).toBeFalsy();
    } finally {
      await client.close();
      await service.stop();
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('what starts for an agent runs nothing as you', () => {
  const project = (id: string): Project => ({ id, name: id, root: '/tmp/x', workspaces: [] } as unknown as Project);
  const setup = () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [project('api')] });
    const asked: string[] = [];
    const startedBy: Array<[string, unknown]> = [];
    const made = (id: string, kind: string, name: string): Workspace => ({ id, projectId: 'api', name, kind, path: '/tmp/x', branch: name, createdAt: 1, external: false } as unknown as Workspace);
    const controller = {
      onWorktree: () => () => undefined,
      newWorktree: async (_p: string, name: string) => made('w1', 'worktree', name),
      newChat: async () => made('c1', 'chat', 'Plan'),
      manager: { setStartedBy: (id: string, by: unknown) => void startedBy.push([id, by]) },
    } as unknown as WorkspaceController;
    const board = new Board({ store, dir: null, projectName: () => 'api' });
    const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: (prompt) => void asked.push(prompt), sweepMs: 0 });
    const plans = new PlansWork({ store, plans: new Plans({ store, dir: null }), board: work, controller, git: null, askClaude: (prompt) => (asked.push(prompt), undefined), intend: () => undefined, delayMs: 0 });
    return { board, work, plans, asked, startedBy };
  };
  const AGENT = { id: 'g1', name: 'GrokBot' };

  it('a task started for an agent: its moves are the agent\'s, and your agent is not asked', async () => {
    const t = setup();
    const issue = t.board.create({ projectId: 'api', title: 'Fix', status: 'todo' }, t.work.me());
    await t.work.start(issue.key, { quiet: true, by: t.work.agentActor(AGENT) });
    expect(t.asked).toEqual([]);
    expect(t.board.need(issue.key).status).toBe('in_progress');
    expect(t.board.need(issue.key).assignee).toBeUndefined();
    expect(actorName(t.board.need(issue.key).activity.at(-1)!.by, 'p-me')).toBe('GrokBot (agent)');
    t.plans.stop();
    t.work.stop();
  });

  it('a task preparing holds it: a second start is refused, the one that set it goes on, and it settles (B2-155)', async () => {
    const t = setup();
    const issue = t.board.create({ projectId: 'api', title: 'Fix', status: 'todo' }, t.work.me());
    t.board.startPreparing(issue.key);
    expect(() => t.board.startPreparing(issue.key)).toThrow(/being started already/);
    await expect(t.work.start(issue.key, { quiet: true })).rejects.toThrow(/being started already/);
    expect(describeIssue(t.board.state(), t.board.need(issue.key), 'p-me')).toMatch(/Start: preparing/);
    expect(await t.work.start(issue.key, { quiet: true, preparing: true, by: t.work.agentActor(AGENT) })).toBe('w1');
    t.board.startSettled(issue.key);
    expect(t.board.need(issue.key).starting).toBeUndefined();
    expect(describeIssue(t.board.state(), t.board.need(issue.key), 'p-me')).toMatch(/Worktree: w1/);
    t.plans.stop();
    t.work.stop();
  });

  it('a start from the app clears an earlier failed external start (B2-155)', async () => {
    const t = setup();
    const issue = t.board.create({ projectId: 'api', title: 'Fix', status: 'todo' }, t.work.me());
    t.board.startPreparing(issue.key);
    t.board.startSettled(issue.key, 'Disk full');
    expect(await t.work.start(issue.key, { quiet: true })).toBe('w1');
    expect(t.board.need(issue.key).starting).toBeUndefined();
    t.plans.stop();
    t.work.stop();
  });

  it('a failed start says why on the task, and one cut short by a restart shows failed, not preparing (B2-155)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'board-start-'));
    try {
      const store = new Store(initialState('room'));
      const board = new Board({ store, dir, projectName: () => 'api' });
      const failed = board.create({ projectId: 'api', title: 'Fix', status: 'todo' }, { kind: 'beluga' });
      const cut = board.create({ projectId: 'api', title: 'Cut', status: 'todo' }, { kind: 'beluga' });
      board.startPreparing(failed.key);
      board.startSettled(failed.key, 'Disk full');
      expect(board.need(failed.key).starting).toMatchObject({ state: 'failed', reason: 'error', why: 'Disk full' });
      expect(describeIssue(board.state(), board.need(failed.key), 'p-me')).toMatch(/Start: failed \(Disk full\)/);
      // A failed one starts again.
      board.startPreparing(failed.key);
      board.startPreparing(cut.key);
      board.flush();
      const again = new Board({ store: new Store(initialState('room')), dir, projectName: () => 'api' });
      expect(again.need(cut.key).starting).toMatchObject({ state: 'failed', reason: 'interrupted', why: expect.stringMatching(/stopped/) });
      again.flush();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a plan started for an agent: a draft, no run of your agent, its conversation marked', async () => {
    const t = setup();
    const plan = await t.plans.createForAgent('api', 'Ship it', AGENT);
    expect(t.asked).toEqual([]);
    expect(plan.status).toBe('draft');
    expect(plan.body).toBeUndefined();
    expect(t.startedBy).toEqual([['c1', AGENT]]);
    expect(actorName(plan.activity.at(-1)!.by, 'p-me')).toBe('GrokBot (agent)');
    t.plans.stop();
    t.work.stop();
  });

  it('a plan started for an agent keeps its picks, and never Full Autopilot', async () => {
    const t = setup();
    const picks = { autonomy: 'autopilot', testsAt: 'end', fullAuto: true } as unknown as Parameters<typeof t.plans.createForAgent>[3];
    const plan = await t.plans.createForAgent('api', 'Ship it', AGENT, picks);
    expect(plan).toMatchObject({ autonomy: 'autopilot', testsAt: 'end' });
    expect(plan.fullAuto).toBeUndefined();
    expect(t.asked).toEqual([]);
    t.plans.stop();
    t.work.stop();
  });
});

describe('merge_worktree force, in the session adapter (B2-71)', () => {
  const setup = (result: { ok: false; reason: 'dirty' | 'conflict'; files: string[] }, plasticTask = false) => {
    const askClaudeToMerge = vi.fn(async () => undefined);
    const session = { workspaces: { merge: async () => result, askClaudeToMerge, manager: { find: () => ({ plasticTask }) } } } as unknown as Session;
    return { port: sessionWorkspace(session), askClaudeToMerge };
  };

  it('off: a dirty main folder or a conflict is only reported', async () => {
    for (const reason of ['dirty', 'conflict'] as const) {
      const t = setup({ ok: false, reason, files: ['a.ts'] });
      expect(await t.port.merge('w1')).toEqual({ merged: false, reason, files: ['a.ts'] });
      expect(t.askClaudeToMerge).not.toHaveBeenCalled();
    }
  });

  it('on: a conflict and a dirty main folder both go to the agent, which keeps the uncommitted changes', async () => {
    const conflict = setup({ ok: false, reason: 'conflict', files: ['a.ts'] });
    expect(await conflict.port.merge('w1', false, true)).toMatchObject({ resolving: true });
    expect(conflict.askClaudeToMerge).toHaveBeenCalledWith('w1', ['a.ts'], undefined);
    const dirty = setup({ ok: false, reason: 'dirty', files: ['mine.ts'] });
    expect(await dirty.port.merge('w1', false, true)).toMatchObject({ resolving: true });
    expect(dirty.askClaudeToMerge).toHaveBeenCalledWith('w1', [], ['mine.ts']);
  });

  it('on: a Plastic task with a dirty folder is only reported (it merges on the server)', async () => {
    const t = setup({ ok: false, reason: 'dirty', files: ['a.cs'] }, true);
    expect(await t.port.merge('w1', false, true)).toEqual({ merged: false, reason: 'dirty', files: ['a.cs'] });
    expect(t.askClaudeToMerge).not.toHaveBeenCalled();
  });

  it('a Plastic task’s conflict goes to its agent as Resolve Conflicts does, the same askClaudeToMerge (B2-147)', async () => {
    const t = setup({ ok: false, reason: 'conflict', files: ['Main.cs'] }, true);
    expect(await t.port.merge('w1', true)).toMatchObject({ merged: false, reason: 'conflict', resolving: true });
    expect(t.askClaudeToMerge).toHaveBeenCalledWith('w1', ['Main.cs'], undefined);
  });

  it('on Plastic: a main folder that couldn’t follow the merge for your own changes there goes to an agent, only when forced (B2-76)', async () => {
    const plastic = (mainFolder: { kind: 'skipped'; message: string; clash?: true }) => {
      const askClaude = vi.fn(async () => 'c9');
      const session = { workspaces: { merge: async () => ({ ok: true, mainFolder }), mainSync: { askClaude }, manager: { find: () => ({ projectId: 'p1', plasticTask: {} }) } } } as unknown as Session;
      return { port: sessionWorkspace(session), askClaude };
    };
    const clash = plastic({ kind: 'skipped', message: 'newer versions of a file you changed here (m.txt)', clash: true });
    expect(await clash.port.merge('w1')).toEqual({ merged: true, mainFolder: { kind: 'skipped', message: expect.stringContaining('m.txt') } });
    expect(clash.askClaude).not.toHaveBeenCalled();
    expect(await clash.port.merge('w1', false, true)).toMatchObject({ merged: true, mainFolder: { kind: 'skipped' }, resolving: true, note: expect.stringContaining('c9') });
    expect(clash.askClaude).toHaveBeenCalledWith('p1', expect.stringContaining('m.txt'));
    // On an older changeset, or another branch: it stays, forced or not.
    const behind = plastic({ kind: 'skipped', message: 'The main folder was on cs:7' });
    expect(await behind.port.merge('w1', false, true)).toEqual({ merged: true, mainFolder: { kind: 'skipped', message: 'The main folder was on cs:7' } });
    expect(behind.askClaude).not.toHaveBeenCalled();
  });

  it('the agent is told which uncommitted files to keep', () => {
    expect(mergeIntoMainPrompt({ branch: 'b', mainFolder: 'm', conflicts: [], dirty: ['mine.ts'] })).toContain('mine.ts');
    expect(mergeIntoMainPrompt({ branch: 'b', mainFolder: 'm', conflicts: [] })).not.toContain('stash');
  });
});
