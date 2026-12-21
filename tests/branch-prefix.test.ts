import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { branchState, onPlastic } from '../src/core/branch-state.js';
import { prefsFrom } from '../src/core/store.js';
import { PrefsPatch } from '../src/ipc/api.js';
import { BRANCH_PREFIX_RE, Settings } from '../src/shared/settings-schema.js';
import { isOwnBranch, WorkspaceManager } from '../src/workspaces/manager.js';
import { plasticPrefix } from '../src/shared/naming.js';
import { reviewBranchName } from '../src/workspaces/plastic.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** What new worktrees' branches start with is yours to pick (Settings › Workspaces), beluga/ until you do. */

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

/** A git project (`plastic`: in a Plastic workspace too, with no git remote), as the project list sees it. */
async function manager(plastic = false): Promise<{ mgr: WorkspaceManager; root: string; id: string }> {
  const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-prefix-'));
  const root = path.join(base, 'code', 'app');
  mkdirSync(root, { recursive: true });
  sh(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'a.txt'), 'a\n');
  sh(root, 'add', '.');
  // Who commits, and no background gc after: git on Windows takes a tenth of a second a call.
  sh(root, '-c', 'user.email=t@t', '-c', 'user.name=Tess', '-c', 'maintenance.auto=false', 'commit', '-qm', 'init');
  if (plastic) mkdirSync(path.join(root, '.plastic'));
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  await mgr.refresh();
  return { mgr, root, id: mgr.list.find((p) => p.root)!.id };
}

describe('branch prefix', () => {
  it('is beluga/ by default, and a bad saved one falls back to it', () => {
    expect(prefsFrom(Settings.parse({})).branchPrefix).toBe('beluga/');
    expect(Settings.parse({ branchPrefix: '../x' }).branchPrefix).toBe('beluga/');
    expect(Settings.parse({ branchPrefix: '' }).branchPrefix).toBe('');
  });

  it('takes what git would, and nothing else', () => {
    for (const ok of ['', 'kayra/', 'feat/', 'kayra-', 'team/kayra/', 'k.u/']) expect(BRANCH_PREFIX_RE.test(ok), ok).toBe(true);
    for (const bad of ['/x', '-x', '.x', 'a..b', 'a//b', 'a/.b', 'a b', 'a~', 'a:b', 'x'.repeat(41)]) expect(BRANCH_PREFIX_RE.test(bad), bad).toBe(false);
    expect(PrefsPatch.safeParse({ branchPrefix: 'a b' }).success).toBe(false);
  });

  it('new branches use the prefix you chose', async () => {
    const { mgr, root } = await manager();
    expect(await mgr.freeBranchName(root, 'Fix login')).toBe('beluga/fix-login');
    // A task's key and title keep beluga/ on git (on Plastic they don't, below).
    expect(await mgr.freeBranchName(root, 'ABC-3 Name worktrees')).toBe('beluga/abc-3-name-worktrees');
    mgr.branchPrefix = () => 'kayra/';
    expect(await mgr.freeBranchName(root, 'Fix login')).toBe('kayra/fix-login');
    mgr.branchPrefix = () => '';
    sh(root, 'branch', 'fix-login');
    expect(await mgr.freeBranchName(root, 'Fix login')).toBe('fix-login-2');
  });

  it('a Plastic child branch has no beluga prefix, and a prefix you chose is one level; git keeps beluga/', async () => {
    const { mgr, root } = await manager(true);
    const branch = await mgr.freeBranchName(root, 'ABC-3 Name worktrees');
    expect(branch).toBe('abc-3-name-worktrees');
    expect(reviewBranchName('/main', branch)).toBe(`/main/${branch}`);
    mgr.branchPrefix = () => 'team/alex/';
    expect(await mgr.freeBranchName(root, 'Fix login')).toBe('team-alex-fix-login');
    expect(plasticPrefix('alex-')).toBe('alex-');
  });

  it('a project with a git remote and a .plastic folder keeps git’s names, and is never offered a Plastic review', () => {
    const w: Workspace = { id: 'w1', projectRoot: '/r', projectId: 'p1', name: 'w', path: '/r/w', kind: 'worktree', createdAt: 0, branch: 'beluga/fix-login', base: 'main', external: false, status: { changed: 0, ahead: 2, behind: 0 } };
    // main tracks a git host that isn't GitHub. The naming fields and new branches' prefix ask onPlastic too.
    const project: Project = { id: 'p1', name: 'app', root: '/r', base: 'main', workspaces: [w], sync: { branch: 'main', upstream: 'origin/main', local: true, ahead: 0, behind: 0, onDefault: true, dirty: 0 }, plastic: { toCheckIn: 0, branch: '/main' } };
    expect(onPlastic(project)).toBe(false);
    expect(branchState({ projects: [project], gh: true, prs: {}, conflicts: {} }, w)!.steps.map((s) => s.id)).not.toContain('plastic_review');
    expect(onPlastic({ plastic: project.plastic })).toBe(true);
  });

  it("renaming a worktree only renames Beluga's own branch", () => {
    expect(isOwnBranch('beluga/quick', 'quick', 'kayra/')).toBe(true);
    expect(isOwnBranch('klaud/quick', 'quick', '')).toBe(true);
    expect(isOwnBranch('kayra/quick', 'quick', 'kayra/')).toBe(true);
    expect(isOwnBranch('quick', 'quick', '')).toBe(true);
    expect(isOwnBranch('quick-2', 'quick', '')).toBe(true);
    expect(isOwnBranch('feature-x', 'quick', '')).toBe(false);
    expect(isOwnBranch('kayra-quick', 'quick', 'kayra-')).toBe(true);
    expect(isOwnBranch('kayra-other', 'quick', 'kayra-')).toBe(false);
  });
});
