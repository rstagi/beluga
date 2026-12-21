import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { mergeInto } from '../src/workspaces/git.js';
import { catchUpForMerge } from '../src/workspaces/merge-catch-up.js';

/**
 * BLG-1470: a worktree made from a newer origin/main than the main folder's main. Squashing it into
 * that main took origin's commits in too, and Push main then conflicted with them for good.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

let repo: string;
let mate: string;

function commitIn(dir: string, file: string, text: string, message: string): void {
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', message);
}

beforeEach(() => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-catch-up-')));
  const origin = path.join(base, 'app.git');
  repo = path.join(base, 'app');
  mkdirSync(repo);
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  git(repo, 'init', '-q', '-b', 'main');
  // mergeInto's squash commits as the repo says: a CI runner's user has no name of its own.
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 'T');
  commitIn(repo, 'a.txt', 'one\n', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  mate = path.join(base, 'mate');
  execFileSync('git', ['clone', '-q', origin, mate]);
  // Someone else ships to origin; the main folder fetches but its main stays behind.
  commitIn(mate, 'a.txt', 'one\ntwo\n', 'theirs');
  git(mate, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  // The worktree's branch starts from the newer origin/main.
  git(repo, 'branch', 'feature', 'origin/main');
  git(repo, 'checkout', '-q', 'feature');
  commitIn(repo, 'b.txt', 'mine\n', 'my fix');
  git(repo, 'checkout', '-q', 'main');
});

describe('catchUpForMerge', () => {
  it('fast-forwards a main that is behind, so the squash holds only the branch’s own work', async () => {
    expect(await catchUpForMerge(repo, 'feature', 'origin/main')).toEqual({ kind: 'ok', updated: 1 });
    expect(await mergeInto(repo, 'feature', 'main', { squash: 'my fix' })).toEqual({ ok: true });
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('b.txt');
    expect(git(repo, 'rev-list', '--count', 'origin/main..main').trim()).toBe('1');
    expect(git(repo, 'rev-list', '--count', 'main..origin/main').trim()).toBe('0');
  });

  it('does nothing when main already has where the branch started', async () => {
    git(repo, 'merge', '-q', '--ff-only', 'origin/main');
    expect(await catchUpForMerge(repo, 'feature', 'origin/main')).toEqual({ kind: 'ok', updated: 0 });
  });

  it('stops, changing nothing, when main has commits of its own as well', async () => {
    commitIn(repo, 'c.txt', 'local\n', 'only here');
    const before = git(repo, 'rev-parse', 'main');
    const out = await catchUpForMerge(repo, 'feature', 'origin/main');
    expect(out.kind).toBe('blocked');
    expect(out.kind === 'blocked' && out.message).toMatch(/Push main/);
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
  });
});
