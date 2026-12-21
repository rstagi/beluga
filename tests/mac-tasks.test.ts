import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { type Actor, type Issue, activityText, prefixFor, titleFromName } from '../src/core/board/model.js';
import { withLeaving } from '../packages/mac/src/tasks/filter-motion.js';
import { Store, initialState } from '../src/core/store.js';
import { createMockBackend } from '../src/agent/mock.js';
import type { RoomBridge } from '../src/agent/types.js';
import { BoardWork } from '../src/core/board/work.js';
import { DEFAULT_TASKS_PREFS, filterLabels, hasLabel, labelsFilterLabel, checkedLabels, toggleLabel, assigneeChoices, boardChoices, boardRepos, boardToShow, pickedRepos, reposLabel, fromV1TasksPrefs, assigneeKey, assigneesIn, checklist, connected, dueText, isFor, isSolo, onIt, onItTip, onItWords, projectToShow, readTasksPrefs, scopeCounts, taskOrder, scoped, statusesFor, taskGraph, toggleCheck, toggleOpened, untucked, workGoingOn } from '../packages/mac/src/tasks/tasks-model.js';
import { parseGraph } from '../src/shared/graph-spec.js';
import { NO_TEAM, canAssign } from '../src/core/team/model.js';
import type { Project } from '../src/workspaces/types.js';

/** The Tasks screens' pure parts, and the words tasks are shown in. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };

function board() {
  const store = new Store(initialState('room'));
  const projects: Project[] = [{ id: 'api', name: 'bob-api', root: '/tmp/api', base: 'main', workspaces: [] }];
  store.dispatch({ type: 'projects', projects });
  const b = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  return { store, b };
}

describe('keys and titles', () => {
  it('prefixes from project names, unique', () => {
    expect(prefixFor('bob-api')).toBe('BOB');
    expect(prefixFor('landing')).toBe('LND');
    expect(prefixFor('my-cool-app')).toBe('MCA');
    expect(prefixFor('klaudPlugins')).toBe('KP');
    expect(prefixFor('bob-api', new Set(['BOB']))).toBe('BOB2');
    expect(prefixFor('x')).toBe('XX');
  });

  it('a worktree’s name reads as a title', () => {
    expect(titleFromName('add-rate_limiting')).toBe('Add rate limiting');
    expect(titleFromName('--')).toBe('Untitled task');
  });

  it('assignment reads from where you look', () => {
    const entry = (assignee: Parameters<typeof activityText>[0]['assignee']) => ({ id: 'a', at: 0, by: me, kind: 'assignee' as const, text: 'assigned this to Kay’s Claude', assignee });
    expect(activityText(entry({ kind: 'claude', owner: 'p-me', ownerName: 'Kay' }), 'p-me')).toBe('assigned this to your Claude');
    expect(activityText(entry({ kind: 'person', id: 'p-me', name: 'Kay' }), 'p-me')).toBe('assigned this to you');
    expect(activityText(entry({ kind: 'claude', owner: 'p-me', ownerName: 'Kay' }), 'p-bob')).toBe("assigned this to Kay's Claude");
    expect(activityText(entry(null), 'p-me')).toBe('unassigned this');
  });
});

describe('the Tasks view', () => {
  it('reads saved prefs kindly', () => {
    expect(readTasksPrefs(null)).toEqual(DEFAULT_TASKS_PREFS);
    expect(readTasksPrefs('{oops')).toEqual(DEFAULT_TASKS_PREFS);
    expect(readTasksPrefs(JSON.stringify({ scope: 'backlog', display: 'board', project: 'api', who: 'claude:p-me', folded: ['done', 'nope'], opened: ['i-1', 2] }))).toEqual({ scope: 'backlog', display: 'board', project: 'api', board: '', repos: [], who: 'claude:p-me', labels: [], hiddenLabels: [], folded: ['done'], opened: ['i-1'], sort: 'default' });
    // "My Tasks" mixed projects: it's gone (an old window's choice reads as Active).
    expect(readTasksPrefs(JSON.stringify({ scope: 'mine', display: 1 }))).toMatchObject({ scope: 'active', display: 'board', who: '' });
    expect(readTasksPrefs(fromV1TasksPrefs(JSON.stringify({ scope: 'backlog', display: 'list' })))).toMatchObject({ scope: 'backlog', display: 'board' });
    expect(readTasksPrefs(JSON.stringify({ sort: 'updated' })).sort).toBe('updated');
    expect(readTasksPrefs(JSON.stringify({ sort: 'sideways' })).sort).toBe('default');
  });

  it('orders a status group by the sort picked, falling back to the default order', () => {
    const task = (id: string, o: Partial<Issue>): Issue => ({ id, title: id, priority: 'none', rank: 0, number: 0, createdAt: 0, updatedAt: 0, ...o }) as Issue;
    const a = task('a', { title: 'beta', priority: 'low', rank: 1, createdAt: 3, updatedAt: 1, due: '2026-12-10' });
    const b = task('b', { title: 'Alpha', priority: 'urgent', rank: 3, createdAt: 1, updatedAt: 3 });
    const c = task('c', { title: 'gamma', priority: 'high', rank: 2, createdAt: 2, updatedAt: 2, due: '2026-12-05' });
    const ids = (sort: Parameters<typeof taskOrder>[0], display: 'list' | 'board'): string[] => [a, b, c].sort(taskOrder(sort, display)).map((i) => i.id);
    expect(ids('default', 'list')).toEqual(['b', 'c', 'a']);
    expect(ids('default', 'board')).toEqual(['a', 'c', 'b']);
    expect(ids('priority', 'board')).toEqual(['b', 'c', 'a']);
    expect(ids('updated', 'list')).toEqual(['b', 'c', 'a']);
    expect(ids('created', 'list')).toEqual(['a', 'c', 'b']);
    expect(ids('due', 'list')).toEqual(['c', 'a', 'b']);
    expect(ids('title', 'list')).toEqual(['b', 'a', 'c']);
  });

  it('shows the statuses a scope is about', () => {
    expect(statusesFor('active')).toEqual(['todo', 'in_progress', 'in_review', 'in_plan']);
    expect(statusesFor('backlog')).toEqual(['backlog']);
    expect(statusesFor('all')).toHaveLength(7);
  });

  it('tucks sub-tasks under their epic until it’s opened out, unless the epic isn’t shown or a filter is on', () => {
    const { store, b } = board();
    const epic = b.create({ projectId: 'api', title: 'Epic' }, me);
    const a = b.create({ projectId: 'api', title: 'A', parent: epic.key }, me);
    const c = b.create({ projectId: 'api', title: 'C' }, me);
    const all = store.getState().board.issues;
    const ids = (r: ReturnType<typeof untucked>) => r.shown.map((i) => i.id);
    expect(untucked(all, [])).toMatchObject({ hidden: 1, tucked: [epic.id] });
    expect(ids(untucked(all, []))).not.toContain(a.id);
    expect(ids(untucked(all, []))).toContain(c.id);
    expect(untucked(all, [epic.id])).toEqual({ shown: all, hidden: 0, tucked: [] });
    expect(untucked(all.filter((i) => i.id !== epic.id), []).hidden).toBe(0);
    expect(untucked(all, [], 'A').hidden).toBe(0);
    expect(toggleOpened(toggleOpened([], epic.id), epic.id)).toEqual([]);
  });

  it('epics in epics (a plan, its milestones, their tasks): a task shows only once every epic above it is opened out', () => {
    const { store, b } = board();
    const plan = b.create({ projectId: 'api', title: 'Plan' }, me);
    const milestone = b.create({ projectId: 'api', title: 'Milestone', parent: plan.key }, me);
    const task = b.create({ projectId: 'api', title: 'Task', parent: milestone.key }, me);
    const all = store.getState().board.issues;
    const ids = (opened: string[]) => untucked(all, opened).shown.map((i) => i.id);
    expect(ids([])).toEqual([plan.id]);
    expect(ids([plan.id])).toEqual([plan.id, milestone.id]);
    // The milestone opened, the plan tucked: its task stays tucked with it.
    expect(ids([milestone.id])).toEqual([plan.id]);
    expect(ids([plan.id, milestone.id])).toEqual([plan.id, milestone.id, task.id]);
    // Show all opens every level.
    expect(untucked(all, []).tucked).toEqual(expect.arrayContaining([plan.id, milestone.id]));
  });

  it('counts a project’s open tasks per scope, for everyone or someone', () => {
    const { store, b } = board();
    b.create({ projectId: 'api', title: 'A', assignee: { kind: 'person', id: 'p-me', name: 'Kay' }, status: 'in_progress' }, me);
    b.create({ projectId: 'api', title: 'B', status: 'backlog' }, me);
    b.create({ projectId: 'api', title: 'C', status: 'done' }, me);
    const s = store.getState().board;
    expect(scopeCounts(s, 'api', '', 'p-me')).toEqual({ active: 1, backlog: 1, all: 2, archived: 0 });
    expect(scopeCounts(s, 'api', 'person:p-me', 'p-me')).toEqual({ active: 1, backlog: 0, all: 1, archived: 0 });
    expect(scopeCounts(s, 'api', 'nobody', 'p-me')).toEqual({ active: 0, backlog: 1, all: 1, archived: 0 });
  });

  it('never mixes projects', () => {
    const { store, b } = board();
    store.dispatch({ type: 'projects', projects: [...store.getState().projects, { id: 'land', name: 'landing', root: '/tmp/l', base: 'main', workspaces: [] }] });
    b.create({ projectId: 'api', title: 'Api task' }, me);
    b.create({ projectId: 'land', title: 'Landing task' }, me);
    expect(scoped(store.getState().board, { scope: 'all', project: 'land', who: '' }, 'p-me').map((i) => i.title)).toEqual(['Landing task']);
  });

  it('offers every repo’s board and boards of several; a repo’s board shows what runs in it from other boards', () => {
    const { store, b } = board();
    const projects = [{ id: 'api', name: 'api' }, { id: 'land', name: 'landing' }];
    store.dispatch({ type: 'projects', projects: [...store.getState().projects, { id: 'land', name: 'landing', root: '/tmp/l', base: 'main', workspaces: [] }] });
    b.create({ projectId: 'api', title: 'Api task' }, me);
    const id = b.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    const hero = b.create({ projectId: 'land', board: id, title: 'Hero' }, me);
    const s = store.getState().board;
    const choices = boardChoices(s, projects);
    // A repo's board stays offered even when all its work is on a board of several (BLG-559).
    expect(choices.map((c) => [c.name, c.repos, c.own])).toEqual([['api', ['api'], false], ['landing', ['land'], false], ['Launch', ['api', 'land'], true]]);
    // landing's board shows Hero, a visitor from Launch; Launch shows it as its own.
    expect(scoped(s, { scope: 'all', project: 'land', who: '' }, 'p-me').map((i) => i.id)).toEqual([hero.id]);
    expect(scopeCounts(s, 'land', '', 'p-me').all).toBe(1);
    expect(scoped(s, { scope: 'all', project: 'api', who: '' }, 'p-me').map((i) => i.title)).toEqual(['Api task']);
    // A repo asked for opens its own board; the last board stays while it covers your last repo.
    expect(boardToShow(s, choices, 'land', '', '')).toBe('land');
    expect(boardToShow(s, choices, undefined, 'api', id)).toBe(id);
    expect(boardToShow(s, choices, undefined, 'api', '')).toBe('api');
    expect(boardRepos(s, id, projects)).toEqual(['api', 'land']);
    expect(scoped(s, { scope: 'all', project: id, who: '', repos: ['land'] }, 'p-me').map((i) => i.id)).toEqual([hero.id]);
    expect(pickedRepos(['land', 'gone'], ['api', 'land'])).toEqual(['land']);
    expect(reposLabel([], () => undefined)).toBe('All repos');
    expect(reposLabel(['land'], () => 'landing')).toBe('landing');
    expect(reposLabel(['api', 'land'], () => 'x')).toBe('2 repos');
  });

  it('opens on the project asked for, else the one you were in, else the busiest', () => {
    const { store, b } = board();
    const projects = [{ id: 'api' }, { id: 'land' }];
    b.create({ projectId: 'api', title: 'x' }, me);
    const s = store.getState().board;
    expect(projectToShow(s, projects, 'land', 'api')).toBe('land');
    expect(projectToShow(s, projects, 'gone', 'land')).toBe('land');
    expect(projectToShow(s, projects, undefined, '')).toBe('api');
    expect(projectToShow(s, [], undefined, '')).toBeUndefined();
  });

  it('alone on a project: no one else around and nothing for anyone else', () => {
    const { store, b } = board();
    b.create({ projectId: 'api', title: 'Mine', assignee: { kind: 'person', id: 'p-me', name: 'Kay' } }, me);
    expect(isSolo(store.getState().board, 'api', 'p-me', 0)).toBe(true);
    expect(isSolo(store.getState().board, 'api', 'p-me', 2)).toBe(false);
    b.create({ projectId: 'api', title: 'Theirs', assignee: { kind: 'person', id: 'p-bob', name: 'bob' } }, me);
    expect(isSolo(store.getState().board, 'api', 'p-me', 0)).toBe(false);
  });

  it('the people a project’s tasks are for: you first', () => {
    const { store, b } = board();
    const bob = { kind: 'person' as const, id: 'p-bob', name: 'bob' };
    const t1 = b.create({ projectId: 'api', title: 'A', assignee: bob }, me);
    b.create({ projectId: 'api', title: 'B', assignee: { kind: 'person', id: 'p-me', name: 'Kay' } }, me);
    b.create({ projectId: 'api', title: 'C' }, me);
    const s = store.getState().board;
    expect(assigneesIn(s, 'api', 'p-me').map((p) => p.label)).toEqual(['You', 'bob']);
    expect(isFor(b.need(t1.key), 'person:p-bob')).toBe(true);
    expect(isFor(b.need(t1.key), 'nobody')).toBe(false);
  });

  it('who is on a task now, apart from who it is for: you first, teammates, whose Claude is at work (BLG-278)', () => {
    const me = { id: 'p-me', name: 'Kay' };
    expect(onIt(me, { here: false, running: false }, [])).toEqual([]);
    const both = onIt(me, { here: true, running: true }, [{ peerId: 'p-me', name: 'Kay' }, { peerId: 'p-ata', name: 'ata' }]);
    expect(both.map((p) => [p.name, p.you, p.running])).toEqual([['Kay', true, true], ['ata', false, false]]);
    expect(onItWords(both)).toBe('You and ata · working');
    expect(onItWords(onIt(me, { here: false, running: false }, [{ peerId: 'p-ata', name: 'ata' }]))).toBe('ata · on it');
    expect(onItWords(onIt(me, { here: false, running: false }, [{ peerId: 'a', name: 'a' }, { peerId: 'b', name: 'b' }, { peerId: 'c', name: 'c' }]))).toBe('a, b and 1 more · on it');
    expect(onItTip(both[0]!, 'Running npm test')).toBe('Your agent is working: Running npm test');
    expect(onItTip({ ...both[1]!, running: true })).toBe('ata’s agent is working on it');
  });

  it('offers you, then people, never a Claude (BLG-278)', () => {
    const choices = assigneeChoices({ id: 'p-me', name: 'Kay' }, [
      { id: 'p-mia', name: 'mia' },
      { id: 'p-bob', name: 'bob' },
      { id: 'p-me', name: 'Kay' },
    ]);
    expect(choices.map((c) => c.label)).toEqual(['You', 'bob', 'mia']);
    expect(choices.every((c) => c.assignee.kind === 'person')).toBe(true);
    expect(assigneeKey(choices[0]!.assignee)).toBe('person:p-me');
    expect(assigneeKey(undefined)).toBe('');
  });

  it('keeps someone a task is already for in the list, even off the team (BLG-299)', () => {
    const choices = assigneeChoices({ id: 'p-me', name: 'Kay' }, [{ id: 'p-mia', name: 'mia' }], { kind: 'person', id: 'p-old', name: 'old' });
    expect(choices.map((c) => c.label)).toEqual(['You', 'mia', 'old']);
  });

  it('gives a project’s tasks only to you or its teammates (BLG-299)', () => {
    const team = { ...NO_TEAM, enabled: true, teams: { api: { projectId: 'api', repo: 'acme/api', mates: [{ peerId: 'p-ata', name: 'ata', since: 1 }] } } };
    expect(canAssign(team, 'api', 'p-me', 'p-ata')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-me')).toBe(true);
    expect(canAssign(team, 'api', 'p-me', undefined)).toBe(true);
    expect(canAssign(team, 'api', 'p-me', 'p-mia')).toBe(false);
    expect(canAssign(team, 'web', 'p-me', 'p-ata')).toBe(false);
  });

  it('draws what waits on what: parents as boxes, blockers in the problem color until done', () => {
    const { store, b } = board();
    const epic = b.create({ projectId: 'api', title: 'Epic' }, me);
    const a = b.create({ projectId: 'api', title: 'A', parent: epic.key, status: 'done' }, me);
    const c = b.create({ projectId: 'api', title: 'C', parent: epic.key, blockedBy: [a.key] }, me);
    const d = b.create({ projectId: 'api', title: 'D', blockedBy: [c.key] }, me);
    b.create({ projectId: 'api', title: 'Alone' }, me);
    const s = store.getState().board;
    const tied = connected(s, s.issues);
    expect(tied.map((i) => i.title)).toEqual(['Epic', 'A', 'C', 'D']);
    const graph = taskGraph(s, tied);
    expect(graph.nodes.find((n) => n.id === epic.id)).toMatchObject({ type: 'group', tag: epic.key });
    expect(graph.nodes.find((n) => n.id === c.id)).toMatchObject({ group: epic.id, status: 'todo' });
    expect(graph.nodes.find((n) => n.id === d.id)).toMatchObject({ status: 'blocked' });
    expect(graph.edges.map((e) => [e.from, e.to, e.kind])).toEqual([
      [a.id, c.id, 'depends'],
      [c.id, d.id, 'blocks'],
    ]);
    // A real klaud-graph: it parses with nothing left out.
    const parsed = parseGraph(JSON.stringify(graph));
    expect(parsed.ok && parsed.warnings).toEqual([]);
  });

  it('opens a busy graph on the work going on, else on what is up next', () => {
    const { store, b } = board();
    const going = b.create({ projectId: 'api', title: 'Going', status: 'in_progress' }, me);
    const review = b.create({ projectId: 'api', title: 'Review', status: 'in_review' }, me);
    const next = b.create({ projectId: 'api', title: 'Next', status: 'todo' }, me);
    b.create({ projectId: 'api', title: 'Later', status: 'backlog' }, me);
    const all = store.getState().board.issues;
    expect(workGoingOn(all)).toEqual([going.id, review.id]);
    expect(workGoingOn(all.filter((i) => i.id !== going.id && i.id !== review.id))).toEqual([next.id]);
  });
});

describe('words', () => {
  it('due dates', () => {
    const now = new Date(2026, 9, 19, 15).getTime();
    expect(dueText('2026-10-19', now)).toEqual({ text: 'Today', late: false });
    expect(dueText('2026-10-20', now)).toEqual({ text: 'Tomorrow', late: false });
    expect(dueText('2026-10-22', now)).toEqual({ text: 'In 3 days', late: false });
    expect(dueText('2026-10-18', now)).toEqual({ text: '1 day late', late: true });
    expect(dueText('2026-10-10', now)).toEqual({ text: '9 days late', late: true });
  });

  it('checklists: counted, and ticked one at a time', () => {
    const text = '- [x] One\n- [ ] Two\nnote\n* [ ] Three';
    expect(checklist(text)).toEqual({ done: 1, deferred: 0, notDone: 0, open: 2, total: 3 });
    expect(toggleCheck(text, 1)).toBe('- [x] One\n- [x] Two\nnote\n* [ ] Three');
    expect(toggleCheck(text, 0)).toBe('- [ ] One\n- [ ] Two\nnote\n* [ ] Three');
    expect(checklist(undefined)).toMatchObject({ done: 0, total: 0 });
  });
});

describe('the demo’s Claude', () => {
  it('keeps the task it’s doing true: a note, a decision, notes for the next agent', async () => {
    const { store, b } = board();
    const work = new BoardWork({ store, board: b, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const issue = b.create({ projectId: 'api', title: 'Auth' }, me);
    b.linkWorktree(issue.key, 'w1', {}, me);
    const tools = work.forRun('ws:w1', 'p-me')!.tools!;
    const events: string[] = [];
    await createMockBackend({} as RoomBridge, 0).run({
      prompt: 'implement the auth middleware',
      requesterName: 'Kay',
      viaAgent: false,
      context: [],
      scope: 'folder',
      signal: new AbortController().signal,
      onEvent: (_k, t) => events.push(t),
      onFileTouched: () => undefined,
      canUseTool: async () => true,
      board: tools,
    });
    const now = b.need(issue.key);
    expect(events).toContain('task_note BOB-1');
    expect(now.brief.decisions).toContain('middleware');
    expect(now.brief.handoff).toContain('Next:');
    expect(now.activity.filter((a) => a.by.kind === 'claude')).toHaveLength(3);
  });
});

describe('only some labels: bugs, features (BLG-1205)', () => {
  it('shows the tasks with one of the picked labels, and counts them in the tabs', () => {
    const { store, b } = board();
    b.create({ projectId: 'api', title: 'Login breaks', labels: ['bug'] }, me);
    b.create({ projectId: 'api', title: 'Dark mode', labels: ['feature', 'design'] }, me);
    b.create({ projectId: 'api', title: 'Bump deps', labels: ['chore'] }, me);
    b.create({ projectId: 'api', title: 'No label' }, me);
    const s = store.getState().board;
    const titles = (labels: string[]): string[] => scoped(s, { scope: 'all', project: 'api', who: '', labels }, 'p-me').map((i) => i.title).sort();
    expect(titles([])).toHaveLength(4);
    expect(titles(['bug'])).toEqual(['Login breaks']);
    expect(titles(['bug', 'feature'])).toEqual(['Dark mode', 'Login breaks']);
    expect(titles(['docs'])).toEqual([]);
    expect(scopeCounts(s, 'api', '', 'p-me', Date.now(), [], ['feature']).active).toBe(1);
    expect(hasLabel({ labels: ['Bug'] }, ['bug'])).toBe(true);
  });

  it('offers the set and the labels tasks carry, and keeps what was picked', () => {
    expect(filterLabels(['bug', 'feature'], [{ labels: ['from-linear', 'bug'] }], ['old'])).toEqual(['bug', 'feature', 'from-linear', 'old']);
    expect(labelsFilterLabel([], (n) => n.toUpperCase())).toBe('All labels');
    expect(labelsFilterLabel(['bug'], (n) => n.toUpperCase())).toBe('BUG');
    expect(labelsFilterLabel(['bug', 'feature'], (n) => n)).toBe('2 labels');
  });

  it('starts with every label ticked: unticking one hides its tasks, and only-this can be added to', () => {
    const { store, b } = board();
    b.create({ projectId: 'api', title: 'Login breaks', labels: ['bug'] }, me);
    b.create({ projectId: 'api', title: 'Dark mode', labels: ['feature', 'design'] }, me);
    b.create({ projectId: 'api', title: 'No label' }, me);
    const s = store.getState().board;
    const all = ['bug', 'feature', 'design'];
    const titles = (f: { labels: readonly string[]; hiddenLabels: readonly string[] }): string[] => scoped(s, { scope: 'all', project: 'api', who: '', ...f }, 'p-me').map((i) => i.title).sort();
    expect(checkedLabels(all, [], [])).toEqual(all);
    // Unticked: its tasks go, the ones with no label stay.
    const noDesign = toggleLabel(all, [], [], 'design');
    expect(checkedLabels(all, noDesign.labels, noDesign.hiddenLabels)).toEqual(['bug', 'feature']);
    expect(titles(noDesign)).toEqual(['Login breaks', 'No label']);
    expect(scopeCounts(s, 'api', '', 'p-me', Date.now(), [], noDesign.labels, noDesign.hiddenLabels).all).toBe(2);
    expect(labelsFilterLabel(noDesign.labels, (n) => n.toUpperCase(), noDesign.hiddenLabels)).toBe('All but DESIGN');
    expect(toggleLabel(all, [], noDesign.hiddenLabels, 'design')).toEqual({ labels: [], hiddenLabels: [] });
    // Only this, then one more ticked back; all ticked (or none) is every task again.
    expect(titles({ labels: ['bug'], hiddenLabels: [] })).toEqual(['Login breaks']);
    const two = toggleLabel(all, ['bug'], [], 'feature');
    expect(two).toEqual({ labels: ['bug', 'feature'], hiddenLabels: [] });
    expect(titles(two)).toEqual(['Dark mode', 'Login breaks']);
    expect(toggleLabel(all, two.labels, [], 'design')).toEqual({ labels: [], hiddenLabels: [] });
    // Unticking the last ticked label ticks every one again, after Only This or after unticking the others.
    expect(toggleLabel(all, ['bug'], [], 'bug')).toEqual({ labels: [], hiddenLabels: [] });
    expect(toggleLabel(all, [], ['bug', 'design'], 'feature')).toEqual({ labels: [], hiddenLabels: [] });
  });

  it('is kept with the other prefs, read kindly', () => {
    expect(readTasksPrefs(JSON.stringify({ hiddenLabels: ['Bug', 3] })).hiddenLabels).toEqual(['bug']);
    expect(readTasksPrefs(JSON.stringify({ labels: ['Bug', 'bug', 3, '', 'feature'] })).labels).toEqual(['bug', 'feature']);
    expect(readTasksPrefs(JSON.stringify({ labels: 'bug' })).labels).toEqual([]);
  });
});

describe('tasks folding away as a filter changes', () => {
  it('keeps the going ones where they were, among the ones kept and the ones coming', () => {
    const t = (id: string) => ({ id }) as Issue;
    const ids = (xs: readonly Issue[]) => xs.map((i) => i.id);
    const before = ['a', 'b', 'c', 'd', 'e'].map(t);
    // b and d go, x comes in after c.
    expect(ids(withLeaving(['a', 'c', 'x', 'e'].map(t), [t('b'), t('d')], before))).toEqual(['a', 'b', 'c', 'x', 'd', 'e']);
    // All going: they stay in their order; a first one going stays first.
    expect(ids(withLeaving([], before, before))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(ids(withLeaving(['b'].map(t), [t('a')], ['a', 'b'].map(t)))).toEqual(['a', 'b']);
  });
});
