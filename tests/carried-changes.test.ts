import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCommitAppend } from '../src/agent/prompt.js';
import { CARRY_MAX_FILES, checkCarrySize } from '../src/workspaces/carried.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm } from './fake-cm.js';

/**
 * B2-57: a task started with a workspace's local changes has them as local changes of its own.
 * They are never committed or checked in on their own account; the ones the task changes are.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (name: string): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-carried-${name}-`)));
  dirs.push(d);
  return d;
};
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trimEnd();
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const read = (dir: string, rel: string): string => readFileSync(path.join(dir, rel), 'utf8');

describe('a git task started with the main folder’s local changes', () => {
  async function project() {
    const base = tmp('git');
    const dir = path.join(base, 'code', 'app');
    mkdirSync(dir, { recursive: true });
    sh(dir, 'init', '-q', '-b', 'main');
    sh(dir, 'config', 'user.email', 't@t');
    sh(dir, 'config', 'user.name', 'Tess');
    sh(dir, 'config', 'core.autocrlf', 'false');
    write(dir, '.gitignore', 'ignored.log\n');
    for (const f of ['a.txt', 'b.txt', 'gone.txt', 'old.txt']) write(dir, f, `${f} one\ntwo\nthree\n`);
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-qm', 'init');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    const manager = new WorkspaceManager(store);
    await manager.refresh();
    return { dir, manager, id: manager.list.find((p) => p.root)!.id };
  }

  /** Local work of every kind in the main folder: staged, not staged, new, deleted, moved, a secret and an ignored file. */
  function dirty(dir: string): void {
    write(dir, 'a.txt', 'a.txt ONE\ntwo\nthree\n');
    sh(dir, 'add', 'a.txt');
    write(dir, 'b.txt', 'b.txt one\ntwo\nTHREE\n');
    write(dir, 'sub/new.txt', 'new\n');
    rmSync(path.join(dir, 'gone.txt'));
    sh(dir, 'mv', 'old.txt', 'moved.txt');
    write(dir, 'server.pem', 'KEY\n');
    write(dir, 'ignored.log', 'log\n');
  }

  it('they arrive as uncommitted work, the main folder is untouched, and no secret or ignored file comes', async () => {
    const { dir, manager, id } = await project();
    dirty(dir);
    const before = sh(dir, 'status', '--porcelain');
    const carry = await manager.prepareCarry(id);
    expect([...carry.paths].sort()).toEqual(['a.txt', 'b.txt', 'gone.txt', 'moved.txt', 'old.txt', 'sub/new.txt']);
    expect(carry.skipped).toEqual(['server.pem']);
    const ws = await manager.createWorktree(id, 'the task', 'main');
    const files = await carry.lay(ws.id);
    expect(files).toHaveLength(6);

    expect(read(ws.path, 'a.txt')).toBe('a.txt ONE\ntwo\nthree\n');
    expect(read(ws.path, 'b.txt')).toBe('b.txt one\ntwo\nTHREE\n');
    expect(read(ws.path, 'sub/new.txt')).toBe('new\n');
    expect(read(ws.path, 'moved.txt')).toBe('old.txt one\ntwo\nthree\n');
    expect(existsSync(path.join(ws.path, 'gone.txt'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'old.txt'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'server.pem'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'ignored.log'))).toBe(false);
    // Local changes, not a commit: nothing on the branch, nothing staged.
    expect(sh(ws.path, 'rev-list', '--count', 'main..HEAD')).toBe('0');
    expect(sh(ws.path, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(dir, 'status', '--porcelain')).toBe(before);
    expect(sh(dir, 'for-each-ref', 'refs/beluga/fork')).toBe('');
    // Its numbers: none of it is the task's own unfinished work.
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 0, carried: 6 });
  });

  it('Beluga’s commits leave them out, a merge is not blocked by them, and one the task changes goes in whole', async () => {
    const { dir, manager, id } = await project();
    write(dir, 'a.txt', 'a.txt ONE\ntwo\nthree\n');
    write(dir, 'sub/new.txt', 'new\n');
    const carry = await manager.prepareCarry(id);
    const ws = await manager.createWorktree(id, 'the task', 'main');
    await carry.lay(ws.id);

    // Only carried files: nothing to commit.
    expect(await manager.commitAll(ws.id, 'nothing')).toBe(false);
    write(ws.path, 'own.txt', 'mine\n');
    await manager.refresh();
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 1, carried: 2 });
    expect(await manager.commitAll(ws.id, 'The task’s work')).toBe(true);
    expect(sh(ws.path, 'show', '--name-only', '--format=', 'HEAD')).toBe('own.txt');
    expect(sh(ws.path, 'status', '--porcelain').split('\n').sort()).toEqual([' M a.txt', '?? sub/']);
    expect((await manager.review(ws.id)).files.map((f) => [f.path, f.carried]).sort()).toEqual([['a.txt', 'local'], ['own.txt', undefined], ['sub/new.txt', 'local']]);
    expect((await manager.mergePreview(ws.id)).uncommitted).toBe(0);

    // The task needs a.txt after all: it goes in whole, with what it came with.
    write(ws.path, 'a.txt', 'a.txt ONE\ntwo\nthree\nfour\n');
    expect(await manager.land(ws.id, 'Use a.txt')).toMatchObject({ ok: false, reason: 'dirty', files: ['a.txt'] });
    expect(sh(ws.path, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(sh(ws.path, 'show', 'HEAD:a.txt')).toBe('a.txt ONE\ntwo\nthree\nfour');
    expect((await manager.review(ws.id)).files.find((f) => f.path === 'a.txt')?.carried).toBe('taken');
    // What the task never needed is on no commit of its branch.
    expect(sh(ws.path, 'log', '--name-only', '--format=', 'main..HEAD').split('\n').filter(Boolean).sort()).toEqual(['a.txt', 'own.txt']);
    expect(read(ws.path, 'sub/new.txt')).toBe('new\n');
    expect(manager.find(ws.id)?.status).toMatchObject({ changed: 0, carried: 1 });
  });

  it('refuses with the reason before anything is made: an unknown source, changes that don’t apply, too many files', async () => {
    const { dir, manager, id } = await project();
    await expect(manager.prepareCarry(id, 'wt-nope')).rejects.toThrow(/No such workspace/);
    // Another task's local change builds on its own commit: it can't be laid where a new task starts.
    const other = await manager.createWorktree(id, 'other', 'main');
    write(other.path, 'a.txt', 'changed\ntwo\nthree\n');
    sh(other.path, 'commit', '-qam', 'theirs');
    write(other.path, 'a.txt', 'changed again\ntwo\nthree\n');
    const count = manager.list[0]!.workspaces.length;
    await expect(manager.prepareCarry(id, other.id)).rejects.toThrow(/don’t apply where the task starts \(main\).*a\.txt/s);
    expect(manager.list[0]!.workspaces).toHaveLength(count);
    expect(sh(dir, 'for-each-ref', 'refs/beluga/fork')).toBe('');
    // A change that does apply comes from another task as well.
    sh(other.path, 'checkout', '-q', '--', 'a.txt');
    write(other.path, 'b.txt', 'b.txt one\ntwo\n3\n');
    expect((await manager.prepareCarry(id, other.id)).paths).toEqual(['b.txt']);
    expect(() => checkCarrySize(dir, Array.from({ length: CARRY_MAX_FILES + 1 }, (_, i) => `f${i}`))).toThrow(/Too large/);
  });
});

describe('a Plastic task started with the main folder’s pending changes (no git)', () => {
  const REP = 'Cloud Repositories/game@team@example.com';

  it('they arrive as pending, nothing is checked in for them, and check-ins take only what the task changed', async () => {
    const base = tmp('plastic');
    const root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    write(root, 'Main.cs', 'class Main { /* changed here */ }\n');
    write(root, 'Assets/New.cs', 'class New {}\n');
    write(root, '.env', 'KEY=abc\n');
    let taskDir = '';
    let atHead = true;
    let mainMoved = false;
    const line = (dir: string, code: string, rel: string): string => `${code} ${path.join(dir, rel)} False NO_MERGES`;
    // What cm lists as pending in a folder: the main folder's own, and in the task whatever differs from its branch.
    const pendingIn = (cwd: string): string[] => {
      if (cwd === root) return [line(root, 'CH', 'Main.cs'), line(root, 'PR', path.join('Assets', 'New.cs')), line(root, 'LD', 'Gone.cs'), line(root, 'PR', '.env')];
      const here = [];
      if (existsSync(path.join(cwd, 'Main.cs'))) here.push(line(cwd, 'CH', 'Main.cs'));
      if (existsSync(path.join(cwd, 'Assets', 'New.cs'))) here.push(line(cwd, 'PR', path.join('Assets', 'New.cs')));
      if (existsSync(path.join(cwd, 'Own.cs'))) here.push(line(cwd, 'PR', 'Own.cs'));
      if (existsSync(path.join(cwd, '.plastic')) && !existsSync(path.join(cwd, 'Gone.cs'))) here.push(line(cwd, 'LD', 'Gone.cs'));
      return here;
    };
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - ${atHead ? 'head' : 'head:9'})\n` : `/main/beluga-the-task@${REP} (cs:7 - head)\n`;
      if (args[0] === 'status') return ['STATUS 7 game', ...pendingIn(cwd)].join('\n');
      // /main went on to cs:9, where Main.cs changed.
      if (mainMoved && args[0] === 'find' && / limit 1$/.test(args[2] ?? '') && args[2]!.includes("branch='/main'")) return '9\n';
      if (mainMoved && args[0] === 'diff' && args[1] === 'cs:7' && args[2] === 'cs:9') return '"/Main.cs"\n';
      if (args[0] === 'workspace' && args[1] === 'create') {
        taskDir = args[3]!;
        mkdirSync(path.join(taskDir, '.plastic'), { recursive: true });
      }
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    mgr.plasticClone = { can: async () => ({ ok: false }), copy: async () => ({ ok: false }) } as unknown as typeof mgr.plasticClone;
    mgr.addProject(root);
    await mgr.refresh();
    const id = mgr.list.find((p) => p.root === root)!.id;
    const checkins = () => calls.filter((c) => c.args[0] === 'checkin');

    // Behind its branch: its files would be laid over newer ones.
    atHead = false;
    await expect(mgr.prepareCarry(id)).rejects.toThrow(/behind \/main: update it first/);
    atHead = true;

    // A task that keeps its work as pending changes in the main folder never starts with the main folder's: asked for, or the project's default.
    await expect(mgr.prepareCarry(id, undefined, true)).rejects.toThrow(/starts with the main folder’s pending changes already/);
    mgr.setPendingChanges(id, true);
    await expect(mgr.prepareCarry(id)).rejects.toThrow(/starts with the main folder’s pending changes already/);
    expect((await mgr.prepareCarry(id, undefined, false)).paths).toHaveLength(3);
    mgr.setPendingChanges(id, false);

    const carry = await mgr.prepareCarry(id);
    expect([...carry.paths].sort()).toEqual(['Assets/New.cs', 'Gone.cs', 'Main.cs']);
    expect(carry.skipped).toEqual(['.env']);
    const task = await mgr.createWorktree(id, 'the task');
    write(task.path, 'Main.cs', 'class Main {}\n');
    write(task.path, 'Gone.cs', 'class Gone {}\n');
    await carry.lay(task.id);
    expect(read(task.path, 'Main.cs')).toBe('class Main { /* changed here */ }\n');
    expect(read(task.path, 'Assets/New.cs')).toBe('class New {}\n');
    expect(existsSync(path.join(task.path, 'Gone.cs'))).toBe(false);
    expect(existsSync(path.join(task.path, '.env'))).toBe(false);
    expect(checkins()).toHaveLength(0);
    expect(calls.filter((c) => c.cwd === root && !['status', 'branch', 'find', 'workspace', 'diff'].includes(c.args[0]!))).toEqual([]);
    expect(mgr.find(task.id)?.status).toMatchObject({ changed: 0, carried: 3 });

    // Only what came along is pending: nothing is checked in, and a merge is not refused for them.
    expect(await mgr.commitAll(task.id, 'nothing')).toBe(false);
    expect(checkins()).toHaveLength(0);
    expect((await mgr.mergePreview(task.id)).uncommitted).toBe(0);

    // The task's own file goes in by name, never with --all alone.
    write(task.path, 'Own.cs', 'class Own {}\n');
    expect(await mgr.commitAll(task.id, 'Own work')).toBe(true);
    expect(checkins()).toHaveLength(1);
    expect(checkins()[0]!.input?.split('\n')).toEqual([path.join(task.path, 'Own.cs')]);
    rmSync(path.join(task.path, 'Own.cs'));

    // Archive is not refused, and Restore brings the carried files back as they were.
    await mgr.archive(task.id);
    rmSync(task.path, { recursive: true, force: true });
    await mgr.restore(task.id);
    expect(read(task.path, 'Main.cs')).toBe('class Main { /* changed here */ }\n');
    expect(read(task.path, 'Assets/New.cs')).toBe('class New {}\n');

    // The task changes a carried file: it is the task's own now, and goes in whole.
    write(task.path, 'Main.cs', 'class Main { /* changed here, and for the task */ }\n');
    expect(await mgr.commitAll(task.id, 'Main for the task')).toBe(true);
    expect(checkins()[1]!.input?.split('\n')).toEqual([path.join(task.path, 'Main.cs')]);
    expect((await mgr.review(task.id)).files.map((f) => [f.path, f.carried]).sort()).toEqual([['Assets/New.cs', 'local'], ['Gone.cs', 'local'], ['Main.cs', 'taken']]);

    // Another task's pending changes start a task too (B2-102), while their files are the same where the new task starts.
    expect((await mgr.prepareCarry(id, task.id)).paths).toContain('Main.cs');
    mainMoved = true;
    await expect(mgr.prepareCarry(id, task.id)).rejects.toThrow(/Main\.cs is not the same in the-task and on \/main.*fork the-task instead/);
  });
});

describe('solving a Plastic task’s merge conflict while carried files are pending (B2-147)', () => {
  const REP = 'Cloud Repositories/game@team@example.com';

  it('they step out while the merge is brought in and checked in, and come back once nothing else is pending', async () => {
    const base = tmp('plastic-solve');
    const root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    write(root, 'Main.cs', 'class Main { /* changed here */ }\n');
    write(root, 'Assets/New.cs', 'class New {}\n');
    let taskDir = '';
    // The task's branch as the server has it; a folder's pending files are what differs from it.
    const server = new Map<string, string>([['Main.cs', 'class Main {}\n'], ['Gone.cs', 'class Gone {}\n']]);
    const files = ['Main.cs', 'Gone.cs', 'Own.cs', path.join('Assets', 'New.cs')];
    const pendingIn = (cwd: string): string[] => {
      if (cwd === root) return [`CH ${path.join(root, 'Main.cs')} False NO_MERGES`, `PR ${path.join(root, 'Assets', 'New.cs')} False NO_MERGES`, `LD ${path.join(root, 'Gone.cs')} False NO_MERGES`];
      return files.flatMap((rel) => {
        const key = rel.replace(/\\/g, '/');
        const here = existsSync(path.join(cwd, rel)) ? read(cwd, rel) : undefined;
        const code = !server.has(key) ? (here === undefined ? '' : 'PR') : here === undefined ? 'LD' : here !== server.get(key) ? 'CH' : '';
        return code ? [`${code} ${path.join(cwd, rel)} False NO_MERGES`] : [];
      });
    };
    let atCheckin: { readonly main: string; readonly newCs: boolean } | undefined;
    let input: string | undefined;
    const fake = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `/main/beluga-the-task@${REP} (cs:7 - head)\n`;
      if (args[0] === 'status') return ['STATUS 7 game', ...pendingIn(cwd)].join('\n');
      if (args[0] === 'workspace' && args[1] === 'create') {
        taskDir = args[3]!;
        mkdirSync(path.join(taskDir, '.plastic'), { recursive: true });
      }
      if (cwd === taskDir && args[0] === 'undo') {
        for (const a of args[1] === '-' ? (input ?? '').split('\n') : args.slice(1)) {
          const rel = path.relative(taskDir, a).replace(/\\/g, '/');
          if (server.has(rel)) write(taskDir, rel, server.get(rel)!);
        }
      }
      // /main changed Gone.cs, which came along as a delete: the merge brings its newer revision in.
      if (cwd === taskDir && args[0] === 'merge' && args.includes('--merge')) write(taskDir, 'Gone.cs', 'class Gone { /* newer on main */ }\n');
      if (cwd === taskDir && args[0] === 'checkin') {
        atCheckin ??= { main: read(taskDir, 'Main.cs'), newCs: existsSync(path.join(taskDir, 'Assets', 'New.cs')) };
        for (const rel of files) if (existsSync(path.join(taskDir, rel))) server.set(rel.replace(/\\/g, '/'), read(taskDir, rel));
      }
      return '';
    });
    const calls = fake.calls;
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = (cwd, args, stdin) => ((input = stdin), fake.cm(cwd, args, stdin));
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    mgr.plasticClone = { can: async () => ({ ok: false }), copy: async () => ({ ok: false }) } as unknown as typeof mgr.plasticClone;
    mgr.addProject(root);
    await mgr.refresh();
    const id = mgr.list.find((p) => p.root === root)!.id;
    const carry = await mgr.prepareCarry(id);
    const task = await mgr.createWorktree(id, 'the task');
    write(task.path, 'Main.cs', 'class Main {}\n');
    write(task.path, 'Gone.cs', 'class Gone {}\n');
    await carry.lay(task.id);
    write(task.path, 'Own.cs', 'class Own {}\n');

    // Before B2-147 this was refused: "3 local changes that came along are still pending".
    await expect(mgr.bringParentIn(task.id)).resolves.toEqual([]);
    // The check-in before the merge had the task's own work only: the carried files were out of the folder.
    expect(atCheckin).toEqual({ main: 'class Main {}\n', newCs: false });
    expect(server.get('Own.cs')).toBe('class Own {}\n');
    expect(server.get('Main.cs')).toBe('class Main {}\n');
    expect(Object.keys(mgr.find(task.id)?.carriedAside ?? {}).sort()).toEqual(['Assets/New.cs', 'Gone.cs', 'Main.cs']);

    // The agent's solving is not checked in yet: they stay out, so its `cm checkin --all` can't take them.
    write(task.path, 'Own.cs', 'class Own { /* solved */ }\n');
    expect(await mgr.layCarriedBack(task.id)).toBe(false);
    expect(existsSync(path.join(task.path, 'Assets', 'New.cs'))).toBe(false);
    // Checked in: they come back as they came, still local only.
    server.set('Own.cs', 'class Own { /* solved */ }\n');
    server.set('Gone.cs', 'class Gone { /* newer on main */ }\n');
    expect(await mgr.layCarriedBack(task.id)).toBe(true);
    expect(read(task.path, 'Main.cs')).toBe('class Main { /* changed here */ }\n');
    expect(read(task.path, 'Assets/New.cs')).toBe('class New {}\n');
    // The gap: Gone.cs changed in the folder while it was out (the merge brought a newer one). The branch's stays, never the old delete over it.
    expect(read(task.path, 'Gone.cs')).toBe('class Gone { /* newer on main */ }\n');
    expect(mgr.find(task.id)?.carriedAside).toBeUndefined();
    expect(mgr.find(task.id)?.status).toMatchObject({ changed: 0, carried: 2 });
    expect(calls.some((c) => c.args[0] === 'checkin' && c.cwd === root)).toBe(false);
  });
});

describe('what the task’s agent is told', () => {
  const carried = { from: 'the main folder', paths: ['a.txt', 'sub/new.txt'] };

  it('names the carried files and says to commit only what its task needs', () => {
    const git = buildCommitAppend(undefined, undefined, undefined, undefined, undefined, carried);
    expect(git).toContain('- a.txt');
    expect(git).toContain('- sub/new.txt');
    expect(git).toMatch(/commit only the files your task needs/);
    expect(buildCommitAppend()).not.toMatch(/came along/);
  });

  it('a Plastic task is no longer told to check in everything', () => {
    const task = { branch: '/main/beluga-t', into: '/main' };
    const plastic = buildCommitAppend(undefined, undefined, undefined, undefined, task, carried);
    expect(plastic).not.toContain('`cm checkin --all --private -c=');
    expect(plastic).toMatch(/check in only the files your task needs/);
    expect(plastic).toContain('- a.txt');
    expect(buildCommitAppend(undefined, undefined, undefined, undefined, task)).toContain('`cm checkin --all --private -c=');
  });
});
