import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

/**
 * A fresh DHT node after a wake or a network change (BLG-1594): the Mac goes on over it without a
 * restart. Friends link again, messages flow both ways, and an invitation made before still works.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe('Mesh.renewNode', () => {
  it('links come back on the fresh node, and invitations listen on it too', async () => {
    const ann = await net.add('ann');
    const bob = await net.add('bob');
    await befriend(ann, bob);
    const invite = await bob.mesh.createInvite();

    await bob.mesh.renewNode();
    await settle(() => ann.friend(bob.identity.peerId)?.online && bob.friend(ann.identity.peerId)?.online);

    bob.mesh.sendDm(ann.identity.peerId, 'back after the VPN went');
    await settle(() => ann.mesh.dmHistory(bob.identity.peerId).some((m) => m.text === 'back after the VPN went'));
    ann.mesh.sendDm(bob.identity.peerId, 'welcome back');
    await settle(() => bob.mesh.dmHistory(ann.identity.peerId).some((m) => m.text === 'welcome back'));

    // The invitation from before the renewal is heard on the new node.
    const cat = await net.add('cat');
    await cat.mesh.accept(invite.link);
    await settle(() => bob.friend(cat.identity.peerId)?.online);
    expect(bob.mesh.summary().self?.reach).toBeUndefined();
  }, 60_000);
});
