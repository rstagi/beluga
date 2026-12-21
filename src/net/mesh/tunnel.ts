import type NoiseSecretStream from '@hyperswarm/secret-stream';
import type { KeyPair } from 'hyperdht';
import { type MessageSocket, fromStream } from '../transport.js';
import type { MeshLink } from './link.js';
import type { Endpoint } from './links.js';
import type { LinkMessage } from './wire.js';

/**
 * Relaying through another member's Mac, for when two Macs can't reach each other directly
 * (both behind strict NATs, say). Alice asks Bob, whom both are linked to, to open a tunnel
 * to Carol; Bob passes bytes along. Inside the tunnel Alice and Carol run their own Noise
 * handshake with their network keys, so Bob only ever sees ciphertext and can't pose as either.
 * (Bob does learn that the two of them talk, and how much.)
 *
 * One person, many computers (BLG-1482): `a` names which of Carol's computers (its address), so a
 * friend linked to two of yours carries a tunnel from one to the other, and routes are kept per
 * link, not per person. A relay from before it routes by person only, and ignores `a`.
 */

/** Tunnels one Mac relays at once, in total and per link. */
const MAX_ROUTES = 64;
const MAX_ROUTES_PER_PEER = 16;
/** A relayed tunnel nothing went through for this long is dropped (links inside send heartbeats). */
const ROUTE_IDLE_MS = 5 * 60 * 1000;
/** Tunnels ending here through one relay at once. */
const MAX_ENDS_PER_PEER = 16;
/** Bytes per tunnel frame before base64 (frames stay well under the link's size limit). */
const CHUNK = 48 * 1024;

interface Route {
  /** The link (its key) on the other side of this Mac. */
  readonly link: string;
  readonly tid: number;
  /** This Mac picked `tid` on that hop. */
  readonly mine: boolean;
}

interface End {
  /** The link (its key) the tunnel runs through. */
  readonly via: string;
  readonly tid: number;
  readonly mine: boolean;
  readonly stream: InstanceType<typeof NoiseSecretStream>;
}

export interface TunnelOptions {
  /** The Noise stream class (loaded lazily with the rest of the native networking code). */
  readonly NoiseStream: typeof NoiseSecretStream;
  readonly keyPair: KeyPair;
  /** The account's old key pair (the door), for tunnels to or from it. */
  readonly doorKeyPair?: KeyPair;
  /** The door is open on this computer now. */
  readonly doorOpen?: () => boolean;
  /** Pass tunnels along for others. */
  readonly relay: boolean;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly linkByKey: (key: string) => MeshLink | undefined;
  /** The link to one of someone's computers, by its address. */
  readonly linkTo: (peerId: string, address: string) => MeshLink | undefined;
  /** The best link to someone (a tunnel asked for by a Mac from before BLG-1482 names no computer). */
  readonly linkOf: (peerId: string) => MeshLink | undefined;
  /** Who an address is (on this computer's own key, or the door's). */
  readonly whoIs: (address: string, door: boolean) => string | undefined;
  /** Hand a working tunnel to the link manager; false when it isn't wanted (e.g. a better link exists). */
  readonly adopt: (socket: MessageSocket, peerId: string, outgoing: boolean, endpoint: Endpoint) => boolean;
  /** Tunnels relayed at once, in total and per link (a factory carries more, BLG-1562). */
  readonly limits?: { readonly routes: number; readonly perPeer: number };
}

const keyOf = (link: string, tid: number, mine: boolean): string => `${link}|${tid}|${mine ? 1 : 0}`;

export class Tunnels {
  private readonly routes = new Map<string, Route>();
  private readonly ends = new Map<string, End>();
  /** When something last went through each relayed route (by route key). */
  private readonly used = new Map<string, number>();
  private readonly sweeper: NodeJS.Timeout;
  private next = 1;

  constructor(private readonly opts: TunnelOptions) {
    this.sweeper = setInterval(() => this.sweep(), Math.min(ROUTE_IDLE_MS, 60_000));
    this.sweeper.unref();
  }

  /** Handle a tunnel message from a link; false when it isn't one. */
  handle(from: MeshLink, msg: LinkMessage): boolean {
    switch (msg.t) {
      case 'tun_open':
        this.relayOpen(from, msg.tid, msg.to, msg.a);
        return true;
      case 'tun_in':
        this.accept(from, msg.tid, msg.from, msg.a);
        return true;
      case 'tun_data':
      case 'tun_close': {
        const key = keyOf(from.key, msg.tid, !msg.o);
        const end = this.ends.get(key);
        if (end) {
          if (msg.t === 'tun_data') end.stream.rawStream.write(Buffer.from(msg.d, 'base64'));
          else end.stream.destroy();
          return true;
        }
        const route = this.routes.get(key);
        if (!route) return true;
        this.used.set(key, Date.now());
        const onward = this.opts.linkByKey(route.link);
        if (msg.t === 'tun_close' || !onward) this.dropRoute(from.key, msg.tid, !msg.o);
        onward?.send(msg.t === 'tun_data' ? { t: 'tun_data', tid: route.tid, o: route.mine, d: msg.d } : { t: 'tun_close', tid: route.tid, o: route.mine });
        if (!onward) from.send({ t: 'tun_close', tid: msg.tid, o: msg.o ? false : true, reason: 'gone' });
        return true;
      }
      default:
        return false;
    }
  }

  /** Try to reach one of `target`'s computers through each of `via` in turn; true once a tunnel is up and adopted. */
  async open(target: string, endpoint: Endpoint, via: readonly MeshLink[]): Promise<boolean> {
    for (const link of via) {
      if (!link.isOpen || link.address === endpoint.address) continue;
      if (await this.tryVia(link, target, endpoint)) return true;
    }
    return false;
  }

  /** A link closed: everything going through it ends. */
  dropLink(link: MeshLink): void {
    for (const [key, end] of [...this.ends]) if (end.via === link.key) this.ends.delete(key) && end.stream.destroy();
    for (const [key, route] of [...this.routes]) {
      if (key.startsWith(`${link.key}|`)) {
        this.routes.delete(key);
        this.routes.delete(keyOf(route.link, route.tid, route.mine));
        this.opts.linkByKey(route.link)?.send({ t: 'tun_close', tid: route.tid, o: route.mine, reason: 'gone' });
      }
    }
  }

  close(): void {
    clearInterval(this.sweeper);
    for (const end of this.ends.values()) end.stream.destroy();
    this.ends.clear();
    this.routes.clear();
  }

  private tryVia(link: MeshLink, target: string, endpoint: Endpoint): Promise<boolean> {
    const keyPair = endpoint.door ? this.opts.doorKeyPair : this.opts.keyPair;
    if (!keyPair) return Promise.resolve(false);
    const tid = this.next++;
    const stream = new this.opts.NoiseStream(true, null, { keyPair, remotePublicKey: Buffer.from(endpoint.address, 'hex') });
    this.attach({ via: link.key, tid, mine: true, stream });
    link.send({ t: 'tun_open', tid, to: target, a: endpoint.address });
    return this.settle(stream, true, endpoint.door, target, endpoint.address);
  }

  /** Someone asks to reach you through `from` (`a`: which address of yours; none: a Mac from before it, the door). */
  private accept(from: MeshLink, tid: number, peer: string, a: string | undefined): void {
    const own = this.opts.keyPair.publicKey.toString('hex');
    const doorAddress = this.opts.doorKeyPair?.publicKey.toString('hex');
    const door = a === undefined || a !== own;
    const keyPair = !door ? this.opts.keyPair : this.opts.doorOpen?.() && (a === undefined || a === doorAddress) ? this.opts.doorKeyPair : undefined;
    const through = [...this.ends.values()].filter((e) => e.via === from.key).length;
    if (!keyPair || through >= MAX_ENDS_PER_PEER || this.ends.has(keyOf(from.key, tid, false))) {
      from.send({ t: 'tun_close', tid, o: false, reason: keyPair ? 'busy' : 'unknown' });
      return;
    }
    const stream = new this.opts.NoiseStream(false, null, { keyPair });
    this.attach({ via: from.key, tid, mine: false, stream });
    void this.settle(stream, false, door, peer);
  }

  /** Wait for the inner handshake; it must be the person (and the computer) we expect, end to end. */
  private settle(stream: End['stream'], outgoing: boolean, door: boolean, peer: string, address?: string): Promise<boolean> {
    const socket = fromStream(stream, { maxBytes: this.opts.maxBytes });
    return new Promise((resolve) => {
      const timer = setTimeout(() => socket.terminate(), this.opts.timeoutMs);
      timer.unref();
      socket.once('open', () => {
        clearTimeout(timer);
        const remote = stream.remotePublicKey?.toString('hex') ?? '';
        const ok = (address === undefined || remote === address) && this.opts.whoIs(remote, door) === peer && this.opts.adopt(socket, peer, outgoing, { address: remote, door });
        if (!ok) socket.terminate();
        resolve(ok);
      });
      socket.once('close', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
  }

  private attach(end: End): void {
    const key = keyOf(end.via, end.tid, end.mine);
    this.ends.set(key, end);
    end.stream.rawStream.on('data', (chunk: Buffer) => {
      const link = this.opts.linkByKey(end.via);
      for (let i = 0; i < chunk.length; i += CHUNK) link?.send({ t: 'tun_data', tid: end.tid, o: end.mine, d: chunk.subarray(i, i + CHUNK).toString('base64') });
    });
    end.stream.rawStream.on('error', () => undefined);
    end.stream.on('error', () => undefined);
    end.stream.on('close', () => {
      if (this.ends.get(key) !== end) return;
      this.ends.delete(key);
      this.opts.linkByKey(end.via)?.send({ t: 'tun_close', tid: end.tid, o: end.mine });
    });
  }

  /** Relay: `from` wants to reach `to` (at `a`, one of their computers) through this Mac. */
  private relayOpen(from: MeshLink, tid: number, to: string, a: string | undefined): void {
    const onward = a ? this.opts.linkTo(to, a) : this.opts.linkOf(to);
    const refuse = (reason: string): void => from.send({ t: 'tun_close', tid, o: false, reason });
    if (!this.opts.relay) return refuse('not relaying');
    if (!onward || onward.key === from.key) return refuse('not linked');
    if (this.routes.has(keyOf(from.key, tid, false))) return refuse('already open');
    const mineFrom = [...this.routes.keys()].filter((k) => k.startsWith(`${from.key}|`)).length;
    if (this.routes.size / 2 >= (this.opts.limits?.routes ?? MAX_ROUTES) || mineFrom >= (this.opts.limits?.perPeer ?? MAX_ROUTES_PER_PEER)) return refuse('busy');
    const rid = this.next++;
    this.routes.set(keyOf(from.key, tid, false), { link: onward.key, tid: rid, mine: true });
    this.routes.set(keyOf(onward.key, rid, true), { link: from.key, tid, mine: false });
    this.used.set(keyOf(from.key, tid, false), Date.now());
    onward.send({ t: 'tun_in', tid: rid, from: from.peerId, a });
  }

  private dropRoute(link: string, tid: number, mine: boolean): void {
    const key = keyOf(link, tid, mine);
    const route = this.routes.get(key);
    this.routes.delete(key);
    this.used.delete(key);
    if (route) {
      this.routes.delete(keyOf(route.link, route.tid, route.mine));
      this.used.delete(keyOf(route.link, route.tid, route.mine));
    }
  }

  /** Drop relayed routes nothing went through lately (both ends are told). */
  private sweep(): void {
    const now = Date.now();
    for (const [key, route] of [...this.routes]) {
      const back = keyOf(route.link, route.tid, route.mine);
      if (now - Math.max(this.used.get(key) ?? 0, this.used.get(back) ?? 0) < ROUTE_IDLE_MS) continue;
      const [link = '', tid = '0', mine = '0'] = key.split('|');
      this.dropRoute(link, Number(tid), mine === '1');
      this.opts.linkByKey(link)?.send({ t: 'tun_close', tid: Number(tid), o: mine === '1', reason: 'idle' });
      this.opts.linkByKey(route.link)?.send({ t: 'tun_close', tid: route.tid, o: route.mine, reason: 'idle' });
    }
  }
}
