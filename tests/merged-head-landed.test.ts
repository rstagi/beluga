import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { deletesSettled } from '../src/workspaces/others.js';

// Merge into main squashes a worktree into one commit on main. When that commit took a conflict fix,
// no file on main ever reads as the branch had it, so only Beluga's own mark (mergedHead) says it landed.

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();
const write = (dir: string, file: string, text: string) => writeFileSync(path.join(dir, file), `${text}\n`);
const commitAll = (dir: string, msg: string) => {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-m', msg);
};

let base: string;
let repo: string;
let mgr: WorkspaceManager;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-merged-head-')));
  const origin = path.join(base, 'app.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '-b', 'main');
  write(repo, 'notes.md', 'bottom');
  commitAll(repo, 'init');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-u', 'origin', 'main');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

afterEach(async () => {
  await deletesSettled();
  rmSync(base, { recursive: true, force: true });
});

const statusOf = async (id: string) => {
  await mgr.refresh();
  return mgr.list.flatMap((p) => p.workspaces).find((w) => w.id === id)!.status;
};

describe('Merge into main marks the worktree landed, even when the squash reads unlike the branch', () => {
  it('landed right after the merge; a commit made since counts again', async () => {
    const ws = await mgr.createWorktree(mgr.list.find((p) => p.root)!.id, 'split');
    write(ws.path, 'notes.md', 'bottom from the branch');
    commitAll(ws.path, 'branch work');
    // Main moved on in the same line: the squash needs a conflict fix, so main never has the branch's file.
    write(repo, 'notes.md', 'bottom from main');
    commitAll(repo, 'main work');
    try {
      sh(repo, 'merge', '--squash', `beluga/split`);
    } catch {
      // The conflict this test wants.
    }
    write(repo, 'notes.md', 'bottom from main and the branch');
    commitAll(repo, 'squash split');
    sh(repo, 'push', '-q', 'origin', 'main');
    sh(ws.path, 'fetch', '-q', 'origin');

    expect((await statusOf(ws.id))?.landed).toBeUndefined();
    await mgr.markMerged(ws.id);
    const after = await statusOf(ws.id);
    expect(after).toMatchObject({ ahead: 1, landed: true });
    expect(after?.unpushed).toBeUndefined();

    write(ws.path, 'more.md', 'new since the merge');
    commitAll(ws.path, 'after the merge');
    const later = await statusOf(ws.id);
    expect(later?.landed).toBeUndefined();
    expect(later?.unpushed).toBe(1);
  });
});
