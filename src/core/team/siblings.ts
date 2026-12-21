import { z } from 'zod';
import type { OwnMessage, TeamMesh, TeamRoute } from './service-types.js';

/**
 * A friend's team frames between your own computers (BLG-1484). A friend's Mac sends to whichever
 * computer of yours it has the best link to. That one handles what's the account's (finding
 * teammates, the links, the roster); a frame for a project it doesn't have, or for a task another
 * computer of yours is doing, goes over your own link to the computer that can take it
 * (`team-in`), unread and not yet acknowledged: the friend's Mac keeps it in its outbox until one
 * of your computers that can take it has it, and that one acknowledges it.
 *
 * - `team-ack`: an acknowledgement a friend's Mac sent to this computer for a frame another computer
 *   of yours sent: passed on, so it leaves that computer's outbox.
 * - `team-seen`: a friend's request (a knock, an .env ask, a review) was handled here: another
 *   computer of yours that gets the same frame again (the ack got lost) doesn't handle it twice.
 */

export const CH_IN = 'team-in';
export const CH_ACK = 'team-ack';
export const CH_SEEN = 'team-seen';

const peer = z.string().min(1).max(200);
const InFrame = z.object({ from: peer, p: z.unknown(), all: z.literal(true).optional() });
const AckFrame = z.object({ from: peer, p: z.unknown() });
const SeenFrame = z.object({ from: peer, f: z.string().min(1).max(60) });

const MAX_SEEN = 5_000;

export interface SiblingHandlers {
  /** A friend's frame another computer of yours passed here: handled here, never passed on again. */
  frame(from: string, payload: unknown): void;
  /** An acknowledgement for a frame this computer may have sent. */
  ack(from: string, payload: unknown): void;
}

export class TeamSiblings {
  /** Requests handled on any computer of yours (`<friend>/<frame id>`). */
  private readonly seen = new Set<string>();

  constructor(
    private readonly mesh: TeamMesh,
    private readonly on: SiblingHandlers,
  ) {}

  /** Whether this computer has other computers to pass frames to. */
  get able(): boolean {
    return Boolean(this.mesh.sendOwn);
  }

  /** Pass a friend's frame on. → whether a computer of yours took it (none linked: false). */
  forward(route: Exclude<TeamRoute, 'here'>, from: string, payload: unknown): boolean {
    if (!this.mesh.sendOwn) return false;
    if (route === 'siblings') return this.mesh.sendOwn(CH_IN, { from, p: payload, all: true }) > 0;
    return this.mesh.sendOwn(CH_IN, { from, p: payload }, route.to) > 0;
  }

  /** An ack that matched nothing here: your other computers may have sent that frame. */
  passAck(from: string, payload: unknown): void {
    this.mesh.sendOwn?.(CH_ACK, { from, p: payload });
  }

  handled(from: string, frameId: string): boolean {
    return this.seen.has(`${from}/${frameId}`);
  }

  /** A request handled here: your other computers hear it, so a copy of it isn't handled again. */
  handle(from: string, frameId: string): void {
    this.remember(`${from}/${frameId}`);
    this.mesh.sendOwn?.(CH_SEEN, { from, f: frameId });
  }

  /** A message from another computer of yours. */
  take(msg: OwnMessage): void {
    if (msg.channel === CH_IN) {
      const f = InFrame.safeParse(msg.payload);
      if (f.success) this.on.frame(f.data.from, f.data.p);
    } else if (msg.channel === CH_ACK) {
      const f = AckFrame.safeParse(msg.payload);
      if (f.success) this.on.ack(f.data.from, f.data.p);
    } else if (msg.channel === CH_SEEN) {
      const f = SeenFrame.safeParse(msg.payload);
      if (f.success) this.remember(`${f.data.from}/${f.data.f}`);
    }
  }

  private remember(key: string): void {
    this.seen.add(key);
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.values().next().value!);
  }
}
