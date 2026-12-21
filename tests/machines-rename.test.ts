import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { Machines } from '../src/machines/machines.js';
import { generateIdentity } from '../src/net/crypto.js';
import type { MachineIcon } from '../src/shared/settings-schema.js';
import { waitFor } from './helpers.js';

/**
 * Rename any computer of yours from any of your devices (BLG-1442): the name is kept on the renamed
 * computer, which then says it on every sync, so all your devices show it; the latest rename wins.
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

async function install(name: string) {
  const kept: { name: string; icon?: MachineIcon } = { name };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-rename-'));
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
    name: () => kept.name,
    icon: () => kept.icon,
    setLook: (look) => Object.assign(kept, look),
    version: '0.9.0',
    platform: 'macos',
    screen: () => true,
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    retryMs: 300,
    info: async () => ({ at: Date.now(), name: kept.name, ...(kept.icon ? { icon: kept.icon } : {}), cpus: 4, loadPerCore: 0.5, memory: { freeGB: 6, totalGB: 16 }, agentsRunning: 0, runtimes: [], gh: 'signed_in' as const, mcp: [], projects: [] }),
    pollMs: 60_000,
  });
  host = new CompanionHost({ identity, store, devices, call: async () => ({ ok: true, value: undefined }), macName: () => kept.name, version: '0.9.0', thumbsDir: path.join(dir, 'thumbs'), uploadsDir: path.join(dir, 'uploads'), dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, coalesceMs: 50, machines });
  cleanup.push(async () => {
    await machines.stop();
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { kept, machines };
}
type Install = Awaited<ReturnType<typeof install>>;

async function add(adder: Install, other: Install): Promise<string> {
  const info = await other.machines.pairStart();
  await adder.machines.joinStart(info.link);
  const { id } = await adder.machines.joinApprove();
  return id;
}

const nameOn = (on: Install, id: string): string | undefined => on.machines.list().find((m) => m.id === id)?.name;

describe('rename any computer of yours from any device (BLG-1442)', () => {
  it('a rename from another device reaches the renamed one and the rest; renaming itself does too; the latest wins', async () => {
    const studio = await install('Studio');
    const air = await install('Air');
    const pc = await install('PC');
    const airId = await add(studio, air);
    const pcId = await add(studio, pc);
    // Air and PC hear of each other through Studio, then dial each other themselves.
    studio.machines.syncAll();
    await waitFor(() => air.machines.list().some((m) => m.id === pcId) && pc.machines.list().some((m) => m.id === airId), 20_000);

    // Studio renames PC: PC keeps it, and Air (which didn't rename it) shows it too.
    const view = await studio.machines.look(pcId, { name: 'Gaming PC', icon: 'desktop' });
    expect(view).toMatchObject({ name: 'Gaming PC', icon: 'desktop' });
    expect(pc.kept).toMatchObject({ name: 'Gaming PC', icon: 'desktop' });
    await waitFor(() => nameOn(air, pcId) === 'Gaming PC', 20_000);

    // Air renames itself, in its own row: Studio and PC show the new name.
    expect(air.machines.here()).toMatchObject({ id: airId, name: 'Air' });
    expect(await air.machines.look('here', { name: 'Travel Air' })).toMatchObject({ id: airId, name: 'Travel Air' });
    await waitFor(() => nameOn(studio, airId) === 'Travel Air' && nameOn(pc, airId) === 'Travel Air', 20_000);

    // PC renames Studio, then Air renames it again: the latest wins everywhere.
    const studioId = studio.machines.here().id;
    await pc.machines.look(studioId, { name: 'Desk Studio' });
    await air.machines.look(studioId, { name: 'Studio Max' });
    expect(studio.kept.name).toBe('Studio Max');
    await waitFor(() => nameOn(pc, studioId) === 'Studio Max' && nameOn(air, studioId) === 'Studio Max', 20_000);
  }, 180_000);
});
