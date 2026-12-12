import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { conversationEntries } from '../packages/mac/src/layout/attention-model.js';
import { NO_FILTER, type ChatFilter, entryFacts, filterView, filterCount, filterOptions, passes, workspaceFacts } from '../packages/mac/src/layout/chat-filter.js';

/** The sidebar's chat filter (packages/mac/src/layout/chat-filter.ts): what each row is, and which rows pass. */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'b', base: 'origin/main', createdAt: 1, projectId: 'api', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over });
const api: Project = {
  id: 'api', name: 'api', root: '/p', base: 'origin/main',
  workspaces: [
    ws({ id: 'main', name: 'main', kind: 'main' }),
    ws({ id: 'auth', name: 'add-auth' }),
    ws({ id: 'ask', name: 'How do deploys work?', kind: 'chat' }),
    ws({ id: 'codex', name: 'codex-fix', agent: { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' } }),
    ws({ id: 'mcp', name: 'from-cursor', startedByAgent: { id: 'g', name: 'Cursor' } }),
    ws({ id: 'handed', name: 'from-bob', handedFrom: 'bob' }),
    ws({ id: 'asked', name: 'for-mia', askedFrom: { chat: 'dm:mia', by: { id: 'mia', name: 'mia' } } }),
  ],
};
const chats: Project = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [ws({ id: 'loose', name: 'Pricing notes', kind: 'chat', projectId: 'chats', model: 'claude-sonnet-5-5' })] };
const apply = (s: AppState, ...actions: Array<Action | ScreenAction>): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState => apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [chats, api] }, { type: 'view', view: { kind: 'overview' } });
const find = (id: string): Workspace => [...chats.workspaces, ...api.workspaces].find((w) => w.id === id)!;
const facts = (s: AppState, id: string) => workspaceFacts(s, find(id));
const names = (s: AppState, f: Partial<ChatFilter>): string[] =>
  conversationEntries(s)
    .filter((e) => passes({ ...NO_FILTER, ...f }, entryFacts(s, e)))
    .map((e) => e.name);

describe('what a row is', () => {
  it('its type: a chat of no project, a question in a project, a worktree', () => {
    const s = base();
    expect(facts(s, 'loose').type).toBe('chat');
    expect(facts(s, 'ask').type).toBe('question');
    expect(facts(s, 'auth').type).toBe('worktree');
  });
  it('its agent and model: unset is your default agent and model', () => {
    const s = apply(base(), { type: 'prefs', prefs: { model: 'claude-opus-5-5' } } as unknown as Action);
    expect(facts(s, 'auth').agent).toEqual({ runtime: 'claude', label: 'Claude', model: 'claude-opus-5-5' });
    expect(facts(s, 'loose').agent).toEqual({ runtime: 'claude', label: 'Claude', model: 'claude-sonnet-5-5' });
    expect(facts(s, 'codex').agent).toEqual({ runtime: 'codex', label: 'Codex', model: 'gpt-5.5' });
  });
  it('who started it: you, an external agent, or a friend (a handoff, or their ask)', () => {
    const s = base();
    expect(['auth', 'mcp', 'handed', 'asked'].map((id) => facts(s, id).started)).toEqual(['me', 'agent', 'friend', 'friend']);
  });
  it('its project, none for your loose chats', () => {
    const s = base();
    expect([facts(s, 'auth').project, facts(s, 'loose').project]).toEqual(['api', '']);
  });
  it('its status: news, needing you, a pull request', () => {
    const news = apply(base(), { type: 'agent_event', owner: 'me', requestId: 'r', requester: 'me', event: 'done', text: 'Done', ts: 5, channel: 'ws:auth' });
    const s = { ...news, prs: { auth: { number: 7, state: 'OPEN', url: 'u' } } } as unknown as AppState;
    expect(facts(s, 'auth').status).toEqual(expect.arrayContaining(['unread', 'pr']));
    expect(facts(s, 'ask').status).toEqual([]);
  });
});

describe('which rows pass', () => {
  it('passes everything with no filter, and counts the options on', () => {
    expect(names(base(), {})).toHaveLength(7);
    expect(filterCount(NO_FILTER)).toBe(0);
    expect(filterCount({ ...NO_FILTER, type: ['chat', 'worktree'], project: [''] })).toBe(3);
  });
  it('takes any option of a group, and needs every group', () => {
    expect(names(base(), { type: ['chat', 'question'] }).sort()).toEqual(['How do deploys work?', 'Pricing notes']);
    expect(names(base(), { type: ['chat', 'question'], project: ['api'] })).toEqual(['How do deploys work?']);
    expect(names(base(), { started: ['friend', 'agent'] }).sort()).toEqual(['for-mia', 'from-bob', 'from-cursor']);
  });
  it('matches an agent as a whole, or one of its models', () => {
    expect(names(base(), { agent: ['codex'] })).toEqual(['codex-fix']);
    expect(names(base(), { agent: ['claude:claude-sonnet-5-5'] })).toEqual(['Pricing notes']);
  });
});

describe('the options it offers', () => {
  it('only what some row has, and Later only with the categories on', () => {
    const s = base();
    const all = conversationEntries(s).map((e) => entryFacts(s, e));
    const off = filterOptions(s, all, NO_FILTER, false);
    expect(off.type.map((o) => o.key).sort()).toEqual(['chat', 'question', 'worktree']);
    expect(off.project.map((o) => [o.key, o.label])).toEqual([['api', 'api'], ['', 'No project']]);
    expect(off.agent.map((a) => [a.key, a.models.map((m) => m.key)])).toEqual([['claude', ['claude:', 'claude:claude-sonnet-5-5']], ['codex', ['codex:gpt-5.5']]]);
    expect(off.status.map((o) => o.key)).not.toContain('later');
  });
  it('keeps an option you picked though no row has it now, so you can take it off', () => {
    const s = base();
    const all = conversationEntries(s).map((e) => entryFacts(s, e));
    expect(filterOptions(s, all, { ...NO_FILTER, type: ['plan'] }, false).type.map((o) => o.key)).toContain('plan');
  });
});


describe('what the sidebar shows', () => {
  it('the rows that pass and their projects; the chat you are in always', () => {
    const s = apply(base(), { type: 'view', view: { kind: 'workspace', id: 'auth', tab: 'chat' } });
    const v = filterView(s, { ...NO_FILTER, type: ['chat'] });
    expect([...v.channels].sort()).toEqual(['ws:auth', 'ws:loose']);
    expect([...v.projects].sort()).toEqual(['', 'api']);
    // Only the open one: nothing else matches.
    expect(filterView(s, { ...NO_FILTER, type: ['plan'] }).matches).toBe(0);
    expect(filterView(s, { ...NO_FILTER, type: ['chat'] }).matches).toBe(1);
  });
});
