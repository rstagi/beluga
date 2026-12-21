import { randomBytes } from 'node:crypto';
import type DHT from 'hyperdht';
import type { KeyPair } from 'hyperdht';
import type { RelayRoute } from '../companion/relay.js';
import { liveAddresses, deviceKeyPair, verifyDeviceList } from '../net/mesh/devices.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { MeshLink } from '../net/mesh/link.js';
import { type Contacts, DEFAULT_TIMING, LinkManager, type Timing } from '../net/mesh/links.js';
import type { LinkMessage } from '../net/mesh/wire.js';

/**
 * The factory relays links between its members (BLG-1562): two teammates whose networks can't connect
 * directly link through it, as through a friend linked to both (src/net/mesh/tunnel.ts). The two ends
 * run their own Noise handshake inside the tunnel, so the factory carries ciphertext only.
 *
 * It is on the friends network as infrastructure only, at an address of its own (never a member's,
 * never the factory's own identity): a computer comes in only when it shows its account's signed
 * device list and that account is a member now. It dials nobody, is nobody's friend and shows in no
 * People list. It carries tunnels between two members (a tunnel to anyone else finds no link and is
 * refused), and takes no other frame: a dm, group, gateway, share or team frame is dropped at the door
 * and noted (counted, never read). A removed member's links close at once.
 */

/** A factory is made for this: more tunnels than a friend's Mac carries (64 in all, 16 per link). */
export const FACTORY_TUNNELS = { routes: 512, perPeer: 64 } as const;
const MAX_FRAME = 2 * 1024 * 1024;

/** Frames a member's Beluga may send anyone, which the factory drops without a note (hellos, presence, pings). */
const NOTED = /^(dm|group|g_|gw|gateway|share|team|held_|f_|call)/;

export interface FactoryRelayOptions {
  /** Where its key's seed is kept (~/.beluga/factory/relay-key.json). */
  readonly keyFile: string;
  readonly node: () => Promise<DHT>;
  /** A live member's identity key (base64), by peer id; undefined: not a member. */
  readonly memberKey: (peerId: string) => string | undefined;
  readonly timing?: Timing;
  readonly log?: (line: string) => void;
  /** The device lock (BLG-1586): true while nothing outside the tailnet may come in; then it doesn't listen on the DHT. */
  readonly outsideClosed?: () => boolean;
}

/** Its seed: made once, kept 0600. */
function relaySeed(file: string): Uint8Array {
  const raw = readJson(file) as { seed?: unknown } | undefined;
  if (typeof raw?.seed === 'string' && /^[0-9a-f]{64}$/.test(raw.seed)) return Buffer.from(raw.seed, 'hex');
  const seed = randomBytes(32);
  writeJson(file, { v: 1, seed: seed.toString('hex') });
  return seed;
}

export class FactoryRelay {
  private links: LinkManager | undefined;
  private keyPair: KeyPair | undefined;
  /** Members' computers that showed their account's list: address → peer id. */
  private readonly known = new Map<string, string>();
  /** Frames dropped at the door, by kind (never what they said). */
  readonly dropped = new Map<string, number>();

  constructor(private readonly opts: FactoryRelayOptions) {}

  /** Its address on the network (members dial it), once started. */
  get address(): string | undefined {
    return this.keyPair?.publicKey.toString('hex');
  }

  /** Who is linked through it now (peer ids). */
  linked(): string[] {
    return [...new Set((this.links?.linked() ?? []).map((l) => l.peerId))];
  }

  async start(): Promise<void> {
    if (this.links) return;
    const [node, NoiseStream, keyPair] = await Promise.all([this.opts.node(), import('@hyperswarm/secret-stream').then((m) => m.default), deviceKeyPair(relaySeed(this.opts.keyFile))]);
    this.keyPair = keyPair;
    this.links = new LinkManager({
      node,
      NoiseStream,
      keyPair,
      contacts: this.contacts,
      timing: this.opts.timing ?? DEFAULT_TIMING,
      maxBytes: MAX_FRAME,
      relay: true,
      tunnelLimits: FACTORY_TUNNELS,
      relayToAnyLink: true,
      onLink: (link) => this.opts.log?.(`factory relay: a member's computer linked (${this.linked().length} linked)`),
      onUnlink: () => undefined,
      onMessage: (link, msg) => this.drop(link, msg),
    });
    if (this.opts.outsideClosed?.()) {
      this.opts.log?.('factory relay: locked to the tailnet: members link through its tailnet door only');
      return;
    }
    await this.links.listen();
    this.opts.log?.('factory relay: listening for members');
  }

  /** Its route at the factory's tailnet door (BLG-1586): the same check as on the DHT, then the same links. */
  route(): RelayRoute | undefined {
    const links = this.links;
    const keyPair = this.keyPair;
    return links && keyPair ? { keyPair, accept: (stream) => void links.accept(stream) } : undefined;
  }

  async stop(): Promise<void> {
    await this.links?.close();
    this.links = undefined;
  }

  /** Members changed: anyone who isn't one any more is cut off. */
  membersChanged(): void {
    for (const [address, peerId] of [...this.known]) {
      if (this.opts.memberKey(peerId)) continue;
      this.known.delete(address);
      for (const link of this.links?.all(peerId) ?? []) link.close(4010, 'You are no longer a member of this factory');
    }
  }

  private readonly contacts: Contacts = {
    byAddress: (address, door) => {
      if (door) return undefined;
      const peerId = this.known.get(address);
      return peerId && this.opts.memberKey(peerId) ? peerId : undefined;
    },
    // A member's computer shows its account's signed list as it links: it comes in when the account is a member now.
    prove: (address, raw) => {
      const list = verifyDeviceList(raw);
      if (!list || !liveAddresses(list).includes(address)) return undefined;
      const key = this.opts.memberKey(list.owner);
      if (!key || key !== list.key) return undefined;
      this.known.set(address, list.owner);
      return list.owner;
    },
    endpointsOf: () => [],
    wanted: () => [],
    allows: (peerId) => this.opts.memberKey(peerId) !== undefined,
  };

  /** Anything but a tunnel frame: dropped here. Frames that carry someone's work are noted (counted). */
  private drop(link: MeshLink, msg: LinkMessage): void {
    if (msg.t === 'devs' || !NOTED.test(msg.t)) return;
    this.dropped.set(msg.t, (this.dropped.get(msg.t) ?? 0) + 1);
    this.opts.log?.(`factory relay: dropped a ${msg.t} frame (the factory takes tunnels only)`);
    void link;
  }
}
