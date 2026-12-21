import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rememberAccount } from '../../src/account/store.js';
import { generateIdentity, saveIdentity } from '../../src/net/crypto.js';
import { DmBook } from '../../src/net/mesh/dms.js';
import { writeJson } from '../../src/net/mesh/files.js';
import { FriendBook } from '../../src/net/mesh/friends.js';
import { type MeshKeys, meshKeys } from '../../src/net/mesh/keys.js';
import { takeInMoves } from '../../src/machines/identity-park.js';
import { parkPreFix } from '../../src/machines/identity-prefix.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-prefix-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const keysOf = (): Promise<MeshKeys> => meshKeys(generateIdentity());
const friendsFile = (file: string, list: ReadonlyArray<{ keys: MeshKeys; name: string; addedAt: number }>): void =>
  writeJson(file, { version: 1, friends: list.map(({ keys, name, addedAt }) => ({ peerId: keys.card.peerId, publicKey: keys.card.publicKey, name, addedAt, card: keys.card })) });

/**
 * BLG-1480: Theo's Mac mini joined his account before moves existed. Its old keys are still on disk
 * (the identity before it joined, a kept account nobody can sign into any more): each is parked once
 * on start and announced like a fresh move. A kept account you can still sign back into is not.
 */
describe('identity moves for computers that joined before moves existed', () => {
  it('parks the old identities the account replaced, once, and announces them', async () => {
    const [account, before, gone, kept, mia, ann, hal] = await Promise.all([keysOf(), keysOf(), keysOf(), keysOf(), keysOf(), keysOf(), keysOf()]);
    const self = account.card.peerId;
    const dir = tmp();
    saveIdentity(path.join(dir, 'identity.json'), account.identity);
    // The identity before it joined: Mia was its friend then, Ann is the account's since.
    saveIdentity(path.join(dir, 'identity-before-enrol.json'), before.identity);
    writeJson(path.join(dir, 'self-enrol.json'), { v: 1, device: 'a'.repeat(64), at: 1_000 });
    friendsFile(path.join(dir, 'friends.json'), [{ keys: mia, name: 'Mia', addedAt: 500 }, { keys: ann, name: 'Ann', addedAt: 2_000 }]);
    new DmBook(dir).receive({ id: 'mia-0000001', from: mia.card.peerId, to: before.card.peerId, text: 'hi old you', ts: 1 });
    // A kept account no longer in the list (it can't be signed into): its own friends and chats.
    const goneDir = path.join(dir, 'accounts', gone.card.peerId);
    mkdirSync(goneDir, { recursive: true });
    saveIdentity(path.join(goneDir, 'identity.json'), gone.identity);
    friendsFile(path.join(goneDir, 'friends.json'), [{ keys: hal, name: 'Hal', addedAt: 1 }]);
    new DmBook(goneDir).receive({ id: 'hal-0000001', from: hal.card.peerId, to: gone.card.peerId, text: 'from the kept one', ts: 1 });
    // A kept account still in the list: you may sign back into it.
    const keptDir = path.join(dir, 'accounts', kept.card.peerId);
    mkdirSync(keptDir, { recursive: true });
    saveIdentity(path.join(keptDir, 'identity.json'), kept.identity);
    friendsFile(path.join(keptDir, 'friends.json'), [{ keys: hal, name: 'Hal', addedAt: 1 }]);
    rememberAccount(dir, { peerId: kept.card.peerId, name: 'Work' });

    expect(parkPreFix(dir, self).sort()).toEqual([before.card.peerId, gone.card.peerId].sort());
    // Once: the next start finds them parked.
    expect(parkPreFix(dir, self)).toEqual([]);

    const moves = takeInMoves(dir, self);
    const told = Object.fromEntries(moves.map((m) => [m.identity.peerId, m.friends.map((f) => f.name)]));
    expect(told).toEqual({ [before.card.peerId]: ['Mia'], [gone.card.peerId]: ['Hal'] });
    // The kept account's friend and chat come along; the chat already here now reads as the account's.
    expect(new FriendBook(path.join(dir, 'friends.json')).has(hal.card.peerId)).toBe(true);
    expect(new DmBook(dir).history(hal.card.peerId).map((m) => [m.text, m.to])).toEqual([['from the kept one', self]]);
    expect(new DmBook(dir).history(mia.card.peerId).map((m) => [m.text, m.to])).toEqual([['hi old you', self]]);
  });
});
