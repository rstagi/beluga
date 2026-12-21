import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import DHT from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { FactoryRelay } from '../src/factory/relay.js';
import type { MeshLink } from '../src/net/mesh/link.js';
import type { RelayHost } from '../src/net/mesh/mesh.js';
import { FAST, type Crowd, type Person, befriend, crowd, settle } from './mesh/helpers.js';

/** BLG-1562: two members who can't connect directly link through the factory, and only members do. */

let net: Crowd | undefined;
let node: DHT | undefined;
let relay: FactoryRelay | undefined;

afterEach(async () => {
  await relay?.stop();
  relay = undefined;
  await node?.destroy();
  node = undefined;
  await net?.close();
  net = undefined;
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the factory relays links between its members', () => {
  it('carries a link between two members who can’t dial each other, refuses a non-member, and drops what isn’t a tunnel', async () => {
    net = await crowd();
    node = new DHT({ bootstrap: net.testnet.bootstrap, host: '127.0.0.1' });
    const members = new Map<string, string>();
    const log: string[] = [];
    relay = new FactoryRelay({ keyFile: path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-relay-')), 'relay-key.json'), node: async () => node!, memberKey: (peer) => members.get(peer), timing: FAST, log: (l) => log.push(l) });
    await relay.start();
    const address = relay.address!;

    // Everyone's direct dials to everyone else fail; each knows the factory (the outsider too, as if it had learned its address).
    const people: Person[] = [];
    const hosts = (): RelayHost[] => [{ address, name: 'build-box', members: [...members.keys()] }];
    // Only the factory's relay is dialed directly.
    const noDirect = { blocked: (peerId: string) => !peerId.startsWith('relay~') };
    const ata = await net.add('ata', noDirect);
    const kay = await net.add('kay', noDirect);
    const out = await net.add('out', noDirect);
    people.push(ata, kay, out);
    members.set(ata.identity.peerId, ata.identity.publicKey);
    members.set(kay.identity.peerId, kay.identity.publicKey);
    for (const p of people) p.mesh.setRelayHosts(p === out ? () => [{ address, name: 'build-box', members: [ata.identity.peerId, out.identity.peerId] }] : hosts);

    // The two members link to the factory, and to each other through it.
    await settle(() => relay!.linked().includes(ata.identity.peerId) && relay!.linked().includes(kay.identity.peerId));
    await befriend(ata, kay);
    expect(ata.friend(kay.identity.peerId)?.via).toBe('relay');
    ata.mesh.sendDm(kay.identity.peerId, 'Through build-box');
    await settle(() => kay.seen.some((m) => m.text === 'Through build-box'));

    // The outsider never gets in, and a member's tunnel to them is refused: ata and out stay apart.
    const invite = await ata.mesh.createInvite();
    await out.mesh.accept(invite.link);
    await settle(() => ata.friend(out.identity.peerId));
    await pause(3_000);
    expect(relay.linked()).not.toContain(out.identity.peerId);
    expect(ata.friend(out.identity.peerId)?.online).toBe(false);

    // A dm or gateway frame sent to the factory itself is dropped and noted, never handed on.
    const link = (ata.mesh as unknown as { links: { get(id: string): MeshLink | undefined } }).links.get(`relay~${address.slice(0, 26)}`);
    expect(link?.isOpen).toBe(true);
    const before = kay.seen.length;
    link!.send({ t: 'dm', id: 'not-for-the-factory', text: 'hello factory', ts: Date.now() });
    link!.send({ t: 'gw', p: { k: 'ask' } });
    await settle(() => relay!.dropped.get('dm') === 1 && relay!.dropped.get('gw') === 1);
    expect(kay.seen.length).toBe(before);
    expect(log.some((l) => l.includes('dropped a dm frame'))).toBe(true);
    for (const l of log) for (const p of people) expect(l).not.toContain(p.identity.peerId);

    // A removed member's links through it close at once.
    members.delete(kay.identity.peerId);
    relay.membersChanged();
    await settle(() => !relay!.linked().includes(kay.identity.peerId));
  }, 90_000);
});
