import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { carrySession } from '../src/agent/session-carry.js';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { type ScratchSweepInput, insideFolder, makeScratchProject, scratchSweep } from '../src/workspaces/scratch-projects.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** `git worktree repair` fails while this is set (a kept project whose worktrees git can't find again). */
let repairFails = false;
vi.mock('../src/workspaces/git.js', async (importOriginal) => {
  const git = await importOriginal<typeof import('../src/workspaces/git.js')>();
  return {
    ...git,
    git: async (cwd: string, args: readonly string[], ...rest: unknown[]) => {
      if (repairFails && args[0] === 'worktree' && args[1] === 'repair') throw new Error('repair failed');
      return (git.git as (...a: unknown[]) => Promise<string>)(cwd, args, ...rest);
    },
  };
});

const tmp = (name: string) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-${name}-`)));

describe('a chat’s session, carried between its folders', () => {
  // Not on Windows: POSIX paths in the fixtures.
  it.skipIf(process.platform === 'win32')('replaces an older copy left where it ran before, never a newer one', () => {
    const config = tmp('cc');
    const file = (dir: string) => path.join(config, 'projects', encodeProjectDir(dir), 'abc-123.jsonl');
    for (const dir of ['/chats/c1', '/wt/fix']) mkdirSync(path.dirname(file(dir)), { recursive: true });
    // It ran in the chat's folder, then in its worktree (the copy there grew), and the worktree merged: back to the chat's folder.
    writeFileSync(file('/chats/c1'), 'turn 1\n');
    writeFileSync(file('/wt/fix'), 'turn 1\nturn 2\nturn 3\n');
    utimesSync(file('/chats/c1'), new Date(1_000_000), new Date(1_000_000));
    expect(carrySession('abc-123', '/wt/fix', '/chats/c1', config)).toBe(true);
    expect(readFileSync(file('/chats/c1'), 'utf8')).toBe('turn 1\nturn 2\nturn 3\n');
    // The one there is newer: it stays.
    writeFileSync(file('/chats/c1'), 'turn 1\nturn 2\nturn 3\nturn 4\n');
    utimesSync(file('/wt/fix'), new Date(1_000_000), new Date(1_000_000));
    expect(carrySession('abc-123', '/wt/fix', '/chats/c1', config)).toBe(true);
    expect(readFileSync(file('/chats/c1'), 'utf8')).toMatch(/turn 4/);
  });
});

describe('the scratch sweep', () => {
  const DAY = 86_400_000;
  const entry = (over: Partial<ScratchSweepInput>): ScratchSweepInput => ({ root: '/s/a', at: 0, lastActive: 0, hasRemote: false, unpushed: false, inScratchHome: true, ...over });

  it('never archives or deletes a folder outside Beluga’s scratch folder', () => {
    expect(scratchSweep([entry({ inScratchHome: false })], 31 * DAY)).toEqual([]);
    expect(scratchSweep([entry({ inScratchHome: false, archivedAt: 0 })], 90 * DAY)).toEqual([]);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch/csv-tool')).toBe(true);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch')).toBe(false);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Projects/app')).toBe(false);
    expect(insideFolder('/Users/k/Beluga/scratch', '/Users/k/Beluga/scratch-other/x')).toBe(false);
  });

  it('never deletes one with worktrees still there: it asks', () => {
    expect(scratchSweep([entry({ archivedAt: 0, inUse: true })], 90 * DAY)).toMatchObject([{ root: '/s/a', act: 'ask' }]);
  });

  it('says once that one has work that isn’t elsewhere: again only when its work changed, or 30 days later', () => {
    const asked = entry({ archivedAt: 0, unpushed: true, work: 'c1' });
    expect(scratchSweep([asked], 90 * DAY)).toEqual([{ root: '/s/a', act: 'ask', work: 'c1' }]);
    // Said at day 90: not at the next sweeps.
    const told = { ...asked, told: { at: 90 * DAY, work: 'c1' } };
    expect(scratchSweep([told], 90 * DAY + 6 * 3_600_000)).toEqual([]);
    expect(scratchSweep([told], 119 * DAY)).toEqual([]);
    // New work in it: said again.
    expect(scratchSweep([{ ...told, work: 'c2' }], 91 * DAY)).toEqual([{ root: '/s/a', act: 'ask', work: 'c2' }]);
    // Left as it was for 30 days more: said again.
    expect(scratchSweep([told], 121 * DAY)).toEqual([{ root: '/s/a', act: 'ask', work: 'c1' }]);
  });

  it('remembers what it said across a restart', () => {
    const store = new WorkspaceStore(path.join(tmp('told'), 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [], scratch: [{ root: '/s/a', at: 1, archivedAt: 2, told: { at: 3, work: 'c1' } }] });
    expect(store.loadConfig().scratch).toEqual([{ root: '/s/a', at: 1, archivedAt: 2, told: { at: 3, work: 'c1' } }]);
  });
});

describe('a new scratch project’s folder', () => {
  it('is never one that is there already, and a failure never deletes one it didn’t make', async () => {
    const parent = tmp('scratch');
    const taken = path.join(parent, 'csv-tool');
    mkdirSync(taken);
    writeFileSync(path.join(taken, 'work.txt'), 'another chat’s work');
    await expect(makeScratchProject(taken, 'csv-tool', 'A CSV tool')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(path.join(taken, 'work.txt'), 'utf8')).toBe('another chat’s work');
    expect(existsSync(path.join(taken, '.git'))).toBe(false);
  });
});

describe('keeping a scratch project', () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

  it('stays a project where it moved to when git can’t repair its worktrees', async () => {
    const base = tmp('keep');
    const root = path.join(base, 'scratch', 'csv-tool');
    mkdirSync(root, { recursive: true });
    sh(root, 'init', '-b', 'main');
    writeFileSync(path.join(root, 'README.md'), '# csv-tool\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-m', 'Start');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [root], hidden: [], scratch: [{ root, at: 1 }] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const project = mgr.list.find((p) => p.root === root)!;
    const wt = await mgr.createWorktree(project.id, 'first');
    const to = path.join(base, 'Projects', 'csv-tool');
    repairFails = true;
    try {
      expect(await mgr.moveProjectFolder(root, to)).toBe(false);
    } finally {
      repairFails = false;
    }
    expect(existsSync(root)).toBe(false);
    expect(mgr.list.some((p) => p.root === realpathSync(to))).toBe(true);
    expect(store.loadConfig().projects).toEqual([realpathSync(to)]);
    expect(store.loadConfig().scratch).toEqual([]);
    expect(mgr.find(wt.id)?.projectRoot).toBe(realpathSync(to));
  });

  /** A kept scratch project, and a rename that says the target is on another disk. */
  const acrossDisks = async () => {
    const base = tmp('keep-disk');
    const root = path.join(base, 'scratch', 'csv-tool');
    mkdirSync(root, { recursive: true });
    sh(root, 'init', '-b', 'main');
    writeFileSync(path.join(root, 'README.md'), '# csv-tool\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-m', 'Start');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [root], hidden: [], scratch: [{ root, at: 1 }] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const to = path.join(base, 'Projects', 'csv-tool');
    const rename = (a: string, b: string) => {
      if (a === root) throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
      renameSync(a, b);
    };
    return { base, root, store, mgr, to, rename };
  };

  it('across disks, a copy cut short leaves nothing behind and the original as it was', async () => {
    const { root, store, mgr, to, rename } = await acrossDisks();
    const copy = (_from: string, into: string) => {
      mkdirSync(into, { recursive: true });
      writeFileSync(path.join(into, 'half.txt'), 'x');
      throw new Error('disk full');
    };
    await expect(mgr.moveProjectFolder(root, to, { rename, copy })).rejects.toThrow('disk full');
    expect(existsSync(to)).toBe(false);
    expect(readdirSync(path.dirname(to))).toEqual([]);
    expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('# csv-tool\n');
    expect(store.loadConfig()).toMatchObject({ projects: [root] });
    expect(store.loadConfig().moving).toBeUndefined();
  });

  it('across disks, the original goes only once the copy is complete and its place is saved', async () => {
    const { root, store, mgr, to, rename } = await acrossDisks();
    expect(await mgr.moveProjectFolder(root, to, { rename })).toBe(true);
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(path.join(to, 'README.md'), 'utf8')).toBe('# csv-tool\n');
    expect(readdirSync(path.dirname(to))).toEqual(['csv-tool']);
    expect(store.loadConfig()).toMatchObject({ projects: [realpathSync(to)] });
    expect(store.loadConfig().moving).toBeUndefined();
  });

  it('a move a quit cut short is undone on the next start, or finished once its new place was saved', async () => {
    // Cut short while copying: the hidden copy goes, the original stays.
    const a = await acrossDisks();
    const tmpDir = path.join(path.dirname(a.to), '.csv-tool.beluga-moving');
    mkdirSync(tmpDir, { recursive: true });
    writeFileSync(path.join(tmpDir, 'half.txt'), 'x');
    a.store.saveConfig({ ...a.store.loadConfig(), moving: { from: a.root, to: a.to, tmp: tmpDir } });
    new WorkspaceManager(a.store);
    expect(existsSync(tmpDir)).toBe(false);
    expect(existsSync(path.join(a.root, 'README.md'))).toBe(true);
    expect(a.store.loadConfig().moving).toBeUndefined();
    // Copied in full, but its new place never saved: the copy goes, the original stays.
    const b = await acrossDisks();
    cpSync(b.root, b.to, { recursive: true });
    b.store.saveConfig({ ...b.store.loadConfig(), moving: { from: b.root, to: b.to, tmp: path.join(path.dirname(b.to), '.csv-tool.beluga-moving') } });
    new WorkspaceManager(b.store);
    expect(existsSync(b.to)).toBe(false);
    expect(existsSync(path.join(b.root, 'README.md'))).toBe(true);
    // Saved at its new place: the move is finished, the original goes.
    const c = await acrossDisks();
    cpSync(c.root, c.to, { recursive: true });
    c.store.saveConfig({ ...c.store.loadConfig(), projects: [realpathSync(c.to)], moving: { from: c.root, to: c.to, tmp: path.join(path.dirname(c.to), '.csv-tool.beluga-moving') } });
    new WorkspaceManager(c.store);
    expect(existsSync(c.root)).toBe(false);
    expect(existsSync(path.join(c.to, 'README.md'))).toBe(true);
    expect(c.store.loadConfig().moving).toBeUndefined();
  });
});
