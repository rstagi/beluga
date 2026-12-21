import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { PLAN_LABEL, labelDef, labelsFor } from '../src/core/board/labels.js';
import { attachBoard } from '../src/core/board/registry.js';
import { BOARD_HANDLERS } from '../src/ipc/board-handlers.js';
import { type Actor, type Issue, asksPrivate, boardOf, filterIssues, isVisiting, showsOn, isEpic, isOwnBoard, issueForWorkspace, reposOf } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** The board: tasks, their history and brief, what waits on what, and pull requests moving them. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };
const claude: Actor = { kind: 'claude', owner: 'p-me', ownerName: 'Kay' };

const ws = (id: string, projectId: string, name: string): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind: 'worktree', projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });

function setup(opts: { dir?: string; clock?: { t: number } } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api', [ws('w1', 'api', 'add-auth')]), project('land', 'landing')] });
  const clock = opts.clock ?? { t: 1_000_000 };
  const board = new Board({ store, dir: opts.dir ?? null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name, now: () => clock.t, saveDelayMs: 0 });
  return { store, board, clock };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('making tasks', () => {
  it('keys them per project from its name, in order', () => {
    const { board, store } = setup();
    const a = board.create({ projectId: 'api', title: 'Add auth' }, me);
    const b = board.create({ projectId: 'api', title: '  Webhook   retries ' }, me);
    const c = board.create({ projectId: 'land', title: 'Hero' }, me);
    expect([a.key, b.key, c.key]).toEqual(['BOB-1', 'BOB-2', 'LND-1']);
    expect(b.title).toBe('Webhook retries');
    expect(a).toMatchObject({ status: 'todo', priority: 'none', origin: 'manual', createdBy: me });
    expect(a.activity.map((x) => x.text)).toEqual(['created this task']);
    expect(store.getState().board.issues).toHaveLength(3);
    expect(store.getState().board.projects.api).toEqual({ prefix: 'BOB', next: 3 });
  });

  it('refuses a task with no title, in an unknown project, or under a parent on another board', () => {
    const { board } = setup();
    expect(() => board.create({ projectId: 'api', title: '   ' }, me)).toThrow(/title/);
    expect(() => board.create({ projectId: 'nope', title: 'x' }, me)).toThrow(/project/);
    const p = board.create({ projectId: 'api', title: 'Parent' }, me);
    expect(() => board.create({ projectId: 'land', board: 'land', title: 'x', parent: p.key }, me)).toThrow(/parent/);
  });
});

describe('boards and repos, many to many (BLG-500)', () => {
  it('a sub-task in another repo stays on its parent’s board, which covers that repo from then on', () => {
    const { board, store } = setup();
    const p = board.create({ projectId: 'api', title: 'Launch' }, me);
    const kid = board.create({ projectId: 'land', title: 'Hero copy', parent: p.key }, me);
    expect(kid).toMatchObject({ key: 'BOB-2', projectId: 'land', board: 'api', parent: p.id });
    expect(boardOf(kid)).toBe('api');
    expect(reposOf(store.getState().board, 'api')).toEqual(['api', 'land']);
  });

  it('a board of its own covers the repos it names, keys its tasks, and runs each in its repo', () => {
    const { board, store } = setup();
    const id = board.createBoard({ name: 'Launch Week', repos: ['api', 'land', 'nope'] });
    expect(isOwnBoard(id)).toBe(true);
    expect(store.getState().board.projects[id]).toMatchObject({ name: 'Launch Week', prefix: 'LW', repos: ['api', 'land'] });
    const a = board.create({ projectId: 'land', board: id, title: 'Hero' }, me);
    const b = board.create({ projectId: 'api', board: id, title: 'Pricing API' }, me);
    expect([a.key, b.key]).toEqual(['LW-1', 'LW-2']);
    expect(a).toMatchObject({ projectId: 'land', board: id });
    expect(filterIssues(store.getState().board, { boardId: id }).map((i) => i.title).sort()).toEqual(['Hero', 'Pricing API']);
    expect(filterIssues(store.getState().board, { boardId: id, repos: ['api'] }).map((i) => i.title)).toEqual(['Pricing API']);
    // On Launch Week, not on the repos' own boards, though those show them as visitors (BLG-559).
    expect(filterIssues(store.getState().board, { boardId: 'api' })).toEqual([]);
    expect(filterIssues(store.getState().board, { boardId: 'api', visiting: true }).map((i) => i.title)).toEqual(['Pricing API']);
    expect([showsOn(b, 'api'), isVisiting(b, 'api'), isVisiting(b, id), showsOn(b, 'land')]).toEqual([true, true, false, false]);
    expect(() => board.createBoard({ name: 'x', repos: [] })).toThrow(/one repo/);
    expect(() => board.createBoard({ name: 'Other', repos: ['api'], prefix: 'LW' })).toThrow(/already/);
  });

  it('new work in a repo goes on its own board when no one names one, even when another board covers it (BLG-560)', () => {
    const { board, store } = setup();
    const id = board.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    board.create({ projectId: 'land', board: id, title: 'On Launch' }, me);
    const next = board.create({ projectId: 'land', title: 'Next' }, me);
    expect(next.board).toBeUndefined();
    expect(boardOf(next)).toBe('land');
    expect(board.create({ projectId: 'land', board: id, title: 'Named' }, me).key).toBe('LNC-2');
    expect(filterIssues(store.getState().board, { boardId: id }).map((i) => i.title).sort()).toEqual(['Named', 'On Launch']);
  });

  it('a repo’s board archives and empties what it shows, visitors too (BLG-559)', () => {
    const { board, store } = setup();
    const id = board.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    const t = board.create({ projectId: 'land', board: id, title: 'Hero' }, me);
    board.update(t.key, { status: 'done' }, me);
    expect(board.archiveDone(me, 'api')).toBe(0);
    expect(board.archiveDone(me, 'land')).toBe(1);
    expect(board.emptyArchive(id)).toBe(1);
    expect(store.getState().board.issues).toEqual([]);
  });

  it('moving a task to another repo keeps its board and key, and says so', () => {
    const { board, store } = setup();
    const t = board.create({ projectId: 'api', title: 'Hero' }, me);
    const moved = board.update(t.key, { projectId: 'land' }, me);
    expect(moved).toMatchObject({ key: t.key, projectId: 'land', board: 'api' });
    expect(moved.activity.at(-1)!.text).toBe('moved this to run in landing');
    expect(reposOf(store.getState().board, 'api')).toEqual(['api', 'land']);
    // Back home: no board field again (it's its repo's own).
    expect(board.update(t.key, { projectId: 'api' }, me).board).toBeUndefined();
    expect(() => board.update(t.key, { projectId: 'nope' }, me)).toThrow(/project/);
  });

  it('a board of its own, deleted with tasks on it: each goes home to its repo’s board, keys kept, families together', () => {
    const { board, store } = setup();
    const id = board.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    const page = board.create({ projectId: 'land', board: id, title: 'Pricing page' }, me);
    const plans = board.create({ projectId: 'api', board: id, title: 'Plans endpoint' }, me);
    const kid = board.create({ projectId: 'api', parent: page.id, title: 'Price API' }, me);
    board.update(plans.key, { status: 'done' }, me);
    board.archive(plans.key, me);
    expect(board.removeBoard(id, me)).toBe(3);
    const state = store.getState().board;
    expect(state.projects[id]).toBeUndefined();
    const get = (x: { id: string }) => state.issues.find((i) => i.id === x.id)!;
    expect(boardOf(get(page))).toBe('land');
    expect(get(page).board).toBeUndefined();
    expect(boardOf(get(plans))).toBe('api');
    expect(get(plans).key).toBe(plans.key);
    // The sub-task stays with its parent, on land's board, which covers api from now on.
    expect(boardOf(get(kid))).toBe('land');
    expect(get(kid).parent).toBe(page.id);
    expect(reposOf(state, 'land')).toContain('api');
    expect(get(page).activity.at(-1)?.text).toMatch(/Launch was deleted/);
    // Its prefix stays taken while its keys live on.
    expect(() => board.createBoard({ name: 'Again', repos: ['api'], prefix: page.key.split('-')[0]! })).toThrow(/already start with/);
  });

  it('a board is renamed and given repos; one of its own can be deleted, a repo’s own cannot', () => {
    const { board, store } = setup();
    board.editBoard('api', { name: 'Payments', repos: ['land', 'api'] });
    expect(store.getState().board.projects.api).toMatchObject({ name: 'Payments', repos: ['land'] });
    expect(reposOf(store.getState().board, 'api')).toEqual(['api', 'land']);
    board.editBoard('api', { name: '', repos: [] });
    expect(store.getState().board.projects.api).toEqual({ prefix: 'BOB', next: 1 });
    const id = board.createBoard({ name: 'Launch', repos: ['land'] });
    expect(() => board.editBoard(id, { repos: [] })).toThrow(/one repo/);
    expect(board.removeBoard(id, me)).toBe(0);
    expect(store.getState().board.projects[id]).toBeUndefined();
    expect(() => board.removeBoard('api', me)).toThrow(/Only a board you made/);
  });

  it('keeps boards and where tasks run across a restart', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-boards-'));
    dirs.push(dir);
    const first = setup({ dir });
    const id = first.board.createBoard({ name: 'Launch', repos: ['api', 'land'] });
    first.board.create({ projectId: 'land', board: id, title: 'Hero' }, me);
    first.board.flush();
    const again = setup({ dir });
    expect(again.store.getState().board.projects[id]).toMatchObject({ name: 'Launch', repos: ['api', 'land'] });
    expect(again.board.list()[0]).toMatchObject({ projectId: 'land', board: id });
  });

  it('a new prefix applies to new tasks only, and is unique', () => {
    const { board } = setup();
    board.create({ projectId: 'api', title: 'One' }, me);
    board.setPrefix('api', 'pay');
    expect(board.create({ projectId: 'api', title: 'Two' }, me).key).toBe('PAY-2');
    board.create({ projectId: 'land', title: 'L' }, me);
    expect(() => board.setPrefix('land', 'PAY')).toThrow(/already/);
    expect(() => board.setPrefix('land', 'x')).toThrow(/2 to 6/);
  });
});

describe('changing tasks', () => {
  it('gives a task to a person only: one for someone’s Claude (an older Mac or teammate) is theirs (BLG-278)', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'Add auth', assignee: { kind: 'claude', owner: 'p-bob', ownerName: 'bob' } as never }, me);
    expect(t.assignee).toEqual({ kind: 'person', id: 'p-bob', name: 'bob' });
    const next = board.update(t.key, { assignee: { kind: 'claude', owner: 'p-me', ownerName: 'Kay' } as never }, me);
    expect(next.assignee).toEqual({ kind: 'person', id: 'p-me', name: 'Kay' });
    expect(next.activity.at(-1)?.text).toBe('assigned this to Kay');
  });

  it('says what changed, in words, by whom', () => {
    const { board, clock } = setup();
    const t = board.create({ projectId: 'api', title: 'Add auth' }, me);
    clock.t += 5000;
    const next = board.update(t.key, { status: 'in_progress', priority: 'high', assignee: { kind: 'person', id: 'p-me', name: 'Kay' }, labels: ['Security', 'security', 'api'] }, me);
    expect(next.labels).toEqual(['security', 'api']);
    expect(next.activity.slice(1).map((a) => a.text)).toEqual(['moved this from Ready to In Progress', 'set the priority to High', 'assigned this to Kay', 'added security, api']);
    expect(next.updatedAt).toBe(1_005_000);
    // Nothing changed: nothing written.
    expect(board.update(t.key, { status: 'in_progress' }, me).activity).toHaveLength(next.activity.length);
  });

  it('remembers when a task closed, and forgets it when it reopens', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x' }, me);
    expect(board.update(t.id, { status: 'done' }, me).closedAt).toBeDefined();
    expect(board.update(t.id, { status: 'todo' }, me).closedAt).toBeUndefined();
  });

  it('a renamed task stops following its worktree’s name', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'Add auth', autoTitle: true }, me);
    expect(board.retitle(t.id, 'Add auth middleware').title).toBe('Add auth middleware');
    const renamed = board.update(t.id, { title: 'Auth for payments' }, me);
    expect(renamed.autoTitle).toBeUndefined();
    expect(board.retitle(t.id, 'Something else').title).toBe('Auth for payments');
  });

  it('keeps sub-tasks in their tree (no loops)', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'api', title: 'B', parent: a.key }, me);
    const c = board.create({ projectId: 'api', title: 'C', parent: b.key }, me);
    expect(() => board.update(a.id, { parent: c.id }, me)).toThrow(/itself/);
    expect(() => board.update(a.id, { parent: a.id }, me)).toThrow(/itself/);
    expect(board.update(c.id, { parent: null }, me).parent).toBeUndefined();
  });

  it('keeps a private task’s whole tree private, and shares it all at once (BLG-501)', () => {
    const { board, store } = setup({ dir: mkdtempSync(path.join(os.tmpdir(), 'board-')) });
    const epic = board.create({ projectId: 'api', title: 'X stuff', private: true }, me);
    const kid = board.create({ projectId: 'api', title: 'Thread', parent: epic.id }, me);
    const grandkid = board.create({ projectId: 'api', title: 'Hook', parent: kid.id }, me);
    const loose = board.create({ projectId: 'api', title: 'Loose' }, me);
    expect([kid.private, grandkid.private, loose.private]).toEqual([true, true, undefined]);
    // Moved under a private task: private like the rest.
    expect(board.update(loose.id, { parent: epic.id }, me).private).toBe(true);
    board.setPrivate(epic.id, false, me);
    expect([epic, kid, grandkid, loose].map((i) => board.get(i.id)!.private)).toEqual([undefined, undefined, undefined, undefined]);
    expect(board.get(epic.id)!.activity.at(-1)).toMatchObject({ kind: 'private', text: 'shared this with the team' });
    board.setPrivate(kid.id, true, me);
    expect([epic, kid, grandkid].map((i) => Boolean(store.getState().board.issues.find((x) => x.id === i.id)!.private))).toEqual([false, true, true]);
  });

  it('hears a description asking to keep the task to yourself, and not one about private keys (BLG-501)', () => {
    for (const t of ['draft my X launch thread, just for me', 'Private: plan the posts', 'keep it private', 'a private task to tidy notes', 'don’t share this: write a bio']) expect(asksPrivate(t)).toBe(true);
    for (const t of ['rotate the private key', 'make the repo private', 'fix the personal access token', 'Add a private API flag']) expect(asksPrivate(t)).toBe(false);
  });

  it('drops a card between two others', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'api', title: 'B' }, me);
    const c = board.create({ projectId: 'api', title: 'C', status: 'in_progress' }, me);
    const moved = board.move(c.key, 'todo', { before: a.key, after: b.key }, me);
    expect(moved.status).toBe('todo');
    expect(moved.rank).toBeGreaterThan(a.rank);
    expect(moved.rank).toBeLessThan(b.rank);
  });
});

describe('the brief', () => {
  it('keeps every version, with who and why, and puts one back', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', brief: { goal: 'First goal' } }, me);
    board.editBrief(t.key, 'goal', 'Better goal', claude, { reason: 'clearer' });
    board.editBrief(t.key, 'decisions', '- Signed cookies', claude);
    const after = board.editBrief(t.key, 'decisions', '- 401 with no body', claude, { mode: 'append', reason: 'how to reject' });
    expect(after.brief).toEqual({ goal: 'Better goal', decisions: '- Signed cookies\n- 401 with no body' });
    expect(after.revisions.map((r) => [r.section, r.before, r.reason])).toEqual([
      ['goal', 'First goal', 'clearer'],
      ['decisions', '', undefined],
      ['decisions', '- Signed cookies', 'how to reject'],
    ]);
    expect(after.activity.at(-1)?.text).toBe('updated Decisions — how to reject');
    const restored = board.restoreRevision(t.key, after.revisions[0]!.id, me);
    expect(restored.brief.goal).toBe('First goal');
    expect(restored.revisions.at(-1)?.reason).toBe('restored an earlier version');
  });

  it('an emptied section is gone; the same text changes nothing', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', brief: { context: 'c' } }, me);
    expect(board.editBrief(t.key, 'context', '', me).brief.context).toBeUndefined();
    const again = board.editBrief(t.key, 'goal', 'g', me);
    expect(board.editBrief(t.key, 'goal', 'g', me).revisions).toHaveLength(again.revisions.length);
  });

  it('comments are people’s, notes are Claude’s', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x' }, me);
    board.comment(t.key, 'Looks good', me);
    const after = board.comment(t.key, 'Wired it in. 27 tests pass.', claude);
    expect(after.activity.slice(-2).map((a) => [a.kind, a.text, a.body])).toEqual([
      ['comment', 'commented', 'Looks good'],
      ['note', 'left a note', 'Wired it in. 27 tests pass.'],
    ]);
    expect(() => board.comment(t.key, '  ', me)).toThrow();
  });
});

describe('what waits on what', () => {
  it('blockers both ways, and never a loop', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'api', title: 'B' }, me);
    const c = board.create({ projectId: 'api', title: 'C' }, me);
    board.relate(b.key, 'blocked_by', a.key, true, me);
    board.relate(b.key, 'blocks', c.key, true, me);
    expect(board.need(c.key).blockedBy).toEqual([b.id]);
    expect(() => board.relate(a.key, 'blocked_by', c.key, true, me)).toThrow(/loop/);
    expect(board.need(a.key).activity.at(-1)?.text).toBe('marked this as blocking BOB-2');
    board.relate(b.key, 'blocked_by', a.key, false, me);
    expect(board.need(b.key).blockedBy).toEqual([]);
  });

  it('related goes both ways; deleting a task frees what pointed at it', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'api', title: 'B', parent: a.key, blockedBy: [a.key] }, me);
    board.relate(a.key, 'related', b.key, true, me);
    expect(board.need(b.key).related).toEqual([a.id]);
    board.remove(a.key);
    const freed = board.need(b.key);
    expect(freed).toMatchObject({ blockedBy: [], related: [] });
    expect('parent' in freed).toBe(false);
    expect(board.get(a.key)).toBeUndefined();
  });
});

describe('worktrees and pull requests', () => {
  const pr = (over: Partial<Parameters<Board['prChanged']>[1] & object> = {}) => ({ number: 7, url: 'https://x/7', state: 'OPEN' as const, title: 'T', draft: false, checks: 'pending' as const, ...over });

  it('a pull request opening moves the task to In Review; merging, to Done', () => {
    const { board, store } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', { branch: 'klaud/add-auth', name: 'add-auth' }, me);
    expect(issueForWorkspace(store.getState().board, 'w1')?.key).toBe(t.key);
    board.prChanged('w1', pr());
    expect(board.need(t.key)).toMatchObject({ status: 'in_review', pr: { number: 7 } });
    // The same again: nothing new.
    const seen = board.need(t.key).activity.length;
    board.prChanged('w1', pr());
    expect(board.need(t.key).activity).toHaveLength(seen);
    board.prChanged('w1', pr({ review: 'CHANGES_REQUESTED' }));
    expect(board.need(t.key).status).toBe('in_progress');
    board.prChanged('w1', pr({ state: 'MERGED' }));
    const done = board.need(t.key);
    expect(done.status).toBe('done');
    expect(done.activity.filter((a) => a.by.kind === 'beluga').map((a) => a.text)).toEqual([
      'opened pull request #7',
      'moved this from In Progress to In Review',
      'changes were requested on the pull request',
      'moved this from In Review to In Progress',
      'pull request #7 was merged',
      'moved this from In Progress to Done',
    ]);
  });

  it('Continue After Merge: the merged PR is history and the task is worked on again; the next PR is its own', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    board.prChanged('w1', pr({ state: 'MERGED' }));
    expect(board.need(t.key).status).toBe('done');
    board.continuedAfterMerge('w1', 7);
    const again = board.need(t.key);
    expect(again.status).toBe('in_progress');
    expect(again.pr).toBeUndefined();
    expect(again.activity.some((a) => a.text.includes('after pull request #7 merged'))).toBe(true);
    board.prChanged('w1', pr({ number: 8 }));
    expect(board.need(t.key)).toMatchObject({ status: 'in_review', pr: { number: 8 } });
  });

  it('a draft stays In Progress; a canceled task stays canceled', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    board.prChanged('w1', pr({ draft: true }));
    expect(board.need(t.key).status).toBe('in_progress');
    board.update(t.key, { status: 'canceled' }, me);
    board.prChanged('w1', pr({ state: 'MERGED', draft: true }));
    expect(board.need(t.key).status).toBe('canceled');
  });

  it('a worktree merged here finishes its task; one archived asks what next', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    board.worktreeGone('w1', true, 'archived');
    expect(board.need(t.key).worktreeGone).toBe(true);
    expect(board.settleGone(t.key, 'backlog', me)).toMatchObject({ status: 'backlog' });
    expect(board.need(t.key).worktreeGone).toBeUndefined();
    board.worktreeMerged('w1');
    expect(board.need(t.key).status).toBe('done');
  });

  it('one task per worktree', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'api', title: 'B' }, me);
    board.linkWorktree(a.key, 'w1', {}, me);
    board.linkWorktree(b.key, 'w1', {}, me);
    expect(board.need(a.key).worktrees).toEqual([]);
    expect(board.need(b.key).worktrees).toEqual(['w1']);
  });
});

describe('quick changes are one line in the activity', () => {
  it('clicking through estimates leaves one line; back to where it was leaves none', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'T' }, me);
    const before = board.need(t.key).activity.length;
    for (const e of [1, 2, 3, 5]) board.update(t.key, { estimate: e }, me);
    const after = board.need(t.key).activity;
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)?.text).toBe('estimated this at 5 points');
    board.update(t.key, { estimate: null }, me);
    expect(board.need(t.key).activity).toHaveLength(before);
  });

  it('status moves read from where it started; someone else’s change starts a new line', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'T', status: 'todo' }, me);
    board.update(t.key, { status: 'in_progress' }, me);
    board.update(t.key, { status: 'in_review' }, me);
    expect(board.need(t.key).activity.at(-1)?.text).toBe('moved this from Ready to In Review');
    board.update(t.key, { status: 'done' }, { kind: 'person', id: 'p-bob', name: 'bob' });
    expect(board.need(t.key).activity.at(-1)?.text).toBe('moved this from In Review to Done');
    expect(board.need(t.key).activity.filter((a) => a.kind === 'status')).toHaveLength(2);
  });
});

describe('saving', () => {
  it('writes board.json and reads it back', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    const first = setup({ dir });
    const t = first.board.create({ projectId: 'api', title: 'Kept', brief: { goal: 'g' } }, me);
    first.board.setAutoTasks(false);
    first.board.flush();
    const saved = JSON.parse(readFileSync(path.join(dir, 'board.json'), 'utf8')) as { issues: Issue[]; worktreeTasks: boolean };
    expect(saved.worktreeTasks).toBe(false);
    expect(saved.issues[0]?.key).toBe('BOB-1');
    const again = setup({ dir });
    expect(again.board.need(t.key).brief.goal).toBe('g');
    expect(again.store.getState().board).toMatchObject({ enabled: true, autoTasks: false });
    expect(again.board.create({ projectId: 'api', title: 'Next' }, me).key).toBe('BOB-2');
  });
});

describe('what screens show', () => {
  it('scopes: mine, active, backlog, and recently finished', () => {
    const { board, store, clock } = setup();
    board.create({ projectId: 'api', title: 'Mine', assignee: { kind: 'person', id: 'p-me', name: 'Kay' }, status: 'in_progress' }, me);
    board.create({ projectId: 'api', title: 'Later', status: 'backlog' }, me);
    const old = board.create({ projectId: 'api', title: 'Old', status: 'done' }, me);
    clock.t += 8 * 24 * 60 * 60 * 1000;
    board.create({ projectId: 'land', title: 'Theirs', assignee: { kind: 'person', id: 'p-bob', name: 'bob' } }, me);
    const s = store.getState().board;
    const titles = (f: Parameters<typeof filterIssues>[1]) => filterIssues(s, { now: clock.t, selfId: 'p-me', ...f }).map((i) => i.title);
    expect(titles({ scope: 'mine' })).toEqual(['Mine']);
    expect(titles({ scope: 'active' })).toEqual(['Theirs', 'Mine']);
    expect(titles({ scope: 'backlog' })).toEqual(['Later']);
    expect(titles({ scope: 'all' })).not.toContain(old.title);
    expect(titles({ scope: 'all', boardId: 'land' })).toEqual(['Theirs']);
    expect(titles({ scope: 'all', repos: ['land'] })).toEqual(['Theirs']);
    expect(titles({ query: 'lat' })).toEqual(['Later']);
  });
});

describe('fixes that keep the board right', () => {
  const pr = (number: number, state: 'OPEN' | 'MERGED' = 'OPEN') => ({ number, url: `https://x/${number}`, state, title: 'T', draft: false, checks: 'passing' as const });

  it('only the worktree doing a task now moves it (an older one’s pull request is history)', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'old', {}, me);
    board.linkWorktree(t.key, 'new', {}, me);
    board.prChanged('new', pr(2));
    const seen = board.need(t.key).activity.length;
    board.prChanged('old', pr(1, 'MERGED'));
    expect(board.need(t.key)).toMatchObject({ status: 'in_review', pr: { number: 2 } });
    expect(board.need(t.key).activity).toHaveLength(seen);
  });

  it('ranks are one order per status across projects, spread out again when two tie', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'A' }, me);
    const b = board.create({ projectId: 'land', title: 'B' }, me);
    expect(b.rank).toBeGreaterThan(a.rank);
    const c = board.create({ projectId: 'api', title: 'C' }, me);
    // Force a tie, then drop between the tied two.
    board.move(b.key, 'todo', { before: a.key, after: a.key }, me);
    const moved = board.move(c.key, 'todo', { before: a.key, after: b.key }, me);
    const [ra, rb] = [board.need(a.key).rank, board.need(b.key).rank];
    expect(moved.rank).toBeGreaterThan(Math.min(ra, rb));
    expect(moved.rank).toBeLessThan(Math.max(ra, rb));
  });

  it('a prefix an older task key still uses is taken', () => {
    const { board } = setup();
    board.setPrefix('api', 'ALP');
    board.create({ projectId: 'api', title: 'kept key' }, me);
    board.setPrefix('api', 'ZZ');
    expect(() => board.setPrefix('land', 'ALP')).toThrow(/already/);
  });

  it('a deleted worktree is no longer the task’s; an archived one still is', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    board.worktreeGone('w1', true, 'archived');
    expect(board.need(t.key).worktrees).toEqual(['w1']);
    board.worktreeGone('w1', true, 'deleted');
    expect(board.need(t.key)).toMatchObject({ worktrees: [], worktreeGone: true });
  });

  it('each brief section keeps its own versions', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', brief: { goal: 'g' } }, me);
    board.editBrief(t.key, 'goal', 'g2', me);
    for (let i = 0; i < 30; i++) board.editBrief(t.key, 'decisions', `- d${i}`, claude, { mode: 'append' });
    const revs = board.need(t.key).revisions;
    expect(revs.filter((r) => r.section === 'decisions')).toHaveLength(20);
    expect(revs.filter((r) => r.section === 'goal')).toHaveLength(1);
  });

  it('a board.json it can’t read is set aside, never written over', async () => {
    const { writeFileSync, readdirSync } = await import('node:fs');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ version: 9, issues: [{ id: 'x' }] }));
    const { board } = setup({ dir });
    board.create({ projectId: 'api', title: 'new' }, me);
    board.flush();
    const files = readdirSync(dir);
    expect(files.some((f) => f.startsWith('board.json.unreadable-'))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, 'board.json'), 'utf8')).issues).toHaveLength(1);
  });

  it('tasks that no longer read are kept beside the board', async () => {
    const { writeFileSync, readdirSync } = await import('node:fs');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ version: 1, issues: [{ id: 'broken' }] }));
    setup({ dir });
    expect(readdirSync(dir).some((f) => f.startsWith('board.dropped-'))).toBe(true);
  });
});

describe('work carried by another worktree, and sub-tasks done with their parent', () => {
  const pr = (state: 'OPEN' | 'MERGED' = 'OPEN') => ({ number: 9, url: 'https://x/9', state, title: 'Buglist', draft: false, checks: 'passing' as const });

  it('a task carried by a worktree goes Done when that worktree’s pull request merges', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'Fix the badge', status: 'in_review' }, claude);
    board.carry(t.key, { id: 'w1', branch: 'beluga/buglist', name: 'buglist' }, () => false);
    expect(board.need(t.key)).toMatchObject({ carriedBy: 'w1', branch: 'beluga/buglist' });
    board.prChanged('w1', pr('MERGED'));
    expect(board.need(t.key)).toMatchObject({ status: 'done', pr: { number: 9 } });
  });

  it('a task with a live worktree of its own keeps following that one', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    board.carry(t.key, { id: 'w2' }, (id) => id === 'w1');
    expect(board.need(t.key).carriedBy).toBeUndefined();
    board.prChanged('w2', pr('MERGED'));
    expect(board.need(t.key).status).toBe('in_progress');
  });

  it('a worktree merged here finishes the tasks it carried', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_review' }, me);
    board.carry(t.key, { id: 'w1' }, () => false);
    board.worktreeMerged('w1');
    expect(board.need(t.key).status).toBe('done');
  });

  it('a merge finishes only the work done in that worktree: sub-tasks filed for later, or done elsewhere, stay open', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'Fix sign-in', status: 'in_progress' }, me);
    board.linkWorktree(t.key, 'w1', {}, me);
    const later = board.create({ projectId: 'api', title: 'Found: retry on 429', parent: t.key }, claude);
    const elsewhere = board.create({ projectId: 'api', title: 'Other fix', status: 'in_progress', parent: t.key }, claude);
    board.linkWorktree(elsewhere.key, 'w2', {}, claude);
    const here = board.create({ projectId: 'api', title: 'Also here', parent: t.key }, claude);
    board.carry(here.key, { id: 'w1' }, () => false);
    board.update(here.key, { status: 'in_review' }, claude);
    board.prChanged('w1', pr('MERGED'));
    expect([t, here, later, elsewhere].map((i) => board.need(i.key).status)).toEqual(['done', 'done', 'todo', 'in_progress']);

    const t2 = board.create({ projectId: 'api', title: 'y', status: 'in_progress' }, me);
    board.linkWorktree(t2.key, 'w3', {}, me);
    const kid = board.create({ projectId: 'api', title: 'z', parent: t2.key }, me);
    const underway = board.create({ projectId: 'api', title: 'moved along by hand', status: 'in_progress', parent: t2.key }, me);
    board.worktreeMerged('w3');
    expect([t2, kid, underway].map((i) => board.need(i.key).status)).toEqual(['done', 'todo', 'done']);
    expect(board.need(underway.key).activity.at(-1)?.text).toBe(`done with its parent ${t2.key}: moved this from In Progress to Done`);
  });

  it('a carried task moved back out of the work no longer ships with that worktree', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'x', status: 'in_progress' }, me);
    board.carry(t.key, { id: 'w1', branch: 'beluga/buglist' }, () => false);
    board.update(t.key, { status: 'backlog' }, me);
    expect(board.need(t.key).carriedBy).toBeUndefined();
    expect(board.need(t.key).branch).toBeUndefined();
    board.prChanged('w1', pr('MERGED'));
    board.worktreeMerged('w1');
    expect(board.need(t.key).status).toBe('backlog');
  });

  it('a parent reaching Done takes its open sub-tasks with it, all the way down; canceled ones stay', () => {
    const { board } = setup();
    const parent = board.create({ projectId: 'api', title: 'Buglist', status: 'in_review' }, me);
    const a = board.create({ projectId: 'api', title: 'A', status: 'in_review', parent: parent.key }, me);
    const b = board.create({ projectId: 'api', title: 'B', status: 'canceled', parent: parent.key }, me);
    const c = board.create({ projectId: 'api', title: 'C', status: 'backlog', parent: a.key }, me);
    board.update(parent.key, { status: 'done' }, claude);
    expect([a, b, c].map((i) => board.need(i.key).status)).toEqual(['done', 'canceled', 'done']);
    expect(board.need(a.key).activity.at(-1)?.text).toBe(`done with its parent ${parent.key}: moved this from In Review to Done`);
    expect(board.need(parent.key).status).toBe('done');
  });
});

describe('a parent following its sub-tasks', () => {
  it('goes In Progress, In Review and Done with them, Canceled ones left out, and says why', () => {
    const { board, clock } = setup();
    const later = (): void => void (clock.t += 3_600_000);
    const parent = board.create({ projectId: 'api', title: 'Buglist' }, claude);
    const a = board.create({ projectId: 'api', title: 'A', parent: parent.key }, claude);
    const b = board.create({ projectId: 'api', title: 'B', parent: parent.key }, claude);
    const c = board.create({ projectId: 'api', title: 'C', parent: parent.key }, claude);
    expect(board.need(parent.key).status).toBe('todo');
    board.update(a.key, { status: 'in_progress' }, claude);
    expect(board.need(parent.key).status).toBe('in_progress');
    later();
    board.update(a.key, { status: 'in_review' }, claude);
    board.update(b.key, { status: 'done' }, claude);
    expect(board.need(parent.key).status).toBe('in_progress');
    board.update(c.key, { status: 'canceled' }, claude);
    expect(board.need(parent.key).status).toBe('in_review');
    later();
    board.update(a.key, { status: 'done' }, claude);
    expect(board.need(parent.key)).toMatchObject({ status: 'done', closedAt: expect.any(Number) });
    expect(board.need(parent.key).activity.at(-1)).toMatchObject({ by: { kind: 'beluga' }, text: 'all 2 sub-tasks are done: moved this from In Review to Done' });
  });

  it('opens again when a sub-task does, or a new one comes', () => {
    const { board, clock } = setup();
    const parent = board.create({ projectId: 'api', title: 'Buglist' }, me);
    const a = board.create({ projectId: 'api', title: 'A', status: 'done', parent: parent.key }, me);
    expect(board.need(parent.key).status).toBe('done');
    clock.t += 3_600_000;
    board.create({ projectId: 'api', title: 'B', parent: parent.key }, me);
    expect(board.need(parent.key).status).toBe('in_progress');
    expect(board.need(parent.key).activity.at(-1)?.text).toBe('a sub-task is open again: moved this from Done to In Progress');
    board.update(a.key, { status: 'in_progress' }, me);
    expect(board.need(parent.key).status).toBe('in_progress');
  });

  it('folds moving back and forth with its sub-tasks into one line (BLG-1306)', () => {
    const { board, clock } = setup();
    const parent = board.create({ projectId: 'api', title: 'Epic' }, me);
    const a = board.create({ projectId: 'api', title: 'A', parent: parent.key }, claude);
    const b = board.create({ projectId: 'api', title: 'B', parent: parent.key }, claude);
    const follows = (): string[] => board.need(parent.key).activity.filter((x) => x.by.kind === 'beluga' && x.kind === 'status').map((x) => x.text);
    board.update(a.key, { status: 'in_progress' }, claude);
    board.update(b.key, { status: 'in_review' }, claude);
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000;
      board.update(a.key, { status: 'in_review' }, claude);
      clock.t += 60_000;
      board.update(a.key, { status: 'in_progress' }, claude);
    }
    expect(board.need(parent.key).status).toBe('in_progress');
    expect(follows()).toEqual(['a sub-task is under way: moved this from Ready to In Progress']);
    clock.t += 60_000;
    board.update(a.key, { status: 'in_review' }, claude);
    expect(follows()).toEqual(['all 2 sub-tasks are in review or done: moved this from Ready to In Review']);
    // Long after, a move is a line of its own again.
    clock.t += 3_600_000;
    board.update(a.key, { status: 'in_progress' }, claude);
    expect(follows()).toHaveLength(2);
  });

  it('follows them all the way up, and when one moves to another parent or goes', () => {
    const { board } = setup();
    const top = board.create({ projectId: 'api', title: 'Top' }, me);
    const mid = board.create({ projectId: 'api', title: 'Mid', parent: top.key }, me);
    const leaf = board.create({ projectId: 'api', title: 'Leaf', parent: mid.key }, me);
    const other = board.create({ projectId: 'api', title: 'Other', parent: top.key }, me);
    board.update(leaf.key, { status: 'done' }, me);
    expect([mid, top].map((i) => board.need(i.key).status)).toEqual(['done', 'in_progress']);
    board.update(other.key, { parent: null }, me);
    expect(board.need(top.key).status).toBe('done');
    const late = board.create({ projectId: 'api', title: 'Late', status: 'in_progress', parent: top.key }, me);
    expect(board.need(top.key).status).toBe('in_progress');
    board.remove(late.key);
    expect(board.need(top.key).status).toBe('done');
  });

  it('a parent with work of its own goes no further than In Progress; a canceled or plan one stays put; one by hand stays where it was put', () => {
    const { board } = setup();
    const own = board.create({ projectId: 'api', title: 'Own' }, me);
    board.linkWorktree(own.key, 'w1', {}, me);
    board.create({ projectId: 'api', title: 'A', status: 'done', parent: own.key }, me);
    expect(board.need(own.key).status).toBe('in_progress');
    expect(board.need(own.key).activity.at(-1)?.text).toBe('its sub-task is done: moved this from Ready to In Progress');

    const gone = board.create({ projectId: 'api', title: 'Gone', status: 'canceled' }, me);
    board.create({ projectId: 'api', title: 'B', status: 'done', parent: gone.key }, me);
    expect(board.need(gone.key).status).toBe('canceled');

    const planned = board.create({ projectId: 'api', title: 'Planned', plan: { id: 'p', milestone: 'm', task: 't' } }, me);
    board.create({ projectId: 'api', title: 'C', status: 'done', parent: planned.key }, me);
    expect(board.need(planned.key).status).toBe('todo');

    const held = board.create({ projectId: 'api', title: 'Held' }, me);
    board.create({ projectId: 'api', title: 'D', status: 'done', parent: held.key }, me);
    board.update(held.key, { status: 'todo' }, me);
    expect(board.need(held.key).status).toBe('todo');
  });

  it('a parent carried by the worktree its sub-tasks are done in follows them to In Review and Done; one with its own worktree or pull request stays at In Progress', () => {
    const { board } = setup();
    const shared = board.create({ projectId: 'api', title: 'Sidebar fixes' }, claude);
    board.carry(shared.key, { id: 'w1' }, () => false);
    const kids = ['A', 'B'].map((title) => board.create({ projectId: 'api', title, parent: shared.key }, claude));
    for (const k of kids) {
      board.carry(k.key, { id: 'w1' }, () => false);
      board.update(k.key, { status: 'in_review' }, claude);
    }
    expect(board.need(shared.key).status).toBe('in_review');
    board.prChanged('w1', { number: 9, url: 'https://github.com/o/r/pull/9', state: 'MERGED', title: 'Sidebar fixes', draft: false, checks: 'passing' });
    expect([shared, ...kids].map((i) => board.need(i.key).status)).toEqual(['done', 'done', 'done']);

    const own = board.create({ projectId: 'api', title: 'Own' }, claude);
    board.linkWorktree(own.key, 'w2', {}, claude);
    const elsewhere = board.create({ projectId: 'api', title: 'C', parent: own.key }, claude);
    board.carry(elsewhere.key, { id: 'w3' }, () => false);
    board.update(elsewhere.key, { status: 'in_review' }, claude);
    expect(board.need(own.key).status).toBe('in_progress');

    const pr = { number: 4, url: 'https://github.com/o/r/pull/4', state: 'OPEN', title: 'Own PR', draft: true, checks: 'pending' } as const;
    const byPr = board.create({ projectId: 'api', title: 'By PR' }, claude);
    board.update(byPr.key, { status: 'in_progress' }, claude);
    board.linkWorktree(byPr.key, 'w4', {}, claude);
    board.prChanged('w4', pr);
    const d = board.create({ projectId: 'api', title: 'D', status: 'in_review', parent: byPr.key }, claude);
    expect(board.need(byPr.key).status).toBe('in_progress');
    board.update(d.key, { status: 'done' }, claude);
    expect(board.need(byPr.key).status).toBe('in_progress');
  });
});

describe('the archive', () => {
  it('archives every Done task in one go; they leave the board and Claude’s lists, and can come back', () => {
    const { board, store, clock } = setup();
    const a = board.create({ projectId: 'api', title: 'Shipped', status: 'done' }, me);
    const b = board.create({ projectId: 'api', title: 'Open' }, me);
    const now = clock.t;
    expect(board.archiveDone(me)).toBe(1);
    expect(board.need(a.key).archivedAt).toBeDefined();
    expect(filterIssues(store.getState().board, { now }).map((i) => i.key)).toEqual([b.key]);
    expect(filterIssues(store.getState().board, { scope: 'archived' }).map((i) => i.key)).toEqual([a.key]);
    expect(() => board.archive(b.key, me)).toThrow(/finished/);
    board.unarchive(a.key, me);
    expect(filterIssues(store.getState().board, { now }).map((i) => i.key).sort()).toEqual([a.key, b.key].sort());
  });

  it('emptying the archive deletes for good, and keys are never given out again', () => {
    const { board } = setup();
    const a = board.create({ projectId: 'api', title: 'Shipped', status: 'done' }, me);
    board.archiveDone(me);
    expect(board.emptyArchive()).toBe(1);
    expect(board.get(a.key)).toBeUndefined();
    expect(board.create({ projectId: 'api', title: 'Next' }, me).key).toBe('BOB-2');
  });
});

describe('In Plan is Beluga’s own label (B2-169)', () => {
  const IN_PLAN = PLAN_LABEL.name;

  it('a task a plan made has it, and keeps it whatever a change says; no other task gets it', () => {
    const { board } = setup();
    const planned = board.create({ projectId: 'api', title: 'From the plan', labels: ['bug'] }, claude, 'plan');
    expect(planned.labels).toEqual(['bug', IN_PLAN]);
    // A person, Claude or a tracker setting the labels without it: it stays.
    expect(board.update(planned.id, { labels: ['feature'] }, me).labels).toEqual(['feature', IN_PLAN]);
    expect(board.update(planned.id, { labels: [] }, claude).labels).toEqual([IN_PLAN]);
    // Asked for on any other task (by anyone, at any time): never there.
    const own = board.create({ projectId: 'api', title: 'By hand', labels: ['In Plan', 'bug'] }, me);
    expect(own.labels).toEqual(['bug']);
    expect(board.create({ projectId: 'api', title: 'Claude’s', labels: [IN_PLAN] }, claude, 'claude').labels).toEqual([]);
    expect(board.update(own.id, { labels: ['bug', IN_PLAN] }, me).labels).toEqual(['bug']);
    // It isn't in the set (no menu offers it, Claude never picks it), a project can't make its own, and it has a look.
    expect(labelsFor(board.state(), 'api').map((l) => l.name)).not.toContain(IN_PLAN);
    expect(() => board.createLabel('api', { name: 'In Plan', icon: 'flag', color: 'teal' })).toThrow(/Beluga’s own/);
    expect(labelDef(board.state(), 'api', IN_PLAN)).toBe(PLAN_LABEL);
  });

  it('the API refuses a change that would put it on or take it off, and lets the other labels change', () => {
    const { board, store } = setup();
    const session = { store };
    attachBoard(session, { board, me: () => me } as never);
    const update = (id: string, labels: string[]) => BOARD_HANDLERS['board.update'](session as never, id, { labels }) as Issue;
    const planned = board.create({ projectId: 'api', title: 'From the plan' }, claude, 'plan');
    const own = board.create({ projectId: 'api', title: 'By hand' }, me);
    expect(() => update(planned.id, ['bug'])).toThrow(/can’t be added or removed/);
    expect(() => update(own.id, ['bug', IN_PLAN])).toThrow(/can’t be added or removed/);
    expect(() => BOARD_HANDLERS['board.create'](session as never, { projectId: 'api', title: 'x', labels: [IN_PLAN] })).toThrow(/can’t be added or removed/);
    expect(update(planned.id, ['bug', IN_PLAN]).labels).toEqual(['bug', IN_PLAN]);
    expect(update(own.id, ['bug']).labels).toEqual(['bug']);
    expect(board.list()).toHaveLength(2);
  });

  it('a plan’s task saved before the label has it once the board is read again', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    const first = setup({ dir });
    const planned = first.board.create({ projectId: 'api', title: 'From the plan' }, claude, 'plan');
    const own = first.board.create({ projectId: 'api', title: 'By hand' }, me);
    first.board.flush();
    const file = path.join(dir, 'board.json');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(`"${IN_PLAN}"`, '"bug"'));
    const again = setup({ dir });
    expect(again.board.need(planned.id).labels).toEqual(['bug', IN_PLAN]);
    expect(again.board.need(own.id).labels).toEqual([]);
  });
});

describe('labels come from a set (BLG-269)', () => {
  it('every board has the built-in labels; a project adds its own on purpose, and they are saved', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    const first = setup({ dir });
    expect(labelsFor(first.board.state(), 'api').map((l) => l.name)).toEqual(['bug', 'important', 'feature', 'design', 'docs', 'chore']);
    expect(first.board.createLabel('api', { name: 'Dark Mode', icon: 'star', color: 'purple' })).toEqual({ name: 'dark-mode', icon: 'star', color: 'purple' });
    expect(() => first.board.createLabel('api', { name: 'bug', icon: 'bug', color: 'red' })).toThrow(/already/);
    expect(() => first.board.createLabel('api', { name: 'not a label, a sentence really', icon: 'tag', color: 'red' })).toThrow(/short words/);
    // The screens hear of it (board_meta).
    expect(labelsFor(first.store.getState().board, 'api').at(-1)?.name).toBe('dark-mode');
    expect(labelsFor(first.board.state(), 'land')).toHaveLength(6);
    first.board.flush();
    const again = setup({ dir });
    expect(labelDef(again.board.state(), 'api', 'dark-mode')).toEqual({ name: 'dark-mode', icon: 'star', color: 'purple' });
    again.board.removeLabel('api', 'dark-mode');
    expect(labelDef(again.board.state(), 'api', 'dark-mode')).toBeUndefined();
    expect(() => again.board.removeLabel('api', 'bug')).toThrow(/Only a label the project added/);
  });

  it('Claude only sets labels from the set, and keeps the ones a task already had', () => {
    const { board } = setup();
    const t = board.create({ projectId: 'api', title: 'Old', labels: ['legacy'] }, me);
    expect(board.update(t.key, { labels: ['legacy', 'bug', 'made-up'] }, claude).labels).toEqual(['legacy', 'bug']);
    expect(board.create({ projectId: 'api', title: 'New', labels: ['important', 'whatever'] }, claude, 'claude').labels).toEqual(['important']);
    // People pick from the set on screen; sync brings a tracker's own.
    expect(board.create({ projectId: 'api', title: 'Synced', labels: ['billing'] }, { kind: 'beluga' }, 'sync').labels).toEqual(['billing']);
  });
});

describe('what a project is about (BLG-298)', () => {
  it('is saved with who wrote it; a teammate’s older copy loses, a newer one wins; emptied, it stays emptied', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-board-'));
    dirs.push(dir);
    const first = setup({ dir });
    expect(first.board.setContext('api', 'A payments API.\r\n\nIn src/.', 'Kay')).toBe(true);
    const mine = first.board.state().projects.api!.context!;
    expect(mine).toMatchObject({ text: 'A payments API.\n\nIn src/.', by: 'Kay' });
    // The screens hear of it.
    expect(first.store.getState().board.projects.api?.context?.text).toBe(mine.text);
    expect(first.board.setContext('api', 'A payments API.\n\nIn src/.', 'Kay')).toBe(false);
    // From a teammate: older loses, newer wins.
    expect(first.board.setContext('api', 'Old words', 'Ata', { at: mine.at - 1 })).toBe(false);
    expect(first.board.setContext('api', 'Newer words', 'Ata', { at: mine.at + 5 })).toBe(true);
    expect(first.board.state().projects.api!.context).toEqual({ text: 'Newer words', by: 'Ata', at: mine.at + 5 });
    // Yours is newer than what's here, whatever the teammate's clock said.
    first.board.setContext('api', '', 'Kay');
    const cleared = first.board.state().projects.api!.context!;
    expect(cleared.text).toBe('');
    expect(cleared.at).toBeGreaterThan(mine.at + 5);
    expect(first.board.setContext('api', 'Newer words', 'Ata', { at: mine.at + 5 })).toBe(false);
    first.board.setContext('api', 'Kept', 'Kay');
    first.board.flush();
    expect(setup({ dir }).board.state().projects.api?.context).toMatchObject({ text: 'Kept', by: 'Kay' });
  });
});

describe('epics (BLG-267)', () => {
  it('a task with sub-tasks is an epic', () => {
    const { board } = setup();
    const epic = board.create({ projectId: 'api', title: 'Auth' }, me);
    expect(isEpic(board.state(), epic)).toBe(false);
    board.create({ projectId: 'api', title: 'Login', parent: epic.key }, me);
    expect(isEpic(board.state(), epic)).toBe(true);
  });
});

describe('an epic’s person is its sub-tasks’ person (BLG-512)', () => {
  const kay = { kind: 'person', id: 'p-me', name: 'Kay' } as const;
  const bob = { kind: 'person', id: 'p-bob', name: 'bob' } as const;
  const mia = { kind: 'person', id: 'p-mia', name: 'mia' } as const;

  it('a new sub-task, or one moved under it, is for whoever has the epic unless it’s given to someone', () => {
    const { board } = setup();
    const epic = board.create({ projectId: 'api', title: 'Auth', assignee: bob }, me);
    expect(board.create({ projectId: 'api', title: 'Login', parent: epic.key }, me).assignee).toEqual(bob);
    expect(board.create({ projectId: 'api', title: 'Logout', parent: epic.key, assignee: mia }, me).assignee).toEqual(mia);
    const loose = board.create({ projectId: 'api', title: 'Reset' }, me);
    expect(board.update(loose.key, { parent: epic.key }, me).assignee).toEqual(bob);
    const mias = board.create({ projectId: 'api', title: 'Signup', assignee: mia }, me);
    expect(board.update(mias.key, { parent: epic.key }, me).assignee).toEqual(mia);
  });

  it('giving the epic to someone else takes its open sub-tasks along, all the way down, but not ones given to another person or finished', () => {
    const { board } = setup();
    const epic = board.create({ projectId: 'api', title: 'Auth', assignee: bob }, me);
    const login = board.create({ projectId: 'api', title: 'Login', parent: epic.key }, me);
    const form = board.create({ projectId: 'api', title: 'Form', parent: login.key }, me);
    const free = board.create({ projectId: 'api', title: 'Free', parent: epic.key }, me);
    board.update(free.key, { assignee: null }, me);
    const mias = board.create({ projectId: 'api', title: 'Logout', parent: epic.key, assignee: mia }, me);
    const done = board.create({ projectId: 'api', title: 'Spike', parent: epic.key, status: 'done' }, me);

    board.update(epic.key, { assignee: kay }, me);
    expect(board.get(login.key)?.assignee).toEqual(kay);
    expect(board.get(form.key)?.assignee).toEqual(kay);
    expect(board.get(free.key)?.assignee).toEqual(kay);
    expect(board.get(mias.key)?.assignee).toEqual(mia);
    expect(board.get(done.key)?.assignee).toEqual(bob);
    expect(board.get(login.key)?.activity.at(-1)?.text).toBe('assigned this to Kay');

    // Changed later: a sub-task keeps its own person (and its own sub-tasks follow it) when the epic moves on.
    board.update(login.key, { assignee: mia }, me);
    board.update(epic.key, { assignee: null }, me);
    expect(board.get(login.key)?.assignee).toEqual(mia);
    expect(board.get(form.key)?.assignee).toEqual(mia);
    expect(board.get(free.key)?.assignee).toBeUndefined();
  });
});
