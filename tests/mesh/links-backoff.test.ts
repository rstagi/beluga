import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TIMING, type Endpoint, LinkManager, SHORT_LINK_MS } from '../../src/net/mesh/links.js';
import type { MessageSocket } from '../../src/net/transport.js';

/**
 * A friend's Beluga that keeps closing the link soon after it opens (BLG-1491) is redialed with a
 * growing wait, as a failed dial is, not every second or two. A link that stayed up still comes
 * back at once when it drops (the other side restarted).
 */

/** This Mac's end of a connection; `drop` is the other side closing it. */
class Socket extends EventEmitter implements MessageSocket {
  private open = true;
  get isOpen(): boolean {
    return this.open;
  }
  send(): void {}
  close(code = 1000): void {
    if (!this.open) return;
    this.open = false;
    this.emit('close', code);
  }
  terminate(): void {
    this.close(1006);
  }
  ping(): void {}
}

const THEM: Endpoint = { address: 'bb'.repeat(32), door: false };

interface Inner {
  state(peerId: string, endpoint: Endpoint): { attempt: number };
  adopt(socket: MessageSocket, peerId: string, outgoing: boolean, via: 'direct', endpoint: Endpoint): boolean;
  dial: () => Promise<void>;
}

function manager(): { links: LinkManager; inner: Inner; dials: () => number } {
  const links = new LinkManager({
    node: {} as never,
    NoiseStream: {} as never,
    keyPair: { publicKey: Buffer.from('aa'.repeat(32), 'hex'), secretKey: Buffer.alloc(64) } as never,
    contacts: { byAddress: () => 'y', endpointsOf: () => [THEM], wanted: () => ['y'], allows: (p) => p === 'y' },
    timing: DEFAULT_TIMING,
    maxBytes: 1 << 20,
    relay: false,
    onLink: () => undefined,
    onUnlink: () => undefined,
    onMessage: () => undefined,
  });
  const inner = links as unknown as Inner;
  let count = 0;
  // No network here: a dial only counts, and the test brings the link up itself.
  inner.dial = async () => {
    count += 1;
  };
  inner.state('y', THEM);
  return { links, inner, dials: () => count };
}

/** Bring a link up, let it live `ms`, then the other side closes it. */
function linkFor(inner: Inner, ms: number): void {
  const socket = new Socket();
  inner.adopt(socket, 'y', true, 'direct', THEM);
  vi.advanceTimersByTime(ms);
  socket.close(1006);
}

describe('redialing a friend whose link keeps closing (BLG-1491)', () => {
  const made: LinkManager[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const links of made.splice(0)) await links.close();
  });

  it('waits longer each time a link closes soon after it opened', () => {
    vi.useFakeTimers();
    const { links, inner, dials } = manager();
    made.push(links);
    // Three links in a row that the other side closes after 2 s each.
    for (let i = 0; i < 3; i += 1) {
      linkFor(inner, 2_000);
      // Each wait is at least 0.75 × 1 s × 2^i: run it out, and a redial happens once.
      const before = dials();
      vi.advanceTimersByTime(DEFAULT_TIMING.backoffMinMs * 2 ** i * 1.25 + 1);
      expect(dials()).toBe(before + 1);
    }
    // The fourth wait is at least 6 s: nothing in the first 5.
    linkFor(inner, 2_000);
    const before = dials();
    vi.advanceTimersByTime(5_000);
    expect(dials()).toBe(before);
    expect(inner.state('y', THEM).attempt).toBe(4);
  });

  it('a link that stayed up comes back at once, and the wait starts over', () => {
    vi.useFakeTimers();
    const { links, inner, dials } = manager();
    made.push(links);
    linkFor(inner, 2_000);
    vi.advanceTimersByTime(DEFAULT_TIMING.backoffMinMs * 1.25 + 1);
    linkFor(inner, 2_000);
    vi.advanceTimersByTime(DEFAULT_TIMING.backoffMinMs * 2.5 + 1);
    expect(inner.state('y', THEM).attempt).toBe(2);
    // Up for longer than a short link: the other side restarted, so it's dialed within 3 s.
    linkFor(inner, SHORT_LINK_MS + 1_000);
    const before = dials();
    vi.advanceTimersByTime(DEFAULT_TIMING.backoffMinMs * 3 + 1);
    expect(dials()).toBe(before + 1);
    expect(inner.state('y', THEM).attempt).toBe(0);
  });
});
