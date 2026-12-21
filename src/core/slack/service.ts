import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { type SlackSaved, loadSlack, saveSlack, withReplies, withThread } from './files.js';
import { type Progress, Reactions, type SlackMsg, missingScopes } from './reactions.js';
import type { ComputerKind } from './listen-policy.js';
import { DEFAULT_LISTENERS } from './listen-policy.js';
import { SLACK_PAUSE_FOREVER, SLACK_CONNECT_PREFIX as CONNECT_PREFIX, type SlackAction, type SlackLink, type SlackMention } from './model.js';
import { CLAIM, ClaimMsg, FriendFrame, KEYS, KeysMsg, type Me, type MentionRef, PREFS, PrefsMsg, TAKE, TakeMsg, type TeamApp, mentionId } from './protocol.js';
import { STARTED as STARTED_EVENT, SlackRoster } from './roster.js';
import { SlackSocket, type SocketLike, type SocketState } from './socket.js';
import { SlackError, SlackWeb } from './web.js';
import { type Outcome, type WorkPorts, esc, projectFor, startHere, threadHome, threadKey, verify } from './work.js';
import { plainText, withoutMention } from './brief.js';
import { FactoryMentions, type FactorySlackHere } from './factory-mentions.js';
import { type PlaceToken, claimOf, factoryOfToken, factoryToken, moveAskOf, moveButton, withButtons } from './move.js';
import { type RunOn, type ThreadPlace, type Where, type WhereComputer, type WhereFactory, lastFactory, whereMention } from './where.js';

/**
 * The Slack bot on this computer (docs/slack.md). One Slack app per team, made from Beluga's
 * manifest; no server. The team's Belugas take turns holding its Socket Mode connection (a few at a
 * time, socket.ts). Whichever hears a mention finds whose Beluga it is (roster.ts, kept in Slack)
 * and passes it there over the friends network, only as ids; when that Beluga can't be reached, it
 * waits in the person's DM with the bot until it can. That Beluga reads the mention from Slack
 * itself, checks its own person wrote it, picks the computer of theirs used last, and starts the
 * work there (work.ts). Someone not linked yet gets a Connect link only they see; opening it links
 * their Beluga and hands it the team's app, and their mention starts.
 */

/** What the service needs of the friends network (undefined while it's off). */
export interface SlackNet {
  readonly peerId: string;
  /** This computer's address among yours. */
  readonly address: string;
  readonly myName: () => string;
  readonly isFriend: (peerId: string) => boolean;
  readonly friendName: (peerId: string) => string | undefined;
  /** A frame to a friend now. → false: not linked. */
  readonly send: (peerId: string, frame: FriendFrame) => boolean;
  /** To another computer of yours (`to`), or all of them. → how many took it. */
  readonly sendOwn: (channel: string, payload: unknown, to?: string) => number;
  /** A friend invitation anyone may use once (a beluga://add link). */
  readonly invite: () => Promise<string>;
  /** Use a friend invitation. → whose it was. */
  readonly accept: (link: string) => Promise<string>;
  /** Undo a friendship a Connect link made (you turned it down). */
  readonly removeFriend: (peerId: string) => void;
  /** Which of your computers starts a mention for `project` (an address). */
  readonly pick: (project?: string) => string;
}

export interface SlackDeps {
  readonly dispatch: (action: SlackAction) => void;
  /** ~/.beluga/slack.json (null: memory only). */
  readonly file: string | null;
  readonly net: () => SlackNet | undefined;
  readonly projects: () => readonly string[];
  /** Start a worktree for the mention `msg`, asked in `where` ("#general"). → its chat. */
  readonly start: (project: string, brief: string, ask: string, msg: SlackMsg, where: string) => Promise<string | undefined>;
  /** Start a Beluga chat (no project) for the mention `msg`, asked in `where`. → its chat. */
  readonly chat?: (brief: string, ask: string, msg: SlackMsg, where: string) => Promise<string | undefined>;
  /** Keep an image from a thread where your agent sees it. → the link for the brief. */
  readonly saveImage?: (bytes: Uint8Array, ext: 'png' | 'jpg' | 'gif' | 'webp', name: string) => Promise<string | undefined>;
  /** The biggest image your agent takes, in bytes. */
  readonly maxImageBytes?: number;
  /** Send the mention `msg` into the chat its thread has. → false: that chat is gone. */
  readonly follow: (chat: string, text: string, msg: SlackMsg, ask: string) => boolean;
  readonly chatLink: (chat: string) => string | undefined;
  readonly computer: () => string;
  readonly kind: () => ComputerKind;
  readonly now?: () => number;
  readonly web?: (token: string) => SlackWeb;
  readonly connect?: (url: string) => SocketLike;
  /** How often your mailbox in Slack is looked at (mentions that waited for you). */
  readonly mailboxMs?: number;
  readonly log?: (line: string) => void;
  /** The factories you're a member of (where.ts; none: you're in none). */
  readonly factories?: () => readonly WhereFactory[];
  /** Your computers, and which are on now (where.ts; none known: only this one, on). */
  readonly computers?: () => readonly WhereComputer[];
  /** Hand a mention to a factory you're in, as Slack ids only, over the door (`factory.slack.take`). */
  readonly handOff?: (factory: string, m: MentionRef) => Promise<void>;
  /** This Beluga is a factory: its members' mentions run here (factory-mentions.ts). */
  readonly factoryHere?: FactorySlackHere;
  /** Run `fn` after `ms` (tests: at once). */
  readonly later?: (fn: () => void, ms: number) => void;
}

/** How long an Ask Me waits for a click before it runs by itself. */
export const ASK_WAIT_MS = 10 * 60_000;

const Event = z
  .object({
    type: z.literal('event_callback'),
    team_id: z.string(),
    event_id: z.string().optional(),
    event: z
      .object({
        type: z.string(),
        user: z.string().optional(),
        text: z.string().default(''),
        ts: z.string(),
        thread_ts: z.string().optional(),
        channel: z.string(),
        channel_type: z.string().optional(),
        bot_id: z.string().optional(),
        subtype: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

/** The reaction a mention shows once it was handled. */
const PROGRESS: Readonly<Record<SlackMention['state'], Progress>> = { started: 'working', followed: 'working', waiting: 'needsYou', refused: 'failed' };

/** A Connect link works this long. */
const CODE_TTL_MS = 60 * 60_000;
/** How long a new member's Beluga waits for the welcome. */
const WELCOME_WAIT_MS = 45_000;
const MAILBOX_MS = 2 * 60_000;
/** Slack's answers that mean this Beluga's tokens no longer work. */
const STALE: ReadonlySet<string> = new Set(['invalid_auth', 'token_revoked', 'account_inactive']);
/** How long a friend asked for the app again may answer. */
const REKEY_WAIT_MS = 2 * 60_000;
/** Mentions remembered as seen (by event and by message). */
const SEEN_MAX = 1_000;
/** Slack's own retries arrive within this. */
const SEEN_KEEP_MS = 60 * 60_000;

interface Pending {
  readonly m: MentionRef;
  readonly expires: number;
  /** The Connect link it was shown with (shown again, not made again, when they mention Beluga once more). */
  readonly url: string;
}

export class SlackService {
  private saved: SlackSaved;
  private socket?: SlackSocket;
  private socketFor?: string;
  private link: SlackLink = 'off';
  private listeners?: number;
  private error?: string;
  private roster?: SlackRoster;
  private web?: SlackWeb;
  private readonly seen = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly waiters = new Map<string, { resolve: (v: { app: TeamApp; me: Me }) => void; reject: (e: Error) => void; from: string }>();
  private readonly userNames = new Map<string, string>();
  private readonly channelNames = new Map<string, string>();
  /** Friends asked for the app again (stale tokens), until when. */
  private readonly rekeyFrom = new Map<string, number>();
  private mailbox?: NodeJS.Timeout;
  private stopped = false;
  /** A Connect link's app, waiting for you to confirm it (and the mentions it brought meanwhile). */
  private offer?: { readonly app: TeamApp; readonly me: Me; readonly from: string; readonly fromName: string; readonly unfriend: boolean; readonly mentions: readonly MentionRef[]; readonly expires: number };
  /** Mention frames per friend in the last minute (a friend can't flood this Beluga with work). */
  private readonly frameTimes = new Map<string, number[]>();
  /** The bot's progress as one reaction on each mention (reactions.ts). */
  readonly reactions = new Reactions(
    () => this.web,
    (line) => this.log(line),
  );
  /** The team's Slack app (`A…`), once known: the link to update it. */
  private appId?: string;
  /** Thread → its mentions that were asked "Which project?" and wait. */
  private readonly whichAsks = new Map<string, readonly SlackMsg[]>();
  /** Permissions the app lacks that Beluga's manifest asks for now. */
  private missing: readonly string[] = [];

  /** On a factory: its members' mentions (factory-mentions.ts). */
  readonly factory?: FactoryMentions;

  constructor(private readonly deps: SlackDeps) {
    this.saved = loadSlack(deps.file);
    if (deps.factoryHere) {
      this.factory = new FactoryMentions({
        here: deps.factoryHere,
        web: () => this.web,
        app: () => this.saved.app ?? undefined,
        roster: () => this.roster,
        known: () => this.saved.members,
        learn: (user, peer) => this.save({ ...this.saved, members: { ...this.saved.members, [user]: peer } }),
        work: (msg) => this.workPorts(msg),
        seenBefore: (key) => this.seenBefore(key),
        unsee: (key) => void this.seen.delete(key),
        done: (m, o) => void this.after(m, o),
        now: () => this.now,
        later: (fn, ms) => this.later(fn, ms),
        log: (line) => this.log(line),
      });
    }
  }

  private later(fn: () => void, ms: number): void {
    if (this.deps.later) return this.deps.later(fn, ms);
    setTimeout(fn, ms).unref?.();
  }

  private get now(): number {
    return (this.deps.now ?? Date.now)();
  }

  start(): void {
    this.stopped = false;
    this.refresh();
    const every = this.deps.mailboxMs ?? MAILBOX_MS;
    this.mailbox = setInterval(() => void this.checkMailbox(), every);
    this.mailbox.unref?.();
    setTimeout(() => void this.checkMailbox(), 5_000).unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.mailbox) clearInterval(this.mailbox);
    this.socket?.stop();
    this.socket = undefined;
    this.socketFor = undefined;
    for (const w of this.waiters.values()) w.reject(new Error('Beluga closed'));
    this.waiters.clear();
  }

  /** The tokens, only for masking them out of text before it leaves this computer (telemetry). */
  secretValues(): string[] {
    const app = this.saved.app;
    return app ? [app.botToken, app.appToken] : [];
  }

  // ---- what screens ask

  /** Connect this computer to a team's app with its two tokens (the person who made the app). → the workspace's name. */
  async setup(botToken: string, appToken: string): Promise<{ team: string }> {
    const bot = botToken.trim();
    const appTok = appToken.trim();
    if (!/^xoxb-/.test(bot)) throw new Error('The Bot User OAuth Token starts with xoxb-');
    if (!/^xapp-/.test(appTok)) throw new Error('The App-Level Token starts with xapp-');
    const who = await this.makeWeb(bot).authTest();
    await this.makeWeb(appTok).connectionsOpen();
    const app: TeamApp = { team: who.team, teamName: who.teamName || 'Slack', botUser: who.botUser, botToken: bot, appToken: appTok };
    const sameTeam = this.saved.app?.team === app.team;
    this.adoptKeys({ at: this.now, app, me: sameTeam ? this.saved.me : null }, true);
    return { team: app.teamName };
  }

  /** Disconnect this Beluga (and your other computers) from the team's app. */
  async disconnect(): Promise<void> {
    const { me } = this.saved;
    if (me && this.roster) await this.roster.unlink(me.user).catch(() => undefined);
    this.adoptKeys({ at: this.now, app: null, me: null }, true);
  }

  /** Where mentions go: channel id → project, and the project for the rest. */
  setProjects(channels: Readonly<Record<string, string>>, defaultProject: string | null): void {
    this.adoptPrefs({ at: this.now, channels: { ...channels }, defaultProject, pausedUntil: this.saved.pausedUntil, runOn: this.saved.runOn }, true);
  }

  /** Pause Slack on all your computers until `until` (ms), or turn it back on (null). */
  pause(until: number | null): void {
    const pausedUntil = until !== null && until > this.now ? until : null;
    this.adoptPrefs({ at: this.now, channels: this.saved.channels, defaultProject: this.saved.defaultProject, pausedUntil, runOn: this.saved.runOn }, true);
  }

  /** Run Mentions On: your computers, a factory you're in, or ask each time. Your other computers follow. */
  setRunOn(runOn: RunOn): void {
    if (typeof runOn === 'object' && this.deps.factories && !this.deps.factories().some((f) => f.id === runOn.factory)) throw new Error('You aren’t a member of that factory');
    this.adoptPrefs({ at: this.now, channels: this.saved.channels, defaultProject: this.saved.defaultProject, pausedUntil: this.saved.pausedUntil, runOn: typeof runOn === 'object' ? { factory: runOn.factory } : runOn }, true);
  }

  /** On a factory: whether the team's app is here, for its page. */
  factorySlackView(): { connected: boolean; team?: string } {
    const app = this.saved.app;
    return app ? { connected: true, team: app.teamName.slice(0, 120) } : { connected: false };
  }

  /** The team's app as kept here, only to connect a factory you're an admin of (Connect Slack on its page). */
  teamTokens(): { readonly botToken: string; readonly appToken: string } | undefined {
    const app = this.saved.app;
    return app ? { botToken: app.botToken, appToken: app.appToken } : undefined;
  }

  /** On a factory: a mention a member's Beluga handed over (`asker`: the member the door says asks). */
  factoryTake(m: MentionRef, asker: string | undefined): Promise<string> {
    if (!this.factory) return Promise.reject(new Error('This computer isn’t a factory'));
    return this.factory.handOff(m, asker);
  }

  /** The channels Beluga is in, for the page's channel → project list. */
  async channels(): Promise<Array<{ id: string; name: string; private: boolean }>> {
    if (!this.web) throw new Error('Connect Slack first');
    const list = await this.web.channels();
    return list.map((c) => ({ id: c.id, name: c.name ?? c.id, private: Boolean(c.is_private) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Open a Connect link from Slack (beluga://slack/connect?…): this Beluga is linked and gets the team's app. */
  async connectLink(url: string): Promise<{ team: string; me?: string; confirm?: boolean }> {
    const parsed = parseConnectLink(url);
    if (!parsed) throw new Error('That isn’t a Beluga Connect link from Slack');
    const net = this.deps.net();
    if (!net) throw new Error('Turn on talking with friends first: Beluga connects to your team through it');
    if (parsed.from === net.peerId) {
      // Greeted by a computer of yours: it's linked there (this one, or another of yours that has the code).
      if (this.pending.has(parsed.code)) await this.complete(parsed.code);
      else if (!net.sendOwn('slack.code', { code: parsed.code })) throw new Error('The computer of yours that sent this link isn’t online now. Mention @Beluga again in Slack');
      return { team: this.saved.app?.teamName ?? 'Slack' };
    }
    const saved = this.saved.app;
    const wasFriend = net.isFriend(parsed.from);
    if (!wasFriend) {
      if (!parsed.invite) throw new Error('This link can’t connect you: mention @Beluga again in Slack for a new one');
      const who = await net.accept(parsed.invite);
      if (who !== parsed.from) {
        net.removeFriend(who);
        throw new Error('That link came from someone else');
      }
    }
    const unfriend = (): void => {
      if (!wasFriend) net.removeFriend(parsed.from);
    };
    try {
      const { app, me } = await this.askWelcome(net, parsed.from, parsed.code);
      if (saved && saved.team !== app.team) throw new Error(`This Beluga is connected to ${saved.teamName}. Disconnect it in Settings › Slack first`);
      await this.checkApp(app);
      // Nothing is kept until you confirm it in Settings › Slack: a link from anyone could otherwise wire this Beluga to their workspace.
      this.offer = { app, me, from: parsed.from, fromName: net.friendName(parsed.from) ?? 'A teammate', unfriend: !wasFriend, mentions: [], expires: this.now + CODE_TTL_MS };
      this.publish();
      return { team: app.teamName, me: me.name, confirm: true };
    } catch (e) {
      unfriend();
      throw e;
    }
  }

  /** Keep (or turn down) the team's app a Connect link brought. */
  async answerLink(yes: boolean): Promise<void> {
    const offer = this.offer;
    this.offer = undefined;
    if (!offer || offer.expires < this.now) {
      this.publish();
      if (yes) throw new Error('That Connect link expired. Mention @Beluga again in Slack');
      return;
    }
    if (!yes) {
      if (offer.unfriend) this.deps.net()?.removeFriend(offer.from);
      this.publish();
      return;
    }
    this.adoptKeys({ at: this.now, app: offer.app, me: offer.me }, true);
    for (const m of offer.mentions) await this.take(m, offer.from).catch((e) => this.log(`mention: ${String(e)}`));
  }

  /** Send a code to the Beluga that greeted us, and wait for its welcome. */
  private askWelcome(net: SlackNet, from: string, code: string): Promise<{ app: TeamApp; me: Me }> {
    return new Promise<{ app: TeamApp; me: Me }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(code);
        reject(new Error('The teammate’s Beluga didn’t answer. Mention @Beluga again in Slack'));
      }, WELCOME_WAIT_MS);
      timer.unref?.();
      const done = (): void => {
        clearTimeout(timer);
        this.waiters.delete(code);
      };
      this.waiters.set(code, {
        from,
        resolve: (v) => {
          done();
          resolve(v);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      if (!net.send(from, { k: 'connect', code })) {
        done();
        reject(new Error('The teammate’s Beluga that sent this link isn’t online now. Mention @Beluga again in Slack'));
      }
    });
  }

  /** An app from someone else is checked with Slack before it's offered or kept: both tokens work, for the workspace and bot it says. */
  private async checkApp(app: TeamApp): Promise<void> {
    const who = await this.makeWeb(app.botToken).authTest();
    if (who.team !== app.team || who.botUser !== app.botUser) throw new Error('That Slack app isn’t what it says it is');
    await this.makeWeb(app.appToken).connectionsOpen();
  }

  // ---- the network

  /** A frame from a friend (the mesh checked they are one). */
  heardFriend(from: string, raw: unknown): void {
    const f = FriendFrame.safeParse(raw);
    if (!f.success) return;
    const frame = f.data;
    if (frame.k === 'mention') {
      if (!this.allowFrame(from)) return this.log('too many mentions passed on by one friend (dropped)');
      if (!this.saved.app && this.offer?.from === from) {
        this.offer = { ...this.offer, mentions: [...this.offer.mentions, frame.m].slice(-5) };
        return;
      }
      void this.take(frame.m, from, frame.moved).catch((e) => this.log(`mention: ${String(e)}`));
    }
    else if (frame.k === 'stale') void this.restale(from, frame.m).catch((e) => this.log(`stale: ${String(e)}`));
    else if (frame.k === 'rekey') void this.rekey(from, frame.app, frame.me).catch((e) => this.log(`rekey: ${String(e)}`));
    else if (frame.k === 'connect') void this.welcome(from, frame.code).catch((e) => this.log(`connect: ${String(e)}`));
    else if (frame.k === 'welcome') {
      const w = this.waiters.get(frame.code);
      if (!w || w.from !== from) return;
      this.waiters.delete(frame.code);
      w.resolve({ app: frame.app, me: frame.me });
    } else if (frame.k === 'refused') {
      const w = this.waiters.get(frame.code);
      if (!w || w.from !== from) return;
      this.waiters.delete(frame.code);
      w.reject(new Error(frame.why));
    }
  }

  /** A message from another computer of yours. → whether it was the bot's. */
  heardOwn(_from: string, channel: string, payload: unknown): boolean {
    if (channel === KEYS) {
      const k = KeysMsg.safeParse(payload);
      if (k.success) this.adoptKeys(k.data, false);
    } else if (channel === PREFS) {
      const p = PrefsMsg.safeParse(payload);
      if (p.success) this.adoptPrefs(p.data, false);
    } else if (channel === TAKE) {
      const t = TakeMsg.safeParse(payload);
      if (t.success) void this.runHere(t.data.m, t.data.moved).catch((e) => this.log(`take: ${String(e)}`));
    } else if (channel === CLAIM) {
      const c = ClaimMsg.safeParse(payload);
      if (c.success) this.mark(`m:${c.data.id}`);
    } else if (channel === 'slack.code') {
      const c = z.object({ code: z.string().max(80) }).safeParse(payload);
      if (c.success && this.pending.has(c.data.code)) void this.complete(c.data.code).catch((e) => this.log(`code: ${String(e)}`));
    } else return false;
    return true;
  }

  /** Another computer of yours came online: it hears the app and your settings. */
  sibling(address: string): void {
    const net = this.deps.net();
    if (!net) return;
    if (this.saved.appAt) net.sendOwn(KEYS, { at: this.saved.appAt, app: this.saved.app, me: this.saved.me }, address);
    if (this.saved.prefsAt) net.sendOwn(PREFS, { at: this.saved.prefsAt, channels: this.saved.channels, defaultProject: this.saved.defaultProject, pausedUntil: this.saved.pausedUntil, runOn: this.saved.runOn }, address);
  }

  /** The network came up: what waited in your mailbox can start. */
  networkUp(): void {
    void this.checkMailbox();
  }

  // ---- reporting back

  /** The Slack thread a chat was started from, if any. */
  threadOf(chat: string): { channel: string; thread: string } | undefined {
    for (const [key, v] of Object.entries(this.saved.threads)) {
      if (v.chat !== chat) continue;
      const [channel = '', thread = ''] = key.split(':');
      return { channel, thread };
    }
    return undefined;
  }

  /** Whether a chat started from Slack says things in its thread (on unless turned off). */
  replies(chat: string): boolean {
    return !Object.values(this.saved.threads).some((t) => t.chat === chat && t.quiet);
  }

  /** Turn a chat's replies to Slack on or off (its reactions go on either way). */
  setReplies(chat: string, on: boolean): void {
    if (!this.threadOf(chat)) throw new Error('That chat didn’t start from Slack');
    this.save({ ...this.saved, threads: withReplies(this.saved.threads, chat, on) });
    this.publish();
  }

  /** Say something in a thread by where it is (a chat's end summary: the chat may be gone by now). */
  async postIn(where: { readonly channel: string; readonly thread: string }, text: string): Promise<void> {
    if (!this.web) return;
    await this.web.post(where.channel, text, { thread: where.thread }).catch((e) => this.log(`report: ${String(e)}`));
  }

  /** Say something in the thread a chat was started from (unless its replies are off). */
  async report(chat: string, text: string): Promise<void> {
    const where = this.threadOf(chat);
    if (!where || !this.web || !this.replies(chat)) return;
    await this.web.post(where.channel, text, { thread: where.thread }).catch((e) => this.log(`report: ${String(e)}`));
  }

  // ---- events from Slack

  /** An Events API payload from the socket (already acknowledged). */
  onEvent(payload: unknown): void {
    const p = Event.safeParse(payload);
    const app = this.saved.app;
    if (!p.success || !app || p.data.team_id !== app.team) return;
    const ev = p.data.event;
    if (p.data.event_id && this.seenBefore(`e:${p.data.event_id}`)) return;
    if (!ev.user || ev.bot_id || ev.user === app.botUser) return;
    if (ev.type === 'message' && (ev.channel_type !== 'im' || ev.subtype)) return;
    if (ev.type !== 'app_mention' && ev.type !== 'message') return;
    const m: MentionRef = { team: app.team, channel: ev.channel, ts: ev.ts, ...(ev.thread_ts && ev.thread_ts !== ev.ts ? { thread: ev.thread_ts } : {}), user: ev.user };
    if (!/^[A-Z0-9]{2,30}$/.test(m.channel) || !/^[A-Z0-9]{2,30}$/.test(m.user)) return;
    void this.route(m).catch((e) => this.log(`route: ${String(e)}`));
  }

  /** A listener's part: to whose Beluga the mention goes. */
  private async route(m: MentionRef, moved?: true): Promise<void> {
    const roster = this.roster;
    const net = this.deps.net();
    if (!roster) return;
    const peer = await roster.peerOf(m.user);
    if (!peer) return this.greet(m);
    if (net && peer === net.peerId) return this.take(m, undefined, moved);
    if (net?.isFriend(peer) && net.send(peer, { k: 'mention', m, ...(moved ? { moved } : {}) })) return;
    // Not reachable from here now: it waits in their mailbox in Slack. On a factory, a member's waits only a while (factory-mentions.ts).
    const link = await this.web?.permalink(m.channel, m.ts);
    await roster.wait(m, link);
    await this.factory?.heardOffline(m, peer);
  }

  /**
   * A click on one of the bot's buttons (move.ts): run the author's mention on the other side. Only
   * its author's click counts. The claim is marked moving there first, so only that place starts it.
   */
  onAction(payload: unknown): void {
    const app = this.saved.app;
    const ask = app ? moveAskOf(payload, app.team) : undefined;
    if (!ask) return;
    void this.move(ask.m, ask.to, ask.clicked).catch((e) => this.log(`move: ${String(e)}`));
  }

  private async move(m: MentionRef, to: PlaceToken, clicked: { readonly channel: string; readonly ts: string } | undefined): Promise<void> {
    const web = this.web;
    const app = this.saved.app;
    if (!web || !app) return;
    const thread = await web.replies(m.channel, m.thread ?? m.ts);
    if (thread.find((x) => x.ts === m.ts)?.user !== m.user) return;
    const fid = factoryOfToken(to);
    const where = fid ? (this.deps.factoryHere?.id === fid ? this.deps.factoryHere.name() : (this.deps.factories?.().find((f) => f.id === fid)?.name ?? 'the factory')) : 'your computer';
    const metadata = { event_type: STARTED_EVENT, event_payload: { ts: m.ts, moving: to } };
    const text = `Moving to ${esc(where)}…`;
    if (clicked) await web.update(clicked.channel, clicked.ts, text, { metadata });
    else await web.post(m.channel, text, { thread: m.thread ?? m.ts, metadata });
    if (fid && this.factory && this.deps.factoryHere?.id === fid) {
      await this.factory.moved(m);
      return;
    }
    await this.route(m, true);
  }

  /** Someone not linked yet: a Connect link only they see. */
  private async greet(m: MentionRef): Promise<void> {
    const net = this.deps.net();
    const web = this.web;
    const app = this.saved.app;
    if (!web || !app) return;
    const thread = m.thread ? { thread: m.thread } : {};
    // Only the workspace's full members get the team's app: not guests, people from another organization, or bots.
    const who = await web.member(m.user, app.team).catch(() => undefined);
    if (!who?.ok) {
      await web.postEphemeral(m.channel, m.user, `Only full members of ${app.teamName} can connect a Beluga.`, thread).catch(() => undefined);
      return;
    }
    if (!net) {
      await web.postEphemeral(m.channel, m.user, 'Beluga can’t connect you right now: try again in a minute.', { ...(m.thread ? { thread: m.thread } : {}) }).catch(() => undefined);
      return;
    }
    this.prunePending();
    // One link per person at a time: mentioning again shows the same link, for the newest mention.
    const open = [...this.pending].find(([, p]) => p.m.user === m.user);
    let url: string;
    if (open) {
      url = open[1].url;
      this.pending.set(open[0], { ...open[1], m });
    } else {
      const code = randomBytes(18).toString('base64url');
      const invite = await net.invite().catch(() => undefined);
      url = `${CONNECT_PREFIX}?${new URLSearchParams({ code, from: net.peerId, ...(invite ? { invite } : {}) }).toString()}`;
      this.pending.set(code, { m, expires: this.now + CODE_TTL_MS, url });
    }
    const text = `Connect your Beluga to start this. <${url}|Connect Beluga>. If it doesn’t open, copy the link into Beluga › Settings › Slack. It works once, for an hour.`;
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: 'Connect your Beluga, and it starts on this right away. Only you see this.' } },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Connect Beluga' }, style: 'primary', url, action_id: 'beluga_connect' }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `No Beluga yet? Get it at https://github.com/beluga-labs/beluga, then open this link: \`${url}\`` }] },
    ];
    try {
      await web.postEphemeral(m.channel, m.user, text, { ...thread, blocks });
    } catch {
      // Slack may refuse a button with a beluga:// address: the plain link then.
      await web.postEphemeral(m.channel, m.user, `${text}\n\`${url}\``, thread).catch((e) => this.log(`greet: ${String(e)}`));
    }
  }

  /** A new member's Beluga came with its code: link them and hand over the app. */
  private async welcome(from: string, code: string): Promise<void> {
    const net = this.deps.net();
    const p = this.pending.get(code);
    const app = this.saved.app;
    if (!net) return;
    if (!p || p.expires < this.now || !app || !this.roster || !this.web) {
      net.send(from, { k: 'refused', code, why: 'That link expired. Mention @Beluga again in Slack for a new one' });
      return;
    }
    let name: string;
    try {
      const who = await this.web.member(p.m.user, app.team);
      if (!who.ok) throw new Error(`Only full members of ${app.teamName} can connect a Beluga`);
      name = who.name;
      await this.roster.link(p.m.user, from, net.friendName(from) ?? name);
    } catch (e) {
      net.send(from, { k: 'refused', code, why: e instanceof Error ? e.message.slice(0, 280) : 'Slack can’t be reached now. Try again in a minute' });
      return;
    }
    this.pending.delete(code);
    net.send(from, { k: 'welcome', code, app, me: { user: p.m.user, name } });
    // Their mention starts now (they read it from Slack themselves).
    net.send(from, { k: 'mention', m: p.m });
  }

  /** The Connect link of a computer of yours was opened here or on another of yours: you're linked to this account. */
  private async complete(code: string): Promise<void> {
    const net = this.deps.net();
    const p = this.pending.get(code);
    if (!net || !p || p.expires < this.now || !this.roster) return;
    this.pending.delete(code);
    const name = await this.userName(p.m.user);
    await this.roster.link(p.m.user, net.peerId, net.myName());
    this.adoptKeys({ at: this.now, app: this.saved.app, me: { user: p.m.user, name } }, true);
    await this.take(p.m);
  }

  /** A mention for your account: picked a computer of yours for it, and started there. `from`: the friend that passed it on. */
  private async take(m: MentionRef, from?: string, moved?: true): Promise<void> {
    const { app, me } = this.saved;
    const net = this.deps.net();
    if (!app || !me || !this.web || m.team !== app.team) return;
    if (!moved && this.seen.has(`m:${mentionId(m)}`)) return;
    let v: Awaited<ReturnType<typeof verify>>;
    try {
      v = await verify(this.web, m, me, app.botUser, this.now);
    } catch (e) {
      // New tokens were made in Slack: the friend that passed this on has them, and is asked.
      if (from && net && e instanceof SlackError && STALE.has(e.code)) {
        this.rekeyFrom.set(from, this.now + REKEY_WAIT_MS);
        net.send(from, { k: 'stale', m });
      }
      throw e;
    }
    if (!v) return this.log(`a mention that isn’t ${me.name}’s was passed here (ignored)`);
    const claim = claimOf(v.thread, m, app.botUser);
    // A click moved it: it goes there, whatever the words or the setting say.
    const moving = claim.kind === 'moving' ? factoryOfToken(claim.to) : undefined;
    if (moving) return this.handOff(moving, m, claim.kind === 'moving' ? claim.msg.ts : undefined);
    const home = threadHome(v, app.botUser, me.user);
    const where = claim.kind === 'moving' ? undefined : this.whereOf(plainText(withoutMention(v.message.text, app.botUser)), home);
    if (where?.place.to === 'factory') return this.paused() ? this.refusePaused(m) : this.handOff(where.place.factory.id, m);
    if (where?.place.to === 'ask') return this.askWhere(m, where.place.factory);
    if (where?.place.to === 'wait') return this.waitFor(m, where);
    const ask = where?.ask ?? plainText(withoutMention(v.message.text, app.botUser));
    // A later mention goes to the computer that has the thread's chat; a new one to the one with the likeliest project (or the one it names).
    const named = where?.place.to === 'mine' ? where.place.computer : undefined;
    const take = { m, ...(claim.kind === 'moving' ? { moved: true as const } : {}) };
    if (net && named && named !== net.address && net.sendOwn(TAKE, take, named) > 0) return;
    if (net && home && !factoryOfToken(home) && home !== net.address && net.sendOwn(TAKE, take, home) > 0) return;
    const to = home === net?.address ? home : net?.pick(projectFor(ask, m.channel, this.saved, this.deps.projects()));
    if (net && to && to !== net.address && net.sendOwn(TAKE, take, to) > 0) return;
    await this.runHere(m, take.moved);
  }

  /** Where a mention of yours runs (where.ts): its words, its thread, your setting, your computers. */
  private whereOf(ask: string, home: string | undefined): Where {
    const net = this.deps.net();
    const fid = factoryOfToken(home);
    const thread: ThreadPlace | undefined = fid ? { factory: fid } : home ? 'mine' : undefined;
    const computers = this.deps.computers?.() ?? [{ address: net?.address ?? 'here', name: this.deps.computer(), on: true }];
    return whereMention({ ask, setting: this.saved.runOn, computers, factories: this.deps.factories?.() ?? [], thread });
  }

  /** Hand your mention to a factory: no chat here, nothing kept, and your other computers leave it. */
  private async handOff(factory: string, m: MentionRef, movedBy?: string): Promise<void> {
    if (!this.deps.handOff) return this.log('a mention for a factory, but this Beluga can’t reach factories');
    const id = mentionId(m);
    const key = movedBy ? `mv:${id}:${movedBy}` : `m:${id}`;
    if (this.seenBefore(key)) return;
    if (!movedBy) this.deps.net()?.sendOwn(CLAIM, { id });
    try {
      await this.deps.handOff(factory, m);
    } catch (e) {
      this.seen.delete(key);
      const name = this.deps.factories?.().find((f) => f.id === factory)?.name ?? 'the factory';
      await this.web?.postEphemeral(m.channel, m.user, `${esc(name)} can’t be reached now, so this didn’t start. Mention me again in a minute, or say “on my computer”.`, m.thread ? { thread: m.thread } : {}).catch(() => undefined);
      throw e;
    }
  }

  /** Ask Me: only you see two buttons; no click in 10 minutes and it runs on your computers (one is on: this one). */
  private async askWhere(m: MentionRef, factory: WhereFactory): Promise<void> {
    const id = mentionId(m);
    if (this.seenBefore(`ask:${id}`)) return;
    const text = `Where should this run? No answer in 10 minutes and it runs on your computer.`;
    const buttons = [moveButton(m, factoryToken(factory.id), `Run on ${factory.name}`), moveButton(m, 'mine', 'Run on my computer')];
    await this.web?.postEphemeral(m.channel, m.user, text, { ...(m.thread ? { thread: m.thread } : {}), blocks: withButtons(text, buttons) });
    this.later(() => void this.askTimedOut(m).catch((e) => this.log(`ask: ${String(e)}`)), ASK_WAIT_MS);
  }

  private async askTimedOut(m: MentionRef): Promise<void> {
    const { app } = this.saved;
    if (!app || !this.web) return;
    const thread = await this.web.replies(m.channel, m.thread ?? m.ts);
    // A click started it, or moved it.
    if (claimOf(thread, m, app.botUser).kind !== 'none') return;
    await this.web.post(m.channel, 'No answer in 10 minutes: running it on your computer.', { thread: m.thread ?? m.ts, metadata: { event_type: STARTED_EVENT, event_payload: { ts: m.ts, moving: 'mine' } } });
    await this.runHere(m);
  }

  /** It names a computer of yours that is off: it waits for it (your mailbox), and a factory is offered. */
  private async waitFor(m: MentionRef, where: Where): Promise<void> {
    if (where.place.to !== 'wait') return;
    const id = mentionId(m);
    if (this.seenBefore(`wait:${id}`)) return;
    const offer = where.place.offer;
    const text = `That computer is off, so this waits for it.${offer ? ` Or run it on ${esc(offer.name)} now.` : ''}`;
    const blocks = offer ? { blocks: withButtons(text, [moveButton(m, factoryToken(offer.id), `Run on ${offer.name}`, true)]) } : {};
    await this.web?.postEphemeral(m.channel, m.user, text, { ...(m.thread ? { thread: m.thread } : {}), ...blocks }).catch(() => undefined);
    const link = await this.web?.permalink(m.channel, m.ts).catch(() => undefined);
    await this.roster?.wait(m, link);
  }

  /** A linked teammate's tokens stopped working: send them the app again, when the mention really is theirs. */
  private async restale(from: string, m: MentionRef): Promise<void> {
    const { app } = this.saved;
    const net = this.deps.net();
    if (!app || !net || !this.roster || m.team !== app.team) return;
    this.roster.forget(m.user);
    if ((await this.roster.peerOf(m.user)) !== from || !this.web) return;
    // Someone who left the workspace (or became a guest) doesn't get the new tokens.
    const who = await this.web.member(m.user, app.team);
    if (!who.ok) return;
    net.send(from, { k: 'rekey', app, me: { user: m.user, name: who.name } });
    net.send(from, { k: 'mention', m });
  }

  /** The team's app again, from the friend asked for it: only for the same workspace, and only once checked with Slack. */
  private async rekey(from: string, app: TeamApp, me: Me): Promise<void> {
    const until = this.rekeyFrom.get(from);
    const mine = this.saved;
    if (!until || until < this.now || !mine.app || !mine.me || app.team !== mine.app.team || app.botUser !== mine.app.botUser || me.user !== mine.me.user) return;
    this.rekeyFrom.delete(from);
    await this.checkApp(app);
    this.adoptKeys({ at: this.now, app, me: mine.me }, true);
  }

  /** Start a mention on this computer (it was picked). */
  private async runHere(m: MentionRef, moved?: true): Promise<void> {
    const { app, me } = this.saved;
    if (!app || !me || !this.web) return;
    const id = mentionId(m);
    if (!moved && this.seenBefore(`m:${id}`)) return;
    if (!moved) this.deps.net()?.sendOwn(CLAIM, { id });
    let v: Awaited<ReturnType<typeof verify>>;
    try {
      v = await verify(this.web, m, me, app.botUser, this.now);
    } catch (e) {
      // Slack didn't answer: it may come again (the mailbox, a retry).
      if (!moved) this.seen.delete(`m:${id}`);
      throw e;
    }
    if (!v) return;
    const claim = claimOf(v.thread, m, app.botUser);
    if (claim.kind === 'started' || (claim.kind === 'moving' && claim.to !== 'mine')) return;
    // A move here starts once per click (its claim message).
    if (claim.kind === 'moving' && this.seenBefore(`mv:${id}:${claim.msg.ts}`)) return;
    if (this.paused()) return this.refusePaused(m);
    const msg: SlackMsg = { channel: m.channel, ts: m.ts };
    void this.reactions.set(msg, 'heard');
    // Your factory, offered on the reply: its button moves the work there.
    const factory = lastFactory(this.deps.factories?.() ?? []);
    const outcome = await startHere(
      {
        ...this.workPorts(msg),
        web: this.web,
        app,
        me,
        projects: this.deps.projects,
        channels: this.saved.channels,
        defaultProject: this.saved.defaultProject,
        start: (project, brief, ask, where) => this.deps.start(project, brief, ask, msg, where),
        ...(this.deps.chat ? { chat: (brief: string, ask: string, where: string) => this.deps.chat!(brief, ask, msg, where) } : {}),
        computer: this.deps.computer(),
        ...(this.deps.net()?.address ? { address: this.deps.net()!.address } : {}),
        ...(claim.kind === 'moving' ? { claimed: claim.msg } : {}),
        strip: (ask) => this.whereOf(ask, undefined).ask,
        ...(factory ? { buttons: () => [moveButton(m, factoryToken(factory.id), `Run on ${factory.name} instead`)] } : {}),
      },
      m,
      v,
    );
    await this.after(m, outcome);
  }

  /** What every start shares, here or on a factory: follow-ups, the thread's chat, files, names. */
  private workPorts(msg: SlackMsg): Pick<WorkPorts, 'follow' | 'threadChat' | 'remember' | 'files' | 'chatLink' | 'names' | 'channelName'> {
    const web = this.web;
    return {
      follow: (chat, text, ask) => this.deps.follow(chat, text, msg, ask),
      threadChat: (key) => this.saved.threads[key],
      remember: (key, chat, last) => this.save({ ...this.saved, threads: withThread(this.saved.threads, key, chat, this.now, last) }),
      ...(this.deps.saveImage && web ? { files: { download: (url: string, max: number) => web.download(url, max), saveImage: this.deps.saveImage, maxImageBytes: this.deps.maxImageBytes ?? 3_800_000 } } : {}),
      chatLink: this.deps.chatLink,
      names: (u) => this.userName(u),
      channelName: (c) => this.channelName(c),
    };
  }

  /** A mention's outcome: its reaction, its "Which project?" thread, and its row on the page. */
  private async after(m: MentionRef, outcome: Outcome): Promise<void> {
    const msg: SlackMsg = { channel: m.channel, ts: m.ts };
    // A run can end before this line (a quick answer): its done stays.
    if (!this.reactions.state(msg) || this.reactions.state(msg) === 'heard') void this.reactions.set(msg, PROGRESS[outcome.state]);
    this.askedWhich(threadKey(m), msg, outcome.state);
    const link = await this.web?.permalink(m.channel, m.ts).catch(() => undefined);
    this.mention(m, link?.startsWith('https://') ? { ...outcome, link } : outcome);
    this.checkScopes();
  }

  /** Whether Slack is paused on your computers now. */
  private paused(): boolean {
    const until = this.saved.pausedUntil;
    return until !== null && until > this.now;
  }

  /** A mention while paused: it starts nothing, and only its writer hears why. */
  private async refusePaused(m: MentionRef): Promise<void> {
    const msg: SlackMsg = { channel: m.channel, ts: m.ts };
    const until = this.saved.pausedUntil ?? 0;
    const when = until >= SLACK_PAUSE_FOREVER ? 'until you turn it back on' : `until ${new Date(until).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
    const words = `Your Beluga is paused for Slack ${when}, so this didn’t start. Turn it back on in Beluga › Settings › Slack, then mention me again.`;
    await this.web?.postEphemeral(m.channel, m.user, words, m.thread ? { thread: m.thread } : {}).catch(() => undefined);
    void this.reactions.set(msg, 'failed');
    const where = await this.channelName(m.channel).catch(() => m.channel);
    this.mention(m, { where, text: 'A mention while Slack was paused', state: 'refused', why: 'Slack was paused' });
  }

  /** "Which project?" asks wait in their thread with 🙋 until a later mention there starts: then that one shows the work. */
  private askedWhich(thread: string, msg: SlackMsg, state: SlackMention['state']): void {
    const waiting = this.whichAsks.get(thread) ?? [];
    if (state === 'waiting') {
      this.whichAsks.delete(thread);
      this.whichAsks.set(thread, [...waiting, msg].slice(-5));
      if (this.whichAsks.size > SEEN_MAX) this.whichAsks.delete(this.whichAsks.keys().next().value!);
    } else if (state === 'started' || state === 'followed') {
      for (const w of waiting) void this.reactions.clear(w);
      this.whichAsks.delete(thread);
    }
  }

  /**
   * Whether the app has every permission the manifest asks for now (Slack lists the token's with
   * each answer). An app made before one was added shows "Update the Slack app" in Settings › Slack.
   */
  private checkScopes(): void {
    const missing = missingScopes(this.web?.scopes());
    if (missing.join() === this.missing.join()) return;
    this.missing = missing;
    this.publish();
  }

  /** The app's id and its permissions, once per app (a link to its page when it needs an update). */
  private async learnApp(web: SlackWeb): Promise<void> {
    try {
      const who = await web.authTest();
      if (who.botId) this.appId = (await web.appOf(who.botId).catch(() => undefined)) ?? this.appId;
    } catch (e) {
      this.log(`app: ${String(e)}`);
    }
    if (web === this.web) this.checkScopes();
  }

  /** Mentions that waited for you in Slack: the computer of yours that takes work looks. */
  private async checkMailbox(): Promise<void> {
    const net = this.deps.net();
    const { me } = this.saved;
    if (this.stopped || !net || !me || !this.roster || net.pick() !== net.address) return;
    try {
      for (const w of await this.roster.waiting(me.user)) {
        // Marked taken only once it's started (or passed to the computer of yours that starts it).
        await this.take(w.m);
        await this.roster.took(w, this.deps.computer());
      }
    } catch (e) {
      this.log(`mailbox: ${String(e)}`);
    }
  }

  // ---- keeping things

  private adoptKeys(k: z.infer<typeof KeysMsg>, tell: boolean): void {
    if (!tell && k.at <= this.saved.appAt) return;
    const app = k.app ?? null;
    this.save({ ...this.saved, app, me: app ? k.me : null, appAt: k.at, ...(app ? {} : { threads: {} }) });
    if (tell) this.deps.net()?.sendOwn(KEYS, { at: k.at, app, me: app ? k.me : null });
    this.refresh();
  }

  private adoptPrefs(p: z.infer<typeof PrefsMsg>, tell: boolean): void {
    if (!tell && p.at <= this.saved.prefsAt) return;
    // A computer with an older Beluga sends no pause: it stays as it was.
    this.save({ ...this.saved, channels: p.channels, defaultProject: p.defaultProject, prefsAt: p.at, ...(p.pausedUntil !== undefined ? { pausedUntil: p.pausedUntil } : {}), ...(p.runOn !== undefined ? { runOn: p.runOn } : {}) });
    if (tell) this.deps.net()?.sendOwn(PREFS, p);
    this.publish();
  }

  private save(next: SlackSaved): void {
    this.saved = next;
    saveSlack(this.deps.file, next);
  }

  /** The socket and helpers follow the app kept now. */
  private refresh(): void {
    const app = this.saved.app;
    const key = app ? `${app.team}:${app.appToken}:${app.botToken}` : undefined;
    if (key !== this.socketFor) {
      this.socket?.stop();
      this.socket = undefined;
      this.socketFor = key;
      this.web = app ? this.makeWeb(app.botToken) : undefined;
      this.appId = undefined;
      this.missing = [];
      if (this.web) void this.learnApp(this.web);
      this.roster = app && this.web ? new SlackRoster(this.web, app.team, app.botUser, () => this.now) : undefined;
      this.link = 'off';
      this.error = undefined;
      this.listeners = undefined;
      if (app && !this.stopped) {
        const appWeb = this.makeWeb(app.appToken);
        this.socket = new SlackSocket({
          open: () => appWeb.connectionsOpen(),
          onEvent: (p) => this.onEvent(p),
          onAction: (p) => this.onAction(p),
          onState: (s, info) => this.socketState(s, info),
          wanted: () => DEFAULT_LISTENERS,
          kind: this.deps.kind,
          ...(this.deps.connect ? { connect: this.deps.connect } : {}),
        });
        this.socket.start();
      }
    }
    this.publish();
  }

  private socketState(state: SocketState, info: { readonly listeners?: number; readonly error?: string }): void {
    this.link = state;
    this.error = state === 'error' ? info.error : undefined;
    if (info.listeners !== undefined) this.listeners = info.listeners;
    this.publish();
  }

  private publish(): void {
    const { app, me } = this.saved;
    this.deps.dispatch({
      type: 'slack',
      slack: {
        link: app ? this.link : 'off',
        ...(app ? { team: { id: app.team, name: app.teamName } } : {}),
        ...(app && me ? { me: { user: me.user, name: me.name } } : {}),
        ...(app && this.listeners !== undefined ? { listeners: this.listeners } : {}),
        ...(this.saved.defaultProject ? { defaultProject: this.saved.defaultProject } : {}),
        channels: this.saved.channels,
        ...(this.saved.pausedUntil !== null && this.saved.pausedUntil > this.now ? { pausedUntil: this.saved.pausedUntil } : {}),
        ...(app && this.error ? { error: this.error } : {}),
        ...(this.offer && this.offer.expires >= this.now ? { offer: { team: this.offer.app.teamName, me: this.offer.me.name, from: this.offer.fromName } } : {}),
        ...(app && this.missing.length ? { update: { missing: this.missing, appUrl: this.appId ? `https://api.slack.com/apps/${this.appId}/app-manifest` : 'https://api.slack.com/apps' } } : {}),
        ...(app ? { chats: Object.fromEntries(Object.values(this.saved.threads).map((t) => [t.chat, !t.quiet])) } : {}),
        ...(this.saved.runOn !== 'mine' ? { runOn: this.saved.runOn } : {}),
      },
    });
  }

  private mention(m: MentionRef, o: Outcome): void {
    const mention: SlackMention = { id: mentionId(m), thread: threadKey(m), at: this.now, ...o };
    this.deps.dispatch({ type: 'slack_mention', mention });
  }

  /** At most 20 mention frames a minute from one friend. */
  private allowFrame(from: string): boolean {
    const now = this.now;
    const recent = (this.frameTimes.get(from) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 20) return false;
    this.frameTimes.set(from, [...recent, now]);
    return true;
  }

  private seenBefore(key: string): boolean {
    if (this.seen.has(key)) return true;
    this.mark(key);
    return false;
  }

  private mark(key: string): void {
    const now = this.now;
    this.seen.set(key, now);
    if (this.seen.size <= SEEN_MAX) return;
    for (const [k, at] of this.seen) if (now - at > SEEN_KEEP_MS || this.seen.size > SEEN_MAX) this.seen.delete(k);
  }

  private prunePending(): void {
    for (const [code, p] of this.pending) if (p.expires < this.now) this.pending.delete(code);
  }

  private async userName(user: string): Promise<string> {
    const known = this.userNames.get(user);
    if (known) return known;
    const name = this.web ? await this.web.userName(user).catch(() => user) : user;
    this.userNames.set(user, name);
    return name;
  }

  private async channelName(channel: string): Promise<string> {
    const known = this.channelNames.get(channel);
    if (known) return known;
    let name = channel;
    if (this.web) {
      const c = await this.web.channel(channel).catch(() => undefined);
      name = c?.is_im ? 'a direct message to Beluga' : c?.name ? `#${c.name}` : channel;
    }
    this.channelNames.set(channel, name);
    return name;
  }

  private makeWeb(token: string): SlackWeb {
    return this.deps.web ? this.deps.web(token) : new SlackWeb(token);
  }

  private log(line: string): void {
    (this.deps.log ?? ((l: string) => console.warn(`[slack] ${l}`)))(line);
  }
}

/** A Connect link's parts, or undefined when it isn't one. */
export function parseConnectLink(url: string): { code: string; from: string; invite?: string } | undefined {
  const text = url.trim();
  if (!text.startsWith(CONNECT_PREFIX)) return undefined;
  let params: URLSearchParams;
  try {
    params = new URL(text.replace(/^beluga:\/\//, 'https://beluga.invalid/')).searchParams;
  } catch {
    return undefined;
  }
  const code = params.get('code') ?? '';
  const from = params.get('from') ?? '';
  const invite = params.get('invite') ?? undefined;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code) || !/^[\w-]{8,64}$/.test(from)) return undefined;
  if (invite !== undefined && !/^(beluga|klaud):\/\/add/.test(invite)) return undefined;
  return { code, from, ...(invite ? { invite } : {}) };
}

