import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { AccessBook, type BoardPort, type TaskLike } from '../src/factory/access.js';
import { TaskHere } from '../src/factory/task-here.js';
import { FactoryTaskLinks, LocalTaskLinks, linkedState, reportsDue } from '../src/factory/task-link.js';
import { DEMO_FACTORY_PEOPLE } from '../src/machines/demo.js';
import type { Workspace } from '../src/workspaces/types.js';

/** A factory's task done on a member's own Mac (BLG-1537): claimed there, reported back as it moves, only by whoever has it. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), 'flow-task-'));
  dirs.push(d);
  return d;
};
const { theo, mia } = DEMO_FACTORY_PEOPLE;

function factory() {
  const dir = tmp();
  const access = new AccessBook(path.join(dir, 'access.json'));
  const issues: TaskLike[] = [{ id: 'i-902', key: 'BLG-902', title: 'Receipt emails after checkout', worktrees: [] }];
  access.issues = () => issues;
  const moves: string[] = [];
  const board: BoardPort = { assign: (id, to) => void moves.push(`${id}→${to?.name ?? 'nobody'}`), setStatus: (id, status, pr) => void moves.push(`${id}:${status}${pr ? ` ${pr}` : ''}`) };
  const links = new FactoryTaskLinks(path.join(dir, 'task-links.json'), () => 1_000);
  return { access, board, links, moves };
}

describe('a factory task done on a member’s Mac', () => {
  it('claims it for them, notes where, and follows their reports to in review', () => {
    const f = factory();
    expect(f.links.doHere(f.access, f.board, { peer: mia, name: 'Mia' }, false, 'BLG-902', 'Mia’s MacBook')).toEqual({ key: 'BLG-902', title: 'Receipt emails after checkout' });
    expect(f.links.of('BLG-902')).toMatchObject({ by: mia, place: 'Mia’s MacBook', state: 'in_progress' });
    f.links.report(f.access, f.board, mia, 'BLG-902', { state: 'in_review', pr: 'https://github.com/x/bob-api/pull/7', place: 'Mia’s MacBook' });
    expect(f.links.of('BLG-902')).toMatchObject({ state: 'in_review', pr: 'https://github.com/x/bob-api/pull/7' });
    expect(f.moves).toEqual(['i-902→Mia', 'i-902:in_progress', 'i-902:in_review https://github.com/x/bob-api/pull/7']);
  });

  it('refuses a state reported by a member who doesn’t have the task', () => {
    const f = factory();
    f.links.doHere(f.access, f.board, { peer: mia, name: 'Mia' }, false, 'BLG-902', 'Mia’s MacBook');
    expect(() => f.links.report(f.access, f.board, theo, 'BLG-902', { state: 'done', place: 'Theo’s Mac' })).toThrow(/Only the member who has that task/);
    expect(() => f.links.report(f.access, f.board, mia, 'BLG-999', { state: 'done', place: 'x' })).toThrow(/isn’t on this factory’s board/);
    expect(f.links.of('BLG-902')?.state).toBe('in_progress');
    // Someone else has it: Do It on My Mac is refused for another member too.
    expect(() => f.links.doHere(f.access, f.board, { peer: theo, name: 'Theo' }, false, 'BLG-902', 'Theo’s Mac')).toThrow(/Someone else has that task/);
  });

  it('this Mac reads its state from the worktree’s pull request, and sends each change once', async () => {
    expect(linkedState({})).toEqual({ state: 'in_progress' });
    expect(linkedState({ pr: { state: 'OPEN', url: 'https://x/pr/1' } })).toEqual({ state: 'in_review', pr: 'https://x/pr/1' });
    expect(linkedState({ pr: { state: 'MERGED', url: 'https://x/pr/1' } })).toEqual({ state: 'done', pr: 'https://x/pr/1' });
    expect(linkedState({ archived: true })).toBeUndefined();
    expect(reportsDue({ 'wt-1': { factory: 'f', key: 'BLG-902', sent: 'in_progress' } }, () => ({}))).toEqual([]);

    const links = new LocalTaskLinks(path.join(tmp(), 'task-links.json'));
    links.link('wt-1', 'f', 'BLG-902');
    const sent: string[] = [];
    let offline = true;
    const send = async (_f: string, key: string, r: { state: string }) => {
      if (offline) throw new Error('offline');
      sent.push(`${key}:${r.state}`);
    };
    let work = { pr: { state: 'OPEN' as const, url: 'https://x/pr/1' } };
    await links.sendDue(() => work, send, 'Mia’s MacBook');
    expect(sent).toEqual([]);
    offline = false;
    await links.sendDue(() => work, send, 'Mia’s MacBook');
    await links.sendDue(() => work, send, 'Mia’s MacBook');
    work = { pr: { state: 'MERGED' as never, url: 'https://x/pr/1' } };
    await links.sendDue(() => work, send, 'Mia’s MacBook');
    expect(sent).toEqual(['BLG-902:in_review', 'BLG-902:done']);
  });

  it('starts its worktree here in the same project, or says the project isn’t here', async () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'bob-api', root: '/code/bob-api', base: 'main', workspaces: [] }] });
    const links = new LocalTaskLinks(path.join(tmp(), 'task-links.json'));
    const asked: unknown[][] = [];
    const here = new TaskHere({
      store,
      links,
      callFactory: async (_f, args) => (asked.push([...args]), { key: 'BLG-902', title: 'Receipt emails', project: 'bob-api' }),
      startWorktree: async (projectId, _prompt, name) => ({ id: 'wt-000000000009', projectId, name }) as unknown as Workspace,
      place: () => 'Mia’s MacBook',
    });
    expect(await here.doHere('f', 'build-box', 'BLG-902')).toBe('wt-000000000009');
    expect(links.all()['wt-000000000009']).toMatchObject({ factory: 'f', key: 'BLG-902' });
    expect(asked[0]).toEqual(['f', 'BLG-902']);

    const elsewhere = new TaskHere({ store, links, callFactory: async () => ({ key: 'BLG-903', title: 'x', project: 'landing' }), startWorktree: async () => undefined, place: () => 'x' });
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'bob-api', root: '/code/bob-api', base: 'main', workspaces: [] }, { id: 'q', name: 'docs', root: '/code/docs', base: 'main', workspaces: [] }] });
    await expect(elsewhere.doHere('f', 'build-box', 'BLG-903')).rejects.toThrow(/landing isn’t on this computer.*Start Here/);
  });
});
