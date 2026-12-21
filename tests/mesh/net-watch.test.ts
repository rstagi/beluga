import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetWatch, type NetWatchOptions, interfaceFingerprint } from '../../src/net/mesh/net-watch.js';

/**
 * After a wake or a network change the DHT node can keep a network that's gone (BLG-1594): every
 * connection fails for hours. The watch redials at once, then swaps in a fresh node if still nobody
 * is linked; being cut off long renews too, waiting longer each time. A linked Mac is never renewed.
 */

const TICK = 5_000;
const CHECK = 45_000;
const STUCK = 180_000;
const MAX = 1_800_000;

interface Rig {
  readonly watch: NetWatch;
  readonly kicks: string[];
  readonly renews: number[];
  readonly reach: Array<string | undefined>;
  isolated: boolean;
  print: string;
  renewFails: boolean;
}

function rig(extra: Partial<NetWatchOptions> = {}): Rig {
  const r: Omit<Rig, 'watch'> = { kicks: [], renews: [], reach: [], isolated: true, print: 'en0=192.168.1.4,utun4=100.64.0.2', renewFails: false };
  const watch = new NetWatch({
    tickMs: TICK,
    checkAfterMs: CHECK,
    stuckMs: STUCK,
    maxStuckMs: MAX,
    fingerprint: () => r.print,
    isolated: () => r.isolated,
    kick: (why) => r.kicks.push(why),
    renew: async () => {
      r.renews.push(Date.now());
      if (r.renewFails) throw new Error('no route');
    },
    onReach: (reach) => r.reach.push(reach),
    ...extra,
  });
  const out = r as Rig;
  (out as { watch: NetWatch }).watch = watch;
  watch.start();
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('NetWatch', () => {
  it('a VPN going away: redial at once, then a fresh node when nobody came back', async () => {
    const r = rig();
    r.isolated = false;
    await vi.advanceTimersByTimeAsync(TICK);
    // Tailscale stops: its address goes, and the links over it with it.
    r.print = 'en0=192.168.1.4';
    r.isolated = true;
    await vi.advanceTimersByTimeAsync(TICK);
    expect(r.kicks).toEqual(['the network changed']);
    expect(r.renews).toEqual([]);
    expect(r.watch.state).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(CHECK);
    expect(r.renews).toHaveLength(1);
    // Linked again: fine, and nothing more is renewed.
    r.isolated = false;
    await vi.advanceTimersByTimeAsync(TICK);
    expect(r.watch.state).toBeUndefined();
    await vi.advanceTimersByTimeAsync(MAX * 2);
    expect(r.renews).toHaveLength(1);
    r.watch.stop();
  });

  it('a wake is a late tick; links that come back by themselves need no fresh node', async () => {
    const r = rig();
    r.isolated = false;
    await vi.advanceTimersByTimeAsync(TICK);
    // The Mac sleeps 17 minutes: timers don't run, the clock moves on.
    vi.setSystemTime(Date.now() + 17 * 60_000);
    r.isolated = true;
    await vi.advanceTimersByTimeAsync(TICK);
    expect(r.kicks).toEqual(['the computer woke']);
    r.isolated = false;
    await vi.advanceTimersByTimeAsync(CHECK * 2);
    expect(r.renews).toEqual([]);
    expect(r.watch.state).toBeUndefined();
    r.watch.stop();
  });

  it('cut off for long: renews, waiting twice as long each time up to the most, and says nobody is reachable', async () => {
    const r = rig();
    // The first look finds nobody linked (at TICK): cut off from then.
    await vi.advanceTimersByTimeAsync(STUCK);
    expect(r.renews).toEqual([]);
    await vi.advanceTimersByTimeAsync(TICK);
    expect(r.renews).toEqual([STUCK + TICK]);
    await vi.advanceTimersByTimeAsync(CHECK + TICK);
    expect(r.watch.state).toBe('unreachable');
    await vi.advanceTimersByTimeAsync(2 * STUCK);
    expect(r.renews).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4 * STUCK);
    expect(r.renews).toHaveLength(3);
    const gaps = r.renews.slice(1).map((t, i) => t - (r.renews[i] ?? 0));
    expect(gaps).toEqual([2 * STUCK, 4 * STUCK]);
    // Capped: never longer than the most.
    await vi.advanceTimersByTimeAsync(MAX * 3);
    const last = r.renews.slice(-2);
    expect((last[1] ?? 0) - (last[0] ?? 0)).toBe(MAX);
    expect(r.reach).toContain('unreachable');
    r.watch.stop();
  });

  it('never renews a Mac that is linked, whatever the network does', async () => {
    const r = rig();
    r.isolated = false;
    for (let i = 0; i < 5; i += 1) {
      r.print = `en0=10.0.0.${i}`;
      await vi.advanceTimersByTimeAsync(TICK);
    }
    await vi.advanceTimersByTimeAsync(MAX);
    expect(r.kicks).toHaveLength(5);
    expect(r.renews).toEqual([]);
    expect(r.reach).toEqual([]);
    r.watch.stop();
  });

  it('a renewal that fails is logged and tried again later, never thrown', async () => {
    const lines: string[] = [];
    const r = rig({ log: (l) => lines.push(l) });
    r.renewFails = true;
    await vi.advanceTimersByTimeAsync(STUCK + TICK);
    expect(r.renews).toHaveLength(1);
    expect(lines.some((l) => l.includes("didn't start: no route"))).toBe(true);
    r.renewFails = false;
    await vi.advanceTimersByTimeAsync(2 * STUCK + TICK);
    expect(r.renews).toHaveLength(2);
    r.watch.stop();
  });

  it('stopped: looks no more', async () => {
    const r = rig();
    r.watch.stop();
    await vi.advanceTimersByTimeAsync(MAX);
    expect(r.renews).toEqual([]);
  });
});

describe('interfaceFingerprint', () => {
  it('changes when an address comes or goes, not with loopback or link-local ones', () => {
    const base = { lo0: [{ address: '127.0.0.1', internal: true }], en0: [{ address: '192.168.1.4', internal: false }, { address: 'fe80::1', internal: false }] };
    const vpn = { ...base, utun4: [{ address: '100.64.0.2', internal: false }] };
    const noise = { ...base, awdl0: [{ address: 'fe80::9', internal: false }], en5: [{ address: '169.254.3.3', internal: false }] };
    const fp = (l: object): string => interfaceFingerprint(l as never);
    expect(fp(base)).toBe('en0=192.168.1.4');
    expect(fp(vpn)).not.toBe(fp(base));
    expect(fp(noise)).toBe(fp(base));
  });
});
