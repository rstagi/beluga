import DHT from 'hyperdht';
import NoiseStream from '@hyperswarm/secret-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialError, dialMac, dialTailnet } from '../src/companion/dial.js';
import { RelayServer } from '../src/companion/relay.js';
import { nodeOpenLan } from '../src/machines/tailnet-dial.js';
import { DEFAULT_TIMING, LinkManager } from '../src/net/mesh/links.js';
import { PhoneComputer } from '../src/companion/protocol.js';

/**
 * A member's phone and a locked factory (BLG-1586): the phone dials only the factory's tailnet door
 * (Bare's TCP, the key first, then the same Noise handshake), never the DHT or the relay; off the
 * tailnet it says to turn Tailscale on. Members who can't link directly still link through the
 * factory's relay, at the same door.
 */

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

/** The tailnet door on loopback (standing in for the Tailscale address), with one key answering. */
async function door(keyPair: { publicKey: Buffer; secretKey: Buffer }, accept: (s: unknown) => void): Promise<string> {
  const server = new RelayServer(undefined, { vet: async () => ({ ok: true, login: 'ada@company.com' }), check: () => undefined });
  server.add({ keyPair, accept: accept as never });
  const port = await server.listenLan('127.0.0.1', 0);
  closers.push(() => server.close());
  return `127.0.0.1:${port}`;
}

describe('the phone’s dial choice for a locked factory', () => {
  it('dials only the tailnet door: no DHT, no relay', async () => {
    const factory = DHT.keyPair();
    const phone = DHT.keyPair();
    const accepted: unknown[] = [];
    const address = await door(factory, (s) => accepted.push(s));
    const connect = vi.fn();
    const openRelay = vi.fn();
    const dialed = await dialMac({ node: { connect } as never, target: factory.publicKey, keyPair: phone, relays: ['wss://x.trycloudflare.com/companion'], openRelay, openLan: nodeOpenLan, tailnet: { address, name: 'build-box' } });
    closers.push(() => dialed.stream.destroy());
    expect(dialed.path).toBe('lan');
    expect(Buffer.from(dialed.stream.remotePublicKey!).equals(factory.publicKey)).toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(openRelay).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(accepted.length).toBe(1));
  });

  it('off the tailnet, says to turn Tailscale on, and still tries nothing else', async () => {
    const connect = vi.fn();
    const err = await dialMac({ node: { connect } as never, target: DHT.keyPair().publicKey, keyPair: DHT.keyPair(), openLan: nodeOpenLan, tailnet: { address: '127.0.0.1:1', name: 'build-box' }, timeoutMs: 2_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DialError);
    expect((err as Error).message).toBe('Turn Tailscale on to reach build-box.');
    expect((err as DialError).report.tried.map((t) => t.way)).toEqual(['lan']);
    expect(connect).not.toHaveBeenCalled();
    // A phone without TCP can't take the way: it says the same, rather than dialing the closed ones.
    await expect(dialMac({ target: DHT.keyPair().publicKey, keyPair: DHT.keyPair(), tailnet: { address: '127.0.0.1:1', name: 'build-box' } })).rejects.toThrow('Turn Tailscale on to reach build-box.');
  });

  it('the phone hears a locked factory’s door with it, and an older phone ignores it', () => {
    const base = { id: '0123456789abcdef', name: 'build-box', platform: 'linux', address: 'ab'.repeat(32), relays: [], factory: true };
    expect(PhoneComputer.parse({ ...base, tailnet: 'build-box.tail1.ts.net:7643' }).tailnet).toBe('build-box.tail1.ts.net:7643');
    expect(PhoneComputer.safeParse({ ...base, tailnet: 'not an address' }).success).toBe(false);
  });
});

describe('members link through the factory’s relay over the tailnet', () => {
  function manager(keyPair: { publicKey: Buffer; secretKey: Buffer }, contacts: ConstructorParameters<typeof LinkManager>[0]['contacts'], linked: string[]): LinkManager {
    const m = new LinkManager({
      node: { connect: () => { throw new Error('no DHT while locked'); } } as never,
      NoiseStream: NoiseStream as never,
      keyPair: keyPair as never,
      contacts,
      timing: { ...DEFAULT_TIMING, backoffMinMs: 50, backoffMaxMs: 200 },
      maxBytes: 1 << 20,
      relay: true,
      openTailnet: (address, target, kp) => dialTailnet(address, nodeOpenLan, kp, target) as never,
      onLink: (link) => linked.push(link.peerId),
      onUnlink: () => undefined,
      onMessage: () => undefined,
    });
    closers.push(() => m.close());
    return m;
  }

  it('a member’s computer links to the relay at its tailnet door, and the relay admits it as a member', async () => {
    const relayKeys = DHT.keyPair();
    const memberKeys = DHT.keyPair();
    const relayLinked: string[] = [];
    const memberLinked: string[] = [];
    const relay = manager(relayKeys, { byAddress: (a) => (a === memberKeys.publicKey.toString('hex') ? 'ada' : undefined), endpointsOf: () => [], wanted: () => [], allows: (p) => p === 'ada' }, relayLinked);
    const address = await door(relayKeys, (s) => relay.accept(s as never));
    const member = manager(
      memberKeys,
      {
        byAddress: (a) => (a === relayKeys.publicKey.toString('hex') ? 'relay:factory' : undefined),
        endpointsOf: (p) => (p === 'relay:factory' ? [{ address: relayKeys.publicKey.toString('hex'), door: false, tailnet: address }] : []),
        wanted: () => ['relay:factory'],
        allows: (p) => p === 'relay:factory',
      },
      memberLinked,
    );
    member.refresh();
    await vi.waitFor(() => expect(memberLinked).toContain('relay:factory'), { timeout: 5_000 });
    await vi.waitFor(() => expect(relayLinked).toContain('ada'), { timeout: 5_000 });
  });

  it('turns away a computer that isn’t a member’s, at the relay', async () => {
    const relayKeys = DHT.keyPair();
    const relayLinked: string[] = [];
    const relay = manager(relayKeys, { byAddress: () => undefined, endpointsOf: () => [], wanted: () => [], allows: () => false }, relayLinked);
    const address = await door(relayKeys, (s) => relay.accept(s as never));
    const stream = await dialTailnet(address, nodeOpenLan, DHT.keyPair(), relayKeys.publicKey, 3_000);
    await new Promise<void>((resolve) => {
      (stream as unknown as { once(e: string, f: () => void): void }).once('close', () => resolve());
      setTimeout(resolve, 1_500);
    });
    expect(relayLinked).toEqual([]);
  });
});
