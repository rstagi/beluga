import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { branchState, worktreeTasks } from '../src/core/branch-state.js';
import type { PlanDone } from '../src/shared/plan-done.js';
import type { PullRequest } from '../src/core/work-store.js';
import { status } from '../src/workspaces/git.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: 'w1', projectRoot: '/r', projectId: 'p1', name: 'w', path: '/r/w', kind: 'worktree', createdAt: 0, branch: 'feat/x', base: 'main', external: false, status: { changed: 0, ahead: 2, behind: 0 }, ...over });
const project = (w: Workspace, sync?: Project['sync']): Project => ({ id: 'p1', name: 'app', root: '/r', base: 'main', workspaces: [w], ...(sync ? { sync } : {}) });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 12, url: 'u', state: 'OPEN', title: 't', draft: false, checks: 'passing', ...over });
const at = (w: Workspace, p?: PullRequest, extra: { gh?: boolean; conflicts?: string[] } = {}) =>
  branchState({ projects: [project(w)], gh: extra.gh ?? true, prs: p ? { [w.id]: p } : {}, conflicts: extra.conflicts ? { [w.id]: extra.conflicts } : {} }, w);

describe('branchState', () => {
  it('a merged PR is purple Merged, with Archive first and Continue After Merge next', () => {
    const b = at(ws(), pr({ state: 'MERGED' }))!;
    expect([b.kind, b.label, b.tone]).toEqual(['merged', 'Merged', 'merged']);
    expect(b.steps.map((s) => s.id)).toEqual(['archive', 'continue_after_merge', 'delete']);
  });

  it('work merged outside Beluga reads as Merged too', () => {
    expect(at(ws({ status: { changed: 0, ahead: 3, behind: 1, landed: true } }))?.kind).toBe('merged');
  });

  it('after Continue After Merge, the done PR’s commits in the base are nothing new, not Merged again', () => {
    const w = ws({ prDone: 12, status: { changed: 0, ahead: 3, behind: 0, landed: true } });
    const b = at(w)!;
    expect([b.kind, b.label]).toEqual(['clean', 'No changes']);
    expect(b.detail).toContain('PR #12');
    // New work since shows as such.
    expect(at(ws({ prDone: 12, status: { changed: 2, ahead: 3, behind: 0, landed: true } }))?.kind).toBe('uncommitted');
    expect(at(ws({ prDone: 12, status: { changed: 0, ahead: 4, behind: 0 } }))?.kind).toBe('unshipped');
  });

  it('an open PR GitHub can merge is Ready to merge, merged in one click', () => {
    const b = at(ws(), pr())!;
    expect([b.kind, b.tone, b.steps[0]?.id]).toEqual(['ready', 'ok', 'merge_pr']);
    expect(b.steps[0]?.claude).toBeUndefined();
  });

  it('Ready to merge with uncommitted changes: Commit leads, so a green Merge never leaves them out', () => {
    const b = at(ws({ status: { changed: 2, ahead: 1, behind: 0 } }), pr())!;
    expect([b.kind, b.steps[0]?.id, b.steps[1]?.id]).toEqual(['ready', 'commit', 'merge_pr']);
    // Pinned Merge too: it leads again once nothing is left out.
    const pinned = (changed: number) => branchState({ projects: [], gh: true, prs: { w1: pr() }, conflicts: {} }, ws({ status: { changed, ahead: 1, behind: 0 } }), { pins: { ready: 'merge_pr' } })!.steps[0]?.id;
    expect(pinned(2)).toBe('commit');
    expect(pinned(0)).toBe('merge_pr');
  });

  it('conflicts lead with Claude resolving them', () => {
    const b = at(ws(), pr({ conflicts: true }))!;
    expect([b.kind, b.tone, b.steps[0]?.id, b.steps[0]?.claude]).toEqual(['conflicts', 'error', 'resolve_pr', true]);
  });

  it('a local merge that stopped on conflicts comes first of all', () => {
    expect(at(ws(), pr(), { conflicts: ['a.ts'] })?.steps[0]?.id).toBe('merge_claude');
  });

  it('failing checks, behind the base, a draft, running checks', () => {
    expect(at(ws(), pr({ checks: 'failing' }))?.steps[0]?.id).toBe('fix_checks');
    expect(at(ws(), pr({ mergeState: 'behind' }))?.steps[0]?.id).toBe('update_branch');
    expect(at(ws(), pr({ draft: true }))?.steps[0]?.id).toBe('mark_ready');
    expect(at(ws(), pr({ checks: 'pending' }))?.steps.map((s) => s.id).slice(0, 2)).toEqual(['merge_auto', 'merge_admin']);
  });

  it('no PR: on GitHub Create PR opens one straight away (Claude’s ways under it); without GitHub it merges here', () => {
    const b = at(ws())!;
    expect(b.steps.map((s) => s.id)).toEqual(['pr', 'pr_claude', 'pr_draft', 'merge', 'land_on']);
    expect([b.steps[0]?.label, b.steps[0]?.claude]).toEqual(['Create PR', undefined]);
    expect(at(ws({ status: { changed: 2, ahead: 0, behind: 0 } }))?.steps.map((s) => s.id)).toEqual(['pr', 'pr_claude', 'pr_draft', 'merge', 'commit', 'land_on']);
    const local = at(ws(), undefined, { gh: false })!;
    expect([local.label, local.steps[0]?.id]).toEqual(['Ready to merge', 'merge']);
  });

  it('a git project’s buttons ignore “When a plan is ready”: that lead button is for Plastic projects only', () => {
    const lead = (planDone: PlanDone, task = false, gh = true, changed = 0) => {
      const w = ws({ status: { changed, ahead: 1, behind: 0 } });
      const b = branchState({ projects: [{ ...project(w), scripts: { planDone } }], gh, prs: {}, conflicts: {} }, w, { task })!;
      return b.steps.map((s) => s.id);
    };
    const before = lead({ do: 'pr' });
    expect(before[0]).toBe('pr');
    for (const planDone of [{ do: 'merge' }, { do: 'status', status: 'done' }, { do: 'agent', prompt: 'x' }] as const) {
      expect(lead(planDone, true)).toEqual(before);
      expect(lead(planDone, true, false)).toEqual(lead({ do: 'pr' }, true, false));
      expect(lead(planDone, true, true, 2)).toEqual(lead({ do: 'pr' }, true, true, 2));
    }
  });

  it('a worktree’s tasks to move are the unfinished ones it does or carries', () => {
    const t = (key: string, status: string, over: { worktrees?: string[]; carriedBy?: string } = {}) => ({ key, status, worktrees: over.worktrees ?? [], ...(over.carriedBy ? { carriedBy: over.carriedBy } : {}) });
    const issues = [t('A', 'in_progress', { worktrees: ['w1'] }), t('B', 'done', { worktrees: ['w1'] }), t('C', 'todo', { carriedBy: 'w1' }), t('D', 'todo', { worktrees: ['w2'] })];
    expect(worktreeTasks(issues, 'w1').map((i) => i.key)).toEqual(['A', 'C']);
  });

  it('nothing for the main folder or an archived worktree', () => {
    expect(at(ws({ kind: 'main' }))).toBeUndefined();
    expect(at(ws({ archived: true }))).toBeUndefined();
  });
});

describe('a fork (BLG-727)', () => {
  const fork = { host: 'github.com', owner: 'rstagi', repo: 'app', url: 'https://github.com/rstagi/app', branch: 'trunk', forkBranch: 'main' };
  const inFork = (w: Workspace, p?: PullRequest) => branchState({ projects: [{ ...project(w), fork }], gh: true, prs: p ? { [w.id]: p } : {}, conflicts: {} }, w);

  it('offers Create PR on the original among Create PR’s other ways, and only in a fork', () => {
    const step = inFork(ws())!.steps.find((x) => x.id === 'pr_original');
    expect(step).toMatchObject({ label: 'Create PR on rstagi/app' });
    expect(step?.hint).toContain('into rstagi/app’s trunk');
    expect(at(ws())!.steps.some((x) => x.id === 'pr_original')).toBe(false);
  });

  it('a PR on the original waits on its maintainers: Open PR first, merging only in the menu', () => {
    const b = inFork(ws(), pr({ url: 'https://github.com/rstagi/app/pull/301', number: 301 }))!;
    expect([b.kind, b.label, b.tone]).toEqual(['review', 'On rstagi/app', 'wait']);
    expect(b.steps.map((x) => x.id)).toEqual(['open_pr', 'merge_pr']);
    // The fork's own PR is as before.
    expect(inFork(ws(), pr({ url: 'https://github.com/kay/app/pull/4', number: 4 }))?.kind).toBe('ready');
    // Failing checks still lead with fixing them.
    expect(inFork(ws(), pr({ url: 'https://github.com/rstagi/app/pull/301', checks: 'failing' }))?.kind).toBe('checks_failing');
  });
});

describe('merging into main here and on GitHub (BLG-1201)', () => {
  const sync = (over: Partial<NonNullable<Project['sync']>> = {}): NonNullable<Project['sync']> => ({ branch: 'main', upstream: 'origin/main', remote: 'origin', local: true, ahead: 0, behind: 0, current: 'main', onDefault: true, dirty: 0, ...over });
  const atSync = (w: Workspace, s: NonNullable<Project['sync']>, p?: PullRequest) => branchState({ projects: [project(w, s)], gh: true, prs: p ? { [w.id]: p } : {}, conflicts: {} }, w);

  it('main tracks origin: Squash, Merge and Push sits right after the local merge, and says what else goes', () => {
    const w = ws({ base: 'origin/main' });
    const ids = atSync(w, sync())!.steps.map((s) => s.id);
    expect(ids.slice(ids.indexOf('merge'), ids.indexOf('merge') + 2)).toEqual(['merge', 'merge_push']);
    const step = atSync(w, sync({ ahead: 2 }))!.steps.find((s) => s.id === 'merge_push')!;
    expect(step.label).toBe('Squash, Merge and Push to origin/main…');
    expect(step.hint).toBe('Merges into main and pushes it to origin/main');
    // No remote branch, or the main folder tracks another branch: no push to offer.
    expect(atSync(w, sync({ upstream: undefined }))!.steps.some((s) => s.id === 'merge_push')).toBe(false);
    expect(atSync(w, sync({ branch: 'develop' }))!.steps.some((s) => s.id === 'merge_push')).toBe(false);
  });

  it('the Main button setting picks which step leads for work with no PR, when it can be done', () => {
    const w = ws({ base: 'origin/main' });
    const first = (ship: 'pr' | 'merge' | 'merge_push', s = sync()) => branchState({ projects: [project(w, s)], gh: true, prs: {}, conflicts: {} }, w, { pins: { unshipped: ship } })!.steps.map((x) => x.id);
    expect(first('pr')[0]).toBe('pr');
    expect(first('merge').slice(0, 2)).toEqual(['merge', 'pr']);
    expect(first('merge_push').slice(0, 2)).toEqual(['merge_push', 'pr']);
    // Nowhere to push: no Squash, Merge and Push, so what led before still leads.
    expect(first('merge_push', sync({ upstream: undefined }))).not.toContain('merge_push');
    // An open PR keeps its own steps.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr() }, conflicts: {} }, w, { pins: { unshipped: 'merge_push' } })!.steps[0]?.id).toBe('merge_pr');
  });

  it('the pin for a finished worktree picks Archive, Delete or Continue After Merge, even while main has work to update', () => {
    const w = ws({ base: 'origin/main', status: { changed: 0, ahead: 2, behind: 0, landed: true } });
    const ids = (done: 'archive' | 'delete' | 'continue_after_merge', s = sync()) => branchState({ projects: [project(w, s)], gh: true, prs: {}, conflicts: {} }, w, { pins: { merged: done } })!.steps.map((x) => x.id);
    expect(ids('archive')).toEqual(['archive', 'continue_after_merge', 'delete']);
    expect(ids('delete')).toEqual(['delete', 'archive', 'continue_after_merge']);
    expect(ids('continue_after_merge')[0]).toBe('continue_after_merge');
    // Main to update: the work is in main already, so archiving or deleting loses nothing and your pin leads.
    expect(ids('delete', sync({ behind: 2 }))[0]).toBe('delete');
    // Main to push (BLG-1390): the work is only here, so Push leads over the pin, which stays in the menu.
    expect(ids('archive', sync({ ahead: 1 }))[0]).toBe('push_main');
    // No pin: updating or pushing main leads.
    expect(branchState({ projects: [project(w, sync({ behind: 2 }))], gh: true, prs: {}, conflicts: {} }, w)!.steps[0]?.id).toBe('update_main');
  });

  it('a Delete pin never leads while deleting would lose work', () => {
    const w = ws({ base: 'origin/main', status: { changed: 2, ahead: 0, behind: 0 } });
    const merged = (status: Workspace['status']) =>
      branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, { ...w, status }, { pins: { merged: 'delete' } })!.steps[0]?.id;
    // New work since the merge: it isn't done, so Continue After Merge leads, not Archive or Delete.
    expect(merged({ changed: 2, ahead: 0, behind: 0 })).toBe('continue_after_merge');
    expect(merged({ changed: 0, ahead: 1, behind: 0, unpushed: 1 })).toBe('continue_after_merge');
    expect(merged({ changed: 0, ahead: 0, behind: 0 })).toBe('delete');
    // No pin: the same.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, w)!.steps[0]?.id).toBe('continue_after_merge');
    // Another pin is kept: Continue After Merge carries the changes on.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ state: 'MERGED' }) }, conflicts: {} }, w, { pins: { merged: 'continue_after_merge' } })!.steps[0]?.id).toBe('continue_after_merge');
  });

  it('any state can pin any of its steps; the menu keeps the usual order', () => {
    const w = ws({ base: 'origin/main' });
    const open = branchState({ projects: [project(w, sync())], gh: true, prs: { [w.id]: pr({ checks: 'pending' }) }, conflicts: {} }, w, { pins: { checks_running: 'open_pr' } })!;
    expect(open.steps[0]?.id).toBe('open_pr');
    expect(open.menu[0]?.id).toBe('merge_auto');
    expect([...open.steps].map((x) => x.id).sort()).toEqual([...open.menu].map((x) => x.id).sort());
    // A pin for a step that isn't there changes nothing.
    expect(branchState({ projects: [project(w, sync())], gh: true, prs: {}, conflicts: {} }, w, { pins: { unshipped: 'archive' } })!.steps[0]?.id).toBe('pr');
  });

  it('merged on GitHub and main here is behind: Update main leads, Archive next', () => {
    const w = ws({ base: 'origin/main', status: { changed: 0, ahead: 2, behind: 0, landed: true } });
    const b = atSync(w, sync({ behind: 2 }))!;
    expect([b.kind, b.label]).toEqual(['merged', 'Merged on GitHub']);
    expect(b.steps.map((s) => s.id)).toEqual(['update_main', 'archive', 'continue_after_merge', 'delete']);
    const viaPr = atSync(ws(), sync({ behind: 1 }), pr({ state: 'MERGED' }))!;
    expect(viaPr.steps[0]?.id).toBe('update_main');
  });

  it('merged here only: Push main leads; merged in both places: Archive stays', () => {
    const w = ws({ base: 'origin/main', status: { changed: 0, ahead: 2, behind: 0, landed: true } });
    const local = atSync(w, sync({ ahead: 1 }))!;
    expect(local.label).toBe('Not on origin/main yet');
    expect(local.steps[0]?.id).toBe('push_main');
    const done = atSync(w, sync())!;
    expect([done.label, done.steps[0]?.id]).toEqual(['Merged', 'archive']);
  });

  it('merged with no PR and now all in main (nothing ahead): Merged with Archive, not No changes', () => {
    const w = ws({ base: 'origin/main', mergedHead: 'abc', status: { changed: 0, ahead: 0, behind: 0 } });
    expect([atSync(w, sync())?.label, atSync(w, sync())?.steps[0]?.id]).toEqual(['Merged', 'archive']);
    // Pushed to GitHub, main here not updated yet: Update main leads.
    expect(atSync(w, sync({ behind: 1 }))?.steps[0]?.id).toBe('update_main');
    // A fresh branch with nothing on it stays No changes; so does one continued after its PR.
    expect(atSync(ws({ status: { changed: 0, ahead: 0, behind: 0 } }), sync())?.label).toBe('No changes');
    expect(atSync(ws({ mergedHead: 'abc', prDone: 3, status: { changed: 0, ahead: 0, behind: 0 } }), sync())?.label).toBe('No changes');
  });

  it('a planned task never offers to update main', () => {
    const w = ws({ status: { changed: 0, ahead: 2, behind: 0, landed: true } });
    expect(branchState({ projects: [project(w, sync({ behind: 2 }))], gh: true, prs: {}, conflicts: {} }, w, { planned: true })?.steps).toEqual([]);
  });
});

describe('status notices work merged outside Beluga', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
  const setup = () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-landed-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-qm', 'one');
    git('checkout', '-qb', 'feat');
    writeFileSync(path.join(dir, 'b.txt'), 'two\n');
    git('add', '.');
    git('commit', '-qm', 'two');
    writeFileSync(path.join(dir, 'b.txt'), 'three\n');
    git('commit', '-qam', 'three');
  };

  it('base on a remote (origin/main), merged into main here only: landed', async () => {
    setup();
    git('update-ref', 'refs/remotes/origin/main', 'main');
    expect((await status(dir, 'origin/main')).landed).toBeUndefined();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge feat', 'feat');
    git('checkout', '-q', 'feat');
    const st = await status(dir, 'origin/main');
    expect([st.ahead, st.landed]).toEqual([2, true]);
  });

  it('squash-merged into the base: landed', async () => {
    setup();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', 'feat');
    git('commit', '-qm', 'squashed');
    git('checkout', '-q', 'feat');
    const st = await status(dir, 'main');
    expect([st.ahead, st.landed]).toEqual([2, true]);
  });
});
