import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FriendBook } from '../../src/net/mesh/friends.js';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

/**
 * BLG-1475: Kayra removed Theo's old id, then added his new one. The old key's beacon can't get in
 * (only friends may link), so the new identity says the move over its own link, and Kayra's Mac
 * folds the old chat into the new friend without adding anyone.
 */
describe('a move heard from the new identity', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 60_000);
  afterAll(async () => {
    await net.close();
  });

  it('folds the chat of an old id you removed into the friend it moved to', async () => {
    const kayra = await net.add('kayra');
    const oldBran = await net.add('theo-old');
    await befriend(oldBran, kayra);
    oldBran.mesh.sendDm(kayra.identity.peerId, 'from november');
    await settle(() => kayra.mesh.dmHistory(oldBran.identity.peerId).some((m) => m.text === 'from november'));

    const oldFriends = new FriendBook(path.join(oldBran.dir, 'friends.json')).all();
    kayra.mesh.removeFriend(oldBran.identity.peerId);
    await oldBran.stop();

    const newBran = await net.add('theo');
    await befriend(newBran, kayra);
    await newBran.mesh.announceMove(oldBran.identity, oldFriends, () => undefined);

    await settle(() => kayra.mesh.dmHistory(newBran.identity.peerId).some((m) => m.text === 'from november'));
    const people = kayra.mesh.summary().friends.map((f) => f.peerId);
    expect(people).toContain(newBran.identity.peerId);
    expect(people).not.toContain(oldBran.identity.peerId);
    expect(kayra.mesh.dmHistory(oldBran.identity.peerId)).toHaveLength(0);
  }, 60_000);

  // BLG-1480: no signed move can come (the old key is gone), so Kayra merges the old chat by hand.
  it('merges an older chat into a friend by hand, on this Mac only', async () => {
    const kayra = await net.add('kayra-2');
    const oldBran = await net.add('theo-old-2');
    await befriend(oldBran, kayra);
    oldBran.mesh.sendDm(kayra.identity.peerId, 'before the mini joined');
    await settle(() => kayra.mesh.dmHistory(oldBran.identity.peerId).length > 0);
    kayra.mesh.removeFriend(oldBran.identity.peerId);
    await oldBran.stop();
    const theo = await net.add('theo-2');
    await befriend(theo, kayra);

    const older = kayra.mesh.olderChats();
    expect(older.map((c) => [c.peerId, c.messages, c.unread])).toEqual([[oldBran.identity.peerId, 1, 1]]);
    // Only into a friend, and only from someone who isn't one.
    expect(() => kayra.mesh.mergeOlderChat(oldBran.identity.peerId, oldBran.identity.peerId)).toThrow();
    expect(() => kayra.mesh.mergeOlderChat(theo.identity.peerId, theo.identity.peerId)).toThrow();

    const sent: string[] = [];
    const moved: unknown[] = [];
    theo.mesh.on('message', (m: { text: string }) => sent.push(m.text));
    kayra.mesh.on('moved', (m: unknown) => moved.push(m));
    const friendsBefore = kayra.mesh.summary().friends.map((f) => f.peerId);
    kayra.mesh.mergeOlderChat(oldBran.identity.peerId, theo.identity.peerId);

    expect(moved).toEqual([{ from: oldBran.identity.peerId, to: theo.identity.peerId, name: 'theo-2' }]);
    expect(kayra.mesh.dmHistory(theo.identity.peerId).map((m) => m.text)).toEqual(['before the mini joined']);
    expect(kayra.mesh.summary().friends.find((f) => f.peerId === theo.identity.peerId)?.unread).toBe(1);
    expect(kayra.mesh.summary().friends.map((f) => f.peerId)).toEqual(friendsBefore);
    expect(kayra.mesh.olderChats()).toEqual([]);
    // Nothing went to Theo.
    await new Promise((r) => setTimeout(r, 500));
    expect(sent).toEqual([]);
  }, 60_000);
});
