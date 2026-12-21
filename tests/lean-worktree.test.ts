import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pickCopy } from '../src/shared/copy-choice.js';
import type { RepoWeight } from '../src/shared/worktree-copy.js';
import { addLeanWorktree, fillIn, heavyFolders } from '../src/workspaces/lean-worktree.js';

/**
 * BLG-1063: where no instant copy can be made, a heavy project's worktree leaves its heavy asset
 * folders out (git's skip-worktree marks in the worktree's own index), and can bring them in later.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('heavyFolders', () => {
  const files = (dir: string, n: number, size: number) => Array.from({ length: n }, (_, i) => ({ path: `${dir}/f${i}`, size }));

  it('leaves out the heavy art, not the code beside it', () => {
    const entries = [
      ...files('Assets/Art', 400, 2 * MB),
      ...files('Assets/Scripts', 300, 4 * 1024),
      ...files('Content/Movies', 20, 300 * MB),
      ...files('Content/Sub', 2, 300 * MB),
      ...files('src', 500, 8 * 1024),
      { path: 'README.md', size: 1000 },
    ];
    expect(heavyFolders(entries).map((f) => f.path)).toEqual(['Content', 'Assets/Art']);
  });

  it('leaves out nothing in a project of small files, or a heavy folder that’s mostly code', () => {
    expect(heavyFolders([...files('src', 5000, 30 * 1024), ...files('docs', 100, 50 * 1024)])).toEqual([]);
    expect(heavyFolders([...files('engine', 40, 4 * MB), ...files('engine/core', 2000, 20 * 1024)])).toEqual([]);
  });
});

describe('a code-only worktree', () => {
  it('has the code, not the left-out folders, commits only what changed, and brings them in on request', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'lean-')));
    dirs.push(base);
    const repo = path.join(base, 'main');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const write = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      writeFileSync(path.join(repo, rel), text);
    };
    for (let i = 0; i < 3; i++) write(`Assets/Art/t${i}.png`, `png ${i}`.repeat(1000));
    write('Assets/Scripts/Player.cs', 'class Player {}\n');
    write('Content/movie.mp4', 'mp4'.repeat(1000));
    write('README.md', '# game\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    const config = readFileSync(path.join(repo, '.git', 'config'), 'utf8');

    const dir = path.join(base, 'lean');
    await addLeanWorktree({ repo, dir, add: ['-b', 'beluga/lean', dir, 'main'], newBranch: 'beluga/lean', leaveOut: ['Assets/Art', 'Content'] });
    expect(existsSync(path.join(dir, 'Assets', 'Scripts', 'Player.cs'))).toBe(true);
    expect(existsSync(path.join(dir, 'README.md'))).toBe(true);
    expect(existsSync(path.join(dir, 'Assets', 'Art'))).toBe(false);
    expect(existsSync(path.join(dir, 'Content'))).toBe(false);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // Nothing of the repository's config changed: the main folder and other tools never see it.
    expect(readFileSync(path.join(repo, '.git', 'config'), 'utf8')).toBe(config);
    expect(readdirOrEmpty(path.join(repo, 'Assets', 'Art'))).toHaveLength(3);

    writeFileSync(path.join(dir, 'Assets', 'Scripts', 'Player.cs'), 'class Player { int hp; }\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'hp');
    expect(git(dir, 'show', '--name-status', '--format=', 'HEAD').trim()).toBe('M\tAssets/Scripts/Player.cs');

    await fillIn(dir, ['Assets/Art', 'Content']);
    expect(readdirOrEmpty(path.join(dir, 'Assets', 'Art'))).toHaveLength(3);
    expect(readFileSync(path.join(dir, 'Content', 'movie.mp4'), 'utf8')).toBe('mp4'.repeat(1000));
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'ls-files', '-t').split('\n').filter((l) => l.startsWith('S '))).toEqual([]);
  });

  it('is taken away again when it can’t be made, branch and all', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'lean-')));
    dirs.push(base);
    const repo = path.join(base, 'main');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    const dir = path.join(base, 'lean');
    // A start that isn't a commit: worktree add fails before anything is made.
    await expect(addLeanWorktree({ repo, dir, add: ['-b', 'beluga/x', dir, 'nope'], newBranch: 'beluga/x', leaveOut: ['a'] })).rejects.toThrow();
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, 'branch', '--list', 'beluga/x')).toBe('');
  });
});

function readdirOrEmpty(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

describe('choosing code only', () => {
  const weight = (w: Partial<RepoWeight> = {}): RepoWeight => ({
    trackedFiles: 210_000,
    trackedBytes: 15 * GB,
    freeBytes: 400 * GB,
    canClone: false,
    cantClone: 'Windows can’t make instant copies yet',
    heavy: [
      { path: 'Assets/Art', bytes: 12 * GB, files: 9000 },
      { path: 'Content', bytes: 2 * GB, files: 300 },
    ],
    ...w,
  });

  it('is what Automatic picks for a heavy project where nothing can clone', () => {
    const c = pickCopy('auto', 'default', weight());
    expect(c).toMatchObject({ use: 'lean', leanPossible: true, leanFolders: ['Assets/Art', 'Content'] });
  });

  it('is never picked where an instant copy can be made, for a project that isn’t heavy, or when little would be left out', () => {
    expect(pickCopy('auto', 'default', weight({ canClone: true })).use).toBe('instant');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 600 * MB, trackedFiles: 3000, heavy: [{ path: 'Art', bytes: 500 * MB, files: 100 }] })).use).toBe('full');
    expect(pickCopy('auto', 'default', weight({ heavy: [{ path: 'Art', bytes: 2 * GB, files: 100 }] }))).toMatchObject({ use: 'full', leanPossible: false });
  });

  it('can be picked by hand, and says so when there’s nothing heavy to leave out', () => {
    expect(pickCopy('lean', 'yours', weight({ canClone: true })).use).toBe('lean');
    expect(pickCopy('lean', 'yours', weight({ heavy: [] }))).toMatchObject({ use: 'full' });
  });
});
