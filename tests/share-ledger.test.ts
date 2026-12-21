import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Body, BodyInput } from '../src/protocol.js';
import { ShareRelay } from '../src/core/friend-share/relay.js';
import { ShareLedger } from '../src/core/sync/ledger.js';

/** Your account's shares (BLG-1485): one ledger, kept the same on every computer of yours. */

const A = 'aaaa1111';
const B = 'bbbb2222';
const FRIEND = 'friend-peer';
const read = { label: 'Designs', sync: false, writable: false, private: true, allowed: [FRIEND] };

const ledger = (self: string): ShareLedger => {
  const l = new ShareLedger();
  l.bindSelf(self);
  return l;
};
/** Everything `from` has, to `to` (as a sync's items would bring it). */
const give = (from: ShareLedger, to: ShareLedger): void => to.take(from.items([...from.versions().keys()]), from.self);
const same = (x: ShareLedger, y: ShareLedger): void => expect(Object.fromEntries(x.versions())).toEqual(Object.fromEntries(y.versions()));

describe('the shares ledger', () => {
  it('ends the same on every computer, whatever order things come in, and a stopped share stays stopped', () => {
    const a = ledger(A);
    const b = ledger(B);
    const id = a.put(read, '/Users/k/Designs', 'Studio');
    give(a, b);
    // B keeps it too; A changes who sees it; neither has heard the other yet.
    b.place(id, '/Users/k/Work/Designs', 'MacBook');
    a.put({ ...read, allowed: [FRIEND, 'other-peer'] }, '/Users/k/Designs', 'Studio', { id });
    const before = b.items([...b.versions().keys()]);
    // A third computer hears both, the other way round: the same result.
    const c = ledger('cccc3333');
    c.take(before, B);
    give(a, c);
    give(b, a);
    give(a, b);
    same(a, b);
    same(a, c);
    expect(a.get(id)?.allowed).toEqual([FRIEND, 'other-peer']);
    expect(c.holders(id).map((h) => h.device)).toEqual([A, B]);

    // Stopped on B: gone everywhere, and an old copy from before doesn't bring it back.
    b.remove(id);
    give(b, a);
    a.take(before, B);
    expect(a.get(id)).toBeUndefined();
    expect(a.here()).toEqual([]);
    // Shared again from the same folder: the same id, so a friend's link to it goes on.
    expect(a.idAt('/Users/k/Designs')).toBe(id);
    expect(a.put(read, '/Users/k/Designs', 'Studio', { id })).toBe(id);
  });

  it('gives a share made apart under a taken id a new one, on the computer that made it later', () => {
    const a = ledger(A);
    const b = ledger(B);
    const first = a.put(read, '/a/Designs', 'Studio');
    const second = b.put({ ...read, label: 'Designs', sync: true }, '/b/Designs', 'MacBook');
    expect(second).toBe(first);
    give(b, a);
    give(a, b);
    give(b, a);
    same(a, b);
    // A's was first: it keeps the id; B's goes on under another, still in its folder on B.
    expect(a.get(first)?.sync).toBe(false);
    expect(b.here().map((h) => [h.share.id, h.root])).toEqual([[`${first}-2`, path.resolve('/b/Designs')]]);
    expect(a.holders(first).map((h) => h.device)).toEqual([A]);
  });

  it('takes the shares made before as they were named, once', () => {
    const l = new ShareLedger();
    const legacy = [{ root: '/gone/notes', writable: false }, { root: '/x/notes', writable: true, sync: true, only: [FRIEND] }, { root: '/y/notes', writable: false }];
    expect(l.migrate(legacy, new Set(['notes']), () => 'Studio', (root) => !root.startsWith('/gone'))).toBe(true);
    // Those still there named first, in order, past a name already taken: as Beluga named them on start.
    expect(l.idAt('/x/notes')).toBe('notes-2');
    expect(l.idAt('/y/notes')).toBe('notes-3');
    expect(l.get('notes-2')).toMatchObject({ sync: true, private: true, allowed: [FRIEND], writable: true });
    expect(l.migrate(legacy, new Set(), () => 'Studio', () => true)).toBe(false);
    // Known by its address once the network starts, and only then said to your other computers.
    expect(l.versions().size).toBe(0);
    l.bindSelf(A);
    expect(l.here().map((h) => h.share.id).sort()).toEqual(['notes-2', 'notes-3', 'notes-4']);
    expect(l.versions().size).toBe(6);
  });
});

/** Two computers of one person, each with its relay; what one sends the other gets (no network). */
function pair() {
  const ledgers: Record<string, ShareLedger> = { [A]: ledger(A), [B]: ledger(B) };
  const id = ledgers[B]!.put(read, '/b/Designs', 'MacBook');
  give(ledgers[B]!, ledgers[A]!);
  const toFriend: Array<{ at: string; body: BodyInput }> = [];
  const served: Array<{ at: string; body: Body }> = [];
  let linked = true;
  const relays: Record<string, ShareRelay> = {};
  for (const me of [A, B]) {
    relays[me] = new ShareRelay({
      ledger: ledgers[me]!,
      linked: () => (linked ? [me === A ? B : A] : []),
      sendOwn: (payload, to) => {
        if (!linked) return 0;
        relays[to ?? (me === A ? B : A)]!.receive(me, payload);
        return 1;
      },
      placedHere: () => me === B,
      granted: (share, friend) => share === id && friend === FRIEND,
      serve: (_friend, body) => void served.push({ at: me, body }),
      toFriend: (_friend, body) => Boolean(toFriend.push({ at: me, body })),
    });
  }
  return { id, relays, served, toFriend, offline: () => (linked = false) };
}

describe('a friend’s request about a share kept on another computer of yours', () => {
  it('goes to the computer that keeps it, and its answer back through the one the friend reached', () => {
    const { id, relays, served, toFriend, offline } = pair();
    const ask: Body = { kind: 'fs_list', reqId: 'r1', share: id, path: '' };
    expect(relays[A]!.forward(FRIEND, ask, 'frame-1')).toBe(true);
    expect(served).toEqual([{ at: B, body: ask }]);
    // B answers as it would the friend; the answer goes back to A, which hands it over.
    expect(relays[B]!.answer(FRIEND, { kind: 'fs_list_result', reqId: 'r1', ok: true, entries: [] })).toBe(true);
    expect(toFriend).toEqual([{ at: A, body: { kind: 'fs_list_result', reqId: 'r1', ok: true, entries: [] } }]);
    // B answers its own requests itself.
    expect(relays[B]!.forward(FRIEND, { ...ask, reqId: 'r2' }, 'frame-2')).toBe(false);

    // Nobody that keeps it is up: the friend hears so at once.
    offline();
    expect(relays[A]!.forward(FRIEND, { ...ask, reqId: 'r3' }, 'frame-3')).toBe(true);
    expect(toFriend.at(-1)).toMatchObject({ at: A, body: { kind: 'fs_list_result', reqId: 'r3', ok: false } });
  });
});
