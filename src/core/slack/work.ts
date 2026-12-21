import { type ThreadMessage, askLine, followBrief, plainText, projectHint, slackBrief, withoutMention } from './brief.js';
import { likelyProjects } from './likely.js';
import { type FilePorts, NO_FILES, type ThreadFiles, fileLabels, readThreadFiles, sharedText } from './thread-files.js';
import type { SlackMention } from './model.js';
import { type Me, type MentionRef, type TeamApp, mentionId } from './protocol.js';
import { withButtons } from './move.js';
import { STARTED, WAIT_MAX_MS } from './roster.js';
import type { SlackMessage, SlackWeb } from './web.js';

/**
 * Starting a mention on this computer (docs/slack.md, What happens on your computer): read it from
 * Slack (never from the frame that brought it), make sure your own Slack account wrote it, find
 * the projects it is likely about, and start a Beluga chat on the thread (it picks the project,
 * asks you when unsure, and starts the worktree), or pass a follow-up to the chat the thread
 * already has. Where no chat can be made, it starts a worktree in the project found. The thread's
 * images and files go with it. The bot says in the thread what happened.
 */

export interface WorkPorts {
  readonly web: SlackWeb;
  readonly app: TeamApp;
  readonly me: Me;
  /** Your projects here, by name. */
  readonly projects: () => readonly string[];
  readonly channels: Readonly<Record<string, string>>;
  readonly defaultProject: string | null;
  /** Start a worktree in `project` with `brief` as its first message, asked in `where` ("#general"). → its chat (`ws:<id>`). */
  readonly start: (project: string, brief: string, ask: string, where: string) => Promise<string | undefined>;
  /** Start a Beluga chat (no project) with `brief` as its first message, asked in `where`. → its chat. Undefined: none here. */
  readonly chat?: (brief: string, ask: string, where: string) => Promise<string | undefined>;
  /** Send `text` into a chat that's still here. → false: it's gone. */
  /** `ask`: the mention's own words (without the thread), so the reply rules read only what was asked. */
  readonly follow: (chat: string, text: string, ask: string) => boolean;
  /** The thread's chat, if a mention there started one, and the last mention it was sent (its ts). */
  readonly threadChat: (key: string) => { readonly chat: string; readonly last?: string } | undefined;
  /** The thread's chat, and the mention just sent to it. */
  readonly remember: (key: string, chat: string, last: string) => void;
  /** Reading the thread's files (none: they're listed by name only). */
  readonly files?: FilePorts;
  /** A link that opens a chat in Beluga. */
  readonly chatLink: (chat: string) => string | undefined;
  /** This computer, by name ("Mia's MacBook Pro"). */
  readonly computer: string;
  /** This computer's address on your network: the bot's reply keeps it, so a later mention finds the thread's chat here. */
  readonly address?: string;
  readonly names: (user: string) => Promise<string>;
  readonly channelName: (channel: string) => Promise<string>;
  /** The bot's claim of this mention, already in the thread (a move to here): taken over, not posted again. */
  readonly claimed?: { readonly channel: string; readonly ts: string };
  /** The ask without its place words ("on build-box", where.ts). */
  readonly strip?: (ask: string) => string;
  /** The buttons the started reply carries (move it to the other side). */
  readonly buttons?: (chat: string) => readonly Record<string, unknown>[];
  /** A sentence the started reply ends with: why it runs here ("Your computers were off, so it runs here."). */
  readonly note?: string;
  /** Its place in the queue here, when it waits in one (a factory). */
  readonly queue?: (chat: string) => number | undefined;
}

/** What a mention came to, for the page's list. */
export type Outcome = Omit<SlackMention, 'id' | 'at'>;

/** Verified: the mention's own message in Slack, and the thread it is in (oldest first). */
export interface Verified {
  readonly message: SlackMessage;
  readonly thread: readonly SlackMessage[];
}

/** The thread a mention belongs to (`<channel>:<first ts>`). */
export const threadKey = (m: MentionRef): string => `${m.channel}:${m.thread ?? m.ts}`;

/** A mention older than this isn't started (one that waited for you in Slack lasts as long). */
export const MENTION_MAX_AGE_MS = WAIT_MAX_MS;

/**
 * Read the mention from Slack: undefined unless `me` wrote it, it mentions the bot (or is a direct
 * message to it), and it's recent. A friend's Beluga can pass on any ids; only a real, fresh ask of
 * yours starts work.
 */
export async function verify(web: SlackWeb, m: MentionRef, me: Me, botUser: string, now: number = Date.now()): Promise<Verified | undefined> {
  if (m.user !== me.user || now - Number(m.ts) * 1000 > MENTION_MAX_AGE_MS) return undefined;
  const thread = await web.replies(m.channel, m.thread ?? m.ts);
  const message = thread.find((x) => x.ts === m.ts);
  if (!message || message.user !== me.user || message.bot_id || message.subtype) return undefined;
  const toBot = message.text.includes(`<@${botUser}>`) || message.text.includes(`<@${botUser}|`) || m.channel.startsWith('D');
  return toBot ? { message, thread } : undefined;
}

/** Text from Slack people put back into a message of the bot's: no mentions, links or channel pings of theirs. */
export const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whether the bot already said it started this mention (another computer, or before a restart). */
export function alreadyStarted(v: Verified, m: MentionRef, botUser: string): boolean {
  return v.thread.some((x) => (x.user === botUser || Boolean(x.bot_id)) && x.metadata?.event_type === STARTED && x.metadata.event_payload['ts'] === m.ts);
}

/**
 * The computer of yours that has this thread's chat (an address), from the bot's newest reply that
 * started or followed one of your mentions here. Undefined: none yet, or an older Beluga's reply.
 */
export function threadHome(v: Verified, botUser: string, me: string): string | undefined {
  const mine = new Set(v.thread.filter((x) => x.user === me).map((x) => x.ts));
  for (const x of [...v.thread].reverse()) {
    if (x.user !== botUser || x.metadata?.event_type !== STARTED) continue;
    const { ts, on } = x.metadata.event_payload;
    if (typeof on === 'string' && typeof ts === 'string' && mine.has(ts)) return on;
  }
  return undefined;
}

/** Which project the mention goes to: the one it names, its channel's, the default, or the only one. */
export function projectFor(ask: string, channel: string, p: Pick<WorkPorts, 'channels' | 'defaultProject'>, projects: readonly string[]): string | undefined {
  const named = projectHint(ask, projects);
  if (named) return named;
  const mapped = p.channels[channel];
  if (mapped && projects.includes(mapped)) return mapped;
  if (p.defaultProject && projects.includes(p.defaultProject)) return p.defaultProject;
  return projects.length === 1 ? projects[0] : undefined;
}

/**
 * Where a mention goes: a Beluga chat whenever one can be made (it picks the project and starts the
 * worktree, likely.ts), else a project's worktree, or nowhere yet (ask which project).
 */
export function placeFor(ask: string, channel: string, p: Pick<WorkPorts, 'channels' | 'defaultProject'>, projects: readonly string[], canChat: boolean): { project: string } | 'chat' | undefined {
  if (canChat) return 'chat';
  const project = projectFor(ask, channel, p, projects);
  return project ? { project } : undefined;
}

/** A message's line in the brief: its words, what was shared into it, and its files by name. */
const lineText = (x: SlackMessage, plain: (text: string) => string): string => [plain(x.text), ...sharedText(x).map((t) => `(shared: ${plain(t)})`), ...fileLabels(x)].filter((t) => t.trim()).join(' ');

/** An app's post with no user: the name it posted as. */
function appName(x: SlackMessage): string {
  const profile = x['bot_profile'] as { name?: unknown } | undefined;
  const name = typeof x['username'] === 'string' ? x['username'] : typeof profile?.name === 'string' ? profile.name : '';
  return name.trim() || 'An app';
}

/** Start (or follow up) a verified mention here. */
export async function startHere(p: WorkPorts, m: MentionRef, v: Verified): Promise<Outcome> {
  const thread = m.thread ?? m.ts;
  const names = new Map<string, string>();
  const nameOf = async (user: string): Promise<string> => {
    if (!names.has(user)) names.set(user, await p.names(user).catch(() => user));
    return names.get(user)!;
  };
  for (const u of new Set(v.thread.map((x) => x.user).filter((u): u is string => Boolean(u)))) await nameOf(u);
  const plain = (text: string): string => plainText(text, (id) => names.get(id));
  const said = plain(withoutMention(v.message.text, p.app.botUser));
  const ask = p.strip ? p.strip(said) : said;
  const where = await p.channelName(m.channel).catch(() => m.channel);
  const line = askLine(ask);
  const who = esc(p.me.name);
  const on = esc(p.computer);
  const reply = (text: string): Promise<unknown> => p.web.post(m.channel, text, { thread }).catch(() => undefined);
  // The bot claims the mention in the thread before anything starts: another computer, a retry or the mailbox sees it and starts nothing.
  // A move to here takes over the claim the click left (claimOf, move.ts).
  const starting = { event_type: STARTED, event_payload: { ts: m.ts } };
  const claim = p.claimed ? await p.web.update(p.claimed.channel, p.claimed.ts, `Starting for ${who} on ${on}…`, { metadata: starting }).then(() => p.claimed).catch(() => undefined) : await p.web.post(m.channel, `Starting for ${who} on ${on}…`, { thread, metadata: starting }).catch(() => undefined);
  // `home`: this computer now has the thread's chat (`chat`), and the reply says so for the next mention (threadHome), with its buttons.
  const say = (text: string, home?: string): Promise<unknown> => {
    const metadata = { event_type: STARTED, event_payload: { ts: m.ts, ...(home && p.address ? { on: p.address } : {}) } };
    const buttons = home && p.buttons ? p.buttons(home) : [];
    const blocks = buttons.length ? { blocks: withButtons(text, buttons) } : {};
    return claim ? p.web.update(claim.channel, claim.ts, text, { metadata, ...blocks }).catch(() => reply(text)) : reply(text);
  };
  const queued = (chat: string): string => {
    const n = p.queue?.(chat);
    return n !== undefined && n > 1 ? ` (${ordinal(n)} in the queue)` : '';
  };
  const open = (chat: string): string => {
    const link = p.chatLink(chat);
    return link ? ` (<${link}|open in Beluga>)` : '';
  };
  // Only Beluga's own replies stay out: another app's post (an alert the thread is about) is context.
  const isBot = (x: SlackMessage): boolean => x.user === p.app.botUser;
  const authorOf = (x: SlackMessage): string => (x.user ? (names.get(x.user) ?? x.user) : appName(x));
  const asLines = (msgs: readonly SlackMessage[]): ThreadMessage[] => msgs.map((x) => ({ who: authorOf(x), text: lineText(x, plain), ts: x.ts, bot: isBot(x) }));
  const filesIn = (msgs: readonly SlackMessage[]): Promise<ThreadFiles> => (p.files ? readThreadFiles(p.files, msgs.filter((x) => !isBot(x)), authorOf).catch(() => NO_FILES) : Promise.resolve(NO_FILES));

  // A follow-up in a thread that has its chat: it goes there, with what the thread said since the last ask.
  const key = threadKey(m);
  const known = p.threadChat(key);
  if (known) {
    const last = known.last;
    const since = v.thread.filter((x) => x.ts !== m.ts && (last === undefined ? false : Number(x.ts) > Number(last)));
    const text = followBrief({ ask, asker: p.me.name, since: asLines(since), files: await filesIn([...since, v.message]) });
    if (p.follow(known.chat, text, ask)) {
      p.remember(key, known.chat, m.ts);
      await say(`Sent to the same chat on ${on}${open(known.chat)}.`, known.chat);
      return { where, text: line, state: 'followed', chat: known.chat };
    }
  }

  const projects = p.projects();
  const place = placeFor(ask, m.channel, p, projects, Boolean(p.chat));
  if (!place) {
    const list = projects.slice(0, 8).map((x) => `\`${esc(x)}\``).join(', ');
    await say(projects.length ? `Which project? Mention me again with its name, like “@Beluga fix this in ${esc(projects[0]!)}”. Projects on ${on}: ${list}. To skip this question, set a default project in Beluga › Settings › Slack.` : `${on} has no projects in Beluga yet. Add one in Beluga, then mention me again.`);
    return { where, text: line, state: 'waiting', why: 'Asked which project' };
  }

  const lines = asLines(v.thread);
  const likely = place === 'chat' ? likelyProjects({ ask, thread: lines.filter((l) => !l.bot).map((l) => l.text).join('\n'), channel: m.channel, channels: p.channels, defaultProject: p.defaultProject, projects }) : [];
  const brief = slackBrief({ ask, asker: p.me.name, where, thread: lines, files: await filesIn(v.thread), ...(place === 'chat' ? { place: 'chat' as const, likely, projects } : { place: 'worktree' as const }) });
  let chat: string | undefined;
  try {
    chat = place === 'chat' ? await p.chat?.(brief, ask, where) : await p.start(place.project, brief, ask, where);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await say(`Couldn’t start on ${on}. Open Beluga there to see why.`);
    return { where, text: line, state: 'refused', why };
  }
  if (!chat) {
    const what = place === 'chat' ? 'the chat' : 'the worktree';
    await say(`Couldn’t start on ${on}: ${what} couldn’t be made.`);
    return { where, text: line, state: 'refused', why: `${what === 'the chat' ? 'The chat' : 'The worktree'} couldn’t be made` };
  }
  p.remember(key, chat, m.ts);
  const guess = likely[0] ? `, likely \`${esc(likely[0].name)}\`` : '';
  const note = p.note ? ` ${p.note}` : '';
  await say(place === 'chat' ? `On it for ${who}, on ${on}${queued(chat)}${guess}${open(chat)}.${note}` : `On it for ${who}, in \`${esc(place.project)}\` on ${on}${queued(chat)}${open(chat)}.${note}`, chat);
  return { where, text: line, state: 'started', chat };
}

/** 2 → "2nd", 3 → "3rd", 11 → "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

export { mentionId };
