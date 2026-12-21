import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { status } from '../src/workspaces/git.js';
import { branchState } from '../src/core/branch-state.js';
import { handMergeDue } from '../src/core/hand-merge.js';
import type { Workspace } from '../src/workspaces/types.js';

// BLG-1428: a worktree merged into main by hand (git merge in the main folder, then a push) reads as
// merged, even once nothing is ahead of origin/main, and a fresh worktree never does.

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString().trim();

let base: string;
let repo: string;
let tree: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-hand-merge-')));
  const origin = path.join(base, 'app.git');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  repo = path.join(base, 'app');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-qm', 'init');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-q', '-u', 'origin', 'main');
  tree = path.join(base, 'work');
  sh(repo, 'worktree', 'add', '-q', '-b', 'beluga/work', tree, 'origin/main');
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

const workCommit = (): void => {
  writeFileSync(path.join(tree, 'w.txt'), 'work\n');
  sh(tree, 'add', '.');
  sh(tree, 'commit', '-qm', 'work');
};

describe('merged by hand', () => {
  it('a fresh worktree has nothing landed', async () => {
    expect((await status(tree, 'origin/main')).landed).toBeUndefined();
  });

  it('reads as landed while only in main here, and still once main is pushed', async () => {
    workCommit();
    sh(repo, 'merge', '-q', '--no-ff', '--no-edit', 'beluga/work');
    expect(await status(tree, 'origin/main')).toMatchObject({ ahead: 1, landed: true });
    sh(repo, 'push', '-q', 'origin', 'main');
    sh(tree, 'fetch', '-q', 'origin');
    expect(await status(tree, 'origin/main')).toMatchObject({ ahead: 0, landed: true });
  });

  it('work thrown away (reset to main) never reads as landed', async () => {
    workCommit();
    sh(tree, 'reset', '-q', '--hard', 'origin/main');
    expect((await status(tree, 'origin/main')).landed).toBeUndefined();
  });

  it('is said once, Merged on the remote, with no Push main while main has other commits', async () => {
    const ws = { id: 'w1', kind: 'worktree', projectId: 'p', branch: 'beluga/work', base: 'origin/main', path: tree, name: 'work', projectRoot: repo, createdAt: 0, external: false, status: { branch: 'beluga/work', changed: 0, ahead: 0, behind: 0, landed: true } } as Workspace;
    const state = { prs: {}, plans: { plans: [] }, board: { issues: [] } } as never;
    expect(handMergeDue(state, ws)).toBe(true);
    expect(handMergeDue(state, { ...ws, mergedHead: 'abc' })).toBe(false);
    expect(handMergeDue(state, { ...ws, status: { ...ws.status!, changed: 2 } })).toBe(false);
    const sync = { branch: 'main', upstream: 'origin/main', remote: 'origin', local: true, ahead: 2, behind: 0 };
    const b = branchState({ projects: [{ id: 'p', name: 'app', root: repo, base: 'origin/main', workspaces: [], sync }], gh: true, prs: {}, conflicts: {} } as never, ws);
    expect(b).toMatchObject({ kind: 'merged', label: 'Merged' });
    expect(b?.notOnRemote).toBeUndefined();
  });
});
