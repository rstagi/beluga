import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { IPC_VERSION } from '../src/ipc/protocol.js';
import type { MachineInfo } from '../src/machines/info.js';
import { Machines } from '../src/machines/machines.js';
import { remoteUpdateStep } from '../packages/mac/src/lib/update-model.js';
import { AppUpdateBridge, appUpdateWords } from '../src/machines/app-update.js';
import { ComputerUpdater, busyTerminals, leftBehind, parsePs, runningHere, skewOf, skewWords } from '../src/machines/versions.js';
import { generateIdentity } from '../src/net/crypto.js';
import type { MachineIcon } from '../src/shared/settings-schema.js';
import { waitFor } from './helpers.js';

/** Versions and updates across your computers (BLG-777). */

const working = { log: [{ type: 'agent', status: 'tool' }, { type: 'agent', status: 'done' }] } as never;
const quiet = { log: [] } as never;

describe('versions in plain words', () => {
  it('tells an older computer from a newer one, and says which side to update', () => {
    expect(skewOf(2, 2)).toBe('same');
    expect(skewOf(2, undefined)).toBe('same');
    expect(skewOf(2, 1)).toBe('older');
    expect(skewOf(2, 3)).toBe('newer');
    expect(skewWords('mini', '0.6.0', 'older')).toEqual({ text: 'mini runs an older Beluga (0.6.0): Update It to work there again.', update: 'computer' });
    expect(skewWords('mini', '0.9.0', 'newer')?.update).toBe('app');
    // Your other device with the app updates itself: no Update It promised (BLG-1426).
    expect(skewWords('PC', '0.6.0', 'older', true)?.text).toBe('PC runs an older Beluga (0.6.0): open Beluga there and update it to work there again.');
    expect(skewWords('mini', '0.9.0', 'same')).toBeUndefined();
  });

  it('an app update leaves behind only the computers on an older protocol', () => {
    const computers = [
      { name: 'mini', ipc: 1 },
      { name: 'aws', ipc: 2 },
      { name: 'pi' },
    ];
    expect(leftBehind(2, computers).map((c) => c.name)).toEqual(['mini']);
    expect(leftBehind(undefined, computers)).toEqual([]);
  });

  it('counts terminals running a program, not shells at their prompt, as the Mac does', () => {
    const procs = parsePs(['  100     1   100   100', '  200     1   200   250', '  250   200   250   250', '  300     1   300    -1', 'junk'].join('\n'));
    expect(procs).toHaveLength(4);
    expect(busyTerminals(procs, [100, 200, 300])).toBe(1);
    expect(runningHere(working, 1)).toEqual(['1 agent working', '1 terminal running a program']);
    expect(runningHere(quiet, 0)).toEqual([]);
  });
});

describe('Update It on a computer', () => {
  /** `ps` null: it can't be told what runs in the terminals. */
  function updater(state: () => never, shells: number[] = [], ps: string | null = '') {
    const runs: number[] = [];
    const u = new ComputerUpdater({ state, shells: () => shells, ps: async () => (ps === null ? undefined : parsePs(ps)), run: () => void runs.push(Date.now()), name: () => 'mini', everyMs: 20 });
    return { u, runs };
  }

  it('updates at once when nothing runs', async () => {
    const { u, runs } = updater(() => quiet);
    expect((await u.request('ask')).state).toBe('updating');
    expect(runs).toHaveLength(1);
  });

  it('asks first, saying what runs there, and doesn’t update', async () => {
    const { u, runs } = updater(() => working, [200], '  200 1 200 250\n');
    const answer = await u.request('ask');
    expect(answer).toMatchObject({ state: 'busy', running: ['1 agent working', '1 terminal running a program'] });
    expect(answer.message).toMatch(/mini has 1 agent working and 1 terminal running a program/);
    expect(runs).toEqual([]);
  });

  it('when idle: waits for the runs to finish, then updates', async () => {
    let state: never = working;
    const { u, runs } = updater(() => state);
    expect((await u.request('when-idle')).state).toBe('waiting');
    await new Promise((r) => setTimeout(r, 80));
    expect(runs).toEqual([]);
    state = quiet;
    await waitFor(() => runs.length === 1, 3_000);
    u.stop();
  });

  it('now: stops what runs; a terminal it can’t look into counts as busy', async () => {
    const { u, runs } = updater(() => quiet, [100], null);
    expect((await u.request('ask')).running).toEqual(['1 terminal running a program']);
    expect((await u.request('now')).state).toBe('updating');
    expect(runs).toHaveLength(1);
  });

  it('a Beluga that can’t update itself says so', async () => {
    const u = new ComputerUpdater({ state: () => quiet, shells: () => [], ps: async () => [], name: () => 'mini' });
    expect(await u.request('now')).toMatchObject({ state: 'unsupported' });
  });
});

let testnet: Testnet;
const cleanup: Array<() => Promise<void> | void> = [];
beforeAll(async () => {
  testnet = await createTestnet(3);
}, 30_000);
afterAll(async () => {
  await testnet.destroy();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function install(name: string, extra: { ipc?: number; updater?: ComputerUpdater; appUpdate?: (store: Store) => AppUpdateBridge } = {}) {
  // Its name and icon as its own settings keep them (BLG-780).
  const kept: { name: string; icon?: MachineIcon } = { name };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-versions-'));
  const identity = generateIdentity();
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const appUpdate = extra.appUpdate?.(store);
  let host!: CompanionHost;
  const info = async (): Promise<MachineInfo> => ({ at: Date.now(), name: kept.name, ...(kept.icon ? { icon: kept.icon } : {}), version: '0.6.0', ipc: extra.ipc ?? IPC_VERSION, cpus: 4, loadPerCore: 0.1, memory: { freeGB: 4, totalGB: 8 }, agentsRunning: 0, runtimes: [], gh: 'missing', mcp: [], projects: [] });
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
    name: () => kept.name,
    version: '0.6.0',
    setLook: (look) => Object.assign(kept, look),
    platform: 'linux',
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    pollMs: 60_000,
    info,
    ...(extra.updater ? { updater: extra.updater } : {}),
    // A device with the app (BLG-1433): it runs the app, and its window updates it.
    ...(appUpdate ? { appUpdate, screen: () => true } : { screen: () => false }),
  });
  host = new CompanionHost({ identity, store, devices, call: async () => ({ ok: true, value: undefined }), macName: () => name, version: '0.6.0', thumbsDir: path.join(dir, 'thumbs'), uploadsDir: path.join(dir, 'uploads'), dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, coalesceMs: 50, machines });
  cleanup.push(async () => {
    await machines.stop();
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { machines, kept, store };
}

describe('across the link', () => {
  it('a computer on an older protocol is listed read-only, with Update It; it asks, then updates', async () => {
    let state: never = working;
    const runs: number[] = [];
    const updater = new ComputerUpdater({ state: () => state, shells: () => [], ps: async () => [], run: () => void runs.push(1), name: () => 'mini' });
    const app = await install('MacBook');
    const mini = await install('mini', { ipc: Math.max(0, IPC_VERSION - 1), updater });
    const info = await mini.machines.pairStart();
    await app.machines.joinStart(info.link);
    const { id } = await app.machines.joinApprove();
    await app.machines.poll();
    const [view] = app.machines.list();
    if (IPC_VERSION > 0) expect(view).toMatchObject({ skew: 'older', readOnly: true, update: 'computer', note: 'mini runs an older Beluga (0.6.0): Update It to work there again.' });
    // The app's next version (one protocol on) would leave it behind.
    expect(app.machines.leftBehind(IPC_VERSION + 1).map((m) => m.name)).toEqual(['mini']);

    // Update It: something runs there, so it asks.
    const asked = await app.machines.update(id, 'ask');
    expect(asked).toMatchObject({ state: 'busy', running: ['1 agent working'] });
    expect(runs).toEqual([]);
    state = quiet;
    expect((await app.machines.update(id, 'ask')).state).toBe('updating');
    expect(runs).toHaveLength(1);
  }, 120_000);

  it('your other device with the app: Update It asks its window, which says how it goes until it is done (BLG-1433)', async () => {
    let bridge!: AppUpdateBridge;
    const app = await install('MacBook');
    const pc = await install('PC', {
      ipc: Math.max(0, IPC_VERSION - 1),
      // Its updater runs the window's ask (launch.ts wires the same).
      updater: new ComputerUpdater({ state: () => quiet, shells: () => [], ps: async () => [], run: () => bridge.run(), name: () => 'PC' }),
      appUpdate: (store) => (bridge = new AppUpdateBridge({ ask: (ask) => store.dispatch({ type: 'app_update_ask', ask }), screens: () => 1 })),
    });
    const info = await pc.machines.pairStart();
    await app.machines.joinStart(info.link);
    const { id } = await app.machines.joinApprove();
    await app.machines.poll();
    const [view] = app.machines.list();
    expect(view).toMatchObject({ peer: true, info: { updatesApp: true } });
    if (IPC_VERSION > 0) expect(view).toMatchObject({ readOnly: true, update: 'computer', note: 'PC runs an older Beluga (0.6.0): Update It to work there again.' });

    expect((await app.machines.update(id, 'ask')).state).toBe('updating');
    expect(pc.store.getState().appUpdateAsk).toBeDefined();
    // Its window takes the ask and downloads: the app that asked reads how far.
    pc.machines.appUpdateReport({ phase: 'downloading', progress: 0.4, version: '0.7.0' });
    expect(pc.store.getState().appUpdateAsk).toBeUndefined();
    await app.machines.poll();
    const p = app.machines.list()[0]!.info?.appUpdate;
    expect(p).toMatchObject({ phase: 'downloading', progress: 0.4 });
    expect(appUpdateWords('PC', p, true)).toBe('PC is downloading Beluga 0.7.0: 40%');
  }, 120_000);

});

describe('Update It for a device with the app (BLG-1433)', () => {
  it('needs its window open, and says so', async () => {
    const asks: unknown[] = [];
    const bridge = new AppUpdateBridge({ ask: (a) => void asks.push(a), screens: () => 0 });
    const u = new ComputerUpdater({ state: () => quiet, shells: () => [], ps: async () => [], run: bridge.run, name: () => 'PC' });
    expect(await u.request('now')).toMatchObject({ state: 'failed', message: expect.stringContaining('window isn’t open there') });
    expect(asks).toEqual([]);
  });

  it('forgets an old report', () => {
    let now = 1_000;
    const bridge = new AppUpdateBridge({ ask: () => undefined, screens: () => 1, now: () => now });
    bridge.report({ phase: 'installing' });
    expect(bridge.progress()?.phase).toBe('installing');
    now += 16 * 60_000;
    expect(bridge.progress()).toBeUndefined();
  });

  it('the window: downloads, installs once ready, and an earlier phase says nothing', () => {
    const base = { current: '0.6.0', mode: 'ask', waitingOn: [] } as const;
    expect(remoteUpdateStep({ ...base, phase: 'current' }, false)).toEqual({});
    expect(remoteUpdateStep({ ...base, phase: 'current' }, true)).toEqual({ report: { phase: 'current' }, done: true });
    expect(remoteUpdateStep({ ...base, phase: 'downloading', progress: 0.5, available: { version: '0.7.0' } }, true).report).toEqual({ phase: 'downloading', progress: 0.5, version: '0.7.0' });
    expect(remoteUpdateStep({ ...base, phase: 'ready', available: { version: '0.7.0' } }, true)).toEqual({ report: { phase: 'installing', version: '0.7.0' }, install: true });
  });
});
