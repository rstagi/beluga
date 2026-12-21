import { describe, expect, it } from 'vitest';
import { AccountSync, type SyncFrame, type SyncStore } from '../../src/net/mesh/account-sync.js';
import { Duties, type DutyFrame } from '../../src/net/mesh/duties.js';

/**
 * Your computers keep each other in step with no server (BLG-1482): two that meet send only what
 * either lacks, and end with the same; one that was cut off and changed meanwhile catches up both
 * ways. Work for exactly one computer moves to another when its owner goes.
 */

/** A store of notes, the latest write of each winning (by `at`, then text). */
class Notes implements SyncStore {
  readonly name = 'notes';
  readonly notes = new Map<string, { at: number; text: string }>();
  taken = 0;
  versions(): Map<string, string> {
    return new Map([...this.notes].map(([k, v]) => [k, `${v.at}:${v.text}`]));
  }
  items(keys: readonly string[]): unknown[] {
    return keys.flatMap((k) => (this.notes.has(k) ? [{ k, ...this.notes.get(k)! }] : []));
  }
  take(items: readonly unknown[]): void {
    for (const raw of items) {
      const { k, at, text } = raw as { k: string; at: number; text: string };
      this.taken += 1;
      const had = this.notes.get(k);
      if (!had || had.at < at || (had.at === at && had.text < text)) this.notes.set(k, { at, text });
    }
  }
}

/** Computers wired to each other in memory; a cut computer's frames are lost, as on a dropped link. */
function computers(names: readonly string[]) {
  const cut = new Set<string>();
  const sent: Array<{ from: string; to: string; frame: SyncFrame }> = [];
  const nodes = new Map<string, { sync: AccountSync; notes: Notes }>();
  for (const name of names) {
    const notes = new Notes();
    const sync = new AccountSync({
      send: (to, frame) => {
        sent.push({ from: name, to, frame });
        if (!cut.has(name) && !cut.has(to)) queueMicrotask(() => nodes.get(to)?.sync.handle(name, frame));
      },
    });
    sync.add(notes);
    nodes.set(name, { sync, notes });
  }
  const link = (a: string, b: string): void => {
    nodes.get(a)!.sync.peerUp(b);
    nodes.get(b)!.sync.peerUp(a);
  };
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  };
  return { nodes, cut, sent, link, settled };
}

const write = (n: { sync: AccountSync; notes: Notes }, k: string, at: number, text: string): void => {
  n.notes.notes.set(k, { at, text });
  n.sync.changed('notes', [k]);
};

describe('your computers keep each other in step (BLG-1482)', () => {
  it('meet and fill each other’s gaps, both ways, sending only what differs', async () => {
    const { nodes, link, settled, sent } = computers(['mac', 'mini']);
    const mac = nodes.get('mac')!;
    const mini = nodes.get('mini')!;
    for (let i = 0; i < 500; i++) mac.notes.notes.set(`n${i}`, { at: 1, text: `note ${i}` });
    for (let i = 0; i < 500; i++) mini.notes.notes.set(`n${i}`, { at: 1, text: `note ${i}` });
    mac.notes.notes.set('only-mac', { at: 2, text: 'mac' });
    mini.notes.notes.set('only-mini', { at: 3, text: 'mini' });
    mini.notes.notes.set('n7', { at: 5, text: 'changed on the mini' });
    link('mac', 'mini');
    await settled();
    expect(mac.notes.versions()).toEqual(mini.notes.versions());
    expect(mac.notes.notes.get('n7')?.text).toBe('changed on the mini');
    // Only the three that differ went over (plus, at most, the others in their buckets: never all 500).
    expect(mac.notes.taken + mini.notes.taken).toBeLessThan(60);

    // Equal now: comparing again says one digest each and nothing more.
    sent.length = 0;
    mac.sync.tick();
    await settled();
    expect(sent.map((s) => s.frame.k)).toEqual(['sum']);
  });

  it('a computer cut off while the others change catches up when it is back, and what it changed meanwhile goes the other way', async () => {
    const { nodes, link, cut, settled } = computers(['mac', 'mini', 'server']);
    const [mac, mini, server] = ['mac', 'mini', 'server'].map((n) => nodes.get(n)!);
    if (!mac || !mini || !server) throw new Error('missing computer');
    link('mac', 'mini');
    link('mini', 'server');
    link('mac', 'server');
    write(mac, 'plan', 1, 'first');
    await settled();
    expect(server.notes.notes.get('plan')?.text).toBe('first');

    cut.add('server');
    write(mac, 'plan', 2, 'second');
    write(server, 'todo', 4, 'written alone');
    await settled();
    expect(server.notes.notes.get('plan')?.text).toBe('first');
    expect(mac.notes.notes.has('todo')).toBe(false);

    cut.delete('server');
    for (const n of [mac, mini, server]) n.sync.tick();
    await settled();
    for (const n of [mac, mini, server]) {
      expect(n.notes.notes.get('plan')?.text).toBe('second');
      expect(n.notes.notes.get('todo')?.text).toBe('written alone');
    }
  });
});

describe('work for exactly one of your computers (BLG-1482)', () => {
  /** Computers telling each other their duties in memory; `now` is a clock the test moves. */
  function fleet(addrs: readonly string[], app: (a: string) => boolean = () => true) {
    let now = 1_000;
    const linked = new Map<string, Set<string>>(addrs.map((a) => [a, new Set<string>()]));
    const duties = new Map<string, Duties>();
    for (const addr of addrs) {
      duties.set(
        addr,
        new Duties({
          self: addr,
          app: app(addr),
          settleMs: 0,
          now: () => now,
          hasSiblings: () => addrs.length > 1,
          broadcast: (frame: DutyFrame) => {
            for (const other of linked.get(addr)!) duties.get(other)?.heard(addr, frame);
          },
        }),
      );
    }
    const link = (a: string, b: string): void => {
      linked.get(a)!.add(b);
      linked.get(b)!.add(a);
      duties.get(a)!.linked(b);
      duties.get(b)!.linked(a);
    };
    const unlink = (a: string, b: string): void => {
      linked.get(a)!.delete(b);
      linked.get(b)!.delete(a);
      duties.get(a)!.unlinked(b);
      duties.get(b)!.unlinked(a);
    };
    const holders = (duty: string): string[] => addrs.filter((a) => duties.get(a)!.holds(duty));
    return { duties, link, unlink, holders, tick: (ms: number) => (now += ms) };
  }

  it('one holds it, the next takes over when it goes, and after a split the earlier claim keeps it', () => {
    // A computer without the app goes after the ones with it, whatever its address.
    const f = fleet(['aa', 'bb', 'cc'], (a) => a !== 'aa');
    f.link('aa', 'bb');
    f.link('bb', 'cc');
    f.link('aa', 'cc');
    for (const d of f.duties.values()) d.offer('sentinels');
    expect(f.holders('sentinels')).toEqual(['bb']);

    // bb sleeps: cc takes over; aa (no app) doesn't.
    f.unlink('aa', 'bb');
    f.unlink('bb', 'cc');
    f.tick(10);
    for (const d of f.duties.values()) d.tick();
    expect(f.holders('sentinels').sort()).toEqual(['bb', 'cc']);

    // bb wakes and links again: cc claimed after bb, so cc lets go; one holder again.
    f.link('aa', 'bb');
    f.link('bb', 'cc');
    expect(f.holders('sentinels')).toEqual(['bb']);

    // Both Macs sleep (bb, cut off, still thinks it holds it): the server stands in, and gives it back
    // as soon as a computer with the app is there again.
    f.unlink('aa', 'bb');
    f.unlink('bb', 'cc');
    f.unlink('aa', 'cc');
    f.duties.get('aa')!.tick();
    expect(f.duties.get('aa')!.holds('sentinels')).toBe(true);
    f.link('aa', 'cc');
    expect(f.duties.get('aa')!.holds('sentinels')).toBe(false);
    expect(f.duties.get('cc')!.holds('sentinels')).toBe(true);
  });
});
