import { type MentionRef } from './protocol.js';
import type { SlackMessage, SlackWeb } from './web.js';

/**
 * Who is linked to which Beluga, kept in Slack itself (docs/slack.md, Linking): the bot writes a
 * message into its direct message with each person ("Connected to Mia's Beluga"), with the Beluga's
 * network id in the message's metadata. Any listener finds it there, so the team needs no list of
 * its own and no server. The same DM is the mailbox: a mention whose Beluga can't be reached now
 * waits there as a message, and that Beluga picks it up when it's back.
 *
 * Anyone with the bot token could write such a record, so it only says where to send a mention:
 * the Beluga it names reads the mention from Slack and checks it is its own person's (service.ts).
 */

export const LINK = 'beluga_link';
export const UNLINK = 'beluga_unlink';
export const WAIT = 'beluga_wait';
export const TOOK = 'beluga_took';
export const STARTED = 'beluga_started';

/** How long a looked-up link is trusted before it's looked up again. */
const CACHE_MS = 10 * 60_000;
const UNLINKED_CACHE_MS = 30_000;
/** A waiting mention older than this is left (the person asked again, or gave up). */
export const WAIT_MAX_MS = 3 * 24 * 60 * 60_000;

const PEER = /^[\w-]{8,64}$/;

export interface Waiting {
  /** The DM it waits in, and its message there. */
  readonly dm: string;
  readonly ts: string;
  readonly m: MentionRef;
}

const tsMs = (ts: string): number => Math.round(Number(ts) * 1000);

export class SlackRoster {
  private readonly cache = new Map<string, { peer?: string; at: number }>();
  private readonly ims = new Map<string, string>();

  constructor(
    private readonly web: SlackWeb,
    private readonly team: string,
    private readonly botUser: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** The Beluga (network id) `user` is linked to, if any. */
  async peerOf(user: string): Promise<string | undefined> {
    const hit = this.cache.get(user);
    // Someone not linked is looked up again soon: they may have just linked through another listener.
    if (hit && this.now() - hit.at < (hit.peer ? CACHE_MS : UNLINKED_CACHE_MS)) return hit.peer;
    const messages = await this.web.history(await this.im(user), 200);
    const record = messages.find((m) => this.mine(m) && (m.metadata?.event_type === LINK || m.metadata?.event_type === UNLINK));
    const raw = record?.metadata?.event_type === LINK ? record.metadata.event_payload['peer'] : undefined;
    const peer = typeof raw === 'string' && PEER.test(raw) ? raw : undefined;
    this.cache.set(user, { ...(peer ? { peer } : {}), at: this.now() });
    return peer;
  }

  /** Link `user` to `peer` (their Beluga), said to them in their DM with the bot. */
  async link(user: string, peer: string, belugaName: string): Promise<void> {
    await this.web.post(await this.im(user), `Connected to ${belugaName}'s Beluga. When you mention @Beluga, it starts the work there.`, { metadata: { event_type: LINK, event_payload: { peer } } });
    this.cache.set(user, { peer, at: this.now() });
  }

  async unlink(user: string): Promise<void> {
    await this.web.post(await this.im(user), 'Disconnected from Beluga. Mention @Beluga again to connect.', { metadata: { event_type: UNLINK, event_payload: {} } });
    this.cache.set(user, { at: this.now() });
  }

  /** Leave a mention in `user`'s mailbox (their Beluga isn't reachable now). */
  async wait(m: MentionRef, link: string | undefined): Promise<void> {
    const where = link ? `<${link}|this message>` : 'your mention';
    await this.web.post(await this.im(m.user), `Your Beluga isn’t online right now. It will start on ${where} when it is.`, {
      metadata: { event_type: WAIT, event_payload: { channel: m.channel, ts: m.ts, ...(m.thread ? { thread: m.thread } : {}) } },
    });
  }

  /** The mentions waiting in `user`'s mailbox, oldest first. */
  async waiting(user: string): Promise<Waiting[]> {
    const dm = await this.im(user);
    const messages = await this.web.history(dm, 100);
    const out: Waiting[] = [];
    for (const msg of messages) {
      if (!this.mine(msg) || msg.metadata?.event_type !== WAIT || this.now() - tsMs(msg.ts) > WAIT_MAX_MS) continue;
      const p = msg.metadata.event_payload;
      if (typeof p['channel'] !== 'string' || typeof p['ts'] !== 'string') continue;
      out.push({ dm, ts: msg.ts, m: { team: this.team, channel: p['channel'], ts: p['ts'], ...(typeof p['thread'] === 'string' ? { thread: p['thread'] } : {}), user } });
    }
    return out.reverse();
  }

  /** Mark a waiting mention taken (so another computer doesn't take it too). */
  async took(w: Waiting, by: string): Promise<void> {
    await this.web.update(w.dm, w.ts, `Picked up by ${by}.`, { metadata: { event_type: TOOK, event_payload: { channel: w.m.channel, ts: w.m.ts } } });
  }

  forget(user: string): void {
    this.cache.delete(user);
  }

  private mine(m: SlackMessage): boolean {
    return Boolean(m.bot_id) || m.user === this.botUser;
  }

  private async im(user: string): Promise<string> {
    const known = this.ims.get(user);
    if (known) return known;
    const id = await this.web.openIm(user);
    this.ims.set(user, id);
    return id;
  }
}
