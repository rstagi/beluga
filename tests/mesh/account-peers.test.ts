import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dmConversation } from '../../src/net/mesh/views.js';
import { type Crowd, type Person, befriend, crowd, settle, texts } from './helpers.js';

/**
 * Every computer a full peer (BLG-1483): Theo's MacBook and Mac mini keep the same messages, reads,
 * status, name and groups, catch up after time apart, fill a gap from a friend's copy when they were
 * never on together, and reach each other through a friend's Mac when there's no direct route.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

const has = (p: Person, peerId: string, id: string): boolean => p.mesh.dmHistory(peerId).some((m) => m.id === id);
const linkedToOwn = (p: Person): boolean => p.mesh.ownDevices().some((d) => !d.self && d.linked);

describe('your computers keep the same network (BLG-1483)', () => {
  it('messages, edits, reactions, reads, who you are and groups; after time apart; and from a friend', async () => {
    const kayra = await net.add('kayra');
    const theo = await net.add('theo');
    await befriend(kayra, theo);
    const mini = await net.addDevice(theo, 'theo-mini');
    const K = kayra.identity.peerId;
    const B = theo.identity.peerId;
    await settle(() => mini.mesh.isFriend(K) && linkedToOwn(mini));
    await settle(() => kayra.mesh.linkedDevices(B).length === 2);

    // Both ways: Kayra's message is on both; Theo's answer from the MacBook is his on the mini too, delivered.
    const hi = kayra.mesh.sendDm(B, 'hi theo');
    const reply = theo.mesh.sendDm(K, 'hi kayra');
    await settle(() => has(mini, K, hi.id) && mini.mesh.dmHistory(K).find((m) => m.id === reply.id)?.mine);
    await settle(() => mini.mesh.dmHistory(K).find((m) => m.id === reply.id)?.status === 'delivered');

    // An edit on the MacBook; a reaction and a read on the mini: on both, once.
    theo.mesh.editMessage(dmConversation(K), reply.id, 'hi kayra!');
    mini.mesh.react(dmConversation(K), hi.id, '👍', true);
    mini.mesh.markRead(dmConversation(K));
    await settle(() => mini.mesh.dmHistory(K).find((m) => m.id === reply.id)?.text === 'hi kayra!');
    await settle(() => theo.mesh.dmHistory(K).find((m) => m.id === hi.id)?.reactions?.[0]?.emoji === '👍');
    await settle(() => theo.friend(K)?.unread === 0);
    await settle(() => kayra.mesh.dmHistory(B).find((m) => m.id === hi.id)?.reactions?.length);
    expect(mini.mesh.dmHistory(K).filter((m) => m.id === hi.id)).toHaveLength(1);
    expect(kayra.mesh.dmHistory(B).filter((m) => m.id === reply.id)).toHaveLength(1);

    // Who you are is the account's: a status set on one, a name on the other, and Kayra sees the same.
    theo.mesh.setPresence({ state: 'away', note: 'lunch' });
    mini.mesh.rename('Theo S');
    await settle(() => mini.mesh.getPresence().state === 'away' && theo.mesh.summary().self?.name === 'Theo S');
    await settle(() => kayra.friend(B)?.name === 'Theo S' && kayra.friend(B)?.presence.state === 'away');

    // A group made on the MacBook is on the mini too, and both write in it.
    const group = theo.mesh.createGroup('trip', [K]);
    await settle(() => mini.group(group.id));
    mini.mesh.sendGroup(group.id, 'from the mini');
    theo.mesh.sendGroup(group.id, 'from the macbook');
    await settle(() => [kayra, theo, mini].every((p) => ['from the mini', 'from the macbook'].every((t) => texts(p, group.id).includes(t))));

    // Apart: the mini sleeps while the MacBook talks and reads; it wakes up and catches up.
    await mini.stop();
    const asked = kayra.mesh.sendDm(B, 'are you there?');
    await settle(() => has(theo, K, asked.id));
    const answer = theo.mesh.sendDm(K, 'yes');
    theo.mesh.markRead(dmConversation(K));
    await mini.start();
    await settle(() => has(mini, K, asked.id) && has(mini, K, answer.id));
    await settle(() => mini.friend(K)?.unread === 0);

    // Never on together: the mini sleeps while Kayra and the MacBook talk, the MacBook sleeps before the
    // mini wakes. Kayra's copy fills the gap: Kayra's message, and Theo's own answer (his signature on it).
    await mini.stop();
    const late = kayra.mesh.sendDm(B, 'call me');
    await settle(() => has(theo, K, late.id));
    const ok = theo.mesh.sendDm(K, 'ok, at 6');
    await settle(() => has(kayra, B, ok.id));
    await theo.stop();
    await mini.start();
    await settle(() => has(mini, K, late.id) && mini.mesh.dmHistory(K).find((m) => m.id === ok.id)?.mine);
  }, 120_000);

  it('with no friend online, two computers that changed apart meet and end with everything either had (BLG-1482)', async () => {
    const kayra = await net.add('kayra2');
    const dan = await net.add('dan');
    await befriend(kayra, dan);
    const studio = await net.addDevice(dan, 'dan-studio');
    const K = kayra.identity.peerId;
    await settle(() => studio.mesh.isFriend(K) && linkedToOwn(studio));
    const shared = dan.mesh.createGroup('plans', [K]);
    await settle(() => studio.group(shared.id) && kayra.group(shared.id));

    // Kayra goes offline for good; Dan's two computers each change things while the other sleeps.
    await kayra.stop();
    await studio.stop();
    const queued = dan.mesh.sendDm(K, 'for when you are back');
    dan.mesh.sendGroup(shared.id, 'written on the laptop');
    const solo = dan.mesh.createGroup('notes');
    dan.mesh.setPresence({ state: 'dnd', note: 'focus' });
    await dan.stop();
    await studio.start();
    studio.mesh.sendGroup(shared.id, 'written on the studio');
    await dan.start();

    // They meet with nobody else online, and each has what the other did.
    await settle(() => linkedToOwn(dan) && linkedToOwn(studio));
    await settle(() => studio.mesh.dmHistory(K).find((m) => m.id === queued.id)?.mine);
    await settle(() => studio.group(solo.id) && studio.mesh.getPresence().state === 'dnd');
    await settle(() => [dan, studio].every((p) => ['written on the laptop', 'written on the studio'].every((t) => texts(p, shared.id).includes(t))));

    // Kayra comes back: the message that waited reaches her once, and is delivered on both of Dan's computers.
    await kayra.start();
    await settle(() => has(kayra, dan.identity.peerId, queued.id) && texts(kayra, shared.id).includes('written on the studio'));
    await settle(() => [dan, studio].every((p) => p.mesh.dmHistory(K).find((m) => m.id === queued.id)?.status === 'delivered'));
    expect(kayra.mesh.dmHistory(dan.identity.peerId).filter((m) => m.id === queued.id)).toHaveLength(1);
  }, 120_000);

  it('two computers with no direct route link through a friend’s Mac, and keep in step', async () => {
    let own = '';
    const blocked = (peerId: string): boolean => peerId === own;
    const ata = await net.add('ata');
    const cem = await net.add('cem', { blocked });
    own = cem.identity.peerId;
    await befriend(ata, cem);
    const laptop = await net.addDevice(cem, 'cem-laptop', { blocked });
    await befriend(ata, laptop);
    await settle(() => linkedToOwn(cem) && linkedToOwn(laptop));
    cem.mesh.setPresence({ state: 'dnd' });
    await settle(() => laptop.mesh.getPresence().state === 'dnd');
  }, 90_000);
});
