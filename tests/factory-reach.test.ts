import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import DHT from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { CompanionClient, pairDevice } from '../src/companion/client.js';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import type { OpenRelay } from '../src/companion/dial.js';
import type { RelayTunnel } from '../src/companion/reach.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import type { FactoryView } from '../src/shared/factory.js';
import { MemberBook } from '../src/factory/members.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { nodeOpenRelay } from '../src/machines/enroll.js';
import { generateIdentity } from '../src/net/crypto.js';
import { meshKeys } from '../src/net/mesh/keys.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * Reaching a factory (BLG-1570): a member's phones come in as that member's, with the phone's limits
 * and the member's; a removed member's phone, or one forgotten, is refused. A join gets through the
 * factory's relay when the direct way is blocked, and a relay that changes what it carries breaks it.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('a member’s phones at the firewall', () => {
  it('lets in a phone in a live member’s newest roster, and not one forgotten or of a removed member', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-reach-'));
    dirs.push(dir);
    const identity = generateIdentity();
    const set = new DeviceSet({ file: path.join(dir, 'set.json'), keys: deviceKeys(newSeed()), identity });
    set.appCert('Mac', 'macos');
    const pk = deviceKeys(newSeed());
    const phone = set.issue({ device: hex(pk.device.publicKey), link: hex(pk.link.publicKey), box: hex(pk.box.publicKey), name: 'Pixel', platform: 'android', role: 'phone' });
    set.add(phone);
    const other = generateIdentity();
    const book = new MemberBook({ file: path.join(dir, 'members.json') });
    book.join((await meshKeys(identity)).card, 'Alice', 'admin', set.roster());
    book.join((await meshKeys(other)).card, 'Bob', 'admin');

    expect(book.admitPhone(phone.link)?.member.name).toBe('Alice');
    // A phone never passes as an app, nor an app as a phone.
    expect(book.admit(phone.link)).toBeUndefined();
    expect(book.admitPhone(set.self()!.link)).toBeUndefined();
    // Forgotten in her roster: refused.
    set.forget(phone.device);
    expect(book.takeRoster(identity.peerId, set.roster(), set.forgotten()).map((c) => c.device)).toEqual([phone.device]);
    expect(book.admitPhone(phone.link)).toBeUndefined();
    // Paired again (a newer certificate), then Alice removed: refused at once.
    const again = set.issue({ device: hex(pk.device.publicKey), link: hex(pk.link.publicKey), box: hex(pk.box.publicKey), name: 'Pixel', platform: 'android', role: 'phone' });
    set.add(again);
    book.takeRoster(identity.peerId, set.roster(), set.forgotten());
    expect(book.admitPhone(phone.link)?.cert.issuedAt).toBe(again.issuedAt);
    book.remove(other.peerId, identity.peerId);
    expect(book.admitPhone(phone.link)).toBeUndefined();
  }, 30_000);
});

const net = useFactoryNet();
const WA = 'wt-aaaaaaaa-aaa';
const WB = 'wt-bbbbbbbb-bbb';
const WP = 'wt-pppppppp-ppp';
const workspace = (id: string, by: AskedBy, name: string) => ({ id, name, kind: 'chat', path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false, askedBy: by });

describe('a member’s phone on the test network', () => {
  it('lists the factory’s chats with its owner’s Mac off, with the phone’s limits and the member’s, and is cut off with the member', async () => {
    const { box, alice, bob, screenB, fid } = await net.factoryWithTwo();
    const asAlice: AskedBy = { kind: 'member', id: alice.identity.peerId, name: 'Alice' };
    const asBob: AskedBy = { kind: 'member', id: bob.identity.peerId, name: 'Bob' };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [workspace(WA, asAlice, 'Fix the login'), workspace(WB, asBob, 'Bob’s open chat'), workspace(WP, asBob, 'Bob’s private chat')] }] } as never);
    await screenB.call('factory.access.set', fid, { kind: 'chat', id: WP }, 'private');

    // Alice pairs her phone with her Mac: it joins her roster, which reaches the factory.
    const node = new DHT({ bootstrap: net.bootstrap(), host: '127.0.0.1' });
    net.cleanup(() => node.destroy({ force: true }));
    const keys = deviceKeys(newSeed());
    const info = await alice.host.pairStart();
    const paired = pairDevice(node, info.link, { keys, name: 'Pixel 9', platform: 'android', app: '1.0.0' }, { timeoutMs: 20_000 });
    await waitFor(() => alice.store.getState().companion.pairing?.waiting, 15_000);
    alice.host.pairApprove();
    const phone = (await paired).cert;
    await waitFor(() => box.machines.phone(phone.link), 15_000);
    // Her Mac tells the phone where the factory is, as for a computer of hers.
    expect(alice.machines.forPhones()).toEqual([expect.objectContaining({ name: 'build-box', address: box.host.address(), factory: true })]);

    // Bob becomes an admin and Alice a member, so what her phone sees and may do is a member's.
    box.factory!.members.setRole(alice.identity.peerId, bob.identity.peerId, 'admin');
    box.factory!.members.setRole(bob.identity.peerId, alice.identity.peerId, 'member');

    // Her Mac goes off. The phone reaches the factory straight.
    await alice.stop();
    const views: Array<{ topic: string; data: unknown }> = [];
    const client = new CompanionClient({ node, address: box.host.address(), link: keys.link, app: '1.0.0', platform: 'android', topics: ['work'] });
    net.cleanup(() => client.close());
    const closes: number[] = [];
    client.on('close', (code: number) => closes.push(code));
    client.on('view', (topic: string, data: unknown) => views.push({ topic, data }));
    expect((await client.connect()).mac.name).toBe('build-box');
    const work = await waitFor(() => views.find((v) => v.topic === 'work'), 10_000);
    const seen = JSON.stringify(work.data);
    expect(seen).toContain('Fix the login');
    expect(seen).toContain('Bob’s open chat');
    expect(seen).not.toContain('Bob’s private chat');

    // Its calls run as Alice, with the phone's limits, then hers.
    expect(((await client.call('factory.list', [])) as FactoryView[])[0]!.you.role).toBe('member');
    await expect(client.call('session.setPrefs', [{ theme: 'calm' }])).rejects.toThrow(/only on/);
    await expect(client.call('host.stopRun', [`ws:${WB}`])).rejects.toThrow(/another member/);

    // Alice is removed: her phone is cut off at once, and refused from then on.
    box.factory!.members.remove(bob.identity.peerId, alice.identity.peerId);
    await waitFor(() => closes.length > 0, 10_000);
    expect(box.machines.phone(phone.link)).toBeUndefined();
  }, 120_000);
});

describe('joining through the relay', () => {
  const tunnel: RelayTunnel = async (port) => ({ url: `ws://127.0.0.1:${port}/companion`, close: () => undefined });

  it('completes over the factory’s relay when the direct dial is blocked', async () => {
    const box = await net.install('build-box', { factory: true, relay: tunnel, refuseDirect: true });
    await waitFor(() => box.host.relayUrl(), 20_000);
    const invite = await box.factory!.invite();
    expect(invite.link).toContain('?r=');
    const alice = await net.install('Alice', { refuseDirect: true });
    expect(await alice.machines.joinFactory(invite.link)).toMatchObject({ kind: 'joined', role: 'admin' });
    // The door goes the same way afterwards.
    const screen = await net.screenOn(alice, alice.machines.factories()[0]!.cert.device.slice(0, 16));
    expect(screen.store.getDomain().room).toBe("build-box's room");
  }, 120_000);

  it('fails when the relay changes what it carries, and the invite still works after', async () => {
    const box = await net.install('build-box', { factory: true, relay: tunnel, refuseDirect: true });
    await waitFor(() => box.host.relayUrl(), 20_000);
    const invite = await box.factory!.invite();
    let tamper = true;
    // A relay that flips a bit in everything it carries after the first few frames.
    const tampering: OpenRelay = (url) => {
      const pipe = nodeOpenRelay(url);
      let sent = 0;
      return {
        send: (data) => {
          sent += 1;
          if (!tamper || sent < 3) return pipe.send(data);
          const changed = Buffer.from(data);
          changed[changed.length - 1]! ^= 0x01;
          pipe.send(changed);
        },
        close: () => pipe.close(),
        onOpen: (fn) => pipe.onOpen(fn),
        onMessage: (fn) => pipe.onMessage(fn),
        onClose: (fn) => pipe.onClose(fn),
      };
    };
    const alice = await net.install('Alice', { refuseDirect: true, openRelay: tampering });
    await expect(alice.machines.joinFactory(invite.link)).rejects.toThrow(/factory/);
    expect(box.factory!.members.live()).toEqual([]);
    expect(alice.machines.factories()).toEqual([]);
    // Nothing was used up: the same invite works through an honest relay.
    tamper = false;
    expect(await alice.machines.joinFactory(invite.link)).toMatchObject({ kind: 'joined' });
  }, 120_000);
});
