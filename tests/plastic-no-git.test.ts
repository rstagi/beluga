import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Every start of `git`, by any way a process is started: a Plastic project must never make one (B2-98). */
const gitCalls = vi.hoisted(() => [] as string[][]);
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const guard = <F extends (...a: never[]) => unknown>(fn: F): F =>
    ((file: string, ...rest: unknown[]) => {
      if (/^git(\.exe)?$/i.test(path.basename(String(file)))) {
        gitCalls.push(Array.isArray(rest[0]) ? (rest[0] as string[]) : []);
        throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
      }
      return (fn as unknown as (...a: unknown[]) => unknown)(file, ...rest);
    }) as unknown as F;
  return { ...real, execFile: guard(real.execFile), execFileSync: guard(real.execFileSync), spawn: guard(real.spawn), spawnSync: guard(real.spawnSync) };
});

import { NO_GIT_FOR_WORKTREES, WorkspaceManager } from '../src/workspaces/manager.js';
import { mergedByGit } from '../src/core/merge-counter.js';
import { diffHow } from '../src/core/plans/prompt.js';
import { scanEnvFiles } from '../src/workspaces/env.js';
import { status } from '../src/workspaces/git.js';
import { NO_DIFF_TOOL, writeTaskPatch } from '../src/workspaces/plastic-tasks.js';
import { ensureScratch } from '../src/workspaces/scratch.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm } from './fake-cm.js';

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  gitCalls.length = 0;
});

describe('a Plastic project on a computer with no git (B2-98)', () => {
  const lab = async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-no-git-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    writeFileSync(path.join(root, '.env'), 'KEY=1\n');
    const fake = fakeCm((args) => {
      if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:7 - head)\n`;
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'find' && args[1] === 'changeset' && /beluga-jump/.test(args[2]!)) return '8\n';
      if (args[0] === 'diff' && args.includes('--integration')) return 'jump.gd\n';
      return '';
    });
    const mgr = new WorkspaceManager(new WorkspaceStore(path.join(base, 'home')));
    mgr.cm = fake.cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    mgr.plasticClone = { ...mgr.plasticClone, can: async () => ({ ok: false }) };
    mgr.addProject(root);
    await mgr.refresh();
    return { mgr, root, project: () => mgr.list.find((p) => p.root === root)! };
  };

  it('adding it, a task, its status, a merge, an archive and a restore never start git', async () => {
    const { mgr, project } = await lab();
    expect(project().plastic?.native).toBe(true);
    const task = await mgr.createWorktree(project().id, 'Jump');
    writeFileSync(path.join(task.path, 'jump.gd'), 'extends Node\n');
    await mgr.refresh();
    await mgr.checkPlastic(project().id);
    expect((await mgr.merge(task.id)).ok).toBe(true);
    await mgr.archive(task.id);
    await mgr.restore(task.id);
    await mgr.refresh();
    // The agent's scratch folder, and the env files a new task gets, are found without git too.
    expect(await ensureScratch(task.path)).toBeDefined();
    expect(await scanEnvFiles(project().root)).toEqual(['.env']);
    expect(gitCalls).toEqual([]);
  });

  it('an agent review with no diff tool for cm says what to install, and writes no patch of cm’s notice', async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-no-diff-')));
    dirs.push(dir);
    const cm = async (): Promise<string> => 'Diff not found, please download it from:\nhttp://gnuwin32.sourceforge.net/packages/diffutils.htm\n';
    await expect(writeTaskPatch(cm, dir, '/main/beluga-jump')).rejects.toThrow(NO_DIFF_TOOL);
    expect(NO_DIFF_TOOL).toMatch(/Git for Windows/);
  });

  it('a plan on Plastic tells its agents to read changes with cm, and the folder’s status and merge count start no git', async () => {
    expect(diffHow('/main/beluga-plan-hud')).not.toMatch(/git diff/);
    expect(diffHow('/main/beluga-plan-hud')).toMatch(/cm (diff|patch)/);
    expect(diffHow('plan/hud')).toMatch(/git diff plan\/hud/);
    const { root } = await lab();
    await expect(status(root)).rejects.toThrow();
    expect(await mergedByGit(root, '/main/beluga-jump', ['/main'])).toBe(false);
    expect(gitCalls).toEqual([]);
  });

  it('Tasks use › Git worktrees says git is needed, and the project stays on Plastic', async () => {
    const { mgr, project } = await lab();
    // With a task open too: "git isn't installed" comes first, never "delete its tasks first" (seen on the lab, B2-116).
    await mgr.createWorktree(project().id, 'Jump');
    await expect(mgr.setTasksUse(project().id, 'git')).rejects.toThrow(NO_GIT_FOR_WORKTREES);
    expect(project().plastic?.native).toBe(true);
    expect(NO_GIT_FOR_WORKTREES).toMatch(/Install it/);
    // The one start of git is the question "is there a git?".
    expect(gitCalls).toEqual([['--version']]);
  });
});
