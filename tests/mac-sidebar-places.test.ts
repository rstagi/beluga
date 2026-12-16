import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { NO_SENTINEL, type RunSummary, type Sentinel } from '../src/core/sentinel/model.js';
import type { Plan } from '../src/core/plans/model.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { modeOfView, planShare, plansWithoutRow, runChatOf, sentinelPlace, sentinelRunGroups, sidebarModeOf } from '../packages/mac/src/layout/places-model.js';
import { secondLine } from '../packages/mac/src/layout/second-line.js';

/** The sidebar's bar of places and its rows' second line (packages/mac/src/layout/places-model.ts, second-line.ts). */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'b', base: 'origin/main', createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over });
const api: Project = { id: 'p1', name: 'api', root: '/p', base: 'origin/main', workspaces: [ws({ id: 'auth', name: 'add-auth' })] };
const chats: Project = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [ws({ id: 'brief', name: 'Morning brief', kind: 'chat', projectId: 'chats' })] };
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState => apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [chats, api] });

const item = (id: string, name: string, over: Partial<Sentinel> = {}): Sentinel => ({ id, name, icon: 'bell', trigger: { type: 'manual' }, steps: [{ type: 'notify', id: `${id}-n`, title: 'x', importance: 'normal' }], paused: false, createdAt: 1, updatedAt: 1, ...over }) as unknown as Sentinel;
const run = (id: string, sentinelId: string, state: RunSummary['state'], startedAt: number, over: Partial<RunSummary> = {}): RunSummary => ({ id, sentinelId, state, startedAt, by: 'you', trigger: { kind: 'manual' }, steps: [], ...over }) as unknown as RunSummary;
const watching = (items: Sentinel[], runs: RunSummary[]): AppState => ({ ...base(), sentinel: { ...NO_SENTINEL, enabled: true, items, runs } });

describe('the Sentinel place says what the rows under it said', () => {
  const brief = item('a', 'Morning brief');
  const deps = item('b', 'Update deps');
  it('is plain while every sentinel is fine', () => {
    expect(sentinelPlace(watching([brief], [run('r', 'a', 'done', 1)])).mark).toBeUndefined();
  });
  it('marks one that waits for you first, then a failure, then a run going, and names it', () => {
    const live = run('r1', 'a', 'running', 3);
    const failed = run('r2', 'b', 'failed', 2);
    expect(sentinelPlace(watching([brief], [live]))).toMatchObject({ mark: 'live', tip: expect.stringContaining('Morning brief') });
    expect(sentinelPlace(watching([brief, deps], [live, failed]))).toMatchObject({ mark: 'problem', tip: expect.stringContaining('Update deps') });
    expect(sentinelPlace(watching([brief, deps], [run('r3', 'a', 'needs-you', 4), failed]))).toMatchObject({ mark: 'needs', tip: expect.stringContaining('Morning brief') });
  });
  it('forgets a failure once a later run worked', () => {
    expect(sentinelPlace(watching([deps], [run('old', 'b', 'failed', 1), run('new', 'b', 'done', 2)])).mark).toBeUndefined();
  });
  it('marks a run whose agent asks you something, though the run itself is still going', () => {
    const s = watching([brief], [run('r1', 'a', 'running', 3, { channel: 'ws:brief' })]);
    const asked = apply(s, { type: 'question_add', question: { qid: 'q', requestId: 'r', owner: 'me', channel: 'ws:brief', picked: {}, question: { kind: 'question', questions: [{ question: 'Send it?', header: '', options: [], multiSelect: false }] } } });
    expect(sentinelPlace(asked).mark).toBe('needs');
  });
});

describe('the sidebar shows what the picked tile is for', () => {
  it('follows a place’s pages and the chats, and stays put for the Overview', () => {
    expect(modeOfView({ kind: 'tasks', projectId: 'p1' }, 'chats')).toBe('work');
    expect(modeOfView({ kind: 'sentinel_run', runId: 'r' }, 'work')).toBe('sentinel');
    expect(modeOfView({ kind: 'files' }, 'chats')).toBe('files');
    expect(modeOfView({ kind: 'workspace', id: 'w', tab: 'chat' }, 'work')).toBe('chats');
    expect(modeOfView({ kind: 'overview' }, 'files')).toBe('files');
  });
  it('keeps Chats for a plan opened from its row there, and Sentinel for a run’s own chat', () => {
    expect(modeOfView({ kind: 'plan', id: 'p' }, 'chats')).toBe('chats');
    expect(modeOfView({ kind: 'plan', id: 'p' }, 'sentinel')).toBe('work');
    const runChat = (channel: string) => channel === 'ws:brief';
    expect(modeOfView({ kind: 'workspace', id: 'brief', tab: 'chat' }, 'sentinel', runChat)).toBe('sentinel');
    expect(modeOfView({ kind: 'workspace', id: 'other', tab: 'chat' }, 'sentinel', runChat)).toBe('chats');
  });
  it('reads a saved mode back, and falls back to Chats for anything else', () => {
    expect(sidebarModeOf('sentinel')).toBe('sentinel');
    expect(sidebarModeOf('overview')).toBe('chats');
    expect(sidebarModeOf(undefined)).toBe('chats');
  });
});

describe('Sentinel’s sidebar: its runs under each sentinel', () => {
  it('lists every sentinel by name, its runs newest first, and drops runs of a sentinel that is gone', () => {
    const groups = sentinelRunGroups({ items: [item('b', 'Update deps'), item('a', 'Morning brief')], runs: [run('r1', 'a', 'done', 1), run('r2', 'a', 'done', 5), run('x', 'gone', 'done', 3)] });
    expect(groups.map((g) => [g.sentinel.name, g.runs.map((r) => r.id)])).toEqual([['Morning brief', ['r2', 'r1']], ['Update deps', []]]);
  });
  it('opens a run’s chat, but not one that was put away', () => {
    expect(runChatOf(run('r', 'a', 'done', 1, { channel: 'ws:brief' }))).toBe('ws:brief');
    expect(runChatOf(run('r', 'a', 'done', 1, { channel: 'ws:brief', putAway: true }))).toBeUndefined();
  });
});

describe('a plan’s progress bar', () => {
  it('is the share of its tasks done, and empty for a plan with no tasks', () => {
    expect(planShare(3, 4)).toBe(0.75);
    expect(planShare(0, 0)).toBe(0);
  });
});

describe('running plans keep a row', () => {
  const plan = (id: string, over: Partial<Plan> = {}): Plan => ({ id, title: id, status: 'active', home: `plan:${id}`, createdAt: 1, updatedAt: 1, defaultProject: 'p1', ...over }) as unknown as Plan;
  const withPlans = (...plans: Plan[]): AppState => ({ ...base(), plans: { ...base().plans, enabled: true, plans } });
  const ids = (s: AppState, categories: boolean) => plansWithoutRow(s, categories).map((p) => p.id);
  it('lists the running ones, latest first, when there are no categories to hold them', () => {
    expect(ids(withPlans(plan('old', { approvedAt: 1 }), plan('new', { approvedAt: 5 }), plan('closed', { closedAt: 2 }), plan('draft', { status: 'draft' })), false)).toEqual(['new', 'old']);
  });
  it('lists only one whose project is gone while the categories hold the rest', () => {
    expect(ids(withPlans(plan('here'), plan('chat', { defaultProject: undefined }), plan('lost', { defaultProject: 'gone' })), true)).toEqual(['lost']);
  });
});

describe('a conversation’s second line', () => {
  const said = (text: string, id = 'c1', ts = 1): Action => ({ type: 'chat', id, from: 'me', text, ts, byAgent: false, channel: 'ws:auth' });
  const agent = (event: 'started' | 'done' | 'tool' | 'queued', text = '', ts = 5): Action => ({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event, text, ts, channel: 'ws:auth' });
  const line = (s: AppState, need?: 'question' | 'approval') => secondLine(s, 'ws:auth', need);

  it('is empty in a new conversation', () => {
    expect(line(base())).toBe('');
  });
  it('is the last thing said, in one plain line', () => {
    expect(line(apply(base(), said('Add **auth**\n\nto `login`')))).toBe('Add auth to login');
    expect(line(apply(base(), said('Add auth'), agent('started'), agent('done', '# Done\nAll set.', 9)))).toBe('Done All set.');
  });
  it('is the step it is on while your agent works, never the words as they stream', () => {
    const s = apply(base(), said('Add auth'), agent('started'), agent('tool', 'Bash npm test'));
    expect(line(s)).toBe('Running the tests');
    expect(line(apply(base(), said('Add auth'), agent('queued')))).toBe('Waiting its turn');
  });
  it('is what your agent asks while it waits for you', () => {
    const s = apply(base(), said('Add auth'), agent('started'), { type: 'question_add', question: { qid: 'q', requestId: 'r1', owner: 'me', channel: 'ws:auth', picked: {}, question: { kind: 'question', questions: [{ question: 'Can I run the migration?', header: '', options: [], multiSelect: false }] } } });
    expect(line(s, 'question')).toBe('Can I run the migration?');
  });
});
