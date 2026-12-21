import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Store as StoreT } from '../src/core/store.js';
import { Store, initialState } from '../src/core/store.js';
import type { Subscriptions } from '../src/core/subscriptions.js';
import { AccessBook } from '../src/factory/access.js';
import { makeBackup, restoreBackup, saveBackup } from '../src/factory/backup.js';
import { type CleanupItem, planCleanup, runCleanup } from '../src/factory/cleanup.js';
import { GitOwnerBook } from '../src/factory/git-owner.js';
import { FactoryHealth, type HealthPorts } from '../src/factory/health.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import type { Project } from '../src/workspaces/types.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-upkeep-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const DAY = 86_400_000;
const NOW = 1_900_000_000_000;
const ADMIN = 'Admin_peer_id_00000000';
const BO = 'Bo_peer_id_00000000000';
const ADA = 'Ada_peer_id_0000000000';

describe('cleanup', () => {
  const old = (id: string, git: CleanupItem['git'], extra: Partial<CleanupItem> = {}): CleanupItem => ({ id, owner: BO, name: id, lastAt: NOW - 20 * DAY, busy: false, ...(git ? { git } : {}), ...extra });

  it('never removes a worktree with changes not committed or not pushed, or one it can’t read: those are listed for their owner', async () => {
    const items = [
      old('clean', { uncommitted: false, unpushed: false }),
      old('dirty', { uncommitted: true, unpushed: false }),
      old('ahead', { uncommitted: false, unpushed: true }),
      old('unknown', undefined),
      old('recent', { uncommitted: false, unpushed: false }, { lastAt: NOW - 2 * DAY }),
      old('running', { uncommitted: false, unpushed: false }, { busy: true }),
    ];
    const plan = planCleanup(items, NOW);
    expect(plan.archive).toEqual(['clean']);
    expect(plan.kept.map((k) => [k.id, k.why])).toEqual([
      ['dirty', 'it has changes not committed'],
      ['ahead', 'it has commits not pushed'],
      ['unknown', 'Beluga couldn’t read its git state'],
    ]);
    const archived: string[] = [];
    const told: Array<[string, readonly string[]]> = [];
    const done = await runCleanup({ items: async () => items, archive: async (id) => (archived.push(id), true), removeScratch: async () => undefined, tellOwner: (o, l) => void told.push([o, l]), now: () => NOW });
    expect(archived).toEqual(['clean']);
    expect(done.archived).toEqual(['clean']);
    expect(told).toEqual([[BO, ['dirty: it has changes not committed', 'ahead: it has commits not pushed', 'unknown: Beluga couldn’t read its git state']]]);
    // An admin's shorter time: the recent one is old enough now.
    expect(planCleanup(items, NOW, { afterDays: 1, scratchDays: 7 }).archive).toEqual(['clean', 'recent']);
  });
});

describe('health', () => {
  it('a model server that stops answering holds only its own items, and lets them go when it answers again', async () => {
    const endpointOf: Record<string, string> = { 'ws:on-a': 'http://127.0.0.1:11434', 'ws:on-b': 'http://10.0.0.2:8080' };
    const queue = new FactoryQueue({ name: 'build-box', now: () => NOW, endpointOf: (c) => (endpointOf[c] ? { url: endpointOf[c]!, parallel: true } : undefined) });
    let up = false;
    const notices: string[] = [];
    const ports: HealthPorts = {
      disk: async () => ({ freeBytes: 50 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }),
      endpoints: () => Object.values(endpointOf),
      probe: async (url) => url !== 'http://127.0.0.1:11434' || up,
      signIns: () => [],
      hold: (scope, why) => queue.hold(scope, why),
      notify: (text) => void notices.push(text),
      now: () => NOW,
    };
    const health = new FactoryHealth(ports);
    const report = await health.check();
    expect(report.level).toBe('warn');
    expect(report.line).toBe('model server http://127.0.0.1:11434 not answering');
    const a = queue.admit('ws:on-a', ADA);
    expect(a).toMatchObject({ go: false, why: 'Waiting: the model server at http://127.0.0.1:11434 doesn’t answer; it goes on when it does' });
    expect(queue.admit('ws:on-b', BO)).toEqual({ go: true });
    queue.start('ws:on-b');
    expect(queue.admit('ws:no-model', ADMIN)).toEqual({ go: true });
    queue.start('ws:no-model');
    // Checked again, still down: no second notice.
    await health.check();
    expect(notices).toEqual(['the model server at http://127.0.0.1:11434 doesn’t answer; it goes on when it does']);
    up = true;
    expect((await health.check()).line).toBe('Healthy · 50 GB free');
    expect(queue.admit('ws:on-a', ADA)).toEqual({ go: true });
    expect(notices.at(-1)).toBe('Back to normal: the model server at http://127.0.0.1:11434 doesn’t answer');
  });

  it('a full disk holds all new work with why; a signed-out sign-in holds only the work on it', async () => {
    let free = 1 * 1024 ** 3;
    const signInOf: Record<string, string> = { 'ws:bo': 'claude:sub-0000000b' };
    const queue = new FactoryQueue({ name: 'build-box', now: () => NOW, signInOf: (c) => signInOf[c] });
    const health = new FactoryHealth({
      disk: async () => ({ freeBytes: free, totalBytes: 100 * 1024 ** 3 }),
      endpoints: () => [],
      probe: async () => true,
      signIns: () => [{ key: 'claude:sub-0000000b', owner: BO, label: 'Claude (Bo)', signedIn: false }],
      hold: (scope, why) => queue.hold(scope, why),
      notify: () => undefined,
      now: () => NOW,
    });
    expect((await health.check()).level).toBe('bad');
    expect(queue.admit('ws:ada', ADA)).toMatchObject({ go: false, why: 'Waiting: the factory has 1.0 GB free, under 5.0 GB' });
    free = 40 * 1024 ** 3;
    await health.check();
    expect(queue.admit('ws:ada', ADA)).toEqual({ go: true });
    expect(queue.admit('ws:bo', BO)).toMatchObject({ go: false, why: 'Waiting: Claude (Bo) is signed out there. Sign In Again on the factory.' });
  });
});

describe('backup', () => {
  it('holds the factory’s state and no token, and restores on a new computer', () => {
    const home = tmp();
    const dir = path.join(home, 'factory');
    mkdirSync(dir, { recursive: true });
    const put = (name: string, body: unknown): void => writeFileSync(path.join(dir, name), JSON.stringify(body));
    put('factory.json', { name: 'build-box' });
    put('members.json', { v: 1, members: [{ peerId: BO, name: 'Bo', role: 'member', joinedAt: 1 }] });
    put('access.json', { v: 1, items: { 'wt-0123456789ab': { owner: BO, access: 'open', letIn: [] } }, knocks: [], tasks: {} });
    put('runners.json', { local: [{ id: 'local-0123abcd', endpoint: 'http://127.0.0.1:11434', model: 'qwen3', apiKey: 'sk-local-123' }] });
    put('sign-ins.json', { owners: { 'claude:sub-0000000b': BO } });
    put('invites.json', { invites: [{ code: 'ABCDEFGHJKLM', secret: 'invite-secret-1' }] });
    const git = new GitOwnerBook(path.join(dir, 'git'));
    git.setToken(BO, 'gho_bosTokenValue1234567890');
    git.setToken('factory', 'ghp_factoryToken1234567890');
    // A token that slipped into a kept file is dropped by its shape too.
    put('queue.json', { waiting: [], note: 'xoxb-slack-token-123' });
    writeFileSync(path.join(home, 'identity.json'), JSON.stringify({ name: 'build-box', key: 'the-factory-own-key' }));

    const backup = makeBackup(dir, path.join(home, 'identity.json'), NOW);
    const text = JSON.stringify(backup);
    for (const secret of ['gho_bosTokenValue', 'ghp_factoryToken', 'sk-local-123', 'invite-secret-1', 'xoxb-slack', 'sign-ins.json', 'claude:sub-0000000b']) expect(text).not.toContain(secret);
    expect(Object.keys(backup.files).sort()).toEqual(['access.json', 'factory.json', 'members.json', 'queue.json', 'runners.json']);
    expect(text).toContain('qwen3');

    const file = path.join(tmp(), 'backup.json');
    saveBackup(file, backup);
    const fresh = path.join(tmp(), 'factory');
    const { restored } = restoreBackup(file, fresh, path.join(path.dirname(fresh), 'identity.json'));
    expect([...restored].sort()).toEqual(['access.json', 'factory.json', 'members.json', 'queue.json', 'runners.json']);
    expect(JSON.parse(readFileSync(path.join(fresh, 'access.json'), 'utf8')).items['wt-0123456789ab'].owner).toBe(BO);
    // Onto a factory already there: refused unless asked to replace it.
    expect(() => restoreBackup(file, fresh)).toThrow(/a factory already/);
  });
});

describe('a member who leaves', () => {
  it('loses their sign-ins and GitHub token at once, their items go to the admin (Private ones Claimed), and their queued work leaves the queue', async () => {
    const root = tmp();
    const dir = path.join(root, 'factory');
    const store: StoreT = new Store(initialState('room'));
    store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
    const ws = (id: string, by: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, askedBy: { kind: 'member', id: by, name: by.slice(0, 3) } });
    store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'api', root: '/p', workspaces: [ws('wt-b00000000001', BO), ws('wt-b00000000002', BO), ws('wt-a00000000001', ADA)] } as unknown as Project] });
    store.dispatch({ type: 'prefs', prefs: { ...store.getState().prefs, subscriptions: { claude: { extra: [{ id: 'sub-0000000b', name: 'Bo' }] } } } });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'sign-ins.json'), JSON.stringify({ owners: { 'claude:sub-0000000b': BO } }));
    const removed: string[] = [];
    const subs = {
      attachFactory: () => undefined,
      add: async () => 'sub-00000000',
      remove: async (runtime: string, id: string) => void removed.push(`${runtime}:${id}`),
      env: () => ({}),
      check: async () => undefined,
    } as unknown as Subscriptions;
    const git = new GitOwnerBook(path.join(dir, 'git'));
    git.setToken(BO, 'gho_bosTokenValue1234567890');
    git.setToken(ADA, 'gho_adasTokenValue123456789');
    const dropped: string[] = [];
    const host = { attachFactoryQueue: () => undefined, yieldRun: () => false, dropWaiting: (c: string) => (dropped.push(c), 1) };
    const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'build-box', command: () => undefined, spawn: () => ({}) as never, git: { book: git, helper: path.join(dir, 'bin', 'helper') } }).attach();
    runs.queue!.wait('ws:wt-b00000000001');
    runs.queue!.wait('ws:wt-a00000000001');

    const access = new AccessBook(path.join(dir, 'access.json'));
    access.set(store.getState(), BO, false, { kind: 'worktree', id: 'wt-b00000000002' }, 'private');
    access.set(store.getState(), ADA, false, { kind: 'worktree', id: 'wt-a00000000001' }, 'claimed', [BO]);

    // What FactoryHere.remove does: the items first, then what they had here.
    const moved = access.handOver(store.getState(), BO, ADMIN);
    await runs.memberRemoved(BO);

    expect(moved.sort()).toEqual(['wt-b00000000001', 'wt-b00000000002']);
    const owned = (id: string) => access.owned(store.getState().projects[0]!.workspaces.find((w) => w.id === id)!);
    expect(owned('wt-b00000000001')).toMatchObject({ owner: ADMIN, access: 'open' });
    expect(owned('wt-b00000000002')).toMatchObject({ owner: ADMIN, access: 'claimed' });
    expect(owned('wt-a00000000001')).toEqual({ owner: ADA, access: 'claimed', letIn: [] });
    expect(removed).toEqual(['claude:sub-0000000b']);
    expect(runs.signIns.book()).toEqual({});
    expect(git.token(BO)).toBeUndefined();
    expect(git.token(ADA)).toBe('gho_adasTokenValue123456789');
    expect(dropped).toEqual(['ws:wt-b00000000001']);
    expect(runs.queue!.line().map((w) => w.key)).toEqual(['ws:wt-a00000000001']);
  });
});
