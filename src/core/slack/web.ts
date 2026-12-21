import { z } from 'zod';
import { isSlackFileUrl } from './thread-files.js';

/**
 * The few Slack Web API methods the bot uses (docs/slack.md), over fetch. Every answer is checked
 * with zod: what Slack says is data from outside. A token never appears in an error.
 */

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

/** A GET for a file's bytes (Slack's file host). */
export type DownloadLike = (url: string, init: { method: 'GET'; headers: Record<string, string>; signal?: AbortSignal; redirect?: 'follow' | 'error' | 'manual' }) => Promise<{ status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface SlackWebOptions {
  readonly fetch?: FetchLike;
  readonly download?: DownloadLike;
  /** Slack's API (a fake one in tests). */
  readonly base?: string;
  readonly timeoutMs?: number;
}

/** Message metadata the bot writes and reads back (Slack's `metadata`). */
export interface SlackMetadata {
  readonly event_type: string;
  readonly event_payload: Readonly<Record<string, string | number | boolean>>;
}

const Ok = z.object({ ok: z.boolean(), error: z.string().optional() }).passthrough();
const Message = z
  .object({
    ts: z.string(),
    user: z.string().optional(),
    bot_id: z.string().optional(),
    text: z.string().default(''),
    thread_ts: z.string().optional(),
    subtype: z.string().optional(),
    metadata: z.object({ event_type: z.string(), event_payload: z.record(z.string(), z.unknown()).default({}) }).optional(),
  })
  .passthrough();
export type SlackMessage = z.infer<typeof Message>;

const AuthTest = Ok.extend({ team_id: z.string(), team: z.string().default(''), user_id: z.string(), bot_id: z.string().optional() });
/** A reaction that is already there (adding) or already gone (removing): nothing to do. */
const REACTION_NOOP: ReadonlySet<string> = new Set(['already_reacted', 'no_reaction']);
const ConnectionsOpen = Ok.extend({ url: z.string().url() });
const Posted = Ok.extend({ ts: z.string(), channel: z.string() });
const Messages = Ok.extend({ messages: z.array(Message).default([]), has_more: z.boolean().optional() });
const ImOpen = Ok.extend({ channel: z.object({ id: z.string() }) });
const UserInfo = Ok.extend({ user: z.object({ id: z.string(), team_id: z.string().optional(), name: z.string().default(''), real_name: z.string().optional(), deleted: z.boolean().optional(), is_bot: z.boolean().optional(), is_restricted: z.boolean().optional(), is_ultra_restricted: z.boolean().optional(), is_stranger: z.boolean().optional(), profile: z.object({ display_name: z.string().optional(), real_name: z.string().optional() }).passthrough().optional() }).passthrough() });
const Channel = z.object({ id: z.string(), name: z.string().optional(), is_im: z.boolean().optional(), is_private: z.boolean().optional(), is_member: z.boolean().optional(), is_archived: z.boolean().optional() }).passthrough();
const ChannelInfo = Ok.extend({ channel: Channel });
const ChannelList = Ok.extend({ channels: z.array(Channel).default([]), response_metadata: z.object({ next_cursor: z.string().optional() }).optional() });
const Permalink = Ok.extend({ permalink: z.string() });
const BotInfo = Ok.extend({ bot: z.object({ app_id: z.string().optional() }).passthrough() });

export type SlackChannel = z.infer<typeof Channel>;

/** A Slack error with its code (`invalid_auth`, `not_in_channel`, …) and a sentence. */
export class SlackError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const WORDS: Readonly<Record<string, string>> = {
  invalid_auth: 'Slack didn’t accept that token',
  not_authed: 'Slack didn’t get a token',
  account_inactive: 'That Slack app was removed or its workspace is gone',
  token_revoked: 'That token was revoked in Slack',
  not_in_channel: 'Beluga isn’t in that channel: invite it with /invite @Beluga',
  channel_not_found: 'Beluga can’t see that channel: invite it with /invite @Beluga',
  missing_scope: 'The Slack app is missing a permission: make it again from Beluga’s manifest',
  ratelimited: 'Slack asked to slow down: try again in a minute',
};

export const slackWords = (code: string): string => WORDS[code] ?? `Slack said ${code}`;

export class SlackWeb {
  private readonly fetch: FetchLike;
  private readonly get: DownloadLike;
  private readonly base: string;
  private readonly timeoutMs: number;
  /** The token's permissions, as Slack's last answer listed them (`x-oauth-scopes`). */
  private granted?: readonly string[];

  constructor(
    private readonly token: string,
    opts: SlackWebOptions = {},
  ) {
    this.fetch = opts.fetch ?? ((url, init) => fetch(url, init));
    this.get = opts.download ?? ((url, init) => fetch(url, init));
    this.base = opts.base ?? 'https://slack.com/api';
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** The workspace and the bot's own user, for a bot token (`xoxb-`). */
  async authTest(): Promise<{ team: string; teamName: string; botUser: string; botId?: string }> {
    const r = await this.call('auth.test', {}, AuthTest);
    return { team: r.team_id, teamName: r.team, botUser: r.user_id, ...(r.bot_id ? { botId: r.bot_id } : {}) };
  }

  /** The token's permissions, once Slack answered a call (undefined before, or when it didn't say). */
  scopes(): readonly string[] | undefined {
    return this.granted;
  }

  /** The Slack app a bot belongs to (`A…`), for a link to its pages. */
  async appOf(botId: string): Promise<string | undefined> {
    return (await this.call('bots.info', { bot: botId }, BotInfo)).bot.app_id;
  }

  /** Put the bot's reaction `name` (`eyes`) on a message. */
  async react(channel: string, ts: string, name: string): Promise<void> {
    await this.call('reactions.add', { channel, timestamp: ts, name }, Ok).catch((e: unknown) => {
      if (!(e instanceof SlackError && REACTION_NOOP.has(e.code))) throw e;
    });
  }

  /** Take the bot's own reaction `name` off a message (other people's stay). */
  async unreact(channel: string, ts: string, name: string): Promise<void> {
    await this.call('reactions.remove', { channel, timestamp: ts, name }, Ok).catch((e: unknown) => {
      if (!(e instanceof SlackError && REACTION_NOOP.has(e.code))) throw e;
    });
  }

  /** A Socket Mode address, for an app-level token (`xapp-`). */
  async connectionsOpen(): Promise<string> {
    return (await this.call('apps.connections.open', {}, ConnectionsOpen)).url;
  }

  async post(channel: string, text: string, opts: { thread?: string; metadata?: SlackMetadata; blocks?: readonly unknown[] } = {}): Promise<{ ts: string; channel: string }> {
    const r = await this.call('chat.postMessage', { channel, text, unfurl_links: false, ...(opts.thread ? { thread_ts: opts.thread } : {}), ...(opts.metadata ? { metadata: opts.metadata } : {}), ...(opts.blocks ? { blocks: opts.blocks } : {}) }, Posted, true);
    return { ts: r.ts, channel: r.channel };
  }

  /** A message only `user` sees. */
  async postEphemeral(channel: string, user: string, text: string, opts: { thread?: string; blocks?: readonly unknown[] } = {}): Promise<void> {
    await this.call('chat.postEphemeral', { channel, user, text, ...(opts.thread ? { thread_ts: opts.thread } : {}), ...(opts.blocks ? { blocks: opts.blocks } : {}) }, Ok, true);
  }

  async update(channel: string, ts: string, text: string, opts: { metadata?: SlackMetadata; blocks?: readonly unknown[] } = {}): Promise<void> {
    await this.call('chat.update', { channel, ts, text, ...(opts.metadata ? { metadata: opts.metadata } : {}), ...(opts.blocks ? { blocks: opts.blocks } : {}) }, Ok, true);
  }

  /** A thread's messages, oldest first (`ts`: its first message's). */
  async replies(channel: string, ts: string, limit = 200): Promise<SlackMessage[]> {
    return (await this.call('conversations.replies', { channel, ts, limit, include_all_metadata: true }, Messages)).messages;
  }

  /** A conversation's newest messages, newest first. */
  async history(channel: string, limit = 100): Promise<SlackMessage[]> {
    return (await this.call('conversations.history', { channel, limit, include_all_metadata: true }, Messages)).messages;
  }

  /** The bot's direct message with `user` (opened if it wasn't). */
  async openIm(user: string): Promise<string> {
    return (await this.call('conversations.open', { users: user }, ImOpen)).channel.id;
  }

  /** A person's name as Slack shows it. */
  async userName(user: string): Promise<string> {
    const u = (await this.call('users.info', { user }, UserInfo)).user;
    return u.profile?.display_name || u.real_name || u.profile?.real_name || u.name || user;
  }

  /**
   * Whether `user` is a full member of `team` (not a guest, someone from another organization, a
   * bot, or gone): only they may link a Beluga and get the team's app.
   */
  async member(user: string, team: string): Promise<{ name: string; ok: boolean }> {
    const u = (await this.call('users.info', { user }, UserInfo)).user;
    const name = u.profile?.display_name || u.real_name || u.profile?.real_name || u.name || user;
    const ok = !u.deleted && !u.is_bot && !u.is_restricted && !u.is_ultra_restricted && !u.is_stranger && (u.team_id === undefined || u.team_id === team);
    return { name, ok };
  }

  async channel(channel: string): Promise<SlackChannel> {
    return (await this.call('conversations.info', { channel }, ChannelInfo)).channel;
  }

  /** The channels Beluga is in (public and private), up to `max`. */
  async channels(max = 1_000): Promise<SlackChannel[]> {
    const out: SlackChannel[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.call('users.conversations', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) }, ChannelList);
      out.push(...r.channels);
      cursor = r.response_metadata?.next_cursor || undefined;
    } while (cursor && out.length < max);
    return out.slice(0, max);
  }

  async permalink(channel: string, ts: string): Promise<string | undefined> {
    try {
      return (await this.call('chat.getPermalink', { channel, message_ts: ts }, Permalink)).permalink;
    } catch {
      return undefined;
    }
  }

  /**
   * A file's bytes from Slack's file host (`files:read`), at most `max`. Only a Slack file address
   * gets the token, and a redirect is never followed with it. Undefined: not there, too big, or
   * Slack answered with a page instead of the file.
   */
  async download(url: string, max: number): Promise<Uint8Array | undefined> {
    if (!isSlackFileUrl(url)) return undefined;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.get(url, { method: 'GET', headers: { authorization: `Bearer ${this.token}` }, signal: ctl.signal, redirect: 'error' });
      if (res.status !== 200) return undefined;
      const said = Number(res.headers.get('content-length'));
      if (Number.isFinite(said) && said > max) return undefined;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.length > max ? undefined : bytes;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private async call<T extends z.ZodTypeAny>(method: string, args: Record<string, unknown>, schema: T, json = false, retried = false): Promise<z.infer<T>> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` };
    let body: string;
    if (json) {
      headers['content-type'] = 'application/json; charset=utf-8';
      body = JSON.stringify(args);
    } else {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)])).toString();
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    timer.unref?.();
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetch(`${this.base}/${method}`, { method: 'POST', headers, body, signal: ctl.signal });
    } catch (e) {
      throw new SlackError('unreachable', ctl.signal.aborted ? 'Slack didn’t answer in time' : `Slack can’t be reached (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 429) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 1, 30);
      if (retried) throw new SlackError('ratelimited', slackWords('ratelimited'));
      await new Promise((r) => setTimeout(r, wait * 1000));
      return this.call(method, args, schema, json, true);
    }
    const scopes = res.headers.get('x-oauth-scopes');
    if (scopes !== null) this.granted = scopes.split(',').map((x) => x.trim()).filter(Boolean);
    const raw = await res.json().catch(() => undefined);
    const ok = Ok.safeParse(raw);
    if (!ok.success) throw new SlackError('bad_answer', `Slack answered ${method} with something unexpected (${res.status})`);
    if (!ok.data.ok) {
      const code = ok.data.error ?? 'unknown_error';
      throw new SlackError(code, slackWords(code));
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new SlackError('bad_answer', `Slack answered ${method} with something unexpected`);
    return parsed.data;
  }
}
