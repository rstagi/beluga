import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archivedText } from '../src/core/workspace-controller.js';
import { archiveWorktree, restoreWorktree, sweepArchivedLeftovers } from '../src/workspaces/archive.js';
import { deletesSettled, leftoverFolders, trackLeftovers } from '../src/workspaces/others.js';
import { waitFor } from './helpers.js';

// B2-113: on Windows a process with its folder inside a worktree made Archive leave most of the folder behind for good.

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

describe('what an archive could not remove', () => {
  let base: string;
  let repo: string;
  let archives: string;
  let list: string;
  let holder: ChildProcess | undefined;
  const worktree = (name: string): string => {
    const wt = path.join(base, name);
    sh(repo, 'worktree', 'add', '-q', '-b', name, wt);
    put(path.join(wt, 'node_modules', 'pkg', 'index.js'), 'x');
    return wt;
  };

  beforeEach(async () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-leftover-')));
    repo = path.join(base, 'repo');
    archives = path.join(base, 'archives');
    list = path.join(base, 'home', 'leftover-folders.json');
    mkdirSync(repo);
    sh(repo, 'init', '-q', '-b', 'main');
    put(path.join(repo, '.gitignore'), 'node_modules/\n');
    put(path.join(repo, 'package.json'), '{"name":"x"}');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-qm', 'first');
    await trackLeftovers(list);
  });
  afterEach(async () => {
    holder?.kill();
    if (holder && holder.exitCode === null && holder.signalCode === null) await once(holder, 'exit');
    holder = undefined;
    await deletesSettled();
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });

  // Only Windows refuses to rename a folder a process works in: the cause seen there.
  it.skipIf(process.platform !== 'win32')('a folder a process works in goes once the process ends, long paths and all, with no restart', async () => {
    const wt = worktree('held');
    let deep = path.join(wt, 'node_modules');
    while (deep.length < 300) deep = path.join(deep, 'a-rather-long-folder-name');
    put(path.join(deep, 'deep.txt'), 'x');
    // A process working in it (a dev server, a build), up before the archive starts.
    holder = spawn(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000)'], { cwd: path.join(wt, 'node_modules', 'pkg'), stdio: ['ignore', 'pipe', 'ignore'] });
    await once(holder.stdout!, 'data');
    const m = await archiveWorktree({ repo, dir: wt, id: 'held', archivesDir: archives });
    expect(m.leftover).toBe(true);
    expect(m.leftoverBytes).toBeGreaterThan(0);
    expect(archivedText(m)).toMatch(/still on disk/);
    expect(sh(repo, 'worktree', 'list')).not.toContain('held');
    // Recorded, so the next start tries it too.
    expect(JSON.parse(readFileSync(list, 'utf8'))).toEqual([wt]);
    holder.kill();
    await once(holder, 'exit');
    await waitFor(() => !existsSync(wt));
    await waitFor(() => !leftoverFolders().length);
  });

  it('a folder recorded by an earlier run is deleted at the next start; one that is a worktree again is left alone', async () => {
    const left = path.join(base, 'left');
    put(path.join(left, 'packages', 'big.bin'), 'x');
    const back = worktree('back');
    // A Plastic task's workspace made where a leftover was: it has .plastic, no .git.
    const plastic = path.join(base, 'plastic-task');
    put(path.join(plastic, '.plastic', 'plastic.workspace'), 'x');
    put(path.join(plastic, 'player.gd'), 'x');
    writeFileSync(list, JSON.stringify([left, back, plastic]));
    expect(await trackLeftovers(list)).toEqual([]);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(path.join(back, 'package.json'))).toBe(true);
    expect(existsSync(path.join(plastic, 'player.gd'))).toBe(true);
    expect(JSON.parse(readFileSync(list, 'utf8'))).toEqual([]);
  });

  it('old leftovers of an archive go; a folder in use, a worktree, or one with no archive never does', async () => {
    const old = worktree('old');
    await archiveWorktree({ repo, dir: old, id: 'old', archivesDir: archives });
    const used = worktree('used');
    await archiveWorktree({ repo, dir: used, id: 'used', archivesDir: archives });
    await deletesSettled();
    // What Windows left before this fix: the folder without its .git.
    put(path.join(old, 'packages', 'mac', 'target', 'x.bin'), 'x');
    put(path.join(used, 'src', 'a.ts'), 'x');
    const stray = path.join(base, 'stray');
    put(path.join(stray, 'README.md'), 'not Beluga’s');
    expect(await sweepArchivedLeftovers(archives, (dir) => dir === used)).toEqual([old]);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(used)).toBe(true);
    expect(existsSync(stray)).toBe(true);
  });

  it('restore still works over a leftover, and the leftover is set aside', async () => {
    const wt = worktree('again');
    await archiveWorktree({ repo, dir: wt, id: 'again', archivesDir: archives });
    await deletesSettled();
    put(path.join(wt, 'node_modules', 'held.js'), 'x');
    await restoreWorktree({ repo, dir: wt, id: 'again', archivesDir: archives });
    expect(existsSync(path.join(wt, 'package.json'))).toBe(true);
    expect(sh(repo, 'worktree', 'list')).toContain('again');
  });
});
