import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { kindOf } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { accountIdentity, standbyIdentity } from '../src/machines/identity-load.js';
import { hasScreen } from '../src/machines/join.js';
import { Machines } from '../src/machines/machines.js';
import { generateIdentity } from '../src/net/crypto.js';
import { waitFor } from './helpers.js';

/**
 * Add another Mac or PC that has the app (BLG-1336): two installs as the daemon runs them on a local
 * DHT. One with a screen joins as a peer and keeps your identity as its standby copy; a headless one
 * is a computer as before; nothing is signed before you say Add, having compared the pictures.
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
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-peer-pair-'));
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

describe('adding another Mac that has the app', () => {
  it('adds it as a peer with your identity as its standby copy; the two list and reach each other', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    const { offer, added } = await add(studio, air);
    expect(offer.peer).toBe(true);
    expect(added).toMatchObject({ name: 'Air', peer: true });

    // Both are peers of your set now: the one that added it became one too.
    expect(studio.machines.set.isPeer).toBe(true);
    expect(air.machines.set.isPeer).toBe(true);
    expect(air.machines.set.owner().peerId).toBe(studio.identity.peerId);
    // The new one keeps a copy of your identity, and runs your network with it as one more computer of yours (BLG-1486).
    expect(standbyIdentity(air.dir)?.peerId).toBe(studio.identity.peerId);
    expect(accountIdentity(air.dir, air.identity)?.peerId).toBe(studio.identity.peerId);
    const studioId = deviceId(studio.machines.set.self()!);

    // Each lists the other, and each reaches the other over its own link.
    expect(studio.machines.list().map((m) => m.name)).toEqual(['Air']);
    expect(air.machines.list().map((m) => m.name)).toEqual(['Studio']);
    expect(air.machines.list()[0]?.peer).toBe(true);
    const airId = deviceId(air.machines.set.self()!);
    expect(await studio.machines.reach(airId)).toBe(true);
    expect(await air.machines.reach(studioId)).toBe(true);
    expect(air.machines.mayDrive(studio.machines.set.self()!)).toBe(true);
    expect(studio.machines.mayDrive(air.machines.set.self()!)).toBe(true);
  }, 120_000);

  it('adds a headless one as a computer, as before', async () => {
    const studio = await install('Studio', true);
    const box = await install('build-box', false);
    const { offer } = await add(studio, box);
    expect(offer.peer).toBeUndefined();
    const self = box.machines.set.self()!;
    expect(kindOf(self)).toBe('computer');
    expect(standbyIdentity(box.dir)).toBeUndefined();
    // Not let on your network: it has no key of yours to go online with.
    expect(accountIdentity(box.dir, box.identity)).toBeUndefined();
    // The one that added it stays a plain app: there is no other peer to drive it.
    expect(studio.machines.set.isPeer).toBe(false);
    expect(box.machines.mayDrive(studio.machines.set.self()!)).toBe(true);
  }, 120_000);

  // BLG-1409: a PC whose app Beluga didn't see (the exe name) joined as a computer; the link worked one way only.
  it('makes a computer that turns out to have the app one of your devices, and each lists and drives the other', async () => {
    const mac = await install('MacBook', true, { pollMs: 300 });
    let hasApp = false;
    const pc = await install('DESKTOP', false, { screenNow: () => hasApp });
    await add(mac, pc);
    expect(kindOf(pc.machines.set.self()!)).toBe('computer');
    expect(pc.machines.list()).toEqual([]);

    // Its app is seen now: the Mac's next ask hears so and signs it in again as a peer, with your identity as its standby copy.
    hasApp = true;
    await waitFor(() => pc.machines.set.isPeer && standbyIdentity(pc.dir) !== undefined && pc.machines.list().length === 1, 15_000);
    expect(mac.machines.set.isPeer).toBe(true);
    expect(standbyIdentity(pc.dir)?.peerId).toBe(mac.identity.peerId);
    const macId = deviceId(mac.machines.set.self()!);

    // Each lists the other in Your Computers, as a peer, and each may start work on the other.
    expect(mac.machines.list()).toMatchObject([{ name: 'DESKTOP', peer: true }]);
    expect(pc.machines.list()).toMatchObject([{ name: 'MacBook', peer: true }]);
    expect(pc.machines.runOnDevice()).toMatchObject({ role: 'app', computers: [macId] });
    expect(await pc.machines.reach(macId)).toBe(true);
    expect(pc.machines.mayDrive(mac.machines.set.self()!)).toBe(true);
    expect(mac.machines.mayDrive(pc.machines.set.self()!)).toBe(true);
  }, 120_000);
});

describe('whether an install runs the app', () => {
  it('reads BELUGA_SCREEN first, then whether the app is installed', () => {
    const none = (): boolean => false;
    expect(hasScreen({ BELUGA_SCREEN: '1' }, 'linux', none, '/h')).toBe(true);
    expect(hasScreen({ BELUGA_SCREEN: '0' }, 'darwin', () => true, '/h')).toBe(false);
    expect(hasScreen({}, 'darwin', (f) => f === '/Applications/Beluga.app', '/h')).toBe(true);
    expect(hasScreen({}, 'darwin', (f) => f === '/h/Applications/Beluga.app', '/h')).toBe(true);
    expect(hasScreen({}, 'darwin', none, '/h')).toBe(false);
    expect(hasScreen({ LOCALAPPDATA: 'C:\\L' }, 'win32', (f) => f.endsWith('Beluga.exe'), '/h')).toBe(true);
    expect(hasScreen({ LOCALAPPDATA: 'C:\\L' }, 'win32', (f) => f.endsWith('beluga-mac.exe'), '/h')).toBe(true);
    expect(hasScreen({}, 'linux', () => true, '/h')).toBe(false);
  });
});
