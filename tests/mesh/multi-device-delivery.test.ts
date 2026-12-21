import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MeshLink } from '../../src/net/mesh/link.js';
import { dmConversation } from '../../src/net/mesh/views.js';
import { waitFor } from '../helpers.js';
import { type Crowd, FAST, SLOW, befriend, crowd, settle } from './helpers.js';

/**
 * Theo writes from his MacBook, which has no working link to Kayra; his Mac mini has one (BLG-1503).
 * The message reaches the mini through your computers' sync and must go to Kayra at once on the
 * mini's open link, not when the mini's resend timer next looks at its outbox (a minute or more).
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

/** The mini's resend timer: far longer than delivery may take. */
const SLOW_SYNC = { ...FAST, syncMs: 20_000 };
const AT_ONCE_MS = 5_000 * SLOW;

const linksOf = (mesh: unknown, peerId: string): MeshLink[] => (mesh as { links: { all(p: string): MeshLink[] } }).links.all(peerId);

describe('a message from a computer of yours that cannot reach the friend (BLG-1503)', () => {
  it('goes at once through your computer that can, and shows delivered on both', async () => {
    const kayra = await net.add('kayra', { relay: false });
    let cut = false;
    const K = kayra.identity.peerId;
    const theo = await net.add('theo', { relay: false, blocked: (p) => cut && p === K });
    await befriend(kayra, theo);
    const B = theo.identity.peerId;
    const mini = await net.addDevice(theo, 'theo-mini', { timing: SLOW_SYNC });
    await settle(() => mini.mesh.isFriend(K) && mini.mesh.ownDevices().some((d) => !d.self && d.linked));
    await settle(() => linksOf(mini.mesh, K).length > 0);

    // The MacBook's link to Kayra goes, and no new one can be made (as Theo's MacBook to Kayra's Mac).
    cut = true;
    for (const link of linksOf(theo.mesh, K)) link.terminate();
    await settle(() => linksOf(theo.mesh, K).length === 0 && linksOf(kayra.mesh, B).length === 1);

    const sent = theo.mesh.sendDm(K, 'are you there?');
    const started = Date.now();
    await waitFor(() => kayra.mesh.dmHistory(B).some((m) => m.id === sent.id), AT_ONCE_MS);
    expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
    // Kayra's receipt reached the mini, and the MacBook hears it was delivered.
    const status = (): string | undefined => theo.mesh.conversation(dmConversation(K)).find((m) => m.id === sent.id)?.status;
    await waitFor(() => status() === 'delivered' || status() === 'seen', AT_ONCE_MS);
    expect(kayra.mesh.dmHistory(B).filter((m) => m.id === sent.id)).toHaveLength(1);
  }, 90_000);
});
