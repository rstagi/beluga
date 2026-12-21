import { describe, expect, it } from 'vitest';
import { createAvatarCache, type FetchAvatar } from '../packages/mac/src/lib/avatar-cache.js';
import { nameToSave, ownNameOf } from '../packages/mac/src/lib/own-name.js';

const PIC = { mime: 'image/png', b64: 'AAAA' };
const URL = 'data:image/png;base64,AAAA';

/** A timer that runs only when the test says so. */
function manualTimers() {
  const due: Array<() => void> = [];
  return { setTimer: (fn: () => void) => void due.push(fn), runAll: () => due.splice(0).forEach((fn) => fn()), count: () => due.length };
}

describe('the shared profile picture cache (BLG-1469)', () => {
  it('fetches a picture once and tells every avatar showing it', async () => {
    let calls = 0;
    const cache = createAvatarCache(async () => (calls++, PIC));
    let heard = 0;
    cache.subscribe(() => heard++);
    cache.subscribe(() => heard++);
    const [a, b] = await Promise.all([cache.load('s1'), cache.load('s1')]);
    expect([a, b, cache.get('s1')]).toEqual([URL, URL, URL]);
    expect(calls).toBe(1);
    expect(heard).toBe(2);
    await cache.load('s1');
    expect(calls).toBe(1);
  });

  it('tries a failed load again, and the avatars that showed a letter change then', async () => {
    const timers = manualTimers();
    let fail = true;
    const fetch: FetchAvatar = async () => {
      if (fail) throw new Error('reconnecting');
      return PIC;
    };
    const cache = createAvatarCache(fetch, { setTimer: timers.setTimer, retryMs: [5] });
    let heard = 0;
    cache.subscribe(() => heard++);
    expect(await cache.load('s2')).toBeUndefined();
    expect(cache.get('s2')).toBeUndefined();
    expect(timers.count()).toBe(1);
    fail = false;
    timers.runAll();
    await new Promise((r) => setTimeout(r, 0));
    expect(cache.get('s2')).toBe(URL);
    expect(heard).toBe(1);
  });

  it('treats a missing picture as not here yet, and stops retrying with nobody watching', async () => {
    const timers = manualTimers();
    const cache = createAvatarCache(async () => undefined, { setTimer: timers.setTimer });
    const stop = cache.subscribe(() => undefined);
    expect(await cache.load('s3')).toBeUndefined();
    expect(timers.count()).toBe(1);
    stop();
    timers.runAll();
    await new Promise((r) => setTimeout(r, 0));
    expect(timers.count()).toBe(0);
  });
});

describe('your own name (BLG-1469)', () => {
  const state = (network?: string, room?: string) => ({ network: { self: network ? { name: network } : undefined }, self: room ? { name: room } : undefined }) as unknown as Parameters<typeof ownNameOf>[0];

  it('is the one you chose, never the room’s unique-making one', () => {
    expect(ownNameOf(state('Theo', 'Theo-2'))).toBe('Theo');
    expect(ownNameOf(state(undefined, 'Theo'))).toBe('Theo');
    expect(ownNameOf(state())).toBe('');
  });

  it('saves only a name you typed', () => {
    expect(nameToSave(undefined, 'Theo')).toBeUndefined();
    expect(nameToSave(' Theo ', 'Theo')).toBeUndefined();
    expect(nameToSave('   ', 'Theo')).toBeUndefined();
    expect(nameToSave('Baran O', 'Theo')).toBe('Baran O');
  });
});
