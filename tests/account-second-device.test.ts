import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountEngine } from '../src/account/engine.js';
import { type EnrolRequest, freshLease, otherDevices, placeSignedIn, type SecondDeviceDeps } from '../src/account/second-device.js';
import type { DeviceRoster } from '../src/companion/protocol.js';
import { swappableIdentity } from '../src/core/identity.js';
import { TAKEOVER_MS, type Lease } from '../src/machines/lease.js';
import { generateIdentity, type Identity, identityPem } from '../src/net/crypto.js';

const NOW = 1_800_000_000_000;
const MAC_A = 'a'.repeat(64);
const PHONE = 'c'.repeat(64);
const HERE = 'd'.repeat(64);
const homes: string[] = [];

const cert = (device: string, name: string, platform: 'macos' | 'android') => ({ v: 1 as const, owner: 'x', ownerKey: 'k', device, link: device, box: device, name, platform, issuedAt: NOW - 1000, sig: 's' });
function rosterOf(me: Identity, devices: ReturnType<typeof cert>[], forgotten: DeviceRoster['forgotten'] = []): DeviceRoster {
  return { v: 1, owner: me.peerId, ownerKey: me.publicKey, seq: 2, issuedAt: NOW, devices, forgotten, sig: 's' } as DeviceRoster;
}
const leaseOf = (holder: string, at: number): Lease => ({ v: 1, holder: holder.slice(0, 16), name: 'Kayra’s Mac mini', at, seq: 7 });

/** A lease board in memory: what the DHT keeps under your identity's lease key. */
function board(initial?: Lease) {
  let lease = initial;
  return { read: async () => lease, set: (l: Lease | undefined) => void (lease = l) };
}

/** Stands in for enrol-self.ts (BLG-1335): it reads the lease the same way and enrols as one more computer of yours. */
function fakeEnrol(home: string, calls: EnrolRequest[]) {
  return async (req: EnrolRequest) => {
    calls.push(req);
    const lease = await req.lease();
    const live = lease && NOW - lease.at < TAKEOVER_MS ? lease : undefined;
    // As enrol-self does since BLG-1486: your identity is this computer's own now, and its copy kept beside it.
    writeFileSync(path.join(home, 'identity-standby.json'), `${JSON.stringify({ privateKey: identityPem(req.identity) })}\n`);
    writeFileSync(path.join(home, 'identity.json'), `${JSON.stringify({ privateKey: identityPem(req.identity) })}\n`);
    return live ? { next: { id: live.holder, name: live.name } } : {};
  };
}

afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('signing in where the account already lives elsewhere (BLG-1347)', () => {
  const me = generateIdentity();

  it('reads which devices are elsewhere: not phones, not forgotten ones, not this one', () => {
    const roster = rosterOf(me, [cert(MAC_A, 'Mac mini', 'macos'), cert(PHONE, 'Pixel', 'android'), cert(HERE, 'This Mac', 'macos')]);
    expect(otherDevices(roster, HERE).map((d) => d.name)).toEqual(['Mac mini']);
    expect(otherDevices(rosterOf(me, [cert(MAC_A, 'Mac mini', 'macos')], [{ device: MAC_A, at: NOW, by: 'identity', sig: 's' }]))).toEqual([]);
    expect(freshLease(leaseOf(MAC_A, NOW - 15_000), NOW)).toBeDefined();
    expect(freshLease(leaseOf(MAC_A, NOW - TAKEOVER_MS - 1), NOW)).toBeUndefined();
  });

  it('with the account nowhere else, this device becomes the holder', async () => {
    const lease = board();
    await expect(placeSignedIn({ readLease: lease.read, now: () => NOW }, me, undefined)).resolves.toEqual({ kind: 'holder' });
    // A stale lease and no other devices: the holder too.
    lease.set(leaseOf(MAC_A, NOW - TAKEOVER_MS - 5_000));
    await expect(placeSignedIn({ readLease: lease.read, selfDevice: () => HERE, now: () => NOW }, me, rosterOf(me, [cert(HERE, 'This Mac', 'macos')]))).resolves.toEqual({ kind: 'holder' });
  });

  it('with the account live elsewhere and no way to enrol, it refuses rather than make a second you', async () => {
    const deps: SecondDeviceDeps = { readLease: board(leaseOf(MAC_A, NOW - 30_000)).read, now: () => NOW };
    await expect(placeSignedIn(deps, me, undefined)).rejects.toThrow(/live on Kayra’s Mac mini.*second you/);
  });

  it('with the account live elsewhere, sign in from a file ends with this device one more computer of yours, the other as it was', async () => {
    // Device A holds the account, with a fresh lease. Device B signs in with the account file.
    const a = mkdtempSync(path.join(os.tmpdir(), 'beluga-2nd-a-'));
    const b = mkdtempSync(path.join(os.tmpdir(), 'beluga-2nd-b-'));
    homes.push(a, b);
    mkdirSync(path.join(a, 'dms'), { recursive: true });
    writeFileSync(path.join(a, 'identity.json'), `${JSON.stringify({ privateKey: identityPem(me) })}\n`);
    writeFileSync(path.join(a, 'friends.json'), '{"friends":[{"peerId":"friend-a"}]}');
    writeFileSync(path.join(a, 'device-set.json'), JSON.stringify({ v: 1, forgotten: [], roster: rosterOf(me, [cert(MAC_A, 'Mac mini', 'macos')]) }));
    const onA = new AccountEngine({ home: a, you: swappableIdentity(me), stopAccount: async () => {}, startAccount: async () => {}, name: () => 'Kayra' });
    const file = onA.save();
    const aBefore = readFileSync(path.join(a, 'identity.json'), 'utf8');

    const lease = board(leaseOf(MAC_A, NOW - 20_000));
    const calls: EnrolRequest[] = [];
    const you = swappableIdentity(generateIdentity());
    const started: string[] = [];
    const onB = new AccountEngine({
      home: b,
      you,
      here: 'This Mac',
      stopAccount: async () => {},
      startAccount: async () => void started.push(you.current().peerId),
      placeFromFile: (identity, roster) => placeSignedIn({ readLease: lease.read, enrol: fakeEnrol(b, calls), now: () => NOW }, identity, roster),
    });
    const done = await onB.signIn({ file });

    expect(done).toMatchObject({ signedIn: true, peerId: me.peerId, from: 'file', placed: { kind: 'peer', holder: { name: 'Kayra’s Mac mini' } } });
    expect(done.said).toMatch(/This Mac is one more computer of yours, next to Kayra’s Mac mini/);
    // Enrolled with the identity and device set from the file, before the network started.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.identity.peerId).toBe(me.peerId);
    expect(calls[0]?.devset?.roster.devices.map((d) => d.name)).toEqual(['Mac mini']);
    // A is as it was. B runs your network too (BLG-1486), with the account's own key: never a key of its own.
    expect((await lease.read())?.holder).toBe(MAC_A.slice(0, 16));
    expect(readFileSync(path.join(a, 'identity.json'), 'utf8')).toBe(aBefore);
    expect(started).toEqual([me.peerId]);
    expect(JSON.parse(readFileSync(path.join(b, 'identity-standby.json'), 'utf8')).privateKey).toBe(identityPem(me));
    // The account is still you here: its status, a save, and a sign out and back in keep its own identity.
    expect(onB.status()).toMatchObject({ signedIn: true, peerId: me.peerId });
    const again = onB.save();
    expect(again.length).toBeGreaterThan(0);
    await onB.signOut();
    await onB.signIn({ peerId: me.peerId });
    expect(onB.status().peerId).toBe(me.peerId);
  });

  it('a placement that fails leaves the device signed out with nothing of the account', async () => {
    const a = mkdtempSync(path.join(os.tmpdir(), 'beluga-2nd-a-'));
    const b = mkdtempSync(path.join(os.tmpdir(), 'beluga-2nd-b-'));
    homes.push(a, b);
    writeFileSync(path.join(a, 'identity.json'), `${JSON.stringify({ privateKey: identityPem(me) })}\n`);
    const file = new AccountEngine({ home: a, you: swappableIdentity(me), stopAccount: async () => {}, startAccount: async () => {} }).save();
    const onB = new AccountEngine({
      home: b,
      you: swappableIdentity(generateIdentity()),
      stopAccount: async () => {},
      startAccount: async () => {},
      placeFromFile: (identity, roster) => placeSignedIn({ readLease: board(leaseOf(MAC_A, NOW - 1_000)).read, now: () => NOW }, identity, roster),
    });
    await expect(onB.signIn({ file })).rejects.toThrow(/second you/);
    expect(onB.status()).toMatchObject({ signedIn: false, accounts: [] });
  });
});
