import type { SlackMsg } from './reactions.js';
import { type MentionRef, type TeamApp, mentionId } from './protocol.js';
import type { SlackRoster } from './roster.js';
import { type PlaceToken, claimOf, factoryToken, moveButton, withButtons } from './move.js';
import { type Outcome, type WorkPorts, esc, startHere, verify } from './work.js';
import { whereMention } from './where.js';
import { plainText, withoutMention } from './brief.js';
import type { SlackWeb } from './web.js';

/**
 * Slack mentions that run on a factory (docs/slack.md, Where mentions run; BLG-1540). The factory
 * is a Beluga with the team's app of its own (Connect Slack on its page) and, being always on, most
 * often one of its listeners. A mention comes to it two ways:
 *
 * - Handed over by the author's own Beluga (where.ts chose the factory), as Slack ids only, over
 *   the door: `factory.slack.take`, so the factory knows which member asks.
 * - Heard here for a member whose computers are all off: it waits in their DM with the bot as it
 *   always did, and when none of their computers took it after a short while, the factory does,
 *   and marks the waiting copy taken.
 *
 * Either way the factory never trusts what brought it: it reads the message from Slack, checks
 * its author is the member's linked Slack user, that it mentions the bot and is at most 3 days old
 * (work.ts verify). Work it starts is that member's (its owner), Open, in the queue, and runs with
 * their default Runs With there. Someone who isn't a member gets a reply only they see.
 */

/** What the factory here gives the Slack bot. */
export interface FactorySlackHere {
  readonly id: string;
  readonly name: () => string;
  /** A live member, by peer id. */
  readonly member: (peer: string) => { readonly id: string; readonly name: string } | undefined;
  /** Start a chat owned by `owner` (Open, queued, their default Runs With). → its chat (`ws:<id>`). */
  readonly start: (owner: { readonly id: string; readonly name: string }, brief: string, ask: string, msg: SlackMsg, where: string) => Promise<string | undefined>;
  /** A chat's place in the factory's queue (1: next). */
  readonly queue?: (chat: string) => number | undefined;
}

/** What the factory side needs of the Slack bot (service.ts). */
export interface FactoryMentionPorts {
  readonly here: FactorySlackHere;
  readonly web: () => SlackWeb | undefined;
  readonly app: () => TeamApp | undefined;
  readonly roster: () => SlackRoster | undefined;
  /** Members' Slack accounts as learned (Slack user → peer id), and learning one. */
  readonly known: () => Readonly<Record<string, string>>;
  readonly learn: (user: string, peer: string) => void;
  /** The parts of a start that are the same for every mention (follow, threads, names, files). */
  readonly work: (msg: SlackMsg) => Omit<WorkPorts, 'web' | 'app' | 'me' | 'computer' | 'start' | 'chat' | 'address' | 'projects' | 'channels' | 'defaultProject'>;
  /** Seen before (and marked seen now). */
  readonly seenBefore: (key: string) => boolean;
  readonly unsee: (key: string) => void;
  /** The mention's outcome, for the page and its reaction. */
  readonly done: (m: MentionRef, o: Outcome) => void;
  readonly now: () => number;
  /** Run `fn` after `ms` (a timer; tests run it at once). */
  readonly later: (fn: () => void, ms: number) => void;
  readonly log: (line: string) => void;
}

/** How long a mention heard here waits for one of its author's computers before the factory takes it. */
export const FACTORY_GRACE_MS = 150_000;

export type FactoryTake = 'started' | 'followed' | 'refused' | 'waiting' | 'not-member' | 'already' | 'ignored';

/** The started reply's last words when the factory took a mention because the author's computers were off. */
export const OFF_NOTE = 'Your computers were off, so it runs here. The summary comes here once; after that, follow it in Beluga.';

export class FactoryMentions {
  constructor(private readonly p: FactoryMentionPorts) {}

  private get place(): PlaceToken {
    return factoryToken(this.p.here.id);
  }

  /** A mention a member's own Beluga handed over (`asker`: that member, as the door says). */
  async handOff(m: MentionRef, asker: string | undefined): Promise<FactoryTake> {
    const app = this.p.app();
    const roster = this.p.roster();
    if (!app || !roster || m.team !== app.team) return 'ignored';
    const member = asker ? this.p.here.member(asker) : undefined;
    // The member who asked must be the one Slack links the author to.
    if (!member || (await roster.peerOf(m.user)) !== member.id || !this.agrees(m.user, member.id)) return this.notMember(m);
    // Learned from the member's own Beluga: from now on a link record alone can't say otherwise.
    if (this.p.known()[m.user] !== member.id) this.p.learn(m.user, member.id);
    return this.run(m, member);
  }

  /**
   * Whether Slack user `user` may be member `peer` here. Anyone with the bot token can write a link
   * record, so what the member's own Beluga said wins: a Slack user learned as another member, or a
   * member learned with another Slack user, is refused.
   */
  private agrees(user: string, peer: string): boolean {
    const known = this.p.known();
    if (known[user] !== undefined) return known[user] === peer;
    return !Object.entries(known).some(([u, p]) => p === peer && u !== user);
  }

  /** A mention heard here whose author's Beluga can't be reached: their computers get a while to take it from their mailbox first. */
  async heardOffline(m: MentionRef, peer: string): Promise<boolean> {
    const member = this.p.here.member(peer);
    if (!member || !this.agrees(m.user, member.id)) return false;
    this.p.later(() => void this.afterGrace(m, member).catch((e) => this.p.log(`factory mention: ${String(e)}`)), FACTORY_GRACE_MS);
    return true;
  }

  /** Still waiting in their mailbox: the factory takes it (or, asked for their Mac by name, offers itself). */
  async afterGrace(m: MentionRef, member: { readonly id: string; readonly name: string }): Promise<FactoryTake> {
    const roster = this.p.roster();
    const web = this.p.web();
    const app = this.p.app();
    if (!roster || !web || !app) return 'ignored';
    const w = (await roster.waiting(m.user)).find((x) => x.m.channel === m.channel && x.m.ts === m.ts);
    if (!w) return 'ignored';
    const v = await verify(web, m, { user: m.user, name: member.name }, app.botUser, this.p.now());
    if (!v) return 'ignored';
    const ask = plainText(withoutMention(v.message.text, app.botUser));
    const where = whereMention({ ask, setting: 'mine', computers: [], factories: [{ id: this.p.here.id, name: this.p.here.name() }] });
    if (where.place.to === 'wait') {
      // "on my Mac" while every computer of theirs is off: it waits for one, and the factory offers itself.
      const name = esc(this.p.here.name());
      const text = `Your computers are off, so this waits for them. Or run it on ${name} now.`;
      const blocks = withButtons(text, [moveButton(m, this.place, `Run on ${this.p.here.name()}`, true)]);
      await web.postEphemeral(m.channel, m.user, text, { ...(m.thread ? { thread: m.thread } : {}), blocks }).catch(() => undefined);
      return 'waiting';
    }
    const took = await this.run(m, member, OFF_NOTE);
    if (took === 'started' || took === 'followed' || took === 'already') await roster.took(w, this.p.here.name()).catch(() => undefined);
    return took;
  }

  /** A click moved a mention here: the author must be a member. */
  async moved(m: MentionRef): Promise<FactoryTake> {
    const roster = this.p.roster();
    const peer = roster ? await roster.peerOf(m.user) : undefined;
    const member = peer ? this.p.here.member(peer) : undefined;
    if (!member || !this.agrees(m.user, member.id)) return this.notMember(m);
    return this.run(m, member);
  }

  /** Start (or follow up) the member's mention here. */
  /** `note`: why it runs here, said at the end of the started reply. */
  private async run(m: MentionRef, member: { readonly id: string; readonly name: string }, note?: string): Promise<FactoryTake> {
    const web = this.p.web();
    const app = this.p.app();
    if (!web || !app) return 'ignored';
    // Read from Slack first: a move here (its claim says so) starts once per click, past the first start's guard.
    const v = await verify(web, m, { user: m.user, name: member.name }, app.botUser, this.p.now());
    if (!v) return 'ignored';
    const claim = claimOf(v.thread, m, app.botUser);
    if (claim.kind === 'started' || (claim.kind === 'moving' && claim.to !== this.place)) return 'already';
    if (this.p.seenBefore(claim.kind === 'moving' ? `mv:${mentionId(m)}:${claim.msg.ts}` : `m:${mentionId(m)}`)) return 'already';
    const msg: SlackMsg = { channel: m.channel, ts: m.ts };
    const name = this.p.here.name();
    const factories = [{ id: this.p.here.id, name }];
    const outcome = await startHere(
      {
        ...this.p.work(msg),
        web,
        app,
        me: { user: m.user, name: member.name },
        projects: () => [],
        channels: {},
        defaultProject: null,
        start: () => Promise.resolve(undefined),
        chat: (brief, ask, where) => this.p.here.start(member, brief, ask, msg, where),
        computer: name,
        address: this.place,
        ...(claim.kind === 'moving' ? { claimed: claim.msg } : {}),
        strip: (ask) => whereMention({ ask, setting: 'mine', computers: [], factories }).ask,
        ...(note ? { note } : {}),
        ...(this.p.here.queue ? { queue: this.p.here.queue } : {}),
      },
      m,
      v,
    );
    this.p.done(m, outcome);
    return outcome.state === 'started' || outcome.state === 'followed' ? outcome.state : outcome.state === 'waiting' ? 'waiting' : 'refused';
  }

  /** Not a member of this factory: only they hear how to join, and nothing starts. */
  private async notMember(m: MentionRef): Promise<FactoryTake> {
    const name = esc(this.p.here.name());
    const text = `Only members of ${name} run work there. Ask an admin of ${name} for an invite link, open it in Beluga to join, then mention me again.`;
    await this.p.web()?.postEphemeral(m.channel, m.user, text, m.thread ? { thread: m.thread } : {}).catch(() => undefined);
    return 'not-member';
  }
}
