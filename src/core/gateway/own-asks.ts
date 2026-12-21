import { z } from 'zod';
import { parseFrame } from './protocol.js';

/**
 * A friend's ask on your computers (BLG-1486). Every computer of yours is on the network, so a
 * friend's frame reaches whichever of them their Beluga linked to (sometimes more than one). Each
 * ask still runs once, on the right computer:
 *
 *  - A new ask (`task_request`) goes to the computer that has the project it names, else the one
 *    Run New Work On picks, else the one that holds the asks duty (machines/own-work.ts). When that
 *    is another computer, this one passes the frame there over the channel between your computers
 *    (`gw.fwd`), unread and unanswered: that computer answers the friend itself.
 *  - Whichever computer takes an ask says so to the others (`gw.claim`), so the same ask arriving
 *    again anywhere (a resend, the mailbox) goes to it, never a second run.
 *  - Anything else about a task this computer doesn't have (a cancel, an answer, an update to an ask
 *    you sent from another computer) goes to the computer that has it, else to all of them; each
 *    takes only what is its own. Acknowledgements go to all: they only clear outboxes.
 *  - A computer not linked to a friend sends to them through one that is (`gw.out`): a friend on an
 *    older Beluga reaches only one computer of yours, at the account's old address.
 */

export const FWD = 'gw.fwd';
export const CLAIM = 'gw.claim';
export const OUT = 'gw.out';

const PeerId = z.string().min(1).max(200);
const Address = z.string().regex(/^[0-9a-f]{64}$/);
const Fwd = z.object({ from: PeerId, raw: z.unknown() });
const Claim = z.object({ id: z.string().min(1).max(100), at: Address });
const Out = z.object({ to: PeerId, raw: z.unknown() });

/** Asks remembered at once: older ones are forgotten first. */
const MAX_CLAIMS = 2_000;

export interface OwnAsksPort {
  /** This computer's address on the network. */
  readonly self: string;
  send(channel: string, payload: unknown, to?: string): number;
  /** Where a friend's ask naming `project` goes (machines/own-work.ts askTarget). */
  target(project?: string): string;
  /** Another computer of yours linked to `peerId` now. */
  linkedVia(peerId: string): string | undefined;
}

export interface OwnAsksDeps {
  /** A friend's frame another computer of yours passed here: the gateway takes it as its own. */
  readonly deliver: (from: string, raw: unknown) => void;
  /** Send a frame to a friend over this computer's own link (false: not linked). */
  readonly sendOut: (to: string, raw: unknown) => boolean;
}

export class OwnAsks {
  private readonly claims = new Map<string, string>();

  constructor(
    private readonly port: OwnAsksPort,
    private readonly deps: OwnAsksDeps,
  ) {}

  /**
   * A friend's frame that came to this computer. → true when another computer of yours takes it
   * (it was passed on, and isn't handled here); false: handle it here.
   */
  pass(from: string, raw: unknown, knows: (taskId: string) => boolean): boolean {
    const frame = parseFrame(raw);
    if (!frame) return false;
    if ('ack' in frame) {
      this.port.send(FWD, { from, raw });
      return false;
    }
    const m = frame.m;
    if (m.t === 'card' || knows(m.id)) return false;
    const claimed = this.claims.get(m.id);
    if (m.t === 'task_request') {
      if (claimed === this.port.self) return false;
      // Taken by another computer of yours already: it goes there (unanswered here while it's away: the friend asks again).
      if (claimed) {
        this.port.send(FWD, { from, raw }, claimed);
        return true;
      }
      const to = this.port.target(m.project);
      if (to !== this.port.self && this.port.send(FWD, { from, raw }, to) > 0) {
        this.claim(m.id, to);
        return true;
      }
      // Here: the project is here, nothing points elsewhere, or that computer isn't linked now.
      this.claim(m.id, this.port.self);
      return false;
    }
    // Not this computer's: to the one that took it, else to every one (each takes only its own).
    return this.port.send(FWD, { from, raw }, claimed) > 0;
  }

  /**
   * A frame another computer of yours passed here is taken only when it's this computer's: an ask
   * sent here, an acknowledgement (it only clears an outbox), or something about a task this computer
   * has. Anything else is left unanswered, so the friend sends it again until the computer that has
   * it is back.
   */
  mine(raw: unknown, knows: (taskId: string) => boolean): boolean {
    const frame = parseFrame(raw);
    if (!frame) return false;
    if ('ack' in frame) return true;
    return frame.m.t === 'card' || frame.m.t === 'task_request' || knows(frame.m.id);
  }

  /** A frame on one of the asks' channels from another computer of yours. → whether it was one. */
  heard(_fromAddr: string, channel: string, payload: unknown): boolean {
    if (channel === FWD) {
      const f = Fwd.safeParse(payload);
      if (f.success) this.deps.deliver(f.data.from, f.data.raw);
      return true;
    }
    if (channel === CLAIM) {
      const c = Claim.safeParse(payload);
      if (c.success) this.remember(c.data.id, c.data.at);
      return true;
    }
    if (channel === OUT) {
      const o = Out.safeParse(payload);
      if (o.success) this.deps.sendOut(o.data.to, o.data.raw);
      return true;
    }
    return false;
  }

  /** Send `raw` to a friend through another computer of yours linked to them. → whether one took it. */
  relay(to: string, raw: unknown): boolean {
    const via = this.port.linkedVia(to);
    return via !== undefined && this.port.send(OUT, { to, raw }, via) > 0;
  }

  /** Another computer of yours linked to `peerId` now (it can take what this one sends them). */
  linkedVia(peerId: string): string | undefined {
    return this.port.linkedVia(peerId);
  }

  /** Where ask `id` runs, as far as this computer knows (an address). */
  claimOf(id: string): string | undefined {
    return this.claims.get(id);
  }

  private claim(id: string, at: string): void {
    this.remember(id, at);
    this.port.send(CLAIM, { id, at });
  }

  private remember(id: string, at: string): void {
    this.claims.delete(id);
    this.claims.set(id, at);
    if (this.claims.size > MAX_CLAIMS) this.claims.delete(this.claims.keys().next().value!);
  }
}
