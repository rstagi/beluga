import type DHT from 'hyperdht';
import type { KeyPair, NoiseSocket, Server } from 'hyperdht';
import { type MessageSocket, fromStream } from '../transport.js';
import { CLOSE, MeshLink } from './link.js';
import { type TunnelOptions, Tunnels } from './tunnel.js';
import { type LinkMessage, parseLink } from './wire.js';

/**
 * Staying connected to everyone you know: your Mac listens at its address, dials each friend
 * and group member who isn't linked yet (backing off while they're away), and accepts only
 * people it knows. If a direct connection can't be made, it tries a tunnel through someone
 * linked to both of you (tunnel.ts). Two Macs that dial each other at once keep the same one
 * of the two connections, decided the same way on both sides.
 *
 * One person, many computers (BLG-1482): a person is a set of endpoints, one per computer of
 * theirs (devices.ts), and this Mac keeps a link to each one it can reach. `get` is the best of
 * them, `all` every one. A link is also on one of this Mac's two keys: its own computer's
 * (`door: false`, how everything goes now) or the account's old address (`door: true`, only on the
 * computer of yours that keeps it open for friends on an older Beluga).
 */

export interface Timing {
  /** How long a dial (direct or tunnel) may take. */
  readonly dialTimeoutMs: number;
  /** Retry delays while someone can't be reached: doubling from min to max. */
  readonly backoffMinMs: number;
  readonly backoffMaxMs: number;
  /** Heartbeat on each link; three missed and the link is dropped. */
  readonly pingMs: number;
  /** How often groups compare what they have, even with nothing new. */
  readonly syncMs: number;
  /** How long a pairing may take. */
  readonly pairTimeoutMs: number;
  /** A profile picture asked for that didn't come is asked for again on a hello after this long (mesh.ts). */
  readonly avatarAskAgainMs?: number;
  /** How long none of your computers is used before your status turns to Away by itself (idle-away.ts). */
  readonly idleAwayMs?: number;
}

/** Two connections opened within this long of each other count as a simultaneous dial. */
const SIMULTANEOUS_MS = 3_000;

/**
 * How long a link that lost to another one still hears the other side out before it closes: they may
 * send on it until they see which one is kept, and what they sent then isn't lost (BLG-728).
 */
export const RETIRE_MS = SIMULTANEOUS_MS;

/** A lost link is redialed after the shortest backoff, plus up to this many times it at random. */
const REDIAL_SPREAD = 2;

/**
 * A link that closes sooner than this after it opened counts as a failed dial (BLG-1491): the next
 * redial backs off as failed dials do. Without it, a friend's Beluga that keeps closing the link
 * (an older one, say) was redialed every second or two, with a hello, device list, waiting messages
 * and tunnel tries through every linked friend each time. One that stayed up comes back at once.
 */
export const SHORT_LINK_MS = 30_000;

/**
 * A computer this Mac doesn't know yet may prove whose it is (BLG-1490): its account's signed device
 * list, sent as it links. Until then it gets this long, this many frames and bytes, and only this
 * many such connections wait at once, so a stranger can't hold sockets open.
 */
const PROVE_MS = 10_000;
const MAX_UNPROVEN = 8;
const MAX_UNPROVEN_FRAMES = 8;
const MAX_UNPROVEN_BYTES = 256 * 1024;

export const DEFAULT_TIMING: Timing = { dialTimeoutMs: 15_000, backoffMinMs: 1_000, backoffMaxMs: 60_000, pingMs: 10_000, syncMs: 30_000, pairTimeoutMs: 20_000 };

/** One place to reach someone: one of their computers' addresses, from this Mac's own key or its door key. */
export interface Endpoint {
  readonly address: string;
  /** This side is on the account's old address (the door), not its own computer's. */
  readonly door: boolean;
  /** A factory locked to its company's Tailscale (BLG-1586): its tailnet door (`name:port`), dialed instead of the DHT. */
  readonly tailnet?: string;
}

export const endpointKey = (e: Endpoint): string => `${e.door ? 'd' : 'n'}:${e.address}`;

/** Who your Mac knows on the network (friends, people in your groups, groups you're joining, your other computers). */
export interface Contacts {
  /** Who may come in from this address: on this computer's own address (`door` false) or the account's old one. */
  byAddress(address: string, door: boolean): string | undefined;
  /** Where to dial someone now (none: wait for them, or for a computer of yours that can). */
  endpointsOf(peerId: string): readonly Endpoint[];
  /** Everyone to stay linked with (dialed until reached). */
  wanted(): readonly string[];
  /** Someone may link with you (everyone wanted, plus people who may only call in). */
  allows(peerId: string): boolean;
  /**
   * A computer at an address nobody named yet sent its account's device list (BLG-1490): whose it is,
   * when the list is genuine, from someone known, and names that address (the list is kept then).
   */
  prove?(address: string, list: unknown): string | undefined;
  /** Someone's account's old address (their door), dialed from this computer's own key while it doesn't keep yours. */
  doorOf?(peerId: string): string | undefined;
}

export interface LinkManagerOptions {
  readonly node: DHT;
  readonly NoiseStream: TunnelOptions['NoiseStream'];
  /** This computer's own key pair: its address on the network. */
  readonly keyPair: KeyPair;
  /** The account's old key pair (its address since before BLG-1482), for the door; none: this computer never opens it. */
  readonly doorKeyPair?: KeyPair;
  readonly contacts: Contacts;
  readonly timing: Timing;
  readonly maxBytes: number;
  /** Relay tunnels for others, and try tunnels when direct dials fail. */
  readonly relay: boolean;
  /** Tests: pretend there's no direct route to these people. */
  readonly blocked?: (peerId: string) => boolean;
  /** People to ask for a tunnel to someone, best first. */
  readonly relaysFor?: (peerId: string) => readonly string[];
  /** Tunnels relayed at once (tunnel.ts's defaults otherwise). */
  readonly tunnelLimits?: TunnelOptions['limits'];
  /**
   * A tunnel to an address of someone's this side has no link to goes on their best link (a factory's
   * relay, BLG-1562: it knows members' computers, not their account's old address; the far end's own
   * handshake still decides whether it is theirs).
   */
  readonly relayToAnyLink?: boolean;
  readonly onLink: (link: MeshLink) => void;
  /** A link went; `last`: it was the last one to that person. */
  readonly onUnlink: (peerId: string, link: MeshLink, last: boolean) => void;
  readonly onMessage: (link: MeshLink, msg: LinkMessage) => void;
  /** Are you pulling a chat file from this person now (see MeshLink)? */
  readonly wantsFiles?: (peerId: string) => boolean;
  /** Dial an endpoint's tailnet door (key first, then the same Noise handshake): an opened stream, or a rejection. */
  readonly openTailnet?: (address: string, target: Buffer, keyPair: KeyPair) => Promise<NoiseSocket>;
}

interface DialState {
  readonly peerId: string;
  readonly endpoint: Endpoint;
  attempt: number;
  dialing: boolean;
  timer?: NodeJS.Timeout;
  /** When to try upgrading a relayed link to a direct one next. */
  upgradeAt?: number;
  /** Dialed (or held back once) since it was first wanted. */
  tried?: boolean;
}

export class LinkManager {
  /** Open links by endpoint key. */
  private readonly links = new Map<string, MeshLink>();
  private readonly dials = new Map<string, DialState>();
  /** Links that lost to another one to the same endpoint, each until it closes (see RETIRE_MS). */
  private readonly retiring = new Map<MeshLink, NodeJS.Timeout>();
  /** Door links let go (`letGo`): heard out until they close, never kept again. */
  private readonly leaving = new Set<MeshLink>();
  /** Connections from computers not known yet, waiting for their proof (`probation`). */
  private readonly unproven = new Set<MessageSocket>();
  private readonly tunnels: Tunnels;
  private server: Server | undefined;
  private doorServer: Server | undefined;
  private closed = false;
  private readonly myAddress: string;
  private readonly doorAddress: string | undefined;
  /** The DHT node links go over (swapped by `renew` after a wake or a network change, BLG-1594). */
  private node: DHT;

  constructor(private readonly opts: LinkManagerOptions) {
    this.node = opts.node;
    this.myAddress = opts.keyPair.publicKey.toString('hex');
    this.doorAddress = opts.doorKeyPair?.publicKey.toString('hex');
    this.tunnels = new Tunnels({
      NoiseStream: opts.NoiseStream,
      keyPair: opts.keyPair,
      ...(opts.doorKeyPair ? { doorKeyPair: opts.doorKeyPair } : {}),
      doorOpen: () => this.doorOpen,
      relay: opts.relay,
      maxBytes: opts.maxBytes,
      timeoutMs: opts.timing.dialTimeoutMs,
      linkByKey: (key) => this.byKey(key),
      linkTo: (peerId, address) => this.linkTo(peerId, address) ?? (opts.relayToAnyLink ? this.get(peerId) : undefined),
      linkOf: (peerId) => this.get(peerId),
      whoIs: (address, door) => opts.contacts.byAddress(address, door),
      adopt: (socket, peerId, outgoing, endpoint) => this.adopt(socket, peerId, outgoing, 'relay', endpoint),
      ...(opts.tunnelLimits ? { limits: opts.tunnelLimits } : {}),
    });
  }

  /** This computer's own address. */
  get address(): string {
    return this.myAddress;
  }

  /** Listen at your address (only people you know get through). */
  async listen(): Promise<void> {
    this.server = this.serve(false);
    await this.server.listen(this.opts.keyPair);
  }

  /** The account's old address is open here (this computer keeps the door). */
  get doorOpen(): boolean {
    return this.doorServer !== undefined;
  }

  /**
   * Open or close the account's old address on this computer (the door, BLG-1482): only one of your
   * computers keeps it (duties.ts), for friends whose Beluga doesn't know your computers yet.
   */
  async setDoor(open: boolean): Promise<void> {
    if (this.closed || !this.opts.doorKeyPair) return;
    if (open && !this.doorServer) {
      const server = this.serve(true);
      this.doorServer = server;
      try {
        await server.listen(this.opts.doorKeyPair);
      } catch (err) {
        if (this.doorServer === server) this.doorServer = undefined;
        await server.close().catch(() => undefined);
        throw err;
      }
      this.refresh();
    } else if (!open && this.doorServer) {
      const server = this.doorServer;
      this.doorServer = undefined;
      for (const link of [...this.links.values()]) if (link.door) link.close(CLOSE.quiet, 'door closed');
      for (const st of [...this.dials.values()]) if (st.endpoint.door) this.dropDial(st);
      await server.close().catch(() => undefined);
      // Friends whose computers aren't known are dialed from this computer's own key now (BLG-1490).
      this.refresh();
    }
  }

  /** The best link to someone now: direct over relayed, this computer's own over the door, then the newest. */
  get(peerId: string): MeshLink | undefined {
    let best: MeshLink | undefined;
    for (const link of this.links.values()) {
      if (link.peerId !== peerId || !link.isOpen) continue;
      if (!best || this.better(link, best)) best = link;
    }
    return best;
  }

  /** Every open link to someone: one per computer of theirs this Mac reaches. */
  all(peerId: string): MeshLink[] {
    return [...this.links.values()].filter((l) => l.peerId === peerId && l.isOpen);
  }

  /** The open link to one of someone's computers (by its address), if any. */
  linkTo(peerId: string, address: string): MeshLink | undefined {
    for (const link of this.links.values()) if (link.peerId === peerId && link.address === address && link.isOpen) return link;
    return undefined;
  }

  /** Someone is wanted, and nobody at all is linked (net-watch.ts). */
  get isolated(): boolean {
    return !this.closed && this.dials.size > 0 && this.linked().length === 0;
  }

  linked(): MeshLink[] {
    return [...this.links.values()].filter((l) => l.isOpen);
  }

  /** Dial every endpoint wanted that isn't linked; drop links to people no longer known. */
  refresh(): void {
    if (this.closed) return;
    const wanted = new Set(this.opts.contacts.wanted());
    const want = new Map<string, DialState>();
    for (const peerId of wanted) {
      for (const endpoint of this.opts.contacts.endpointsOf(peerId)) {
        if (endpoint.door && !this.doorOpen) continue;
        want.set(endpointKey(endpoint), this.state(peerId, endpoint));
      }
    }
    for (const link of [...this.links.values()]) {
      if (!this.opts.contacts.allows(link.peerId) || this.opts.contacts.byAddress(link.address, link.door) !== link.peerId) link.close(CLOSE.notAllowed, 'not known');
      // A door link someone no longer needs (they know this person's computers now): it goes once another link to them is up.
      else if (this.atDoor(link) && !want.has(link.key) && Date.now() - link.openedAt > this.opts.timing.syncMs * 2 && this.all(link.peerId).some((l) => !this.atDoor(l))) this.letGo(link);
    }
    for (const link of this.retiring.keys()) if (!this.opts.contacts.allows(link.peerId)) link.close(CLOSE.notAllowed, 'not known');
    for (const [key, st] of [...this.dials]) if (!want.has(key)) this.dropDial(st);
    for (const [key, st] of want) {
      const link = this.byKey(key);
      if (!link && !st.dialing && !st.timer && !st.tried && this.mine(st.endpoint.door) > st.endpoint.address) {
        // Both sides often learn of each other at once (a device list, BLG-1482): the higher address
        // waits a moment, so the lower one's dial lands first and there's one link, not two to settle.
        st.tried = true;
        st.timer = setTimeout(() => {
          st.timer = undefined;
          if (!this.byKey(key) && !st.dialing && this.wantedStill(st)) void this.dial(st);
        }, this.opts.timing.backoffMinMs * (1 + Math.random()));
        st.timer.unref();
      } else if (!link && !st.dialing && !st.timer) void this.dial(st);
      // Relayed: now and then, see whether a direct route works now (a direct link replaces it).
      else if (link?.via === 'relay' && !st.dialing && !this.opts.blocked?.(st.peerId) && Date.now() >= (st.upgradeAt ?? 0)) {
        st.upgradeAt = Date.now() + this.opts.timing.backoffMaxMs;
        void this.dialDirect(st).catch(() => false);
      }
    }
  }

  /** Redial everyone not linked now, from the first backoff step (the Mac woke, or its network changed). */
  redialAll(): void {
    if (this.closed) return;
    for (const st of this.dials.values()) {
      clearTimeout(st.timer);
      st.timer = undefined;
      st.attempt = 0;
    }
    this.refresh();
  }

  /**
   * Go on over a fresh DHT node (BLG-1594): the old one kept a network that's gone. Its links go
   * (they ran over its socket), this Mac listens again on the new one (and at the door if it kept it),
   * and everyone is dialed from the first backoff step. Returns once listening.
   */
  async renew(node: DHT): Promise<void> {
    if (this.closed) return;
    const door = this.doorServer !== undefined;
    const old = [this.server, this.doorServer];
    this.server = undefined;
    this.doorServer = undefined;
    this.node = node;
    for (const link of [...this.links.values(), ...this.retiring.keys(), ...this.leaving]) link.terminate();
    for (const socket of this.unproven) socket.terminate();
    this.unproven.clear();
    for (const st of this.dials.values()) {
      clearTimeout(st.timer);
      st.timer = undefined;
      st.attempt = 0;
    }
    await Promise.all(old.map((s) => s?.close().catch(() => undefined)));
    if (this.closed) return;
    const server = this.serve(false);
    this.server = server;
    await server.listen(this.opts.keyPair);
    if (door && this.opts.doorKeyPair) {
      const doorServer = this.serve(true);
      this.doorServer = doorServer;
      await doorServer.listen(this.opts.doorKeyPair).catch(() => {
        if (this.doorServer === doorServer) this.doorServer = undefined;
      });
    }
    this.refresh();
  }

  /** Try someone again now (e.g. they just sent a message our way). */
  poke(peerId: string): void {
    for (const st of this.dials.values()) {
      if (st.peerId !== peerId) continue;
      clearTimeout(st.timer);
      st.timer = undefined;
      st.attempt = 0;
      if (!this.byKey(endpointKey(st.endpoint)) && !st.dialing) void this.dial(st);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const st of this.dials.values()) clearTimeout(st.timer);
    this.tunnels.close();
    for (const link of this.links.values()) link.close(CLOSE.quiet, 'bye');
    for (const link of this.leaving) link.close(CLOSE.quiet, 'bye');
    this.leaving.clear();
    for (const [link, timer] of this.retiring) {
      clearTimeout(timer);
      link.close(CLOSE.quiet, 'bye');
    }
    this.retiring.clear();
    for (const socket of this.unproven) socket.terminate();
    this.unproven.clear();
    await Promise.all([this.server?.close().catch(() => undefined), this.doorServer?.close().catch(() => undefined)]);
  }

  private serve(door: boolean): Server {
    const { contacts, blocked } = this.opts;
    return this.node.createServer(
      {
        firewall: (remote: Buffer) => {
          const peer = contacts.byAddress(remote.toString('hex'), door);
          // Not known yet: it may prove whose computer it is (BLG-1490), while there's room.
          if (!peer) return !contacts.prove || this.unproven.size >= MAX_UNPROVEN;
          return blocked?.(peer) === true;
        },
      },
      (stream: NoiseSocket) => this.incoming(stream, door),
    );
  }

  /** The open link to an endpoint (links.ts `endpointKey`, MeshLink `key`). */
  byKey(key: string): MeshLink | undefined {
    const link = this.links.get(key);
    return link?.isOpen ? link : undefined;
  }

  /** A link on an account's old address: this side's door, or theirs dialed from this computer's own key. */
  private atDoor(link: MeshLink): boolean {
    return link.door || (link.outgoing && link.address === this.opts.contacts.doorOf?.(link.peerId));
  }

  private better(a: MeshLink, b: MeshLink): boolean {
    if (a.via !== b.via) return a.via === 'direct';
    if (this.atDoor(a) !== this.atDoor(b)) return !this.atDoor(a);
    return a.openedAt > b.openedAt;
  }

  private state(peerId: string, endpoint: Endpoint): DialState {
    const key = endpointKey(endpoint);
    let st = this.dials.get(key);
    if (!st || st.peerId !== peerId) {
      if (st) this.dropDial(st);
      st = { peerId, endpoint, attempt: 0, dialing: false };
      this.dials.set(key, st);
    }
    return st;
  }

  private dropDial(st: DialState): void {
    clearTimeout(st.timer);
    st.timer = undefined;
    const key = endpointKey(st.endpoint);
    if (this.dials.get(key) === st) this.dials.delete(key);
  }

  private wantedStill(st: DialState): boolean {
    return this.dials.get(endpointKey(st.endpoint)) === st && this.opts.contacts.wanted().includes(st.peerId) && (!st.endpoint.door || this.doorOpen);
  }

  private async dial(st: DialState): Promise<void> {
    st.dialing = true;
    st.tried = true;
    let ok = false;
    try {
      const direct = !this.opts.blocked?.(st.peerId) && (await this.dialDirect(st));
      ok = direct || (this.opts.relay && !this.closed && !this.byKey(endpointKey(st.endpoint)) && (await this.tunnels.open(st.peerId, st.endpoint, this.relayCandidates(st.peerId))));
    } catch {
      ok = false;
    } finally {
      st.dialing = false;
    }
    if (this.closed || !this.wantedStill(st)) return;
    // Linked: the backoff is settled when the link goes (`lost`), by how long it stayed up.
    if (ok || this.byKey(endpointKey(st.endpoint))) return;
    this.backOff(st);
  }

  /** Dial again after the next, longer wait (doubling up to the most). */
  private backOff(st: DialState): void {
    const { backoffMinMs, backoffMaxMs } = this.opts.timing;
    const delay = Math.min(backoffMaxMs, backoffMinMs * 2 ** st.attempt) * (0.75 + Math.random() / 2);
    st.attempt += 1;
    st.timer = setTimeout(() => {
      st.timer = undefined;
      if (!this.byKey(endpointKey(st.endpoint)) && !st.dialing && this.wantedStill(st)) void this.dial(st);
    }, delay);
    st.timer.unref();
  }

  /** Who to ask for a tunnel to someone: their group's people first, then anyone linked directly (never them, never a door link). */
  private relayCandidates(peerId: string): MeshLink[] {
    const preferred = this.opts.relaysFor?.(peerId) ?? [];
    const direct = this.linked().filter((l) => l.via === 'direct' && !l.door);
    const first = preferred.flatMap((p) => direct.filter((l) => l.peerId === p));
    const rest = direct.filter((l) => !preferred.includes(l.peerId));
    // A computer of yours may relay to a friend, and a friend to another computer of yours: only a link to the very endpoint is left out.
    return [...first, ...rest];
  }

  /** A stream that came in another way (a factory's tailnet door, BLG-1586): the same check as the DHT server's firewall, then the same door. */
  accept(stream: NoiseSocket): boolean {
    const address = stream.remotePublicKey?.toString('hex') ?? '';
    const peer = this.opts.contacts.byAddress(address, false);
    const refused = this.closed || (peer ? this.opts.blocked?.(peer) === true : !this.opts.contacts.prove || this.unproven.size >= MAX_UNPROVEN);
    if (refused) {
      stream.destroy();
      return false;
    }
    this.incoming(stream, false);
    return true;
  }

  /** Over a tailnet door: the stream is already open; it is adopted when it is the endpoint's own key. */
  private async dialTailnet(st: DialState, tailnet: string, keyPair: KeyPair): Promise<boolean> {
    let stream: NoiseSocket;
    try {
      stream = await this.opts.openTailnet!(tailnet, Buffer.from(st.endpoint.address, 'hex'), keyPair);
    } catch {
      return false;
    }
    const socket = fromStream(stream, { maxBytes: this.opts.maxBytes, open: true });
    socket.on('error', () => undefined);
    const ok = !this.closed && stream.remotePublicKey?.toString('hex') === st.endpoint.address && this.adopt(socket, st.peerId, true, 'direct', st.endpoint);
    if (!ok) socket.terminate();
    return ok;
  }

  private dialDirect(st: DialState): Promise<boolean> {
    const { endpoint, peerId } = st;
    const keyPair = endpoint.door ? this.opts.doorKeyPair : this.opts.keyPair;
    if (!keyPair || this.closed) return Promise.resolve(false);
    if (endpoint.tailnet && this.opts.openTailnet) return this.dialTailnet(st, endpoint.tailnet, keyPair);
    let stream: NoiseSocket;
    try {
      stream = this.node.connect(Buffer.from(endpoint.address, 'hex'), { keyPair });
    } catch {
      return Promise.resolve(false);
    }
    const socket = fromStream(stream, { maxBytes: this.opts.maxBytes });
    return new Promise((resolve) => {
      const timer = setTimeout(() => socket.terminate(), this.opts.timing.dialTimeoutMs);
      timer.unref();
      socket.once('open', () => {
        clearTimeout(timer);
        const ok = stream.remotePublicKey?.toString('hex') === endpoint.address && this.adopt(socket, peerId, true, 'direct', endpoint);
        if (!ok) socket.terminate();
        resolve(ok);
      });
      socket.once('close', () => {
        clearTimeout(timer);
        resolve(false);
      });
      socket.on('error', () => undefined);
    });
  }

  private incoming(stream: NoiseSocket, door: boolean): void {
    const socket = fromStream(stream, { maxBytes: this.opts.maxBytes, open: true });
    socket.on('error', () => undefined);
    const address = stream.remotePublicKey.toString('hex');
    const peerId = this.opts.contacts.byAddress(address, door);
    if (!peerId) return this.probation(socket, address, door);
    if (this.closed || !this.adopt(socket, peerId, false, 'direct', { address, door })) socket.terminate();
  }

  /**
   * A computer nobody named yet (BLG-1490): a friend's new computer this Mac has no device list for,
   * say, while an older computer of theirs keeps their old address. Its Beluga sends its account's
   * list as it links; once that proves whose it is, the link is kept and what came before is heard.
   * Anything else, or nothing in time, and it's dropped.
   */
  private probation(socket: MessageSocket, address: string, door: boolean): void {
    const prove = this.opts.contacts.prove;
    if (this.closed || !prove || this.unproven.size >= MAX_UNPROVEN) return socket.terminate();
    this.unproven.add(socket);
    const heard: string[] = [];
    let bytes = 0;
    const done = (): void => {
      clearTimeout(timer);
      this.unproven.delete(socket);
      socket.off('message', onText);
      socket.off('close', done);
    };
    const timer = setTimeout(() => {
      done();
      socket.terminate();
    }, PROVE_MS);
    timer.unref();
    const onText = (text: string): void => {
      heard.push(text);
      bytes += text.length;
      if (heard.length > MAX_UNPROVEN_FRAMES || bytes > MAX_UNPROVEN_BYTES) {
        done();
        return socket.terminate();
      }
      const msg = parseLink(text);
      if (msg?.t !== 'devs') return;
      done();
      const peerId = this.closed ? undefined : prove(address, msg.l);
      if (!peerId || this.opts.contacts.byAddress(address, door) !== peerId || !this.adopt(socket, peerId, false, 'direct', { address, door })) return socket.terminate();
      // The link listens now: it hears what came while this side waited for the proof, in order.
      for (const t of heard) socket.emit('message', t);
    };
    socket.on('message', onText);
    socket.once('close', done);
  }

  /** This side's address on an endpoint's link (its own computer's, or the door's). */
  private mine(door: boolean): string {
    return door ? (this.doorAddress ?? this.myAddress) : this.myAddress;
  }

  /** Which of two links to the same endpoint both sides keep: direct over relayed, a reconnection over a stale link, then the one dialed by the lower address. */
  private preferred(a: MeshLink, b: MeshLink): MeshLink {
    if (a.via !== b.via) return a.via === 'direct' ? a : b;
    // Not a simultaneous dial: the other side came back (restarted, or its old link died), so the
    // newer one wins on both sides instead of the stale one blocking it until its heartbeat fails.
    if (Math.abs(a.openedAt - b.openedAt) > SIMULTANEOUS_MS) return a.openedAt > b.openedAt ? a : b;
    const dialer = (l: MeshLink): string => (l.outgoing ? this.mine(l.door) : l.address);
    if (dialer(a) !== dialer(b)) return dialer(a) < dialer(b) ? a : b;
    return a.openedAt >= b.openedAt ? a : b;
  }

  /** `endpoint` left out (tests, a tunnel from before): this person's first endpoint. */
  private adopt(socket: MessageSocket, peerId: string, outgoing: boolean, via: 'direct' | 'relay', endpoint?: Endpoint): boolean {
    if (this.closed || !this.opts.contacts.allows(peerId)) return false;
    const at: Endpoint = endpoint ?? this.opts.contacts.endpointsOf(peerId)[0] ?? { address: '', door: false };
    if (at.door && !this.doorOpen && this.opts.doorKeyPair) return false;
    const key = endpointKey(at);
    const wants = this.opts.wantsFiles;
    const link = new MeshLink(peerId, socket, outgoing, via, this.opts.timing.pingMs, wants ? () => wants(peerId) : undefined, at.address, at.door);
    link.on('message', (msg) => {
      if (this.links.get(key) !== link && !this.leaving.has(link)) {
        if (!this.retiring.has(link)) return;
        // They send on the one this side is letting go: they kept it (each side picks by its own
        // clock, and on a slow route the two can differ). One side gives way, so both agree.
        if (this.givesWay(at)) this.keepInstead(key, link);
      }
      try {
        if (!this.tunnels.handle(link, msg)) this.opts.onMessage(link, msg);
      } catch {
        // Whatever one message does wrong stays with that message.
      }
    });
    link.on('close', () => this.lost(key, link));
    const existing = this.byKey(key);
    if (existing && this.preferred(link, existing) === existing) {
      this.retire(link);
      return true;
    }
    this.links.set(key, link);
    if (existing) this.retire(existing);
    const st = this.dials.get(key);
    if (st) {
      clearTimeout(st.timer);
      st.timer = undefined;
    }
    this.opts.onLink(link);
    return true;
  }

  /**
   * When the two sides kept different links (BLG-1207), the one with the higher address takes the
   * other's: decided without clocks, so only one side ever switches and they can't keep swapping.
   */
  private givesWay(endpoint: Endpoint): boolean {
    return this.mine(endpoint.door) > endpoint.address;
  }

  /** Go on with `link` (one this side was retiring), and retire the one it had kept. */
  private keepInstead(key: string, link: MeshLink): void {
    if (!link.isOpen) return;
    clearTimeout(this.retiring.get(link));
    this.retiring.delete(link);
    const was = this.links.get(key);
    this.links.set(key, link);
    if (was) this.retire(was);
    this.opts.onLink(link);
  }

  /**
   * A door link nobody needs any more: nothing more goes out on it, what the other side sent before it
   * saw that is still heard, and it closes after RETIRE_MS (as a duplicate does, BLG-728).
   */
  private letGo(link: MeshLink): void {
    if (this.links.get(link.key) !== link) return;
    this.links.delete(link.key);
    this.leaving.add(link);
    const timer = setTimeout(() => {
      this.leaving.delete(link);
      link.close(CLOSE.duplicate, 'not needed');
    }, RETIRE_MS);
    timer.unref();
  }

  /** Nothing more goes out on it; what comes in is still heard until it closes. */
  private retire(link: MeshLink): void {
    const timer = setTimeout(() => {
      this.retiring.delete(link);
      link.close(CLOSE.duplicate, 'duplicate');
    }, RETIRE_MS);
    timer.unref();
    this.retiring.set(link, timer);
  }

  private lost(key: string, link: MeshLink): void {
    clearTimeout(this.retiring.get(link));
    this.retiring.delete(link);
    if (this.leaving.delete(link)) {
      this.tunnels.dropLink(link);
      this.opts.onUnlink(link.peerId, link, !this.get(link.peerId));
      return;
    }
    if (this.links.get(key) !== link) return;
    // The other side kept the one this side was retiring (each side decides by its own clock): go on with that.
    const spare = this.closed ? undefined : [...this.retiring.keys()].find((l) => l.key === key && l.isOpen);
    if (spare) {
      clearTimeout(this.retiring.get(spare));
      this.retiring.delete(spare);
      this.links.set(key, spare);
      this.opts.onLink(spare);
      return;
    }
    this.links.delete(key);
    this.tunnels.dropLink(link);
    this.opts.onUnlink(link.peerId, link, !this.get(link.peerId));
    if (this.closed) return;
    const st = this.dials.get(key);
    if (!st || st.timer || st.dialing) return;
    // Closed soon after it opened (BLG-1491): a failed dial, so the wait grows each time it happens again.
    if (Date.now() - link.openedAt < SHORT_LINK_MS) return this.backOff(st);
    st.attempt = 0;
    // Come back soon: the other side may just have restarted. A little later on each side, at
    // random: both dialing at the same moment makes two links again, the race this ends (BLG-1207).
    st.timer = setTimeout(() => {
      st.timer = undefined;
      if (!this.byKey(key) && !st.dialing && this.wantedStill(st)) void this.dial(st);
    }, this.opts.timing.backoffMinMs * (1 + Math.random() * REDIAL_SPREAD));
    st.timer.unref();
  }
}
