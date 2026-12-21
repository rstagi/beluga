import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateIdentity, saveIdentity } from '../../src/net/crypto.js';
import { DmBook } from '../../src/net/mesh/dms.js';
import { FriendBook } from '../../src/net/mesh/friends.js';
import { meshKeys } from '../../src/net/mesh/keys.js';
import { checkMove, planMove, signMove } from '../../src/net/mesh/moves.js';
import { parkIdentity, takeInMoves } from '../../src/machines/identity-park.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-move-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const keysOf = () => meshKeys(generateIdentity());

describe('identity moves (BLG-1477)', () => {
  it('takes a move only when the old key signed it and the new key agreed', async () => {
    const [old, next, stranger] = await Promise.all([keysOf(), keysOf(), keysOf()]);
    const good = signMove(old, next, 'Theo', 1_000);
    expect(checkMove(good)).toBeUndefined();
    // To an id the old key didn't sign.
    expect(checkMove({ ...good, to: stranger.card })).toBeDefined();
    // Signed by someone else's key in the old one's name.
    expect(checkMove({ ...good, sig: signMove(stranger, next, 'Theo', 1_000).sig })).toBeDefined();
    // Onto an id whose key never agreed.
    const forced = signMove(old, stranger, 'Theo', 1_000);
    expect(checkMove({ ...forced, agree: good.agree })).toBeDefined();
  });

  it('a friend with history on the old id ends as one friend on the new id with every message', async () => {
    const [me, old, next] = await Promise.all([keysOf(), keysOf(), keysOf()]);
    const dir = tmp();
    const friends = new FriendBook(path.join(dir, 'friends.json'));
    friends.add(old.card, 'Theo');
    const dms = new DmBook(dir);
    dms.receive({ id: 'from-old-00001', from: old.card.peerId, to: me.card.peerId, text: 'hi from November', ts: 1 });
    dms.compose(me.card.peerId, old.card.peerId, 'still there?');
    // Already a message on the new id (they wrote from the account before the move came).
    dms.receive({ id: 'from-new-00001', from: next.card.peerId, to: me.card.peerId, text: 'new Mac', ts: 3 });

    friends.move(old.card.peerId, next.card);
    dms.movePeer(old.card.peerId, next.card.peerId);

    const again = new FriendBook(path.join(dir, 'friends.json'));
    expect(again.all().map((f) => [f.peerId, f.name])).toEqual([[next.card.peerId, 'Theo']]);
    const history = new DmBook(dir).history(next.card.peerId);
    expect(history.map((m) => m.text)).toEqual(['hi from November', 'still there?', 'new Mac']);
    expect(history.every((m) => m.from === next.card.peerId || m.to === next.card.peerId)).toBe(true);
    expect(new DmBook(dir).waiting(next.card.peerId).map((m) => m.text)).toEqual(['still there?']);
  });

  it('a friend who removed the old id folds its chat into the new id over the new id’s link, and adds nobody', async () => {
    const [me, old, next, stranger] = await Promise.all([keysOf(), keysOf(), keysOf(), keysOf()]);
    const dir = tmp();
    const friends = new FriendBook(path.join(dir, 'friends.json'));
    const dms = new DmBook(dir);
    dms.receive({ id: 'from-old-00001', from: old.card.peerId, to: me.card.peerId, text: '865 messages ago', ts: 1 });
    // Removed the old id, then added the new one.
    friends.add(next.card, 'Theo');
    const notice = signMove(old, next, 'Theo', 1_000);
    const keyOf = (id: string): string | undefined => friends.get(id)?.publicKey;

    expect(planMove(notice, next.card.peerId, me.card.peerId, keyOf).act).toBe('fold');
    // Over someone else's link, or onto an id that isn't the friend's key: refused.
    expect(planMove(notice, stranger.card.peerId, me.card.peerId, keyOf).act).toBe('refuse');
    expect(planMove(signMove(old, stranger, 'Theo', 1_000), stranger.card.peerId, me.card.peerId, keyOf).act).toBe('refuse');
    expect(planMove({ ...notice, sig: signMove(stranger, next, 'Theo', 1_000).sig }, next.card.peerId, me.card.peerId, keyOf).act).toBe('refuse');

    dms.movePeer(old.card.peerId, next.card.peerId);
    expect(new DmBook(dir).history(next.card.peerId).map((m) => [m.text, m.from])).toEqual([['865 messages ago', next.card.peerId]]);
    expect(new FriendBook(path.join(dir, 'friends.json')).all().map((f) => f.peerId)).toEqual([next.card.peerId]);
  });

  it('parks the old identity on a join and brings its friends and chats into the account', async () => {
    const [kayra, mini, account] = await Promise.all([keysOf(), keysOf(), keysOf()]);
    const dir = tmp();
    saveIdentity(path.join(dir, 'identity.json'), mini.identity);
    new FriendBook(path.join(dir, 'friends.json')).add(kayra.card, 'Kayra');
    new DmBook(dir).receive({ id: 'kayra-msg-0001', from: kayra.card.peerId, to: mini.card.peerId, text: 'hello Theo', ts: 1 });

    expect(parkIdentity(dir, account.card.peerId)?.peerId).toBe(mini.card.peerId);
    // The join then puts the account's files in place.
    saveIdentity(path.join(dir, 'identity.json'), account.identity);
    rmSync(path.join(dir, 'friends.json'));
    rmSync(path.join(dir, 'dms'), { recursive: true });

    const pending = takeInMoves(dir, account.card.peerId);
    expect(pending.map((p) => [p.identity.peerId, p.friends.map((f) => f.peerId)])).toEqual([[mini.card.peerId, [kayra.card.peerId]]]);
    expect(new FriendBook(path.join(dir, 'friends.json')).has(kayra.card.peerId)).toBe(true);
    expect(new DmBook(dir).history(kayra.card.peerId).map((m) => [m.text, m.to])).toEqual([['hello Theo', account.card.peerId]]);

    // Once Kayra's Mac took it, nothing is left to say; the parked identity stays.
    pending[0]!.delivered(kayra.card.peerId);
    expect(takeInMoves(dir, account.card.peerId)).toEqual([]);
    expect(existsSync(path.join(dir, 'moved', mini.card.peerId, 'identity.json'))).toBe(true);
  });
});
