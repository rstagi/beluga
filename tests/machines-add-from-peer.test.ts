import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { kindOf } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { STANDBY_IDENTITY, standbyIdentity } from '../src/machines/identity-load.js';
import { Machines } from '../src/machines/machines.js';
import { generateIdentity } from '../src/net/crypto.js';
import { waitFor } from './helpers.js';

/**
 * Add a device from any Mac or PC of yours (BLG-1430), not only the first one: a peer signs the new
 * device in with its standby copy of your identity, the same pictures first, and the set reaches the
 * others. One without a copy says which device holds your identity, whether it answers, and what to do.
 */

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

async function install(name: string, screen: boolean, opts: { screenNow?: () => boolean; pollMs?: number } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-add-from-peer-'));
  const identity = generateIdentity();
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  let host!: CompanionHost;
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
    name: () => name,
    version: '0.9.0',
    platform: screen ? 'macos' : 'linux',
    screen: opts.screenNow ?? (() => screen),
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    retryMs: 300,
    info: async () => ({ at: Date.now(), cpus: 4, loadPerCore: 0.5, memory: { freeGB: 6, totalGB: 16 }, agentsRunning: 0, runtimes: [], gh: 'signed_in' as const, mcp: [], projects: [] }),
    pollMs: opts.pollMs ?? 60_000,
  });
  host = new CompanionHost({
    identity,
    store,
    devices,
    call: async () => ({ ok: true, value: undefined }),
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
  });
  cleanup.push(async () => {
    await machines.stop();
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { dir, identity, host, machines };
}
type Install = Awaited<ReturnType<typeof install>>;

/** `other` opens a pairing; `adder` dials it; both show the same pictures; nothing is signed until Add. */
async function add(adder: Install, other: Install) {
  const info = await other.machines.pairStart();
  const offer = await adder.machines.joinStart(info.link);
  expect(other.machines.pairStatus().open?.waiting?.fingerprint).toBe(offer.fingerprint);
  // Waiting on you: neither side has signed or kept anything yet.
  expect(adder.machines.set.devices().map((c) => c.name)).not.toContain(offer.name);
  expect(other.machines.set.owner().peerId).toBe(other.identity.peerId);
  const added = await adder.machines.joinApprove();
  await waitFor(() => other.machines.pairStatus().last?.kind === 'joined', 10_000);
  return { offer, added };
}

describe('adding a device from a peer, not the first one', () => {
  it('a second Mac adds a third device as a peer, with the same pictures, and the first one hears', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    await add(studio, air);
    // Air never held your identity, yet it adds devices and looks for them nearby.
    expect(air.machines.set.holdsIdentity).toBe(false);
    expect(air.machines.addsHere()).toBe(true);
    expect(air.machines.pairStatus().owner).toMatchObject({ self: false, adds: true });
    expect(air.machines.pairStatus().owner.why).toBeUndefined();

    const pc = await install('PC', true);
    const { offer, added } = await add(air, pc);
    expect(offer.peer).toBe(true);
    expect(offer.fingerprint).toMatch(/\S/);
    expect(added).toMatchObject({ name: 'PC', peer: true });
    // The new one is in your set, with your identity as its standby copy: the same as one the first Mac added.
    expect(pc.machines.set.owner().peerId).toBe(studio.identity.peerId);
    expect(pc.machines.set.isPeer).toBe(true);
    expect(standbyIdentity(pc.dir)?.peerId).toBe(studio.identity.peerId);
    expect(pc.machines.addsHere()).toBe(true);

    // The first Mac hears of it on the next sync and lists it; nothing Air signed is dropped there.
    air.machines.syncAll();
    const pcId = deviceId(pc.machines.set.self()!);
    await waitFor(() => studio.machines.set.devices().some((c) => deviceId(c) === pcId), 15_000);
    studio.machines.syncAll();
    await waitFor(() => studio.machines.list().some((m) => m.name === 'PC'), 15_000);
    await waitFor(() => air.machines.set.devices().some((c) => deviceId(c) === pcId), 15_000);
    expect(await studio.machines.reach(pcId)).toBe(true);
  }, 180_000);

  it('a second Mac adds a headless computer too', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    await add(studio, air);
    const box = await install('build-box', false);
    const { offer } = await add(air, box);
    expect(offer.peer).toBeUndefined();
    expect(kindOf(box.machines.set.self()!)).toBe('computer');
    expect(box.machines.set.owner().peerId).toBe(studio.identity.peerId);
    air.machines.syncAll();
    const boxId = deviceId(box.machines.set.self()!);
    await waitFor(() => studio.machines.set.devices().some((c) => deviceId(c) === boxId), 15_000);
  }, 180_000);

  it('one with no copy of your account key says so, and where to add from', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    await add(studio, air);
    rmSync(path.join(air.dir, STANDBY_IDENTITY));
    expect(air.machines.addsHere()).toBe(false);
    expect(air.machines.nearbyList()).toEqual([]);
    expect(air.machines.pairStatus().owner).toMatchObject({ adds: false, why: expect.any(String) });
    await expect(air.machines.inviteStart()).rejects.toThrow();
  }, 180_000);
});
