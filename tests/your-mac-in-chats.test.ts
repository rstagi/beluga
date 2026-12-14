import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { MacAssistant, type MovedChat, assistantBrief, plainChatBrief } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { viewFor } from '../src/client/screen.js';
import { RefTable } from '../src/companion/files.js';
import { type ViewContext, homeView, phoneChannel } from '../src/companion/views.js';
import { Store, initialState } from '../src/core/store.js';
import { ASSISTANT_CHANNEL, assistantChannel, macChatTarget } from '../src/shared/assistant.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/**
 * Your Mac in Chats (a proposal, `yourMacInChats`): every chat with no project can use the Mac's
 * tools, and Your Mac's own chats move into Chats. Off: nothing changes.
 */

const ME = 'me';
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-mac-chats-'));

function make(dir = tmp(), on = true) {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  store.dispatch({ type: 'prefs', prefs: { yourMacInChats: on } });
  const a = new MacAssistant({ store, dir, selfId: () => ME, system: pretendSystem(), tidy: false });
  return { a, store, dir };
}

const chat = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'chats', projectRoot: '', name: id, path: tmp(), kind: 'chat', createdAt: 1, external: false, ...over }) as Workspace;
const chatsProject = (workspaces: Workspace[]): Project => ({ id: 'chats', name: 'Chats', root: '', base: '', workspaces }) as Project;
const say = (store: Store, channel: string, id: string, text: string, ts = 1): void => store.dispatch({ type: 'chat', id, from: ME, text, ts, byAgent: false, channel });

/** A port that makes the plain chats, as the workspace manager would. */
function maker() {
  const made: MovedChat[] = [];
  const fn = async (c: MovedChat): Promise<string> => {
    made.push(c);
    return `chat-${made.length}`;
  };
  return { made, fn };
}

describe('the tools in a plain chat', () => {
  it('a chat with no project gets the Mac tools and a brief, and its screenshots go in its own folder', async () => {
    const { a, store } = make();
    const ws = chat('chat-a1');
    store.dispatch({ type: 'projects', projects: [chatsProject([ws])] });
    const got = a.forPlainChat('ws:chat-a1', ME);
    expect(got?.brief).toMatch(/chat with no project/);
    const shot = await got!.tools.screenshot();
    expect(shot.text).toMatch(/main display/);
    expect(readdirSync(path.join(ws.path, '.beluga', 'scratch', 'screens'))).toHaveLength(1);
    expect(existsSync(path.join(a.workDir, '.beluga', 'scratch', 'screens'))).toBe(false);
    a.stop();
  });

  it('a run there has the tools and the brief, in the chat’s own folder and session', async () => {
    const { a, store } = make();
    const ws = chat('chat-a1');
    store.dispatch({ type: 'projects', projects: [chatsProject([ws])] });
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = {
      async run(input) {
        runs.push(input);
        return 'done';
      },
    };
    const h = new AgentHost({
      store,
      selfId: () => ME,
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => false } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: ws.path, additionalDirectories: [], autoEdit: false, resume: 's1', onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
      assistant: (channel, from) => a.forRun(channel, from),
      plainChatMac: (channel, from) => a.forPlainChat(channel, from),
    });
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId: 'r1', prompt: 'screenshot please', viaAgent: false, channel: 'ws:chat-a1', urgent: false, plan: false });
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.place).toMatchObject({ cwd: ws.path, resume: 's1', autoEdit: false });
    expect(runs[0]!.macTools?.screenshot).toBeTypeOf('function');
    expect(runs[0]!.macBrief).toMatch(/chat with no project/);
    a.stop();
  });

  it('with threads, project work goes to a thread of the chat; without, to a worktree', async () => {
    const { a, store } = make();
    const ws = chat('chat-a1');
    store.dispatch({ type: 'projects', projects: [chatsProject([ws])] });
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = {
      async run(input) {
        runs.push(input);
        return 'done';
      },
    };
    const h = new AgentHost({
      store,
      selfId: () => ME,
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => false } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: ws.path, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
      assistant: (channel, from) => a.forRun(channel, from),
      plainChatMac: (channel, from) => a.forPlainChat(channel, from),
      threads: () => ({}) as never,
    });
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId: 'r1', prompt: 'hi', viaAgent: false, channel: 'ws:chat-a1', urgent: false, plan: false });
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.threadTools).toBeUndefined();
    expect(runs[0]!.macBrief).toMatch(/Do not do project work yourself here: start a worktree for it\./);
    store.dispatch({ type: 'prefs', prefs: { agentThreads: true } });
    await h.onAgentRequest(ME, { kind: 'agent_request', requestId: 'r2', prompt: 'hi', viaAgent: false, channel: 'ws:chat-a1', urgent: false, plan: false });
    await waitFor(() => runs.length === 2);
    expect(runs[1]!.threadTools).toBeDefined();
    expect(runs[1]!.macBrief).toMatch(/thread_start/);
    expect(runs[1]!.macBrief).not.toMatch(/start a worktree for it/);
    a.stop();
  });

  it('the brief with threads sends project work to a thread, and keeps start_worktree and start_task for when the owner asks', () => {
    for (const brief of [plainChatBrief, assistantBrief]) {
      const off = brief();
      expect(off).toMatch(/Do not do project work yourself here: start a worktree for it\./);
      expect(off).not.toMatch(/thread_start/);
      const on = brief({ threads: true });
      expect(on).toMatch(/For project work, start a thread of this chat with mcp__beluga_threads__thread_start/);
      expect(on).toMatch(/start_worktree: .*Use it only when the owner asks\s+for a separate worktree/);
      expect(on).toMatch(/Use start_task only when the owner asks to start a board task/);
      expect(on).not.toMatch(/start a worktree for it/);
    }
  });

  it('only your own runs, only plain chats, and only with the proposal on', () => {
    const { a, store } = make();
    const project = { id: 'p1', name: 'api', root: '/r', base: 'main', workspaces: [chat('chat-p', { projectId: 'p1', projectRoot: '/r' })] } as unknown as Project;
    store.dispatch({ type: 'projects', projects: [chatsProject([chat('chat-a1'), chat('chat-ask', { askOnly: true }), chat('chat-th', { thread: { parent: 'x' } as never })]), project] });
    expect(a.forPlainChat('ws:chat-a1', 'bob')).toBeUndefined();
    expect(a.forPlainChat('ws:chat-p', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:chat-ask', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:chat-th', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:nope', ME)).toBeUndefined();
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: false } });
    expect(a.forPlainChat('ws:chat-a1', ME)).toBeUndefined();
    a.stop();
  });
});

describe('moving Your Mac’s chats into Chats', () => {
  function seeded() {
    const dir = tmp();
    const chats = path.join(dir, 'chats');
    for (const id of ['main', 'b2', 'c3', 'auto1']) mkdirSync(path.join(chats, id), { recursive: true });
    const item = (id: string, channel: string, text: string) => ({ id, type: 'chat', from: ME, text, ts: 5, byAgent: false, channel });
    writeFileSync(path.join(chats, 'main', 'history.json'), JSON.stringify([item('m1', 'mac:assistant', 'What is using my CPU?')]));
    writeFileSync(path.join(chats, 'main', 'state.json'), JSON.stringify({ sessionId: 'sess-main', runtime: 'claude' }));
    writeFileSync(path.join(chats, 'b2', 'history.json'), JSON.stringify([item('b1', 'mac:assistant:b2', 'Send me a screenshot')]));
    writeFileSync(path.join(chats, 'auto1', 'history.json'), JSON.stringify([item('s1', 'mac:assistant:auto1', 'a sentinel ran')]));
    // c3 never said anything.
    writeFileSync(
      path.join(dir, 'chats.json'),
      JSON.stringify({ chats: [{ id: 'main', createdAt: 1 }, { id: 'b2', createdAt: 2 }, { id: 'c3', createdAt: 3 }, { id: 'auto1', createdAt: 4, auto: true }], active: 'b2' }),
    );
    return dir;
  }

  it('each chat you had becomes a plain chat with its title, history and session; Beluga’s own stay; nothing is deleted', async () => {
    const dir = seeded();
    const { a, store } = make(dir);
    const m = maker();
    await a.moveToChats(m.fn);
    expect(m.made.map((c) => c.title)).toEqual(['What is using my CPU?', 'Send me a screenshot']);
    expect(m.made[0]).toMatchObject({ dir: a.workDir, sessionId: 'sess-main', runtime: 'claude' });
    expect(m.made[0]!.items.map((i) => i.id)).toEqual(['m1']);
    expect(m.made[1]!.sessionId).toBeUndefined();
    // Only Beluga's own chat is left as Your Mac's; the moved ones are named by where they went.
    const s = store.getState();
    expect(s.assistant.chats.map((c) => c.id)).toEqual(['auto1']);
    expect(s.assistant.moved).toEqual({ main: 'chat-1', b2: 'chat-2', c3: '' });
    expect(s.log.some((l) => l.channel === ASSISTANT_CHANNEL)).toBe(false);
    // The old files stay where they were.
    expect(existsSync(path.join(dir, 'chats', 'main', 'history.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'chats', 'main', 'state.json'))).toBe(true);
    a.stop();
  });

  it('runs once: a second start, or a second call, makes nothing new', async () => {
    const dir = seeded();
    const first = make(dir);
    const m = maker();
    await first.a.moveToChats(m.fn);
    await first.a.moveToChats(m.fn);
    first.a.stop();
    const again = make(dir);
    await again.a.moveToChats(m.fn);
    expect(m.made).toHaveLength(2);
    expect(again.store.getState().assistant.moved).toEqual({ main: 'chat-1', b2: 'chat-2', c3: '' });
    again.a.stop();
  });

  it('a chat that failed to move stays as it was, and moves next time', async () => {
    const dir = seeded();
    const { a, store } = make(dir);
    let calls = 0;
    await a.moveToChats(async () => {
      calls++;
      if (calls === 1) throw new Error('disk full');
      return 'chat-ok';
    });
    expect(store.getState().assistant.chats.map((c) => c.id)).toEqual(['main', 'auto1']);
    expect(store.getState().assistant.moved).toEqual({ b2: 'chat-ok', c3: '' });
    a.stop();
  });

  it('with the proposal off, nothing moves and the moved chats show again', async () => {
    const dir = seeded();
    const { a, store } = make(dir, false);
    const m = maker();
    await a.moveToChats(m.fn);
    expect(m.made).toHaveLength(0);
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: true } });
    await a.moveToChats(m.fn);
    expect(store.getState().assistant.chats.map((c) => c.id)).toEqual(['auto1']);
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: false } });
    a.refreshChats();
    expect(store.getState().assistant.chats.map((c) => c.id)).toEqual(['main', 'b2', 'c3', 'auto1']);
    expect(store.getState().assistant.moved ?? {}).toEqual({});
    a.stop();
  });

  it('a fresh Mac makes no empty Your Mac chat', () => {
    const { a, store } = make();
    expect(store.getState().assistant.chats).toEqual([]);
    a.stop();
  });
});

describe('where an old Your Mac channel goes', () => {
  const state = (on = true) => {
    const store = new Store(initialState('room', 'auto'));
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: on } });
    store.dispatch({ type: 'projects', projects: [chatsProject([chat('chat-old', { createdAt: 1 }), chat('chat-new', { createdAt: 2 }), chat('chat-gone', { archived: true, createdAt: 3 })])] });
    store.dispatch({ type: 'assistant_chats', assistant: { chats: [{ id: 'auto1', channel: 'mac:assistant:auto1', createdAt: 1, auto: true }], active: 'auto1', moved: { main: 'chat-old', b2: '' } } });
    return store;
  };

  it('a moved chat is its plain chat; a live one of Beluga’s stays; others go to the newest chat or a new one', () => {
    const store = state();
    say(store, 'ws:chat-old', 'x', 'later', 9);
    const s = store.getState();
    expect(macChatTarget(s, ASSISTANT_CHANNEL)).toBe('ws:chat-old');
    expect(macChatTarget(s, 'mac:assistant:auto1')).toBeUndefined();
    expect(macChatTarget(s, 'ws:chat-old')).toBeUndefined();
    // The phone's Ask your Mac goes on in the chat you used last; the Mac's own box starts a new one.
    expect(macChatTarget(s, assistantChannel('b2'), { newest: true })).toBe('ws:chat-old');
    expect(macChatTarget(s, assistantChannel('b2'))).toBe('new');
    expect(macChatTarget(state(false).getState(), ASSISTANT_CHANNEL)).toBeUndefined();
  });

  it('with no chat at all, the phone’s Ask your Mac starts one', () => {
    const store = new Store(initialState('room', 'auto'));
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: true } });
    expect(macChatTarget(store.getState(), ASSISTANT_CHANNEL, { newest: true })).toBe('new');
  });

  it('the phone: Your Mac’s topic reads as the chat it goes to, and Home still offers Ask your Mac', () => {
    const store = state();
    say(store, 'ws:chat-new', 'n1', 'hello', 3);
    const s = store.getState();
    expect(phoneChannel(s, ASSISTANT_CHANNEL)).toBe('ws:chat-old');
    expect(phoneChannel(s, 'mac:assistant:b2')).toBe('ws:chat-new');
    const ctx: ViewContext = { refs: new RefTable(() => 'ref00001'), mac: { name: 'Mac', version: '1' }, outputs: () => [] };
    expect(homeView(s, ctx).assistant).toMatchObject({ title: 'Your Mac' });
    expect(homeView(s, ctx).macChats ?? []).toEqual([]);
  });

  it('the Mac: a moved chat’s page is its plain chat', () => {
    const s = state().getState();
    expect(viewFor({ kind: 'assistant', chat: 'main' }, s)).toEqual({ kind: 'workspace', id: 'chat-old', tab: 'chat' });
    expect(viewFor({ kind: 'assistant', chat: 'auto1' }, s)).toEqual({ kind: 'assistant', chat: 'auto1' });
  });
});
