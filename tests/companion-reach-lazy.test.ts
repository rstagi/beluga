import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reach, retryDelay } from '../src/companion/reach.js';

/**
 * The Cloudflare tunnel opens only while something uses it (#891): a fresh install with no phone,
 * no pairing and no other computer ran cloudflared (and downloaded it, 54 MB on Windows) at once,
 * and kept retrying it every 30 seconds when it failed.
 */

const reaches: Reach[] = [];
afterEach(async () => {
  await Promise.all(reaches.splice(0).map((r) => r.stop()));
});

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

function reachWith(wanted: () => boolean): { reach: Reach; opened: number[]; closed: () => number } {
  const opened: number[] = [];
  let closed = 0;
  const reach = new Reach({
    tunnel: async (port) => {
      opened.push(port);
      return { url: `wss://relay-${opened.length}.example/companion`, close: () => void closed++ };
    },
    onChange: () => undefined,
    wanted,
  });
  reaches.push(reach);
  return { reach, opened, closed: () => closed };
}

describe('the relay tunnel, only when used', () => {
  it('opens no tunnel while nothing uses it, and opens one once something does', async () => {
    let used = false;
    const { reach, opened } = reachWith(() => used);
    await reach.start();
    await tick();
    expect(opened).toEqual([]);
    expect(reach.state()).toBe('off');
    expect(reach.relayUrl()).toBeUndefined();

    used = true;
    reach.refresh();
    await tick();
    expect(opened).toHaveLength(1);
    expect(reach.relayUrl()).toBe('wss://relay-1.example/companion');
    // Asked again while it's up: still one tunnel.
    reach.refresh();
    await tick();
    expect(opened).toHaveLength(1);
  });

  it('closes the tunnel when the last thing that used it goes', async () => {
    let used = true;
    const { reach, opened, closed } = reachWith(() => used);
    await reach.start();
    await tick();
    expect(opened).toHaveLength(1);
    used = false;
    reach.refresh();
    expect(closed()).toBe(1);
    expect(reach.relayUrl()).toBeUndefined();
    expect(reach.state()).toBe('off');
  });

  it('waits longer after each failure in a row, up to ten minutes', () => {
    expect(retryDelay(1)).toBe(30_000);
    expect(retryDelay(2)).toBe(60_000);
    expect(retryDelay(3)).toBe(120_000);
    expect(retryDelay(20)).toBe(600_000);
  });

  it('does not try again after a failure once nothing uses it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let used = true;
      let tries = 0;
      const reach = new Reach({
        tunnel: async () => {
          tries++;
          throw new Error('cloudflared exited (code 1)');
        },
        onChange: () => undefined,
        wanted: () => used,
      });
      reaches.push(reach);
      await reach.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(tries).toBe(1);
      used = false;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(tries).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
