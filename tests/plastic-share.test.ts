import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { packFork, placeFork, unpackFork } from '../src/core/friend-share/fork.js';
import { layPack, packPending } from '../src/core/friend-share/plastic-pack.js';
import { ShareMsg } from '../src/core/friend-share/protocol.js';
import { sendBranches, takeBranches } from '../src/core/plans/move-git.js';
import { RemoteWork, type RemoteWorkDeps } from '../src/core/remote-work.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { BodyInput } from '../src/protocol.js';
import { sameRepo } from '../src/shared/repo-key.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';
import { fakeCm, verb } from './fake-cm.js';

/**
 * Sharing a Plastic-mode project's tasks (docs/plastic.md, Sharing): the project is found on another
 * computer by its repository, work travels as {repository, branch, changeset} (the server has the
 * rest) plus a pack of what isn't checked in yet, all against a fake cm.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0, containers: 0, projects: [] }) }));

const REP = 'Cloud Repositories/my game@team@example.com';
const ID = `plastic:${REP}`;

const dirs: string[] = [];
const home = process.env.BELUGA_HOME;
beforeEach(() => {
  process.env.BELUGA_HOME = tmp('home');
});
afterEach(() => {
  process.env.BELUGA_HOME = home;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(label: string): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-pshare-${label}-`)));
  dirs.push(d);
  return d;
}

/** A computer with a Plastic project on /main (cs:7). Each folder's branch is the one it was switched to; `pending` is what a folder's cm status lists. */
async function computer(label: string, extra: (args: readonly string[], cwd: string) => string | undefined = () => undefined) {
  const base = tmp(label);
  const root = path.join(base, 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  const on = new Map<string, string>();
  const pending = new Map<string, string>();
  const { cm, calls } = fakeCm((args, cwd) => {
    const own = extra(args, cwd);
    if (own !== undefined) return own;
    if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `${on.get(cwd) ?? '/main'}@${REP} (cs:9 - head)\n`;
    if (args[0] === 'status') return pending.get(cwd) ?? 'STATUS 9 game\n';
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    if (args[0] === 'switch') on.set(cwd, args[1]!.replace(/^br:/, ''));
    if (args[0] === 'checkin') pending.delete(cwd);
    return '';
  });
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.addProject(root);
  await mgr.refresh();
  return { base, root, mgr, cm, calls, pending, project: () => mgr.list.find((p) => p.root === root)! };
}

const line = (state: string, ...abs: string[]): string => `${state} ${abs.join(' ')} False NO_MERGES`;
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const filesIn = (dir: string): string[] => (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[]).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();

describe('the same Plastic project on another computer', () => {
  it('is found by its repository (a name with a space); a git URL never finds it', async () => {
    const a = await computer('a');
    expect(await a.mgr.remoteOf(a.project().id)).toBe(ID);
    expect((await a.mgr.projectForRemote(ID))?.root).toBe(a.root);
    expect(await a.mgr.projectForRemote('plastic:Cloud Repositories/other@team@example.com')).toBeUndefined();
    expect(await a.mgr.projectForRemote('https://example.com/team/game.git')).toBeUndefined();
    expect(sameRepo(ID, ` ${ID}`)).toBe(true);
    expect(sameRepo(ID, 'https://example.com/team/game')).toBe(false);
    // A friend's Beluga reads it in a shared project's message, with the branch its main folder is on.
    const msg = { k: 'project', id: 'p1', name: 'game', role: 'contribute', worktrees: [], members: [], repo: ID, plastic: { base: '/main' } };
    expect(ShareMsg.safeParse(msg).success).toBe(true);
    expect(ShareMsg.safeParse({ ...msg, plastic: { base: "/main/with'quote" } }).success).toBe(false);
    expect(ShareMsg.safeParse({ ...msg, plastic: { base: '/main/with space' } }).success).toBe(true);
  });
});

describe('the pending pack', () => {
  it('has the new, changed and moved-to files; lists deleted and moved-from; leaves out secrets and .beluga', async () => {
    const dir = tmp('task');
    const out = path.join(tmp('pack'), 'pending');
    for (const f of ['m.txt', 'new file.txt', path.join('sub', 'a moved.txt'), '.env', path.join('.beluga', 'scratch', 'n.md')]) write(path.join(dir, f), `${f}\n`);
    const at = (f: string): string => path.join(dir, f);
    const status = ['STATUS 9 game', line('CH', at('m.txt')), line('PR', at('new file.txt')), line('MV 100%', at('a.txt'), at(path.join('sub', 'a moved.txt'))), line('LD', at('c.txt')), line('PR', at('.env')), line('PR', at(path.join('.beluga', 'scratch', 'n.md')))].join('\r\n');
    const { cm } = fakeCm(() => status);
    expect(await packPending(cm, dir, out)).toEqual({ copied: 3, deleted: ['c.txt', 'a.txt'] });
    expect(filesIn(out)).toEqual(['m.txt', 'new file.txt', 'sub/a moved.txt']);
  });

  it('is laid by deleting, then writing, and never touches a path outside the folder', () => {
    const to = path.join(tmp('to'), 'task');
    const pack = tmp('pack');
    for (const f of ['a.txt', 'c.txt', 'keep.txt']) write(path.join(to, f), 'old\n');
    const outside = path.join(path.dirname(to), 'outside.txt');
    write(outside, 'mine\n');
    write(path.join(pack, 'm.txt'), 'new\n');
    write(path.join(pack, 'sub', 'a moved.txt'), 'moved\n');
    layPack(pack, ['c.txt', 'a.txt', '../outside.txt', path.join('..', 'outside.txt'), '.beluga/x'], to);
    expect(filesIn(to)).toEqual(['keep.txt', 'm.txt', 'sub/a moved.txt']);
    expect(readFileSync(path.join(to, 'sub', 'a moved.txt'), 'utf8')).toBe('moved\n');
    expect(readFileSync(outside, 'utf8')).toBe('mine\n');
  });
});

describe('forking a friend’s Plastic task', () => {
  it('packs no commit and checks nothing in on their side; yours starts on a new branch at their changeset with their pending work', async () => {
    const ata = await computer('ata');
    const task = await ata.mgr.createWorktree(ata.project().id, 'Jump');
    write(path.join(task.path, 'Jump.cs'), 'class Jump { int h = 2; }\n');
    write(path.join(task.path, '.env'), 'KEY=secret\n');
    write(path.join(task.path, '.beluga', 'scratch', '01-notes.md'), 'what I found\n');
    ata.pending.set(task.path, ['STATUS 9 game', line('CH', path.join(task.path, 'Jump.cs')), line('PR', path.join(task.path, '.env'))].join('\n'));
    const before = ata.calls.length;
    const out = tmp('outbox');
    const packed = await packFork({ id: 'f1', dir: task.path, name: task.name, branch: task.branch!, history: [{ from: 'ata', text: 'try a higher jump', ts: 1, byAgent: false }], have: [], out, plastic: { cm: ata.cm, rep: REP, base: '/main', baseCs: 7, cs: 9 } });
    expect(packed.meta).toMatchObject({ branch: '/main/beluga-jump', plastic: { rep: REP, base: '/main', baseCs: 7, cs: 9, deleted: [] }, changed: 1, scratch: 1 });
    expect(packed.meta.tip).toBeUndefined();
    expect(ata.calls.slice(before).map((c) => verb(c, 1))).toEqual(['status']);

    const kay = await computer('kay');
    const got = await unpackFork(await readFile(path.join(out, packed.file)), tmp('unpack'));
    const mine = await kay.mgr.plasticTaskFrom(kay.project().id, 'My take', { branch: got.meta.branch, ...got.meta.plastic! });
    await placeFork(mine.path, got, 'ata');
    expect(mine).toMatchObject({ branch: '/main/beluga-my-take', base: '/main', plasticTask: { rep: REP, baseCs: 7, from: '/main/beluga-jump' } });
    const made = kay.calls.filter((c) => ['branch', 'workspace', 'switch'].includes(c.args[0]!));
    expect(made.map((c) => verb(c))).toEqual(['branch create', 'workspace create', 'switch br:/main/beluga-my-take']);
    expect(made[0]!.args).toContain('--changeset=cs:9');
    expect(readFileSync(path.join(mine.path, 'Jump.cs'), 'utf8')).toBe('class Jump { int h = 2; }\n');
    expect(readFileSync(path.join(mine.path, '.beluga', 'scratch', '01-notes.md'), 'utf8')).toBe('what I found\n');
    expect(existsSync(path.join(mine.path, '.env'))).toBe(false);
  });

  it('a failed switch takes back the workspace, its folder and only the new branch', async () => {
    const kay = await computer('kay', (args) => {
      if (args[0] === 'switch') throw new Error('The server is unreachable');
      return undefined;
    });
    await expect(kay.mgr.plasticTaskFrom(kay.project().id, 'My take', { branch: '/main/beluga-jump', base: '/main', baseCs: 7, cs: 9 })).rejects.toThrow(/unreachable/);
    expect(kay.calls.slice(-2).map((c) => c.args.slice(0, 3).join(' '))).toEqual([`workspace delete ${kay.calls.find((c) => c.args[0] === 'workspace')!.args[3]}`, 'branch delete br:/main/beluga-my-take']);
    expect(existsSync(kay.calls.find((c) => c.args[0] === 'workspace')!.args[3]!)).toBe(false);
    expect(kay.calls.some((c) => c.args.includes('br:/main/beluga-jump') && c.args[0] !== 'switch')).toBe(false);
  });
});

describe('handing a Plastic task to someone', () => {
  it('checks in first and sends no bundle; they switch to the same branch with no new one, and yours is archived', async () => {
    const kay = await computer('kay');
    const bob = await computer('bob');
    const task = await kay.mgr.createWorktree(kay.project().id, 'Add auth');
    kay.pending.set(task.path, ['STATUS 9 game', line('PR', path.join(task.path, 'Auth.cs'))].join('\n'));
    bob.calls.length = 0;

    const sent: BodyInput[] = [];
    const ids = { kay: 'p-kay-0123456789', bob: 'p-bob-0123456789' };
    const nodes: Record<string, RemoteWork> = {};
    const node = (me: 'kay' | 'bob', mgr: WorkspaceManager): RemoteWork => {
      const other = me === 'kay' ? 'bob' : 'kay';
      const store = new Store(initialState('test', 'ask'));
      store.dispatch({ type: 'peers', peers: [{ peerId: ids[other], name: other, shares: [], agent: true }] } as never);
      const controller = { manager: mgr, open: () => undefined, refresh: async () => void (await mgr.refresh()), archive: async (id: string) => (await mgr.archive(id), true) } as unknown as WorkspaceController;
      const deliver = (body: BodyInput): void => {
        const to = nodes[other]!;
        const from = ids[me];
        const b = body as never;
        if (body.kind === 'ws_handoff_check') void to.onHandoffCheck(from, b);
        else if (body.kind === 'ws_handoff_check_result') to.onHandoffCheckResult(from, b);
        else if (body.kind === 'ws_handoff') void to.onHandoff(from, b);
        else if (body.kind === 'ws_handoff_result') to.onHandoffResult(from, b);
      };
      const deps = {
        store,
        selfId: () => ids[me],
        send: (body: BodyInput) => (sent.push(body), queueMicrotask(() => deliver(body)), true),
        request: async () => undefined,
        shares: new ShareService([]),
        controller,
        sharing: { friends: false, invite: () => true, shareWithFriend: () => undefined },
        approve: async () => true,
        runOnBehalf: () => undefined,
        runFor: () => undefined,
        askAndWait: async () => '## Handoff\n- [ ] sign-in screen',
        askOwnClaude: () => undefined,
        nameTask: async () => 'x',
        notify: () => undefined,
        toast: () => undefined,
        intend: () => undefined,
      } as unknown as RemoteWorkDeps;
      return (nodes[me] = new RemoteWork(deps));
    };
    const from = node('kay', kay.mgr);
    node('bob', bob.mgr);

    expect(await from.handoff(task.id, ids.bob)).toBe(true);
    const checkin = kay.calls.find((c) => c.args[0] === 'checkin')!;
    expect(checkin.args).toContain('-c=Work in progress: hand off to bob');
    const offer = sent.find((b) => b.kind === 'ws_handoff') as Extract<BodyInput, { kind: 'ws_handoff' }>;
    expect(offer).toMatchObject({ remote: ID, ws: { branch: '/main/beluga-add-auth', base: '/main' } });
    expect(offer.bundle).toBeUndefined();

    await waitFor(() => kay.mgr.find(task.id)?.archived === true, 10_000); // archiving first stops what runs in the folder: seconds on Windows
    const theirs = bob.mgr.list.flatMap((p) => p.workspaces).find((w) => w.handedFrom === 'kay')!;
    expect(theirs).toMatchObject({ branch: '/main/beluga-add-auth', base: '/main', plasticTask: { rep: REP } });
    expect(bob.calls.map((c) => verb(c))).toContain('switch br:/main/beluga-add-auth');
    expect(bob.calls.some((c) => c.args[0] === 'branch')).toBe(false);
    // Only one folder checks in to the branch: kay's went.
    expect(kay.calls.some((c) => verb(c) === 'workspace delete' && c.args[2] === task.path)).toBe(true);
    for (const n of Object.values(nodes)) n.stop();
  });
});

describe('continuing a Plastic task on another computer', () => {
  it('sends the branch via its server and takes it only when the server has it', async () => {
    const { cm, calls } = fakeCm((args) => (args[0] === 'find' ? '/main/beluga-jump\n/main/beluga-other\n' : ''));
    expect(await sendBranches('/p/game', ['/main/beluga-jump'], cm)).toEqual({ branches: ['/main/beluga-jump'], via: 'origin' });
    expect(calls).toEqual([]);
    expect(await takeBranches('/p/game', { branches: ['/main/beluga-jump'], via: 'origin' }, { cm })).toEqual([]);
    expect(calls[0]!.args.slice(0, 3)).toEqual(['find', 'branch', "where parent='br:/main'"]);
    await expect(takeBranches('/p/game', { branches: ['/main/beluga-gone'], via: 'origin' }, { cm })).rejects.toThrow(/doesn’t have \/main\/beluga-gone/);
    await expect(takeBranches('/p/game', { branches: ['/main/beluga-jump'], via: 'bundle', bundle: '' }, { cm })).rejects.toThrow(/from its server/);
  });
});
