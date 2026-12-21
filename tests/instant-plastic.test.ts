import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';
import { addInstantWorktree } from '../src/workspaces/instant-worktree.js';

/**
 * A Plastic project (a Plastic workspace that is also a local git repo) on a Dev Drive.
 * Its instant copies never take Plastic's `.plastic` folder: the copy would be the main folder's
 * workspace again. On Windows off a Dev Drive the same copy is a full one; elsewhere a copy needs
 * a disk that clones (APFS, btrfs/XFS), so it is skipped on one that doesn't.
 */

const probe = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-plastic-probe-')));
const copies = process.platform === 'win32' || (await canClone(probe, path.join(probe, 'home', 'workspaces'))).ok;
rmSync(probe, { recursive: true, force: true });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
let base: string;
let root: string;
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

/** Made once and copied for each test: git on Windows takes a tenth of a second a call. */
let template: string;
beforeAll(() => {
  template = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-plastic-tpl-')));
  git(template, 'init', '-q', '-b', 'main');
  git(template, 'config', 'user.email', 't@example.com');
  git(template, 'config', 'user.name', 'T');
  git(template, 'config', 'maintenance.auto', 'false');
  // git ignores Plastic's folder there.
  write(template, '.gitignore', '.plastic/\nLibrary/\n');
  write(template, 'Assets/Player.cs', 'class Player {}\n');
  git(template, 'add', '-A');
  git(template, 'commit', '-q', '-m', 'game');
  write(template, '.plastic/plastic.workspace', 'game\n00000000-0000-0000-0000-000000000000\n');
  write(template, 'Library/ArtifactDB', 'cache\n');
});
afterAll(() => rmSync(template, { recursive: true, force: true }));

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-plastic-')));
  root = path.join(base, 'game');
  cpSync(template, root, { recursive: true });
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('instant copies of a Plastic project', () => {
  it('can be made on a Dev Drive like a git project’s', async () => {
    expect(await canClone(root, path.join(base, 'workspaces'), 'win32', async () => true)).toEqual({ ok: true });
  });

  it.skipIf(!copies)('leave Plastic’s workspace behind, keep the caches, and land in main through git', async () => {
    const dir = path.join(base, 'workspaces', 'task');
    mkdirSync(path.dirname(dir), { recursive: true });
    const made = await addInstantWorktree({ repo: root, dir, add: ['-b', 'beluga/task', dir, 'main'], newBranch: 'beluga/task', source: root, exact: false });
    expect(made.made).toBe(true);
    expect(existsSync(path.join(dir, '.plastic'))).toBe(false);
    expect(readFileSync(path.join(dir, 'Library', 'ArtifactDB'), 'utf8')).toBe('cache\n');
    // The agent's change is the task branch's; merged, it's main's, which Beluga checks in to Plastic.
    write(dir, 'Assets/Player.cs', 'class Player { jump() {} }\n');
    git(dir, 'commit', '-q', '-am', 'jump');
    git(root, 'merge', '-q', '--ff-only', 'beluga/task');
    expect(readFileSync(path.join(root, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player { jump() {} }\n');
    expect(existsSync(path.join(root, '.plastic', 'plastic.workspace'))).toBe(true);
  });

  it.skipIf(!copies)('leave it behind in an exact copy too', async () => {
    const dir = path.join(base, 'workspaces', 'fork');
    mkdirSync(path.dirname(dir), { recursive: true });
    const made = await addInstantWorktree({ repo: root, dir, add: ['-b', 'beluga/fork', dir, 'main'], newBranch: 'beluga/fork', source: root, exact: true });
    expect(made.made).toBe(true);
    expect(existsSync(path.join(dir, '.plastic'))).toBe(false);
    expect(existsSync(path.join(dir, 'Library', 'ArtifactDB'))).toBe(true);
  });
});
