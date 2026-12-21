import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTO_AWAY, idleStep } from '../../src/net/mesh/idle-away.js';
import { shown } from '../../src/net/mesh/presence.js';
import { FAST, type Crowd, type Person, befriend, crowd, settle } from './helpers.js';

/**
 * Friends saw "away" after Theo set himself Online (BLG-1501): his idle Mac mini's timer turned the
 * account's status to Away while he worked on the MacBook, and again after he chose Online by hand.
 * Now Away by idle is the account's: only when none of his computers is used.
 */

describe('the idle rule (BLG-1501)', () => {
  const T = 10 * 60_000;
  const now = 1_000_000_000;

  it('turns only a plain Online to Away, and only its own Away back', () => {
    expect(idleStep({ state: 'online' }, now - T, now, T)).toBe('away');
    expect(idleStep({ state: 'online' }, now - 60_000, now, T)).toBeUndefined();
    expect(idleStep(AUTO_AWAY, now - 1_000, now, T)).toBe('online');
    expect(idleStep(AUTO_AWAY, now - 2 * T, now, T)).toBeUndefined();
    // Set by hand: Away, Do Not Disturb, Appear Offline, custom text and a timed status are never touched.
    for (const p of [{ state: 'away' as const }, { state: 'dnd' as const }, { state: 'offline' as const }, { state: 'online' as const, note: 'shipping' }, { state: 'online' as const, emoji: '🐋' }, { state: 'online' as const, until: now + T }]) {
      expect(idleStep(p, now - 2 * T, now, T)).toBeUndefined();
      expect(idleStep(p, now, now, T)).toBeUndefined();
    }
  });

  it('tells friends Away, not that it was the idle rule', () => {
    expect(shown(AUTO_AWAY)).toEqual({ state: 'away' });
  });
});

describe('Away by idle across your computers (BLG-1501)', () => {
  const IDLE = 2_000;
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  const linkedToOwn = (p: Person): boolean => p.mesh.ownDevices().some((d) => !d.self && d.linked);
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it('an idle Mac mini never makes Theo Away while he uses the MacBook; Online by hand reaches Kayra at once', async () => {
    const timing = { ...FAST, idleAwayMs: IDLE };
    const kayra = await net.add('kayra');
    const theo = await net.add('theo', { timing });
    await befriend(kayra, theo);
    const mini = await net.addDevice(theo, 'theo-mini', { timing });
    const B = theo.identity.peerId;
    await settle(() => linkedToOwn(mini) && linkedToOwn(theo));
    await settle(() => kayra.mesh.linkedDevices(B).length === 2);

    theo.mesh.noteUse(0);
    await wait(300);
    // Theo uses the MacBook; the mini sits idle and its app says so every few hundred ms, well past the limit.
    const using = setInterval(() => {
      theo.mesh.noteUse(0);
      mini.mesh.noteUse(60 * 60_000);
    }, 200);
    try {
      await wait(IDLE * 2);
      expect(mini.mesh.getPresence().state).toBe('online');
      expect(theo.mesh.getPresence().state).toBe('online');
      expect(kayra.friend(B)?.presence.state).toBe('online');

      // He chooses Away by hand, then Online by hand: Kayra sees each at once, and Online stays.
      theo.mesh.setPresence({ state: 'away', note: 'lunch' });
      await settle(() => kayra.friend(B)?.presence.state === 'away' && mini.mesh.getPresence().state === 'away');
      await wait(IDLE * 2);
      expect(kayra.friend(B)?.presence.note).toBe('lunch');
      theo.mesh.setPresence({ state: 'online' });
      await settle(() => kayra.friend(B)?.presence.state === 'online' && mini.mesh.getPresence().state === 'online');
      await wait(IDLE * 2);
      expect(kayra.friend(B)?.presence.state).toBe('online');
    } finally {
      clearInterval(using);
    }

    // He leaves both: Away for Kayra. He touches the mini: Online again on both, even though the MacBook's app made the Away.
    const idle = setInterval(() => {
      theo.mesh.noteUse(60 * 60_000);
      mini.mesh.noteUse(60 * 60_000);
    }, 200);
    try {
      await settle(() => kayra.friend(B)?.presence.state === 'away');
      expect(theo.mesh.getPresence().auto).toBe(true);
    } finally {
      clearInterval(idle);
    }
    mini.mesh.noteUse(0);
    await settle(() => theo.mesh.getPresence().state === 'online' && kayra.friend(B)?.presence.state === 'online');
    expect(theo.mesh.getPresence().auto).toBeUndefined();
  }, 90_000);
});
