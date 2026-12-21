import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCommitAppend } from '../src/agent/prompt.js';
import { isSyncMainCommand, mergeIntoMainPrompt } from '../src/agent/sync-main.js';
import { addedLine, pickCopy } from '../src/shared/copy-choice.js';
import { isMainCheckout } from '../src/workspaces/discovery.js';
import { git, gitEnv, listWorktrees, mainCheckout, setSideGits } from '../src/workspaces/git.js';
import { gitIgnoresOf, moveGitOut, setUpSideGit } from '../src/workspaces/side-git.js';

/** Git kept outside a Plastic workspace: nothing is written into it, and git still works there. */

let base: string;
let root: string;
let gitDir: string;
const IGNORE_CONF = 'Library\r\n# Unity\r\n^.*\\.tmp$\r\nTemp/\r\n';

beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'side-git-')));
  root = path.join(base, 'game');
  gitDir = path.join(base, 'beluga', 'git', 'abc');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  mkdirSync(path.join(root, 'Library'));
  mkdirSync(path.join(root, 'Assets'));
  writeFileSync(path.join(root, '.plastic', 'plastic.workspace'), 'game\n');
  writeFileSync(path.join(root, 'ignore.conf'), IGNORE_CONF);
  writeFileSync(path.join(root, 'Library', 'cache.bin'), 'cache');
  writeFileSync(path.join(root, 'Assets', 'Main.cs'), 'class Main {}\n');
  for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(process.env, { [`GIT_${who}_NAME`]: 'T', [`GIT_${who}_EMAIL`]: 't@example.com' });
  await setUpSideGit(root, gitDir);
  setSideGits({ [root]: gitDir });
});
afterAll(() => {
  setSideGits({});
  rmSync(base, { recursive: true, force: true });
});

describe('side git', () => {
  it('reads Plastic’s ignore rules as git’s, leaving out comments and regular expressions', () => {
    expect(gitIgnoresOf(IGNORE_CONF)).toEqual(['Library', 'Temp/']);
  });

  it('commits the workspace with nothing written into it', () => {
    expect(readdirSync(root).sort()).toEqual(['.plastic', 'Assets', 'Library', 'ignore.conf']);
    expect(readFileSync(path.join(root, 'ignore.conf'), 'utf8')).toBe(IGNORE_CONF);
    expect(execFileSync('git', ['ls-files'], { cwd: root, env: { ...process.env, ...gitEnv(root) } }).toString().trim().split('\n')).toEqual(['Assets/Main.cs', 'ignore.conf']);
  });

  it('reaches git from the project’s folder and below, and is the main checkout of its worktrees', async () => {
    expect(gitEnv(path.join(root, 'Assets'))).toEqual({ GIT_DIR: gitDir, GIT_WORK_TREE: root });
    expect(isMainCheckout(root)).toBe(true);
    expect(await git(path.join(root, 'Assets'), ['status', '--porcelain'])).toBe('');
    const wt = path.join(base, 'wt');
    await git(root, ['worktree', 'add', '-q', '-b', 'task', wt]);
    expect(gitEnv(wt)).toEqual({});
    expect(existsSync(path.join(wt, 'Assets', 'Main.cs'))).toBe(true);
    expect(await mainCheckout(wt)).toBe(root);
  });

  it('never lets Turns run where git is outside the folder', () => {
    const choice = pickCopy('turns', 'yours', undefined, { gitOutside: true });
    expect(choice.turns).toBeUndefined();
    expect(pickCopy('turns', 'yours', undefined).turns).toBe(true);
  });

  it('says on an added row which way tasks work, and that the Plastic workspace stays as it is', () => {
    expect((['instant', 'cached', 'lean', 'full'] as const).map((u) => addedLine(u).way)).toEqual(['instant', 'instant', 'lean', 'full']);
    expect(new Set([addedLine('full').text, addedLine('full', 'side_git').text, addedLine('full', 'plastic').text, addedLine('lean', 'plastic').text]).size).toBe(4);
    expect(pickCopy('auto', 'default', undefined, { gitOutside: true }).gitOutside).toBe(true);
  });

  it('moves git out of a project folder, and its worktree keeps working', async () => {
    const proj = path.join(base, 'old');
    mkdirSync(proj);
    writeFileSync(path.join(proj, 'a.txt'), 'a\n');
    const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...gitEnv(cwd) } }).toString();
    run(proj, 'init', '-q', '-b', 'main');
    run(proj, 'add', '-A');
    run(proj, '-c', 'maintenance.auto=false', 'commit', '-qm', 'start');
    const wt = path.join(base, 'old-wt');
    run(proj, 'worktree', 'add', '-q', '-b', 'task', wt);
    const out = path.join(base, 'beluga', 'git', 'old');
    await moveGitOut(proj, out, [wt]);
    setSideGits({ [root]: gitDir, [proj]: out });
    expect(existsSync(path.join(proj, '.git'))).toBe(false);
    expect(run(wt, 'status', '--porcelain')).toBe('');
    expect(run(proj, 'status', '--porcelain')).toBe('');
    expect(run(wt, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('task');
    expect(await mainCheckout(wt)).toBe(proj);
    // git lists the main checkout by its git folder now: Beluga reads it as the project's folder, never as one more worktree (B2-81).
    expect((await listWorktrees(proj)).map((w) => path.resolve(w.path))).toEqual([proj, wt].map((p) => path.resolve(realpathSync.native(p))));
    setSideGits({ [root]: gitDir });
  });

  it('lets a Plastic sync run name its own side git, and no other repository', () => {
    const scope = { branch: 'main', upstream: 'Plastic /main', plastic: true, sideGit: { gitDir: '/b/git/abc', workTree: '/p/game' } };
    expect(isSyncMainCommand('git --git-dir=/b/git/abc --work-tree=/p/game add src/a.ts', scope)).toBe(true);
    expect(isSyncMainCommand('git --git-dir=/elsewhere --work-tree=/p/game add src/a.ts', scope)).toBe(false);
  });

  it('tells the agent how to reach git and Plastic when it merges into main or commits a task', () => {
    const sideGit = { gitDir: '/b/git/abc', workTree: '/p/game' };
    const plain = mergeIntoMainPrompt({ branch: 'task', mainFolder: '/p/game', conflicts: [] });
    const plastic = mergeIntoMainPrompt({ branch: 'task', mainFolder: '/p/game', conflicts: [], plastic: true, sideGit });
    expect(plain).not.toContain('--git-dir');
    expect(plastic).toContain('git --git-dir=/b/git/abc --work-tree=/p/game');
    expect(plastic).toMatch(/never run cm/i);
    expect(buildCommitAppend(undefined, undefined, undefined, true)).not.toMatch(/pull request yet/);
    expect(buildCommitAppend(undefined, undefined, undefined, true)).toMatch(/Plastic/);
    expect(buildCommitAppend()).toMatch(/pull request yet/);
  });
});
