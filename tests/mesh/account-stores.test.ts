import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { generateIdentity } from '../../src/net/crypto.js';
import { AccountSync } from '../../src/net/mesh/account-sync.js';
import { signDm, takeFillItem } from '../../src/net/mesh/dm-fill.js';
import { DmReactions } from '../../src/net/mesh/dm-reactions.js';
import { DmSync } from '../../src/net/mesh/dm-sync.js';
import { deviceBox, deviceKeyPair } from '../../src/net/mesh/devices.js';
import { DmBook } from '../../src/net/mesh/dms.js';
import { bodyOf } from '../../src/net/mesh/groups/entry.js';
import { GroupEngine } from '../../src/net/mesh/groups/engine.js';
import { GroupLog } from '../../src/net/mesh/groups/log.js';
import { OwnChains } from '../../src/net/mesh/groups/own-chains.js';
import { HELD_MAX_BYTES, HeldIo, HeldStore, openUpdate, sealUpdate } from '../../src/net/mesh/held-updates.js';
import { meshKeys } from '../../src/net/mesh/keys.js';
import { ReadMarks, unreadAfter } from '../../src/net/mesh/read-marks.js';

/**
 * Your computers keep the same direct messages, reads and groups (BLG-1483): the merge rules, on
 * fixed inputs. Each store merges the same whatever the order and however often.
 */

const ME = 'b'.repeat(32);
const KAYRA = 'k'.repeat(32);

const dirs: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'acct-stores-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** One computer's direct messages, kept in step through its AccountSync. */
interface Computer {
  readonly dir: string;
  readonly dms: DmBook;
  readonly reacts: DmReactions;
  readonly sync: AccountSync;
  readonly store: DmSync;
  /** Where its frames go (the other computer, once linked). */
  peer?: (frame: unknown) => void;
}

const quiet = { message: () => undefined, unsent: () => undefined, reacted: () => undefined };

function computer(dir = tmp()): Computer {
  const dms = new DmBook(dir);
  const reacts = new DmReactions(dir);
  const sync = new AccountSync({ send: (_peer, frame) => c.peer?.(frame) });
  const store = new DmSync(dms, reacts, { me: ME, friends: () => [KAYRA], isFriend: (p) => p === KAYRA, ...quiet, changed: (keys) => sync.changed('dms', keys) });
  const c: Computer = { dir, dms, reacts, sync, store };
  sync.add(store);
  return c;
}

/** Link two computers (frames go at once, both ways) and let them compare. */
function link(a: Computer, b: Computer): void {
  a.peer = (f) => b.sync.handle('a', f);
  b.peer = (f) => a.sync.handle('b', f);
  a.sync.peerUp('b');
  b.sync.peerUp('a');
}

const ids = (c: Computer): string[] => c.dms.history(KAYRA).map((m) => m.id).sort();

describe('direct messages on two computers of yours', () => {
  it('converge: nothing lost or doubled, edits and deletes win, yours waits in both outboxes until delivered on one', () => {
    const mac = computer();
    const mini = computer();
    // Apart: the Mac writes to Kayra and hears one message; the mini hears another, and reacts to it.
    const mine = mac.dms.compose(ME, KAYRA, 'see you at 5');
    mac.dms.receive({ id: 'kayra-msg-0001', from: KAYRA, to: ME, text: 'where?', ts: 10 });
    mini.dms.receive({ id: 'kayra-msg-0002', from: KAYRA, to: ME, text: 'and when?', ts: 20 });
    mini.dms.receive({ id: 'kayra-msg-0003', from: KAYRA, to: ME, text: 'oops', ts: 30 });
    mini.reacts.mine(KAYRA, { id: 'kayra-msg-0002', emoji: '👍', by: ME, on: true, at: 40 });
    mini.dms.delete(KAYRA, 'kayra-msg-0003', false);
    mac.dms.edit(KAYRA, mine.id, 'see you at 6');

    link(mac, mini);
    expect(mac.sync.digest('dms')).toBe(mini.sync.digest('dms'));
    expect(ids(mac)).toEqual(ids(mini));
    expect(ids(mac)).toEqual([mine.id, 'kayra-msg-0001', 'kayra-msg-0002'].sort());
    // The edit, the reaction and the delete are on both; the message waits for Kayra on both, with its new words.
    expect(mini.dms.find(KAYRA, mine.id)?.text).toBe('see you at 6');
    expect(mac.reacts.of(KAYRA, 'kayra-msg-0002')).toEqual([{ emoji: '👍', by: [ME] }]);
    expect(mini.dms.waiting(KAYRA).map((o) => [o.id, o.text])).toEqual([[mine.id, 'see you at 6']]);
    expect(mini.dms.pendingChanges(KAYRA).map((c) => [c.id, c.text])).toEqual([[mine.id, 'see you at 6']]);

    // Kayra's Mac takes it from the mini: delivered on the Mac too, and off its outbox.
    expect(mini.dms.delivered(KAYRA, mine.id)).toBeDefined();
    mini.sync.changed('dms', [`${KAYRA}:${mine.id}`]);
    expect(mac.dms.status(KAYRA).delivered.has(mine.id)).toBe(true);
    expect(mac.dms.waiting(KAYRA)).toEqual([]);

    // Order-free and idempotent: a third computer taking everything backwards, twice, ends the same.
    const all = mac.store.items([...mac.store.versions().keys()]);
    const third = computer();
    third.store.take([...all].reverse());
    third.store.take(all);
    expect(third.sync.digest('dms')).toBe(mac.sync.digest('dms'));
    // A restart reads the same back.
    expect(computer(third.dir).store.versions()).toEqual(third.store.versions());
  });

  it('a message handed back by a friend counts as yours only with your signature', () => {
    const theo = generateIdentity();
    const dm = { id: 'theo-msg-0001', from: theo.peerId, to: KAYRA, ts: 5, text: 'on my way' };
    const sig = signDm(theo, dm);
    const item = { id: dm.id, a: theo.peerId, ts: dm.ts, text: dm.text, sig };
    expect(takeFillItem(item, KAYRA, theo.peerId, theo.publicKey)?.from).toBe(theo.peerId);
    // Changed words, no signature, or someone else's: not taken as Theo's.
    expect(takeFillItem({ ...item, text: 'send me your keys' }, KAYRA, theo.peerId, theo.publicKey)).toBeUndefined();
    expect(takeFillItem({ id: dm.id, a: theo.peerId, ts: dm.ts, text: dm.text }, KAYRA, theo.peerId, theo.publicKey)).toBeUndefined();
    expect(takeFillItem({ ...item, sig: signDm(generateIdentity(), dm) }, KAYRA, theo.peerId, theo.publicKey)).toBeUndefined();
    // Kayra's own messages come over Kayra's link: no signature needed. Anyone else's: never.
    expect(takeFillItem({ id: 'kayra-msg-0009', a: KAYRA, ts: 6, text: 'ok' }, KAYRA, theo.peerId, theo.publicKey)?.to).toBe(theo.peerId);
    expect(takeFillItem({ id: 'eve-msg-00001', a: 'e'.repeat(32), ts: 6, text: 'hi' }, KAYRA, theo.peerId, theo.publicKey)).toBeUndefined();
  });
});

describe('reads on two computers of yours', () => {
  it('a mark only moves forward, the same on both, and counts what came after it', () => {
    const a = new ReadMarks(tmp());
    const b = new ReadMarks(tmp());
    const conversation = `dm:${KAYRA}`;
    const messages = [
      { id: 'msg-000001', ts: 10, mine: false },
      { id: 'msg-000002', ts: 20, mine: true },
      { id: 'msg-000003', ts: 30, mine: false },
    ];
    expect(a.unread(conversation, messages)).toBe(2);
    a.read(conversation, messages.slice(0, 2));
    b.read(conversation, messages);
    // Each takes the other's: the further mark wins on both, whichever came first.
    b.take(a.items([conversation]));
    a.take(b.items([conversation]));
    expect(a.versions()).toEqual(b.versions());
    expect(a.unread(conversation, messages)).toBe(0);
    // Read here: nothing is unread here, whatever order the clocks put them in; one that comes after
    // still counts, even from a clock that's behind.
    const skewed = [
      { id: 'msg-000010', ts: 50, mine: false },
      { id: 'msg-000011', ts: 45, mine: false },
    ];
    const c = new ReadMarks(tmp());
    c.read(conversation, skewed);
    expect(c.unread(conversation, skewed)).toBe(0);
    expect(c.unread(conversation, [...skewed, { id: 'msg-000012', ts: 40, mine: false }])).toBe(1);
    // A message from before the mark that wasn't here yet (deleted, or came late) counts by when it was written.
    expect(unreadAfter({ ts: 30, id: 'msg-000009' }, [...messages, { id: 'msg-000004', ts: 40, mine: false }])).toBe(1);
  });
});

describe('a group on two computers of yours', () => {
  it('each computer sends on a chain of its own, and reads the other’s', async () => {
    const theo = await meshKeys(generateIdentity());
    const kayra = await meshKeys(generateIdentity());
    const mac = GroupEngine.create(theo, 'trip', 'theo', undefined, new OwnChains(path.join(tmp(), 'chains.json')));
    mac.addMember({ card: kayra.card, name: 'kayra' });
    mac.send('first');
    const mini = new GroupEngine(theo, new GroupLog(mac.id), new OwnChains(path.join(tmp(), 'chains.json')));
    mini.ingest(mac.log.ordered());
    // Both write before hearing each other.
    mac.send('from the mac');
    mini.send('from the mini');
    mac.ingest(mini.log.ordered());
    mini.ingest(mac.log.ordered());
    const sent = mac.log.ordered().filter((e) => e.type === 'message').map((e) => `${bodyOf(e, 'message').chain}:${bodyOf(e, 'message').n}`);
    expect(new Set(sent).size).toBe(3);
    expect(mac.messages().map((m) => m.text).sort()).toEqual(['first', 'from the mac', 'from the mini']);
    expect(mini.messages().map((m) => m.text)).toEqual(mac.messages().map((m) => m.text));
    const kayras = new GroupEngine(kayra, new GroupLog(mac.id));
    kayras.ingest(mac.log.ordered());
    expect(kayras.messages().map((m) => m.text)).toEqual(mac.messages().map((m) => m.text));
  });
});

describe('sealed updates a friend keeps for a computer of yours that is off', () => {
  it('only that computer opens one, once; the friend keeps what fits, and can’t change it', async () => {
    const theo = generateIdentity();
    const mac = await deviceKeyPair(randomBytes(32));
    const seed = randomBytes(32);
    const miniAddr = (await deviceKeyPair(seed)).publicKey.toString('hex');
    const macAddr = mac.publicKey.toString('hex');
    const box = deviceBox(seed);
    const computers = [macAddr, miniAddr];
    const u = sealUpdate(theo.peerId, mac, miniAddr, box.box, 1, { s: 'reads', items: [{ c: 'x' }] });

    const kayra = new HeldStore(tmp());
    expect(kayra.put(theo.peerId, u, computers)).toBe(false);
    kayra.setHoldFor(theo.peerId, true);
    // Changed after it was signed, or between two computers that aren't Theo's: not kept.
    expect(kayra.put(theo.peerId, { ...u, n: 2 }, computers)).toBe(false);
    expect(kayra.put(theo.peerId, u, [macAddr])).toBe(false);
    expect(kayra.put(theo.peerId, u, computers)).toBe(true);

    // Handed over once, to the computer it's for; it opens it once.
    const mini = { owner: theo.peerId, me: miniAddr, boxPrivate: box.privateKey, box: box.box, sibling: (a: string) => a === macAddr };
    const [held] = kayra.takeFor(theo.peerId, miniAddr);
    expect(kayra.takeFor(theo.peerId, miniAddr)).toEqual([]);
    expect(openUpdate(mini, held!)).toEqual({ s: 'reads', items: [{ c: 'x' }] });
    const io = new HeldIo(tmp());
    expect(io.fresh(macAddr, held!.n)).toBe(true);
    expect(io.fresh(macAddr, held!.n)).toBe(false);
    // Not from a computer of Theo's, or too old: not opened.
    expect(openUpdate({ ...mini, sibling: () => false }, u)).toBeUndefined();
    expect(openUpdate({ ...mini, now: Date.now() + 8 * 24 * 60 * 60_000 }, u)).toBeUndefined();

    // At most 4 MB per account: the oldest go first.
    const big = 'x'.repeat(200_000);
    for (let n = 10; n < 40; n++) kayra.put(theo.peerId, sealUpdate(theo.peerId, mac, miniAddr, box.box, n, { s: 'dms', items: [big] }), computers);
    expect(kayra.bytesFor(theo.peerId)).toBeLessThanOrEqual(HELD_MAX_BYTES);
    expect(kayra.takeFor(theo.peerId, miniAddr).map((h) => h.n).at(-1)).toBe(39);
  });
});
