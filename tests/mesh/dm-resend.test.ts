import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { MeshLink } from '../../src/net/mesh/link.js';
import { dmConversation } from '../../src/net/mesh/views.js';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe('a lost receipt heals on a link that stays up (BLG-1207)', () => {
  it('sends a message again until its receipt comes back', async () => {
    const ann = await net.add('ann');
    const bob = await net.add('bob');
    await befriend(ann, bob);
    const annId = ann.identity.peerId;
    const bobId = bob.identity.peerId;
    await settle(() => ann.mesh.isLinked(bobId) && bob.mesh.isLinked(annId));

    // Bob's Mac gets the message, but its receipts are lost on the way back (on whichever of his
    // links to Ann they go: only his have Ann's peer id; a message goes on each, BLG-1482).
    const send = MeshLink.prototype.send;
    let dropped = 0;
    let dropping = true;
    MeshLink.prototype.send = function (this: MeshLink, msg) {
      if (this.peerId === annId && msg.t === 'dm_ack' && dropping) {
        dropped += 1;
        return;
      }
      send.call(this, msg);
    };
    onTestFinished(() => {
      MeshLink.prototype.send = send;
    });

    let relinked = 0;
    const onLink = (peerId: string): void => void (peerId === bobId && (relinked += 1));
    ann.mesh.on('link', onLink);
    onTestFinished(() => void ann.mesh.off('link', onLink));
    const sent = ann.mesh.sendDm(bobId, 'test');
    await settle(() => bob.mesh.conversation(dmConversation(annId)).some((m) => m.id === sent.id));
    expect(dropped).toBeGreaterThanOrEqual(1);
    const status = (): string | undefined => ann.mesh.conversation(dmConversation(bobId)).find((m) => m.id === sent.id)?.status;
    expect(status()).toBe('waiting');
    dropping = false;

    // The link never went down: it goes again on it, and Bob's Mac sends the receipt again.
    await settle(() => status() === 'delivered' || status() === 'seen');
    expect(relinked).toBe(0);
    expect(bob.mesh.conversation(dmConversation(annId)).filter((m) => m.id === sent.id)).toHaveLength(1);
  }, 60_000);
});
