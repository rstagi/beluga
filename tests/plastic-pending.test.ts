import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLASTIC_PENDING_REASON, denyReason, runsTaskCm } from '../src/agent/policy.js';
import { buildPlasticTaskAppend } from '../src/agent/prompt.js';
import { branchState } from '../src/core/branch-state.js';
import { landingWords } from '../src/core/land-on-base.js';
import { Store, initialState } from '../src/core/store.js';
import { type WorkspaceController, pendingBackWords } from '../src/core/workspace-controller.js';
import { WorktreeMover } from '../src/core/worktree-move.js';
import { API } from '../src/ipc/api.js';
import { continueOn } from '../src/machines/move.js';
import { POINTS_KEPT, WorkspaceManager } from '../src/workspaces/manager.js';
import { landPending, pendingState } from '../src/workspaces/plastic-pending.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm, verb } from './fake-cm.js';

/**
 * Pending changes mode (docs/plastic.md): a Plastic task with no branch whose work is copied into
 * the main folder as pending changes. Nothing reaches the server unless the owner checks in.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake Plastic: each folder's changeset and pending list (set by the test, as cm status would say it), and the branch's head. */
function plastic() {
  const at = new Map<string, number>();
  const pending = new Map<string, Array<readonly [code: string, rel: string]>>();
  const diffs = new Map<string, string[]>();
  /** Whole cm status lines for a folder, for the ones `pending` can't say (a move). */
  const status = new Map<string, string[]>();
  const server = { head: 7 };
  /** What Plastic has for a file (its full path): cm ls gives its MD5. */
  const kept = new Map<string, string>();
  /** What `cm cat serverpath:/<rel>#cs:…` prints, by rel. */
  const served = new Map<string, string>();
  /** What `cm history` prints for a file, by rel. */
  const history = new Map<string, string[]>();
  const fake = fakeCm((args, cwd) => {
    const cs = at.get(cwd) ?? 7;
    if (args[0] === 'history') return (history.get(path.relative(cwd, args[1]!).split(path.sep).join('/')) ?? []).join('\n');
    if (args[0] === 'cat') return served.get(args[1]!.replace(/^serverpath:\//, '').split('#')[0]!);
    if (args[0] === 'status' && args[1] === '--header') return `/main@${REP} (cs:${cs} - ${cs === server.head ? 'head' : `head:${server.head}`})\n`;
    if (args[0] === 'status') return [...(pending.get(cwd) ?? []).map(([code, rel]) => `${code} ${path.join(cwd, rel)} False NO_MERGES`), ...(status.get(cwd) ?? [])].join('\n');
    if (args[0] === 'workspace' && args[1] === 'create') {
      mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      at.set(args[3]!, server.head);
    }
    if (args[0] === 'ls') {
      const asked = (fake.calls.at(-1)?.input ?? '').split('\n');
      return asked.filter((f) => kept.has(f)).map((f) => `${createHash('md5').update(kept.get(f)!).digest('base64')}|${f}`).join('\n');
    }
    if (args[0] === 'diff') return (diffs.get(`${args[1]} ${args[2]}`) ?? []).join('\n');
    if (args[0] === 'find' && args[1] === 'changeset') return `${server.head}\n`;
    if (args[0] === 'update') at.set(cwd, server.head);
    // cm undo of some files: each back to what Plastic has (`kept`), no longer pending; of everything: nothing pending.
    if (args[0] === 'undo' && args.includes('-')) {
      const undone = (fake.calls.at(-1)?.input ?? '').split('\n');
      for (const f of undone) if (kept.has(f)) writeFileSync(f, kept.get(f)!);
      pending.set(cwd, (pending.get(cwd) ?? []).filter(([, rel]) => !undone.includes(path.join(cwd, rel))));
    } else if (args[0] === 'undo') pending.set(cwd, []);
    // cm remove deletes the file and keeps the delete as a pending change.
    if (args[0] === 'remove') for (const f of (fake.calls.at(-1)?.input ?? '').split('\n')) rmSync(f, { force: true });
    if (args[0] === 'checkin') {
      const sent = (fake.calls.at(-1)?.input ?? '').split('\n');
      pending.set(cwd, (pending.get(cwd) ?? []).filter(([, rel]) => !sent.includes(path.join(cwd, rel))));
      at.set(cwd, ++server.head);
      return `Created changeset cs:${server.head}@br:/main@${REP}\n`;
    }
    return '';
  });
  return { ...fake, at, pending, diffs, status, server, kept, served, history };
}

async function project() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-pending-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
  writeFileSync(path.join(root, 'Enemy.cs'), 'class Enemy {}\n');
  const p = plastic();
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = p.cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  const id = mgr.list.find((x) => x.root === root)!.id;
  /** A task in the mode, its folder holding what the main folder holds. */
  const task = async (name: string) => {
    const ws = await mgr.createWorktree(id, name, undefined, { pendingMode: true });
    for (const f of ['Main.cs', 'Enemy.cs']) writeFileSync(path.join(ws.path, f), readFileSync(path.join(root, f)));
    return ws;
  };
  /** The agent changed a file in its task folder, and cm status there says so. */
  const agentWrites = (dir: string, rel: string, text: string, code = 'CH'): void => {
    writeFileSync(path.join(dir, rel), text);
    p.pending.set(dir, [...(p.pending.get(dir) ?? []).filter(([, r]) => r !== rel), [code, rel]]);
  };
  const live = (wsId: string) => mgr.list.find((x) => x.id === id)!.workspaces.find((w) => w.id === wsId)!;
  const steps = (wsId: string): string[] => branchState({ projects: mgr.list, gh: true, prs: {}, conflicts: {} }, live(wsId))!.steps.map((s) => s.id);
  return { ...p, mgr, root, id, task, agentWrites, live, steps, home: path.join(base, 'home') };
}

const toServer = (calls: ReturnType<typeof plastic>['calls']): string[] => calls.map((c) => verb(c)).filter((v) => /^(checkin|ci|branch|merge|shelve|shelveset|codereview)\b/.test(v));

/** Continue On between two managers, each with its own Beluga home, as the app runs it (machines/move.ts). */
function mover(m: WorkspaceManager, pendingMax?: number) {
  const s = new Store(initialState('room'));
  const publish = (): void => void s.dispatch({ type: 'projects', projects: m.list });
  publish();
  const controller = { manager: m, refresh: async () => (await m.refresh(), publish()), archive: async (id: string) => (await m.archive(id), publish(), true) } as unknown as WorkspaceController;
  const w = new WorktreeMover({ store: s, controller, ...(pendingMax !== undefined ? { pendingMax } : {}) });
  const fns: Record<string, (...a: unknown[]) => unknown> = { 'workspaces.moveCheck': w.check, 'workspaces.movePack': w.packOut, 'workspaces.moveChunk': w.chunk, 'workspaces.moveReceive': w.receive, 'workspaces.moveLand': w.landIn, 'workspaces.moveDone': w.done, 'workspaces.moveUndo': w.undo } as never;
  return { call: async (method: string, ...args: unknown[]) => fns[method]!.apply(w, API[method as keyof typeof API].args.parse(args) as unknown[]) };
}

describe('a Plastic task in pending changes mode', () => {
  it('has no branch, and its work lands in the main folder as pending changes with nothing sent to the server', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    expect(ws.branch).toBeUndefined();
    expect(ws).toMatchObject({ base: '/main', plasticTask: { rep: REP, baseCs: 7, pendingMode: { laid: {} } } });

    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Jump.cs', 'class Jump {}\n', 'PR');
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 2, inMain: 0 } });
    expect(t.steps(ws.id)).toEqual(['land', 'delete']);

    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: true, landed: 2, pending: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { void Jump() {} }\n');
    expect(readFileSync(path.join(t.root, 'Jump.cs'), 'utf8')).toBe('class Jump {}\n');
    expect(toServer(t.calls)).toEqual([]);

    // Plastic lists them as pending in the main folder now: the owner can check in, here or in the Plastic client.
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Jump.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 0, inMain: 2 } });
    expect(t.steps(ws.id)).toEqual(['checkin_pending', 'archive', 'delete']);

    // The owner undoes one of them in the main folder: it waits in the task again, and Put in the Main Folder is back.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    t.pending.set(t.root, [['PR', 'Jump.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 2, pendingMode: { waiting: 1, inMain: 1 } });
    expect(t.steps(ws.id)[0]).toBe('land');
  });

  it('never writes over the owner’s own change: the landing is refused whole and names the file', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');

    const out = await t.mgr.land(ws.id, 'unused');
    expect(out).toEqual({ ok: false, reason: 'dirty', files: ['Main.cs'] });
    expect(landingWords(out, '/main', true)!.text).toContain('Main.cs');
    // Nothing was written, not even the file that didn't clash.
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { /* mine */ }\n');
    expect(readFileSync(path.join(t.root, 'Enemy.cs'), 'utf8')).toBe('class Enemy {}\n');

    // Once the owner's change to that file is out of the way, it lands, and their other file is as they left it.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 2 });
    expect(readFileSync(path.join(t.root, 'Notes.txt'), 'utf8')).toBe('mine\n');
    expect(toServer(t.calls)).toEqual([]);
  });

  it('Put in the Main Folder’s clash with the owner’s own edits is solved: merged into the task’s file, markers where both changed a line (B2-148)', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    const base = 'class Main {\n  int a;\n\n  // between\n\n  int b;\n}\n';
    t.served.set('Main.cs', base);
    t.served.set('Enemy.cs', 'class Enemy {}\n');
    for (const dir of [t.root, ws.path]) writeFileSync(path.join(dir, 'Main.cs'), base);
    // The owner edits the main folder after the task started; the task edits other lines of the same file, and the same line of another.
    writeFileSync(path.join(t.root, 'Main.cs'), base.replace('int a;', 'int a = 1;'));
    writeFileSync(path.join(t.root, 'Enemy.cs'), 'class Enemy { /* mine */ }\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['CH', 'Enemy.cs']]);
    t.agentWrites(ws.path, 'Main.cs', base.replace('int b;', 'int b = 2;'));
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: false, reason: 'dirty', files: ['Main.cs', 'Enemy.cs'] });

    // Resolve: both sides of Main.cs merge by themselves; Enemy.cs gets markers for the agent, and nothing lands while it has them.
    expect(await t.mgr.bringParentIn(ws.id)).toEqual(['Enemy.cs']);
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe('class Main {\n  int a = 1;\n\n  // between\n\n  int b = 2;\n}\n');
    expect(readFileSync(path.join(ws.path, 'Enemy.cs'), 'utf8')).toMatch(/<<<<<<< jump-higher[\s\S]*int hp;[\s\S]*=======[\s\S]*mine[\s\S]*>>>>>>> main folder/);
    expect((await t.mgr.land(ws.id, 'unused')).ok).toBe(false);
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe(base.replace('int a;', 'int a = 1;'));

    // The agent solves it: the landing writes both files over the owner's versions they were merged from.
    writeFileSync(path.join(ws.path, 'Enemy.cs'), 'class Enemy { int hp; /* mine */ }\n');
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 2, pending: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main {\n  int a = 1;\n\n  // between\n\n  int b = 2;\n}\n');
    expect(readFileSync(path.join(t.root, 'Enemy.cs'), 'utf8')).toBe('class Enemy { int hp; /* mine */ }\n');
    expect(toServer(t.calls)).toEqual([]);
  });

  it('a Check brings an idle task’s folder up to its branch, so work that got there another way stops showing as its own (B2-147)', async () => {
    const t = await project();
    const idle = await t.task('Idle one');
    const busy = await t.task('Busy one');
    const settled: string[] = [];
    const settle = vi.spyOn(t.mgr as unknown as { settlePending: (id: string) => Promise<void> }, 'settlePending').mockImplementation(async (id) => void settled.push(id));
    await t.mgr.checkPlastic(t.id, (id) => id === idle.id);
    expect(settled).toEqual([idle.id]);
    // Without anyone to say who is idle (an older caller), nothing is touched.
    settled.length = 0;
    await t.mgr.checkPlastic(t.id);
    expect(settled).toEqual([]);
    expect(busy.id).not.toBe(idle.id);
    settle.mockRestore();
  });

  it('keeps two tasks apart: the second one to change a file is refused, and a later turn of the first still lands', async () => {
    const t = await project();
    const a = await t.task('Jump higher');
    const b = await t.task('Run faster');
    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    expect(await t.mgr.land(a.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    t.pending.set(t.root, [['CH', 'Main.cs']]);

    t.agentWrites(b.path, 'Main.cs', 'class Main { void Run() {} }\n');
    expect(await t.mgr.land(b.id, 'unused')).toEqual({ ok: false, reason: 'dirty', files: ['Main.cs'] });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe('class Main { void Jump() {} }\n');

    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} void Land() {} }\n');
    expect(await t.mgr.land(a.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Land');
  });

  it('a check-in from one task reads the other pending tasks again: their numbers are counted against the main folder (B2-102)', async () => {
    const t = await project();
    const a = await t.task('Jump higher');
    const b = await t.task('Run faster');
    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(b.path, 'Run.cs', 'class Run {}\n', 'PR');
    await t.mgr.land(a.id, 'unused');
    await t.mgr.land(b.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Run.cs']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(b.id).status).toMatchObject({ pendingMode: { waiting: 0, inMain: 1 } });
    // The owner throws B's file away in the main folder, then checks A in: B waits again, with no check asked for.
    rmSync(path.join(t.root, 'Run.cs'));
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    await t.mgr.checkInPending(a.id, 'Jump higher');
    expect(t.live(b.id).status).toMatchObject({ pendingMode: { waiting: 1, inMain: 0 } });
  });

  it('one check-in runs no cm in another task’s folder, and lists the main folder’s pending files a few times, however many tasks there are (B2-111)', async () => {
    const t = await project();
    const a = await t.task('Jump higher');
    const others = [await t.task('Run faster'), await t.task('Swim'), await t.task('Climb')];
    t.agentWrites(a.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    others.forEach((o, i) => t.agentWrites(o.path, `Other${i}.cs`, 'class Other {}\n', 'PR'));
    await t.mgr.land(a.id, 'unused');
    for (const o of others) await t.mgr.land(o.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ...others.map((_, i): [string, string] => ['PR', `Other${i}.cs`])]);
    await t.mgr.refresh();

    const before = t.calls.length;
    expect(await t.mgr.checkInPending(a.id, 'Jump higher')).toMatchObject({ checkedIn: ['Main.cs'] });
    const run = t.calls.slice(before);
    expect(run.filter((c) => others.some((o) => c.cwd === o.path))).toEqual([]);
    const lists = run.filter((c) => c.cwd === t.root && c.args[0] === 'status' && !c.args.includes('--header')).length;
    // Before the check-in, by the check-in, after it, and for what comes into the task's fresh folder.
    expect(lists).toBeLessThanOrEqual(4);
    // The others still count against the main folder as it is now.
    for (const o of others) expect(t.live(o.id).status).toMatchObject({ pendingMode: { waiting: 0, inMain: 1 } });
  });

  it('is done once the owner checks its files in from Beluga, and its folder starts again from the newest changeset', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);

    const out = await t.mgr.checkInPending(ws.id, 'Jump higher');
    expect(out).toEqual({ checkedIn: ['Main.cs'], changeset: 8 });
    const checkin = t.calls.find((c) => c.args[0] === 'checkin')!;
    expect(checkin.cwd).toBe(t.root);
    expect(checkin.input).toBe(path.join(t.root, 'Main.cs'));
    expect(checkin.args).toContain('-c=Jump higher');
    // The owner's own pending file stays pending.
    expect(t.pending.get(t.root)).toEqual([['PR', 'Notes.txt']]);
    expect(t.live(ws.id).status).toMatchObject({ landed: true, changed: 0 });
    expect(t.live(ws.id).plasticTask).toMatchObject({ baseCs: 8, pendingMode: { laid: {}, checkedIn: true } });
    expect(t.steps(ws.id)).toEqual(['archive', 'delete']);
    expect(toServer(t.calls)).toEqual(['checkin -']);
  });

  it('refuses a file that changed on the branch between the two folders, and takes back a change the agent took back', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    // The main folder was updated to cs:9, where a teammate changed Enemy.cs.
    t.server.head = 9;
    t.at.set(t.root, 9);
    t.diffs.set('cs:7 cs:9', ['/Enemy.cs']);
    const laid = {};
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid })).toEqual({ ok: false, reason: 'moved', files: ['Enemy.cs'], newer: 'main' });

    // The agent takes its Enemy.cs change back: only Main.cs lands. Then it takes that back too, and the main folder's file is undone.
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid });
    expect(first).toMatchObject({ ok: true, written: 1, total: 1 });
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    t.pending.set(ws.path, []);
    const second = await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} });
    expect(second).toEqual({ ok: true, written: 1, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11 (B2-82): a file only deleted on disk ("LD") comes back with the next cm update to a newer
  // changeset, so the delete was lost. A file removed through cm ("DE") stays removed.
  it('removes a file the task deleted through cm, a move’s old path too, and only deletes a file Plastic never had', async () => {
    const t = await project();
    const ws = await t.task('Drop the enemy');
    rmSync(path.join(ws.path, 'Enemy.cs'));
    mkdirSync(path.join(ws.path, 'Core'));
    renameSync(path.join(ws.path, 'Main.cs'), path.join(ws.path, 'Core', 'Main.cs'));
    t.pending.set(ws.path, [['DE', 'Enemy.cs']]);
    t.status.set(ws.path, [`CH+MV 100% ${path.join(ws.path, 'Main.cs')} ${path.join(ws.path, 'Core', 'Main.cs')} False NO_MERGES`]);
    const landed = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(landed).toMatchObject({ ok: true, laid: { 'Enemy.cs': 'gone', 'Main.cs': 'gone' } });
    const removed = t.calls.filter((c) => c.cwd === t.root && c.args[0] === 'remove').flatMap((c) => (c.input ?? '').split('\n'));
    expect(removed.sort()).toEqual([path.join(t.root, 'Enemy.cs'), path.join(t.root, 'Main.cs')].sort());
    expect(existsSync(path.join(t.root, 'Core', 'Main.cs'))).toBe(true);
  });

  // Checked with cm 11: a file written back to its old content stays "CH" in cm status, and a new folder is a line of its own.
  it('takes back a file the agent wrote back to what Plastic has, and a new folder once its last file is gone', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    mkdirSync(path.join(ws.path, 'New'));
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.pending.set(ws.path, [...t.pending.get(ws.path)!, ['PR', 'New']]);
    t.agentWrites(ws.path, path.join('New', 'Jump.cs'), 'class Jump {}\n', 'PR');
    const first = await landPending(t.cm, { root: t.root, dir: ws.path, laid: {} });
    expect(first).toMatchObject({ ok: true, total: 2 });
    expect(existsSync(path.join(t.root, 'New', 'Jump.cs'))).toBe(true);
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'New'], ['PR', path.join('New', 'Jump.cs')]]);

    for (const dir of [t.root, ws.path]) t.kept.set(path.join(dir, 'Main.cs'), 'class Main {}\n');
    writeFileSync(path.join(ws.path, 'Main.cs'), 'class Main {}\n');
    rmSync(path.join(ws.path, 'New'), { recursive: true });
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    expect(await landPending(t.cm, { root: t.root, dir: ws.path, laid: first.ok ? first.laid : {} })).toEqual({ ok: true, written: 2, total: 0, laid: {} });
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo' && c.input === path.join(t.root, 'Main.cs'))).toBe(true);
    expect(existsSync(path.join(t.root, 'New'))).toBe(false);
  });

  it('refuses what needs changesets or a branch with a sentence, and archives only once its work is in the main folder', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await expect(t.mgr.rewindPlasticTask(ws.id, 7)).rejects.toThrow(/checks nothing in/);
    await expect(t.mgr.merge(ws.id)).rejects.toThrow(/nothing to merge/);
    await expect(t.mgr.commitAll(ws.id, 'x')).rejects.toThrow(/checks nothing in/);
    await expect(t.mgr.fork(ws.id, 'copy', { atCs: 7 })).rejects.toThrow(/fork the task as it is now/);
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);
    // A rename only changes the label: there is no branch to rename.
    await t.mgr.renameByUser(ws.id, 'Leap');
    expect(t.calls.some((c) => verb(c) === 'branch rename')).toBe(false);

    // A fork is a task in the same mode, with the pending file laid on it.
    const fork = await t.mgr.fork(ws.id, 'copy');
    expect(fork.branch).toBeUndefined();
    expect(fork.plasticTask?.pendingMode).toEqual({ laid: {} });
    expect(readFileSync(path.join(fork.path, 'Main.cs'), 'utf8')).toContain('Jump');

    await t.mgr.land(ws.id, 'unused');
    await t.mgr.archive(ws.id);
    expect(existsSync(ws.path)).toBe(false);
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Jump');
    // Delete takes the folder only: no branch is ever deleted.
    await t.mgr.remove(fork.id);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('archives once its work was put in the main folder, also when the owner changed it there since', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { void Jump() {} /* mine */ }\n');
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ pendingMode: { waiting: 0 } });
    // A later change of the task is waiting again.
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} void Run() {} }\n');
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    await t.mgr.archive(ws.id);
    expect(existsSync(ws.path)).toBe(false);
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('mine');
  });

  it('archives once the owner checked its work in and later changesets changed it, never when it was undone (BF-1)', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    const jump = 'class Main { void Jump() {} }\n';
    t.agentWrites(ws.path, 'Main.cs', jump);
    await t.mgr.land(ws.id, 'unused');
    const md5 = (text: string): string => createHash('md5').update(text).digest('base64');
    // The main folder is at cs:10 and has nothing pending; Main.cs there is not the task's.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { void Run() {} }\n');
    t.server.head = 10;
    t.at.set(t.root, 10);
    const waiting = async () => (await pendingState(t.cm, { root: t.root, dir: ws.path, laid: t.live(ws.id).plasticTask!.pendingMode!.laid })).waiting;

    // Undone, and a teammate changed it in cs:9: the task's work isn't on the branch.
    t.history.set('Main.cs', ['10|/main|other', `9|/main|${md5('class Main { int hp; }\n')}`, '1|/main|first']);
    expect(await waiting()).toBe(1);
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);

    // Checked in by the owner in cs:9, changed again in cs:10.
    t.history.set('Main.cs', [`10|/main|${md5('class Main { void Run() {} }\n')}`, `9|/main|${md5(jump)}`, '1|/main|first']);
    expect(await waiting()).toBe(0);
    await t.mgr.archive(ws.id);
    expect(existsSync(ws.path)).toBe(false);
  });

  it('shows no changes of its own once its work was checked in and changed later, but a file it changed again still counts (B2-163)', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    const jump = 'class Main { void Jump() {} }\n';
    t.agentWrites(ws.path, 'Main.cs', jump);
    await t.mgr.land(ws.id, 'unused');
    const md5 = (text: string): string => createHash('md5').update(text).digest('base64');
    // Checked in by the owner in cs:9, changed again in cs:10; the main folder is at cs:10 with nothing pending.
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { void Run() {} }\n');
    t.server.head = 10;
    t.at.set(t.root, 10);
    t.history.set('Main.cs', [`10|/main|${md5('class Main { void Run() {} }\n')}`, `9|/main|${md5(jump)}`, '1|/main|first']);
    const state = () => pendingState(t.cm, { root: t.root, dir: ws.path, laid: t.live(ws.id).plasticTask!.pendingMode!.laid });
    expect(await state()).toMatchObject({ waiting: 0, checkedIn: true });

    // The task changed the file again after the put: that is its own work, not in the main folder.
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} void Fly() {} }\n');
    expect(await state()).toMatchObject({ waiting: 1, checkedIn: false });
    await expect(t.mgr.archive(ws.id)).rejects.toThrow(/isn’t in the main folder yet/);
  });

  it('comes back from the archive with what it put in the main folder as its own work, and its next landing leaves that there', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    const jump = 'class Main { void Jump() {} }\n';
    t.agentWrites(ws.path, 'Main.cs', jump);
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    await t.mgr.archive(ws.id);
    t.pending.set(ws.path, []);
    await t.mgr.restore(ws.id);
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe(jump);
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid)).toEqual(['Main.cs']);

    // The turn after Restore ends: cm lists the file in the task's folder, and the main folder keeps it.
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 0 });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe(jump);
    expect(t.calls.some((c) => c.cwd === t.root && ['undo', 'remove'].includes(c.args[0]!))).toBe(false);
  });

  it('is the project’s default when set, except for a task that names a branch or goes straight to main', async () => {
    const t = await project();
    t.mgr.setPendingChanges(t.id, true);
    expect(t.mgr.list.find((p) => p.id === t.id)!.plastic).toMatchObject({ pendingChanges: true });
    expect((await t.mgr.createWorktree(t.id, 'One')).plasticTask?.pendingMode).toBeDefined();
    expect((await t.mgr.createWorktree(t.id, 'Two', undefined, { pendingMode: false })).branch).toBe('/main/beluga-two');
    const three = await t.mgr.createWorktree(t.id, 'Three', undefined, { landOnBase: true });
    expect(three.plasticTask?.pendingMode).toBeUndefined();
    expect(three.branch).toBeUndefined();
  });

  it('goes straight to the worked-on branch with no branch of its own: its work is checked in there, and other tasks still get a branch (B2-171)', async () => {
    const t = await project();
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { landOnBase: true, copy: 'full' });
    expect(ws).toMatchObject({ landOnBase: true, base: '/main' });
    expect(ws.branch).toBeUndefined();
    expect(toServer(t.calls)).toEqual([]);
    expect(t.steps(ws.id)).not.toContain('land_off');
    // Its folder is a workspace on the branch itself.
    expect(t.calls.some((c) => c.cwd === ws.path && verb(c) === 'switch br:/main')).toBe(true);

    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: true, landed: 1 });
    // Checked in from its own folder, on /main: nothing branched or merged.
    expect(toServer(t.calls)).toEqual(['checkin --all']);
    expect(t.calls.find((c) => c.args[0] === 'checkin')!.cwd).toBe(ws.path);
    // Archive and Delete never touch a branch: it has none.
    await t.mgr.remove(ws.id);
    expect(toServer(t.calls)).toEqual(['checkin --all']);

    // Another mode still makes its branch.
    expect((await t.mgr.createWorktree(t.id, 'Run faster')).branch).toBe('/main/beluga-run-faster');
  });

  it('going straight to its branch, a check-in made there meanwhile is a conflict solved in its folder first, then it lands (B2-171)', async () => {
    const t = await project();
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { landOnBase: true, copy: 'full' });
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.server.head++;
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: false, reason: 'conflict' });
    expect(toServer(t.calls)).toEqual([]);
    // Its folder comes up to the branch, its pending work kept over it; nothing checked in yet.
    expect(await t.mgr.bringParentIn(ws.id)).toEqual([]);
    expect(t.at.get(ws.path)).toBe(t.server.head);
    expect(toServer(t.calls)).toEqual([]);
    expect(await t.mgr.land(ws.id, 'Jump higher')).toMatchObject({ ok: true, landed: 1 });
    expect(toServer(t.calls)).toEqual(['checkin --all']);
  });

  it('starts with the main folder’s pending changes, which stay the owner’s: never counted, landed or taken back as the task’s work', async () => {
    const t = await project();
    const mine = 'class Main { /* mine */ }\n';
    writeFileSync(path.join(t.root, 'Main.cs'), mine);
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    writeFileSync(path.join(t.root, '.env'), 'KEY=1\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt'], ['PR', '.env']]);
    // A full workspace: an instant copy (macOS) would hold the main folder's files, which the fake cm doesn't list there (real cm does, and the copy is refused).
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true, copy: 'full' });
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe(mine);
    expect(readFileSync(path.join(ws.path, 'Notes.txt'), 'utf8')).toBe('mine\n');
    // Never a secret.
    expect(existsSync(path.join(ws.path, '.env'))).toBe(false);

    // cm status in the task's folder lists them, and they are not the task's work.
    t.pending.set(ws.path, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    await t.mgr.checkPlastic(t.id);
    await t.mgr.refresh();
    expect(t.live(ws.id).status).toMatchObject({ changed: 0, pendingMode: { waiting: 0, inMain: 0 } });
    expect((await t.mgr.review(ws.id)).files).toEqual([]);

    // The agent builds on the owner's version: that goes over it, and is the task's work from there on.
    writeFileSync(path.join(ws.path, 'Enemy.cs'), readFileSync(path.join(t.root, 'Enemy.cs')));
    t.agentWrites(ws.path, 'Main.cs', 'class Main { /* mine */ void Jump() {} }\n');
    expect(await t.mgr.land(ws.id, 'unused')).toEqual({ ok: true, landed: 1, pending: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('Jump');
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid)).toEqual(['Main.cs']);

    // The agent takes its change back: the main folder has the owner's version again, never Plastic's.
    t.agentWrites(ws.path, 'Main.cs', mine);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true, landed: 1 });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toBe(mine);
    expect(t.live(ws.id).plasticTask!.pendingMode!.laid).toEqual({});
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo')).toBe(false);
    expect(toServer(t.calls)).toEqual([]);
  });

  it('never undoes an owner’s file in the main folder when the agent undoes its change to it with cm', async () => {
    const t = await project();
    const mine = 'class Main { /* mine */ }\n';
    writeFileSync(path.join(t.root, 'Main.cs'), mine);
    t.pending.set(t.root, [['CH', 'Main.cs']]);
    t.kept.set(path.join(t.root, 'Main.cs'), 'class Main {}\n');
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true, copy: 'full' });
    t.pending.set(ws.path, [['CH', 'Main.cs']]);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { /* mine */ void Jump() {} }\n');
    await t.mgr.land(ws.id, 'unused');

    // The agent runs cm undo on it: its folder has what Plastic has, and nothing is pending there.
    writeFileSync(path.join(ws.path, 'Main.cs'), 'class Main {}\n');
    t.pending.set(ws.path, []);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true });
    expect(readFileSync(path.join(t.root, 'Main.cs'), 'utf8')).toContain('/* mine */');
    expect(t.calls.some((c) => c.cwd === t.root && c.args[0] === 'undo')).toBe(false);
    expect(t.live(ws.id).plasticTask!.pendingMode!.laid).toEqual({});
  });

  it('opens reading the main folder once, while its workspace is made (B2-69)', async () => {
    const t = await project();
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    const from = t.calls.length;
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true });
    expect(Object.keys(ws.plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
    const calls = t.calls.slice(from);
    const main = (args: string): number => calls.filter((c) => c.cwd === t.root && c.args.join(' ').startsWith(args)).length;
    expect([main('status --header'), main('status --machinereadable')]).toEqual([1, 1]);
    // The task folder's changeset is the one read after its switch, not asked again.
    expect(calls.filter((c) => c.cwd === ws.path && verb(c) === 'status --header')).toHaveLength(1);
    expect(calls.findIndex((c) => c.cwd === t.root && verb(c) === 'status --machinereadable')).toBeLessThan(calls.findIndex((c) => verb(c) === 'switch br:/main'));
  });

  it('leaves behind a pending file that changed on the branch since the main folder’s changeset, and gets them again after a check-in', async () => {
    const t = await project();
    writeFileSync(path.join(t.root, 'Main.cs'), 'class Main { /* mine */ }\n');
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine\n');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.txt']]);
    // The main folder is behind: a teammate changed Main.cs since.
    t.server.head = 9;
    t.at.set(t.root, 7);
    t.diffs.set('cs:7 cs:9', ['/Main.cs']);
    // A full workspace: an instant copy (macOS) would hold the main folder's files, which the fake cm doesn't list there (real cm does, and the copy is refused).
    const ws = await t.mgr.createWorktree(t.id, 'Jump higher', undefined, { pendingMode: true, copy: 'full' });
    expect(Object.keys(ws.plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
    expect(existsSync(path.join(ws.path, 'Main.cs'))).toBe(false);

    // Its own work is checked in: the folder starts again, with what is pending in the main folder now.
    t.at.set(t.root, 9);
    t.pending.set(t.root, [['PR', 'Notes.txt']]);
    writeFileSync(path.join(t.root, 'Notes.txt'), 'mine, later\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int hp; }\n');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['PR', 'Notes.txt'], ['CH', 'Enemy.cs']]);
    expect(await t.mgr.checkInPending(ws.id, 'Enemy hp')).toMatchObject({ checkedIn: ['Enemy.cs'] });
    expect(readFileSync(path.join(ws.path, 'Notes.txt'), 'utf8')).toBe('mine, later\n');
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.came!)).toEqual(['Notes.txt']);
  });
});

describe('Rewind Here on a task in pending changes mode', () => {
  it('puts its folder back to Beluga’s copy from that message, and its next landing makes the main folder follow, with nothing sent to the server', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    // What Plastic has for each file, in both folders (cm undo writes it back).
    for (const dir of [t.root, ws.path]) {
      t.kept.set(path.join(dir, 'Main.cs'), 'class Main {}\n');
      t.kept.set(path.join(dir, 'Enemy.cs'), 'class Enemy {}\n');
    }
    const read = (dir: string, rel: string): string | undefined => (existsSync(path.join(dir, rel)) ? readFileSync(path.join(dir, rel), 'utf8') : undefined);
    t.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    t.agentWrites(ws.path, 'Notes.cs', 'class Notes {}\n', 'PR');
    await t.mgr.land(ws.id, 'unused');
    t.pending.set(t.root, [['CH', 'Main.cs'], ['PR', 'Notes.cs']]);
    await t.mgr.markPoint(ws.id, 'req-1');

    // After that message: Main.cs taken back, Notes.cs changed again, Late.cs new, Enemy.cs deleted; and landed.
    writeFileSync(path.join(ws.path, 'Main.cs'), 'class Main {}\n');
    writeFileSync(path.join(ws.path, 'Notes.cs'), 'class Notes { int n; }\n');
    writeFileSync(path.join(ws.path, 'Late.cs'), 'class Late {}\n');
    rmSync(path.join(ws.path, 'Enemy.cs'));
    t.pending.set(ws.path, [['PR', 'Notes.cs'], ['PR', 'Late.cs'], ['DE', 'Enemy.cs']]);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true });
    t.pending.set(t.root, [['PR', 'Notes.cs'], ['PR', 'Late.cs'], ['DE', 'Enemy.cs']]);
    expect([read(t.root, 'Main.cs'), read(t.root, 'Late.cs'), read(t.root, 'Enemy.cs')]).toEqual(['class Main {}\n', 'class Late {}\n', undefined]);

    const before = t.calls.length;
    expect(await t.mgr.rewindPendingTask(ws.id, 'req-1')).toMatchObject({ kind: 'done', left: [] });
    // The rewind lands again by itself, so the main folder follows the task back (B2-109, seen on the lab).
    expect(t.calls.slice(before).some((c) => c.cwd === t.root && c.args[0] === 'status')).toBe(true);
    expect(pendingBackWords({ kind: 'done', left: [], mainKept: true })).toMatch(/main folder/);
    const asThen = ['class Main { void Jump() {} }\n', 'class Notes {}\n', undefined, 'class Enemy {}\n'];
    expect(['Main.cs', 'Notes.cs', 'Late.cs', 'Enemy.cs'].map((f) => read(ws.path, f))).toEqual(asThen);
    // The deleted file came back through cm undo; the new ones were never undone, only deleted.
    expect(t.calls.filter((c) => c.cwd === ws.path && c.args[0] === 'undo').map((c) => c.input)).toEqual([path.join(ws.path, 'Enemy.cs')]);
    expect(pendingBackWords({ kind: 'done', left: [] })).toBe(' The files are as they were then.');

    // The next landing: the main folder has the task's work as it was then, and Late.cs, which Beluga put there, is gone.
    t.pending.set(ws.path, [['CH', 'Main.cs'], ['PR', 'Notes.cs']]);
    expect(await t.mgr.land(ws.id, 'unused')).toMatchObject({ ok: true });
    expect(['Main.cs', 'Notes.cs', 'Late.cs', 'Enemy.cs'].map((f) => read(t.root, f))).toEqual(asThen);
    expect(t.live(ws.id).plasticTask!.pendingMode!.laid).toMatchObject({ 'Main.cs': expect.any(String), 'Notes.cs': expect.any(String) });
    expect(Object.keys(t.live(ws.id).plasticTask!.pendingMode!.laid).sort()).toEqual(['Main.cs', 'Notes.cs']);
    expect(toServer(t.calls)).toEqual([]);
    expect(t.calls.some((c) => /shelve/.test(c.args.join(' ')))).toBe(false);
  });

  it('leaves a file the branch changed since that message as it is, and names it; a fork from there gets the copy too', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v1; }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int v1; }\n');
    await t.mgr.markPoint(ws.id, 'req-1');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v2; }\n');
    t.agentWrites(ws.path, 'Enemy.cs', 'class Enemy { int v2; }\n');
    // Its folder was updated since to cs:9, where a teammate changed Enemy.cs.
    t.server.head = 9;
    t.at.set(ws.path, 9);
    t.diffs.set('cs:7 cs:9', ['/Enemy.cs']);

    const back = await t.mgr.rewindPendingTask(ws.id, 'req-1');
    expect(back).toEqual({ kind: 'done', left: ['Enemy.cs'] });
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe('class Main { int v1; }\n');
    expect(readFileSync(path.join(ws.path, 'Enemy.cs'), 'utf8')).toBe('class Enemy { int v2; }\n');
    expect(t.calls.find((c) => c.cwd === ws.path && c.args[0] === 'undo')!.input).toBe(path.join(ws.path, 'Main.cs'));
    expect(pendingBackWords(back)).toBe(' The files are as they were then, except Enemy.cs: the branch changed it since.');

    const fork = await t.mgr.fork(ws.id, 'Again', { atPoint: 'req-1' });
    expect(fork.plasticTask?.pendingMode).toBeDefined();
    expect(readFileSync(path.join(fork.path, 'Main.cs'), 'utf8')).toBe('class Main { int v1; }\n');
    expect(existsSync(path.join(fork.path, 'Enemy.cs'))).toBe(false);
    expect(t.mgr.takeForkPoint(fork.id)).toEqual({ kind: 'done', left: ['Enemy.cs'] });
    expect(toServer(t.calls)).toEqual([]);
  });

  it('leaves the files as they are with no copy, or one that was too big, and says so', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v1; }\n');
    expect(await t.mgr.rewindPendingTask(ws.id, 'never-sent')).toEqual({ kind: 'none' });
    t.mgr.pendingPointMax = 4;
    await t.mgr.markPoint(ws.id, 'big');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v2; }\n');
    const back = await t.mgr.rewindPendingTask(ws.id, 'big');
    expect(back).toEqual({ kind: 'too_big' });
    expect(readFileSync(path.join(ws.path, 'Main.cs'), 'utf8')).toBe('class Main { int v2; }\n');
    expect(t.calls.some((c) => c.cwd === ws.path && c.args[0] === 'undo')).toBe(false);
    expect(pendingBackWords(back)).toMatch(/stay as they are: they were too big/);
    expect(pendingBackWords({ kind: 'none' })).toMatch(/stay as they are: Beluga has no copy/);
  });

  it('keeps the latest copies only, in Beluga’s own folder, and drops them with the task', async () => {
    const t = await project();
    const ws = await t.task('Jump higher');
    t.agentWrites(ws.path, 'Main.cs', 'class Main { int v1; }\n');
    for (let n = 1; n <= POINTS_KEPT + 2; n++) await t.mgr.markPoint(ws.id, `req-${n}`);
    const kept = path.join(t.home, 'pending-points', ws.id);
    const points = readdirSync(kept).filter((f) => f !== 'order.json');
    expect(points).toHaveLength(POINTS_KEPT);
    expect(points).not.toContain('req-1');
    expect(points).not.toContain('req-2');
    expect(points).toContain(`req-${POINTS_KEPT + 2}`);
    expect(existsSync(path.join(ws.path, '.beluga', 'pending-points'))).toBe(false);
    await t.mgr.remove(ws.id);
    expect(existsSync(kept)).toBe(false);
  });
});

describe('a task in pending changes mode continued on another computer', () => {
  it('goes with its pending files, byte for byte, to a task in the same mode at the same changeset; nothing is checked in on either side', async () => {
    const desk = await project();
    const laptop = await project();
    const ws = await desk.task('Jump higher');
    const art = Buffer.from([0, 1, 2, 255, 254, 13, 10, 0]);
    desk.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    mkdirSync(path.join(ws.path, 'Art'));
    writeFileSync(path.join(ws.path, 'Art', 'jump.png'), art);
    rmSync(path.join(ws.path, 'Enemy.cs'));
    desk.pending.set(ws.path, [...desk.pending.get(ws.path)!, ['PR', path.join('Art', 'jump.png')], ['DE', 'Enemy.cs']]);
    mkdirSync(path.join(ws.path, '.beluga', 'scratch'), { recursive: true });
    writeFileSync(path.join(ws.path, '.beluga', 'scratch', 'notes.md'), 'what I tried\n');
    writeFileSync(path.join(laptop.root, 'Notes.txt'), 'the laptop’s own\n');
    laptop.pending.set(laptop.root, [['PR', 'Notes.txt']]);

    const moved = await continueOn({ from: mover(desk.mgr), to: mover(laptop.mgr), workspaceId: ws.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => laptop.id, sleep: async () => undefined });
    const there = laptop.mgr.find(moved)!;
    expect(there).toMatchObject({ base: '/main', continuedFrom: 'desk', plasticTask: { rep: REP, baseCs: 7, pendingMode: { laid: {} } } });
    expect(there.branch).toBeUndefined();
    expect(readFileSync(path.join(there.path, 'Main.cs'), 'utf8')).toBe('class Main { void Jump() {} }\n');
    expect(readFileSync(path.join(there.path, 'Art', 'jump.png')).equals(art)).toBe(true);
    expect(existsSync(path.join(there.path, 'Enemy.cs'))).toBe(false);
    expect(readFileSync(path.join(there.path, '.beluga', 'scratch', 'notes.md'), 'utf8')).toBe('what I tried\n');
    // The laptop's main folder's own pending file came into the task as the owner's, as for any new task.
    expect(Object.keys(there.plasticTask!.pendingMode!.came ?? {})).toEqual(['Notes.txt']);
    expect(laptop.mgr.loadHistory<{ text?: string }>(moved).at(-1)!.text).toMatch(/^Continued here from desk with its pending changes, on \/main, with its scratch folder\./);
    expect(desk.mgr.find(ws.id)).toMatchObject({ archived: true, continuedOn: 'laptop' });
    for (const side of [desk, laptop]) {
      expect(toServer(side.calls)).toEqual([]);
      expect(side.calls.some((c) => /shelve/.test(c.args.join(' ')))).toBe(false);
    }
  });

  it('is refused above the size limit, and when Plastic there doesn’t have its changeset; nothing moves', async () => {
    const desk = await project();
    const laptop = await project();
    const ws = await desk.task('Jump higher');
    desk.agentWrites(ws.path, 'Main.cs', 'class Main { void Jump() {} }\n');
    const go = (pendingMax?: number) => continueOn({ from: mover(desk.mgr, pendingMax), to: mover(laptop.mgr), workspaceId: ws.id, fromPlace: { name: 'desk' }, toPlace: { name: 'laptop' }, projectThere: async () => laptop.id, sleep: async () => undefined });
    await expect(go(8)).rejects.toThrow(/go to another computer: put its work in the main folder/);

    laptop.server.head = 5;
    await expect(go()).rejects.toThrow(/Plastic here has no changeset 7 on \/main/);
    expect(desk.mgr.find(ws.id)?.archived).toBeUndefined();
    expect(laptop.mgr.list.find((p) => p.id === laptop.id)!.workspaces.filter((w) => w.kind === 'worktree')).toEqual([]);
  });
});

describe('the agent in pending changes mode', () => {
  it('is never told to check in, and a check-in is refused with what to do instead', () => {
    const prompt = buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true });
    expect(prompt).toContain('Never check in');
    expect(prompt).not.toContain('cm checkin --all');
    for (const cmd of ['cm checkin --all --private -c="x"', 'cm ci -c=x', '"cm" checkin', 'cm status && cm.exe checkin']) expect(runsTaskCm(cmd, true)).toBe(true);
    expect(runsTaskCm('cm status --short', true)).toBe(false);
    expect(runsTaskCm('cm checkin --all', false)).toBe(false);
    const ctx = { cwd: os.tmpdir(), roots: [os.tmpdir()], autoEdit: true, scope: { kind: 'full' }, plasticTask: 'pending' } as unknown as Parameters<typeof denyReason>[2];
    expect(denyReason('Bash', { command: 'cm checkin --all' }, ctx)).toBe(PLASTIC_PENDING_REASON);
  });
});
