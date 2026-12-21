import type DHT from 'hyperdht';
import type { FriendRecord } from './friends.js';
import { CLOSE } from './link.js';
import { type Contacts, LinkManager, type LinkManagerOptions, type Timing } from './links.js';
import type { MeshKeys } from './keys.js';
import type { MoveNotice } from './moves.js';

/**
 * Telling an old identity's friends where it went (BLG-1477). Beside the network, this computer
 * listens at the old identity's address and dials each of its friends with the old key: friends
 * online now hear the move at once, and those offline hear it when they're back (their Mac dials the
 * old address, as it always did). Each one that takes it says `moved_ok`, and is let go; once all
 * have, the beacon stops. Nothing else is said or taken on these links.
 */

export interface MoveBeaconOptions {
  readonly node: DHT;
  readonly NoiseStream: LinkManagerOptions['NoiseStream'];
  readonly timing: Timing;
  readonly maxBytes: number;
  /** The old identity's keys (its address, and the key its friends know). */
  readonly keys: MeshKeys;
  readonly friends: readonly FriendRecord[];
  readonly notice: MoveNotice;
  readonly delivered: (peerId: string) => void;
  readonly log?: (line: string) => void;
}

export class MoveBeacon {
  private readonly left = new Map<string, FriendRecord>();
  private readonly links: LinkManager;
  private stopped = false;

  constructor(private readonly opts: MoveBeaconOptions) {
    for (const f of opts.friends) if (f.peerId !== opts.notice.to.peerId) this.left.set(f.peerId, f);
    const contacts: Contacts = {
      byAddress: (address) => [...this.left.values()].find((f) => f.card.address === address)?.peerId,
      endpointsOf: (peerId) => {
        const address = this.left.get(peerId)?.card.address;
        return address ? [{ address, door: false }] : [];
      },
      wanted: () => [...this.left.keys()],
      allows: (peerId) => this.left.has(peerId),
    };
    this.links = new LinkManager({
      node: opts.node,
      NoiseStream: opts.NoiseStream,
      keyPair: opts.keys.keyPair,
      contacts,
      timing: opts.timing,
      maxBytes: opts.maxBytes,
      relay: false,
      onLink: (link) => link.send({ t: 'moved', n: opts.notice }),
      onUnlink: () => undefined,
      onMessage: (link, msg) => {
        if (msg.t !== 'moved_ok' || msg.to !== opts.notice.to.peerId || !this.left.delete(link.peerId)) return;
        opts.delivered(link.peerId);
        opts.log?.(`moves: ${link.peerId.slice(0, 6)}… follows you to your new identity`);
        link.close(CLOSE.quiet, 'moved');
        if (!this.left.size) void this.stop();
        else this.links.refresh();
      },
    });
  }

  /** A friend took the move another way (over the new id's link): stop dialing them. */
  forget(peerId: string): void {
    if (!this.left.delete(peerId)) return;
    if (!this.left.size) void this.stop();
    else if (!this.stopped) this.links.refresh();
  }

  /** Who hasn't taken the move yet. */
  waiting(): readonly string[] {
    return [...this.left.keys()];
  }

  async start(): Promise<void> {
    if (!this.left.size) return;
    await this.links.listen();
    this.links.refresh();
  }

  /** Go on over a fresh DHT node (BLG-1594). */
  async renew(node: DHT): Promise<void> {
    if (this.stopped || !this.left.size) return;
    await this.links.renew(node);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    await this.links.close();
  }
}
