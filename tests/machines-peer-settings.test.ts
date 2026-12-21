import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type { NoiseSocket } from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { kindLine } from '../packages/mac/src/machines/model.js';
import { runsOnRows } from '../packages/mac/src/machines/runs-on-model.js';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { IPC_VERSION, encodeFrame } from '../src/ipc/protocol.js';
import { Machines, type MachineView } from '../src/machines/machines.js';
import { LOCAL_SETTINGS, type SettingsSync } from '../src/machines/sync.js';
import { statusLine, whatItIs, whyNot } from '../src/machines/words.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';
import { fromStream } from '../src/net/transport.js';

/** Your Computers on every peer (BLG-1338): what each one is, and Let My Other Devices Run Work Here. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Only what Machines reads of your settings here: this device's own switch. */
const settingsWith = (prefs: Record<string, unknown>): SettingsSync =>
  ({ current: () => prefs, start: () => undefined, stop: () => undefined, frame: () => ({}), merge: () => false, forget: () => undefined, secretsOn: () => false, view: () => ({ synced: 0, conflicts: [] }) }) as unknown as SettingsSync;

function install(name: string, prefs: Record<string, unknown> = {}, identity: Identity = generateIdentity()) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-peer-settings-'));
  dirs.push(dir);
  const keys = deviceKeys(newSeed());
  const adopted: string[] = [];
  const machines = new Machines({
    dir,
    identity,
    keys,
    devices: new DeviceBook(path.join(dir, 'devices.json')),
    node: () => Promise.reject(new Error('no network in this test')),
    address: () => hex(keys.link.publicKey),
    relayUrl: () => undefined,
    name: () => name,
    version: '0.0.0-test',
    platform: 'macos',
    removePhone: () => undefined,
    settings: settingsWith(prefs),
    adopt: (_socket, hello) => void adopted.push(hello),
  });
  return { name, keys, machines, adopted, prefs };
}

/** Two peers of one set, each in the other's book. */
function twoPeers(airPrefs: Record<string, unknown> = {}) {
  const studio = install('Studio');
  studio.machines.set.appCert('Studio', 'macos', { peer: true });
  const air = install('Air', airPrefs);
  const k = air.keys;
  const cert = studio.machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'Air', platform: 'macos', role: 'app' }, { peer: true });
  air.machines.set.joined(cert, studio.machines.set.add(cert));
  const studioCert = studio.machines.set.self()!;
  studio.machines.book.add({ cert, address: cert.link, relays: [], name: 'Air', pairedAt: 1 });
  air.machines.book.add({ cert: studioCert, address: studioCert.link, relays: [], name: 'Studio', pairedAt: 1 });
  return { studio, air };
}

/** An in-memory link from `from` into `to`'s door, as its firewall would let it in. */
function link(from: ReturnType<typeof install>, to: ReturnType<typeof install>) {
  const ab = new PassThrough();
  const ba = new PassThrough();
  const cert = to.machines.admit(hex(from.keys.link.publicKey));
  expect(cert).toBeDefined();
  to.machines.accept(Duplex.from({ readable: ab, writable: ba } as never) as unknown as NoiseSocket, cert!);
  const socket = fromStream(Duplex.from({ readable: ba, writable: ab } as never), { maxBytes: 8 * 1024 * 1024, open: true, compress: true });
  socket.on('error', () => undefined);
  return socket;
}

/** Studio syncs with Air once over an in-memory link (what the poll does every 30 s). */
async function sync(studio: ReturnType<typeof install>, air: ReturnType<typeof install>): Promise<void> {
  (studio.machines as unknown as { openLink: Machines['openLink'] }).openLink = async () => link(studio, air);
  expect(await studio.machines.syncWith(studio.machines.book.get(deviceId(air.machines.set.self()!))!, true)).toBe(true);
}

describe('what a device of yours is', () => {
  it('says a peer is a Mac or PC with the app, and a computer by its kind', () => {
    expect(whatItIs({ platform: 'macos', peer: true })).toBe('Mac with the app');
    expect(whatItIs({ platform: 'macos', kind: 'macbook', peer: true })).toBe('MacBook with the app');
    expect(whatItIs({ platform: 'windows', peer: true })).toBe('PC with the app');
    expect(whatItIs({ platform: 'linux', kind: 'aws' })).toBe('AWS');
    expect(statusLine({ platform: 'macos', peer: true, info: { memory: { freeGB: 12 }, runtimes: [] } })).toBe('Mac with the app · 12 GB free');
    expect(kindLine({ platform: 'macos', kind: 'mac-studio', region: undefined, peer: true })).toBe('Mac Studio with the app');
    expect(kindLine({ platform: 'linux', kind: 'aws', region: 'eu-west-1' })).toBe('AWS · eu-west-1');
  });
});

describe('Let My Other Devices Run Work Here', () => {
  it('is this device’s own setting, never synced', () => {
    expect(LOCAL_SETTINGS).toContain('othersRunHere');
  });

  it('on (the default): another peer drives it and lists it as one that can take work', async () => {
    const { studio, air } = twoPeers();
    await sync(studio, air);
    const listed = studio.machines.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ name: 'Air', peer: true, status: 'online' });
    expect(listed[0]?.closed).toBeUndefined();
    const socket = link(studio, air);
    socket.send(encodeFrame({ t: 'hello', token: 'x'.repeat(32), ipc: IPC_VERSION, kind: 'mac', version: '0.0.0-test', caps: [] } as never));
    await new Promise((r) => setTimeout(r, 50));
    expect(air.adopted).toHaveLength(1);
  });

  it('off: its door refuses another device in words, and the other’s Runs on row says why and can’t be picked', async () => {
    const { studio, air } = twoPeers({ othersRunHere: false });
    await sync(studio, air);
    const view = studio.machines.list()[0] as MachineView;
    expect(view.closed).toBe(true);
    // Ready in every other way: online, Claude set up there.
    const ready = { ...view, status: 'online', info: { at: Date.now(), cpus: 4, loadPerCore: 0, memory: { freeGB: 8, totalGB: 16 }, runtimes: [{ id: 'claude', state: 'ready' }] } } as MachineView;
    const row = runsOnRows([ready], 'claude', 'Studio').find((r) => r.value === view.id)!;
    expect(row.disabled).toBe(true);
    expect(row.line).toMatch(/doesn’t take work from your other devices/);

    const socket = link(studio, air);
    const said = new Promise<string>((resolve) => socket.once('message', (t) => resolve(String(t))));
    const closed = new Promise<number>((resolve) => socket.once('close', (code: number) => resolve(code)));
    socket.send(encodeFrame({ t: 'hello', token: 'x'.repeat(32), ipc: IPC_VERSION, kind: 'mac', version: '0.0.0-test', caps: [] } as never));
    expect(await said).toMatch(/Let My Other Devices Run Work Here/);
    expect(await closed).toBe(4003);
    expect(air.adopted).toHaveLength(0);

    // Turned back on: the next sync says so, and it can be picked again.
    air.prefs.othersRunHere = true;
    await sync(studio, air);
    expect(studio.machines.list()[0]?.closed).toBeUndefined();
  });

  it('a closed device says so whatever else is true of it', () => {
    expect(whyNot({ status: 'online', closed: true, info: { memory: { freeGB: 8 }, runtimes: [{ id: 'claude', state: 'ready' }] } }, 'claude')).toMatch(/doesn’t take work/);
    expect(whyNot({ status: 'online', info: { memory: { freeGB: 8 }, runtimes: [{ id: 'claude', state: 'ready' }] } }, 'claude')).toBeUndefined();
  });
});
