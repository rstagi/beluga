import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeInto } from '../src/workspaces/git.js';
import { changesInTheWay, mergeKeepingChanges, untrackedInTheWay } from '../src/workspaces/merge-keep.js';
import { mergePreview, parseCommits, parseShortstat } from '../src/workspaces/merge-preview.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

function repo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-merge-'));
  sh(dir, 'init', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 'Tess');
  writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', 'init');
  return dir;
}

function commit(dir: string, file: string, text: string, message: string): void {
  writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', message);
}

describe('before merging a worktree', () => {
  it('says where it goes, what comes along, and that nothing stands in the way', async () => {
    const dir = repo();
    sh(dir, 'checkout', '-q', '-b', 'klaud/auth');
    commit(dir, 'b.txt', 'two\nthree\n', 'Add sign-in');
    commit(dir, 'c.txt', 'four\n', 'Add tests');
    sh(dir, 'checkout', '-q', 'main');
    const p = await mergePreview({ folder: dir, from: 'klaud/auth', into: 'main', uncommitted: 0 });
    expect(p).toMatchObject({ from: 'klaud/auth', into: 'main', folderOn: 'main', folderChanges: [], commitCount: 2, files: 2, insertions: 3, deletions: 0, newOnTarget: 0, conflicts: [] });
    expect(p.commits.map((c) => c.subject)).toEqual(['Add tests', 'Add sign-in']);
    expect(p.commits[0]).toMatchObject({ author: 'Tess' });
    expect(p.commits[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
  });

  it('finds conflicts, new commits on main and changes in the main folder, without changing anything', async () => {
    const dir = repo();
    sh(dir, 'checkout', '-q', '-b', 'klaud/edit');
    commit(dir, 'a.txt', 'mine\n', 'Edit a');
    sh(dir, 'checkout', '-q', 'main');
    commit(dir, 'a.txt', 'theirs\n', 'Edit a on main');
    writeFileSync(path.join(dir, 'notes.md'), 'draft\n');
    writeFileSync(path.join(dir, 'a.txt'), 'edited, not committed\n');
    const before = sh(dir, 'rev-parse', 'HEAD');
    const p = await mergePreview({ folder: dir, from: 'klaud/edit', into: 'main', uncommitted: 3 });
    expect(p.conflicts).toEqual(['a.txt']);
    expect(p.newOnTarget).toBe(1);
    // Changes to tracked files stand in the way; an untracked file doesn't.
    expect(p.folderChanges).toEqual(['a.txt']);
    expect(p.uncommitted).toBe(3);
    expect(sh(dir, 'rev-parse', 'HEAD')).toBe(before);
    expect(sh(dir, 'status', '--porcelain')).toBe(' M a.txt\n?? notes.md\n');
  });

  it('merges past changes in files the merge leaves alone, keeping them; refuses ones it would touch', async () => {
    const dir = repo();
    commit(dir, 'notes.md', 'v1\n', 'Add notes');
    sh(dir, 'checkout', '-q', '-b', 'klaud/n');
    commit(dir, 'notes.md', 'v2\n', 'Edit notes');
    sh(dir, 'checkout', '-q', '-b', 'klaud/b', 'main');
    commit(dir, 'b.txt', 'two\n', 'Add b');
    sh(dir, 'checkout', '-q', 'main');
    writeFileSync(path.join(dir, 'notes.md'), 'my draft\n');
    const p = await mergePreview({ folder: dir, from: 'klaud/b', into: 'main', uncommitted: 0 });
    expect(p.folderOverlap).toEqual([]);
    const result = await mergeKeepingChanges(dir, 'klaud/b', 'main', () => mergeInto(dir, 'klaud/b', 'main', { squash: 'Add b (squashed)' }));
    expect(result).toEqual({ ok: true });
    expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe('Add b (squashed)');
    expect(readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('my draft\n');
    expect(sh(dir, 'stash', 'list')).toBe('');

    expect(await changesInTheWay(dir, 'klaud/n', 'main')).toEqual(['notes.md']);
    const before = sh(dir, 'rev-parse', 'HEAD');
    expect(await mergeKeepingChanges(dir, 'klaud/n', 'main', () => mergeInto(dir, 'klaud/n', 'main'))).toEqual({ ok: false, reason: 'dirty', files: ['notes.md'] });
    expect(sh(dir, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(path.join(dir, 'notes.md'), 'utf8')).toBe('my draft\n');
  });

  it('notices the main folder is on another branch', async () => {
    const dir = repo();
    sh(dir, 'branch', 'klaud/x');
    sh(dir, 'checkout', '-q', '-b', 'experiment');
    const p = await mergePreview({ folder: dir, from: 'klaud/x', into: 'main', uncommitted: 0 });
    expect(p.folderOn).toBe('experiment');
    expect(p.into).toBe('main');
    expect(p.commitCount).toBe(0);
  });

  it('reads git’s summaries', () => {
    expect(parseShortstat(' 3 files changed, 12 insertions(+), 1 deletion(-)\n')).toEqual({ files: 3, insertions: 12, deletions: 1 });
    expect(parseShortstat(' 1 file changed, 1 deletion(-)\n')).toEqual({ files: 1, insertions: 0, deletions: 1 });
    expect(parseShortstat('')).toEqual({ files: 0, insertions: 0, deletions: 0 });
    expect(parseCommits('abc\x1fFix it\x1fAda\x1f1700000000\n')).toEqual([{ hash: 'abc', subject: 'Fix it', author: 'Ada', when: 1700000000 }]);
  });

  it('names untracked files the branch adds, and the merge stops with them named instead of a raw git error', async () => {
    const dir = repo();
    sh(dir, 'checkout', '-q', '-b', 'klaud/lock');
    commit(dir, 'lock.json', 'from the branch\n', 'Add a lockfile');
    sh(dir, 'checkout', '-q', 'main');
    // An install made the same file in the main folder; another untracked file isn't in the way.
    writeFileSync(path.join(dir, 'lock.json'), 'made here\n');
    writeFileSync(path.join(dir, 'notes.md'), 'draft\n');
    expect(await untrackedInTheWay(dir, 'klaud/lock', 'main')).toEqual(['lock.json']);
    const p = await mergePreview({ folder: dir, from: 'klaud/lock', into: 'main', uncommitted: 0 });
    expect(p.folderUntracked).toEqual(['lock.json']);
    const before = sh(dir, 'rev-parse', 'HEAD');
    const result = await mergeKeepingChanges(dir, 'klaud/lock', 'main', () => mergeInto(dir, 'klaud/lock', 'main'));
    expect(result).toEqual({ ok: false, reason: 'dirty', files: ['lock.json'], untracked: true });
    expect(sh(dir, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(path.join(dir, 'lock.json'), 'utf8')).toBe('made here\n');
  });
});
