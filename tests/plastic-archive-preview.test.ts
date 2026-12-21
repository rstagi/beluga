import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm, verb } from './fake-cm.js';

/**
 * B2-85: a Plastic task gets what a git worktree has. Archive lists its files not checked in and its changesets not merged
 * (one cm read each, kept while its numbers stay the same); Delete names the changesets the task would leave unmerged;
 * History finds the changesets that touched a path.
 */

vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { plasticLog } = await import('../src/workspaces/history-plastic.js');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REP = 'Cloud Repositories/game@team@example.com';
const END = '~~cs-end~~';

/** A fake server: changesets per branch (id → comment), branches merged up, and pending files per folder. */
async function project() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-b285-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
  const server = { changesets: new Map<string, Array<[number, string]>>(), merged: new Set<string>(), pending: new Map<string, string[]>() };
  const on = new Map<string, string>();
  const { cm, calls } = fakeCm((args, cwd) => {
    if (args[0] === 'status' && args[1] === '--header') return `${cwd === root ? '/main' : on.get(cwd)}@${REP} (cs:7 - head)\n`;
    if (args[0] === 'status') return (server.pending.get(cwd) ?? []).map((f) => `CH ${path.join(cwd, f)} False NO_MERGES`).join('\n');
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    if (args[0] === 'switch') on.set(cwd, args[1]!.replace(/^br:/, ''));
    if (args[0] === 'diff' && args.includes('--integration')) return server.merged.has(args[1]!.replace(/^br:/, '')) ? '' : 'Main.cs\n';
    if (args[0] === 'find' && args[1] === 'changeset') {
      const sets = server.changesets.get(/branch='([^']+)'/.exec(args[2] ?? '')?.[1] ?? '') ?? [];
      return args.some((a) => a.includes('{comment}')) ? sets.map(([id, c]) => `${id}#${c}${END}`).join('\n') : sets.map(([id]) => id).join('\n');
    }
    return '';
  });
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  const id = mgr.list.find((p) => p.root === root)!.id;
  /** The cm calls a step made. */
  const during = async <T>(step: () => Promise<T>): Promise<{ value: T; made: string[] }> => {
    const from = calls.length;
    const value = await step();
    return { value, made: calls.slice(from).map((c) => verb(c)) };
  };
  return { mgr, id, server, during };
}

describe('archiving a Plastic task', () => {
  it('lists its files not checked in and its changesets not merged, and reads cm again only when its numbers change', async () => {
    const { mgr, id, server, during } = await project();
    const task = await mgr.createWorktree(id, 'coins');
    server.pending.set(task.path, ['scripts/hud.gd', 'scenes/main.tscn']);
    server.changesets.set(task.branch!, [
      [12, 'Count coins in the HUD\nand more'],
      [11, 'Add the coin scene'],
    ]);
    await mgr.checkPlastic(id);
    await mgr.refresh();
    expect(mgr.find(task.id)!.status).toMatchObject({ changed: 2, ahead: 2 });

    const { value: plan } = await during(() => mgr.archivePlan(task.id));
    expect(plan?.pending).toEqual({ files: ['scripts/hud.gd', 'scenes/main.tscn'], count: 2 });
    expect(plan?.unlanded).toEqual({ into: '/main', comments: ['Count coins in the HUD', 'Add the coin scene'], count: 2 });

    // Asked again with the same numbers (the dialog, the Worktrees view): no cm call.
    expect((await during(() => mgr.archivePlan(task.id))).made).toEqual([]);

    // Merged in Plastic by a teammate: nothing left to list.
    server.merged.add(task.branch!);
    server.pending.delete(task.path);
    await mgr.checkPlastic(id);
    await mgr.refresh();
    const after = await mgr.archivePlan(task.id);
    expect(after?.pending).toBeUndefined();
    expect(after?.unlanded).toBeUndefined();
  });

  it('with nothing to lose asks cm nothing and lists nothing', async () => {
    const { mgr, id, during } = await project();
    const task = await mgr.createWorktree(id, 'idle');
    await mgr.checkPlastic(id);
    await mgr.refresh();
    const { value: plan, made } = await during(() => mgr.archivePlan(task.id));
    expect(made).toEqual([]);
    expect(plan).toMatchObject({ dropBytes: 0 });
    expect(plan?.pending).toBeUndefined();
    expect(plan?.unlanded).toBeUndefined();
  });
});

describe('deleting an archived Plastic task', () => {
  it('names the changesets it would leave unmerged, and nothing once they are merged', async () => {
    const { mgr, id, server } = await project();
    const task = await mgr.createWorktree(id, 'coins');
    server.changesets.set(task.branch!, [[12, 'Count coins in the HUD']]);
    await mgr.checkPlastic(id);
    await mgr.refresh();
    await mgr.archive(task.id);
    expect(mgr.find(task.id)!.archived).toBe(true);

    const plan = await mgr.deletePlan(task.id);
    expect(plan).toEqual({ branch: task.branch, into: '/main', unpushed: 1, subjects: ['Count coins in the HUD'], plastic: true });

    server.merged.add(task.branch!);
    expect(await mgr.deletePlan(task.id)).toBeUndefined();
  });
});

describe('History on Plastic', () => {
  it('a path shows only the changesets that touched it, on the chosen branch, and an unknown path says how to type one', async () => {
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'history') {
        if (args[1] !== 'scripts/player.gd') throw new Error(`The item ${args[1]} does not exist in the workspace.`);
        return '1\n7\n60\n7\n';
      }
      if (args[0] === 'find') return `60#2026-12-01T10:00:00#a@example.com#/main#59#Speed B${END}\n1#2026-11-01T10:00:00#a@example.com#/main#0#Skeleton${END}`;
      return '';
    });
    const at = { dir: '/w/game', root: '/w/game' };
    const page = await plasticLog(cm, at, { path: './scripts\\player.gd/', branch: '/main' });
    expect(page.commits.map((c) => c.hash)).toEqual(['60', '1']);
    expect(calls.find((c) => c.args[0] === 'history')!.args[1]).toBe('scripts/player.gd');
    const query = calls.find((c) => c.args[0] === 'find')!.args[2]!;
    expect(query).toMatch(/^where \(changesetid=60 or changesetid=7 or changesetid=1\) and branch='\/main' order by/);

    await expect(plasticLog(cm, at, { path: 'nothere.gd' })).rejects.toThrow(/no file or folder nothere\.gd here/);
    // Never an option in cm's arguments.
    await expect(plasticLog(cm, at, { path: '--help' })).rejects.toThrow(/no file or folder/);
  });
});
