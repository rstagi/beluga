import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import type { ChatTriage } from '../src/core/triage/model.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { categoriesOf, conversationEntries, dockCount, projectTally, projectWorking, unreadEntries, workspaceSignal } from '../packages/mac/src/layout/attention-model.js';
import { hasRowsInside } from '../packages/mac/src/layout/project-rows.js';
import { snapshotOf } from '../packages/mac/src/machines/remote-work.js';
import { threadStateWithin } from '../src/ui/thread-tree.js';

/** A thread has no row in the sidebar: its chat's row stands for it, whatever project it works in. */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', createdAt: 1, projectId: 'api', external: false, ...over });
const thread = (parent: string, over: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 't', startedAt: 1, owed: [], ...over });
const lead = ws({ id: 'lead', name: 'lead', kind: 'chat', projectId: 'chats', projectRoot: '' });
const kid = ws({ id: 'kid', name: 'kid', thread: thread('lead') });
const grand = ws({ id: 'grand', name: 'grand', thread: thread('kid') });
const hand = ws({ id: 'hand', name: 'hand', external: true, inChat: 'lead' });
const projects = (over: Partial<Workspace> = {}): Project[] => [
  { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [lead] },
  { id: 'api', name: 'api', root: '/p', base: 'origin/main', workspaces: [{ ...kid, ...over }, grand, hand] },
];
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const state = (threads = true, list = projects()): AppState =>
  apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: list }, { type: 'prefs', prefs: { chatCategories: true, agentThreads: threads } });
const asks = (channel: string): Action => ({ type: 'question_add', question: { qid: 'q', channel, question: { kind: 'choice' } } }) as never;
const run = (channel: string, event: string): Action => ({ type: 'agent_event', owner: 'me', requestId: `r-${channel}`, requester: 'me', event, text: 'x', ts: 5, channel }) as never;
const names = (s: AppState): string[] => Object.values(categoriesOf(s)).flat().map((e) => e.name).sort();
const api = (s: AppState): Project => s.projects[1]!;

describe('what the sidebar lists', () => {
  it('a thread in another project, one under it and a worktree in the chat’s folder are no rows', () => {
    const s = state();
    expect(conversationEntries(s).map((e) => e.name)).toEqual(['lead']);
    expect(names(s)).toEqual(['lead']);
    expect(hasRowsInside(s, api(s), [])).toBe(false);
    expect(snapshotOf(s).projects.flatMap((p) => p.workspaces.map((w) => w.id))).toEqual(['lead']);
  });

  it('a row on another computer carries what it waits on, its git dot and its project’s origin (BLG-1434)', () => {
    const list: Project[] = [
      { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [lead] },
      { id: 'api', name: 'api', root: '/p', base: 'origin/main', origin: 'git@github.com:me/api.git', workspaces: [ws({ id: 'dirty', name: 'dirty', status: { ahead: 2 } as never })] },
    ];
    const s = apply(state(true, list), asks('ws:lead'));
    const snap = snapshotOf(s, 10);
    expect(snap.projects[1]!.origin).toBe('git@github.com:me/api.git');
    expect(snap.projects[0]!.workspaces[0]!.signal).toMatchObject({ level: 'needs', need: 'question' });
    expect(snap.projects[1]!.workspaces[0]).toMatchObject({ git: { tone: 'info', label: 'Ready to merge · 2 commits' } });
    expect(snap.projects[1]!.workspaces[0]!.signal).toBeUndefined();
  });

  it('another computer lists only the plans that run there, not one that moved away (BLG-1447)', () => {
    const plan = (id: string, over: object = {}) => ({ id, projectId: 'api', home: `ws:${id}`, status: 'active', runs: {}, activity: [], createdAt: 1, updatedAt: 1, paused: false, ...over });
    const s = apply(state(), { type: 'plans_init', state: { plans: [plan('pl_here'), plan('pl_gone', { movedTo: { name: 'Gaming PC', at: 2 } })] } } as never);
    expect(snapshotOf(s).plans.map((p) => p.id)).toEqual(['pl_here']);
  });

  it('a thread kept on its own, or one with Agent threads off, has its row', () => {
    const kept = state(true, projects({ thread: thread('lead', { parentGone: true }) }));
    expect(names(kept)).toEqual(['kid', 'lead']);
    expect(hasRowsInside(kept, api(kept), [])).toBe(true);
    expect(names(state(false))).toEqual(['grand', 'kid', 'lead']);
  });

  it('putting the chat off till later takes its threads along, also when one of them asks (BLG-74)', () => {
    const later: Action = { type: 'triage_set', channel: 'ws:lead', record: { snoozed: { at: 1, until: Date.now() + 3_600_000, seen: [] } } as ChatTriage };
    const s = apply(state(), later);
    expect(categoriesOf(s).snoozed.map((e) => e.name)).toEqual(['lead']);
    const asked = categoriesOf(apply(s, asks('ws:grand')));
    expect(asked.snoozed.map((e) => e.name)).toEqual(['lead']);
    expect(asked.active.map((e) => e.name)).toEqual([]);
  });
});

describe('what the chat’s row tells of them', () => {
  it('a thread at any depth that asks: the row needs you, and the project it works in does not', () => {
    const s = apply(state(), asks('ws:grand'));
    expect(workspaceSignal(s, lead)).toMatchObject({ level: 'needs', need: 'question' });
    expect(workspaceSignal(s, lead).tip).toContain('grand');
    expect(projectTally(s, api(s))).toMatchObject({ needs: 0, unread: 0 });
    expect(unreadEntries(s).map((e) => e.name)).toEqual(['lead']);
    expect(dockCount(s)).toBe(1);
  });

  it('a thread at work: the row works, and the project it works in does not', () => {
    const s = apply(state(), run('ws:kid', 'started'));
    expect(workspaceSignal(s, lead)).toMatchObject({ level: 'working', working: true });
    expect(projectWorking(s, api(s))).toBe(false);
  });

  it('a thread that failed is news there, gone once you open the chat; one that finished is not', () => {
    const outcome = (state: 'failed' | 'done') => projects({ thread: thread('lead', { outcome: { state, summary: 's', at: 5, delivered: true } }) });
    const failed = apply(state(true, outcome('failed')), run('ws:kid', 'started'), run('ws:kid', 'error'));
    expect(workspaceSignal(failed, lead)).toMatchObject({ level: 'unread', unread: 1 });
    const opened = reduceApp(failed, { type: 'view', view: { kind: 'workspace', id: 'lead', tab: 'chat' } });
    expect(workspaceSignal(opened, lead).level).toBe('idle');
    const done = apply(state(true, outcome('done')), run('ws:kid', 'started'), run('ws:kid', 'done'));
    expect(workspaceSignal(done, lead).level).toBe('idle');
  });

  it('in the chat’s list of threads, one with a thread under it that asks needs you', () => {
    const ended = { outcome: { state: 'done' as const, summary: 's', at: 5, delivered: true } };
    const s = state(true, projects({ thread: thread('lead', ended) }));
    expect(threadStateWithin(apply(s, run('ws:grand', 'started')), api(s).workspaces[0]!)).toBe('running');
    expect(threadStateWithin(apply(s, run('ws:grand', 'started'), asks('ws:grand')), api(s).workspaces[0]!)).toBe('needs_you');
  });
});
