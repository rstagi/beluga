import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceKeys, hex, kindOf, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import type { NoiseSocket } from 'hyperdht';
import { enrolSelf } from '../src/machines/enrol-self.js';
import { IDENTITY_FILE, identitiesAtStart, standbyIdentity } from '../src/machines/identity-load.js';
import type { Lease } from '../src/machines/lease.js';
import { Machines } from '../src/machines/machines.js';
import { type Identity, generateIdentity, saveIdentity } from '../src/net/crypto.js';
import { fromStream } from '../src/net/transport.js';

/** A device that holds your identity enrols itself as a peer (BLG-1335). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-enrol-'));
  dirs.push(d);
  return d;
};

/** Beluga in `dir` as the daemon starts it (never started: no node, no dialing). */
function open(dir: string, name: string, address: string, identity: Identity): Machines {
  return new Machines({
    dir,
    identity,
    devices: new DeviceBook(path.join(dir, 'devices.json')),
    node: () => Promise.reject(new Error('no network in this test')),
    address: () => address,
    relayUrl: () => undefined,
    name: () => name,
    version: '0.0.0-test',
    platform: 'macos',
    removePhone: () => undefined,
  });
}

/** Your Mac as it is today: it holds your identity, is an app of your set, and drives a computer. */
function original() {
  const you = generateIdentity();
  const dir = tmp();
  saveIdentity(path.join(dir, IDENTITY_FILE), you);
  const address = 'a1'.repeat(32);
  const machines = open(dir, 'Studio Mac', address, you);
  machines.set.appCert('Studio Mac', 'macos');
  const k = deviceKeys(newSeed());
  const box = machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'build-box', platform: 'linux', role: 'computer' });
  machines.set.add(box);
  machines.book.add({ cert: box, address: 'b2'.repeat(32), relays: [], name: 'build-box', pairedAt: 1 });
  return { you, dir, machines };
}

/** Migration Assistant: the whole ~/.beluga on another Mac. */
function copyOf(dir: string): string {
  const to = tmp();
  cpSync(dir, to, { recursive: true });
  return to;
}

/** One sync from `from` to `to` over an in-memory link: `to` lets it in as its firewall would (by the key it dials with), and accepts it. */
async function syncOnce(from: Machines, to: Machines, toId: string): Promise<void> {
  const ab = new PassThrough();
  const ba = new PassThrough();
  const here = Duplex.from({ readable: ba, writable: ab } as never);
  const there = Duplex.from({ readable: ab, writable: ba } as never);
  (from as unknown as { openLink: Machines['openLink'] }).openLink = async (_r, keyPair = from.keys.link as never) => {
    const cert = to.admit(Buffer.from(keyPair.publicKey).toString('hex'));
    if (!cert) throw new Error('refused by the firewall');
    to.accept(there as unknown as NoiseSocket, cert);
    const socket = fromStream(here, { maxBytes: 8 * 1024 * 1024, open: true, compress: true });
    socket.on('error', () => undefined);
    return socket;
  };
  const record = from.book.get(toId);
  expect(record).toBeDefined();
  expect(await from.syncWith(record!)).toBe(true);
}

/** Your friends network on one computer, as the device set hands it your account's list of computers (BLG-1486). */
function fakeNet(list: string) {
  const took: unknown[] = [];
  const forgot: string[] = [];
  return { took, forgot, ownDeviceList: () => ({ list }), takeOwnDevices: (raw: unknown) => (took.push(raw), true), forgetDevice: (dev: string) => (forgot.push(dev), true) };
}

/** Every file in a folder and what it holds (to say nothing changed). */
const snapshot = (dir: string): Record<string, string> =>
  Object.fromEntries(readdirSync(dir).filter((f) => statSync(path.join(dir, f)).isFile()).map((f) => [f, readFileSync(path.join(dir, f), 'utf8')]));

describe('enrolling a copy of your Beluga as a peer', () => {
  it('gets its own device id and address, is a peer of your set, and the two list each other after one sync', async () => {
    const a = original();
    const aId = deviceId(a.machines.set.self()!);
    const b = copyOf(a.dir);
    const result = await enrolSelf({ dir: b, identity: a.you, name: 'MacBook Air', platform: 'macos', hardware: 'hw-air' });
    expect(result.changed).toBe(true);
    expect(result.device).not.toBe(aId);
    expect(result.address).toMatch(/^[0-9a-f]{64}$/);
    expect(result.address).not.toBe('a1'.repeat(32));
    expect(kindOf(result.cert)).toBe('peer');

    // The daemon on the copy starts as it would.
    const ids = identitiesAtStart(b, () => undefined);
    const bm = open(b, 'MacBook Air', result.address, ids.local);
    expect(deviceId(bm.set.self()!)).toBe(result.device);
    expect(bm.set.isPeer).toBe(true);
    // It lists the Mac it came from (a peer now) and the computer it drove.
    expect(bm.list().map((m) => m.name).sort()).toEqual(['Studio Mac', 'build-box']);
    expect(bm.list().find((m) => m.name === 'Studio Mac')?.peer).toBe(true);

    // One sync: your Mac takes the new set, becomes a peer itself, and lists the copy at its own address.
    // Each hands the other its network's list of your computers on the way (BLG-1486), both ways.
    const netA = fakeNet('A');
    const netB = fakeNet('B');
    a.machines.net = netA;
    bm.net = netB;
    await syncOnce(bm, a.machines, aId);
    expect(netA.took).toEqual([{ list: 'B' }]);
    expect(netB.took).toEqual([{ list: 'A' }]);
    expect(a.machines.set.isPeer).toBe(true);
    const listed = a.machines.list();
    expect(listed.map((m) => m.name).sort()).toEqual(['MacBook Air', 'build-box']);
    expect(a.machines.book.get(result.device)?.address).toBe(result.address);
    // And they drive each other.
    expect(a.machines.mayDrive(bm.set.self()!)).toBe(true);
    expect(bm.mayDrive(a.machines.set.self()!)).toBe(true);
    expect(a.machines.drives(a.machines.book.get(result.device)!)).toBe(true);
    // Introduced once: the next sync dials with its own key, both ways.
    expect(bm.book.get(aId)?.introduce).toBeUndefined();
    await syncOnce(bm, a.machines, aId);
    await syncOnce(a.machines, bm, result.device);
    // The sets settle: a sync back changes nothing more.
    const seq = a.machines.set.roster()!.seq;
    bm.set.merge(a.machines.set.syncFrame());
    a.machines.set.merge(bm.set.syncFrame());
    expect(a.machines.set.roster()!.seq).toBe(seq);
    expect(bm.set.roster()!.seq).toBe(seq);
    // Forgetting a computer here forgets it on your network too.
    const air = a.machines.set.devices().find((c) => deviceId(c) === result.device)!;
    a.machines.forget(result.device);
    expect(netA.forgot).toEqual([air.device]);
  });

  it('keeps your identity and runs your network with it as one more computer, even while an older one holds the lease (BLG-1486)', async () => {
    const a = original();
    const aId = deviceId(a.machines.set.self()!);
    const b = copyOf(a.dir);
    const lease = async (): Promise<Lease> => ({ v: 1, holder: aId, name: 'Studio Mac', at: Date.now() - 30_000, seq: 4 });
    const result = await enrolSelf({ dir: b, identity: a.you, name: 'MacBook Air', platform: 'macos', lease });
    expect(result.next?.id).toBe(aId);
    expect(standbyIdentity(b)?.peerId).toBe(a.you.peerId);
    const ids = identitiesAtStart(b, () => undefined);
    expect(ids.local.peerId).toBe(a.you.peerId);
    expect(ids.you.peerId).toBe(a.you.peerId);
  });

  it('finds a computer of yours from the lease when it has no copy of one, and is the first when nobody holds one', async () => {
    const a = original();
    const aId = deviceId(a.machines.set.self()!);
    // An install signed in with your account file: your set, nothing copied.
    const fresh = tmp();
    const lease = async (): Promise<Lease> => ({ v: 1, holder: aId, name: 'Studio Mac', at: Date.now(), address: 'a1'.repeat(32), seq: 9 });
    await enrolSelf({ dir: fresh, identity: a.you, name: 'Mac mini', platform: 'macos', devset: a.machines.set.syncFrame(), lease });
    const ids = identitiesAtStart(fresh, () => undefined);
    const m = open(fresh, 'Mac mini', 'c3'.repeat(32), ids.local);
    expect(m.book.get(aId)?.address).toBe('a1'.repeat(32));

    // Alone with your identity and a lease nobody renewed: it is you on the network.
    const alone = tmp();
    const you = generateIdentity();
    const stale = async (): Promise<Lease> => ({ v: 1, holder: 'f'.repeat(16), name: 'Old Mac', at: Date.now() - 3_600_000, seq: 1 });
    const r = await enrolSelf({ dir: alone, identity: you, name: 'Mac mini', platform: 'macos', lease: stale });
    expect(r.next).toBeUndefined();
    expect(identitiesAtStart(alone, () => undefined).local.peerId).toBe(you.peerId);
  });

  it('changes nothing when it enrols twice, and enrols again when copied to other hardware', async () => {
    const a = original();
    const b = copyOf(a.dir);
    const first = await enrolSelf({ dir: b, identity: a.you, name: 'MacBook Air', platform: 'macos', hardware: 'hw-air' });
    const before = snapshot(b);
    const again = await enrolSelf({ dir: b, identity: a.you, name: 'MacBook Air', platform: 'macos', hardware: 'hw-air' });
    expect(again.changed).toBe(false);
    expect(again.device).toBe(first.device);
    expect(again.address).toBe(first.address);
    expect(snapshot(b)).toEqual(before);

    const c = copyOf(b);
    const third = await enrolSelf({ dir: c, identity: a.you, name: 'iMac', platform: 'macos', hardware: 'hw-imac' });
    expect(third.changed).toBe(true);
    expect(third.device).not.toBe(first.device);
  });

  it('refuses an install that is a computer of someone else’s devices', async () => {
    const a = original();
    const b = copyOf(a.dir);
    await expect(enrolSelf({ dir: b, identity: generateIdentity(), name: 'x', platform: 'macos' })).rejects.toThrow(/someone else/);
  });
});
