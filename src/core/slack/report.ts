/**
 * What a chat started from Slack says back in its thread (docs/slack.md). The thread stays quiet:
 * one short summary when the first ask's work is done, then only what the chat's owner agrees to
 * in Beluga (or what a later mention asked for in words). Browser-safe.
 */
import type { LogItem, MergedMark, ShippedMark } from '../store.js';
import type { SlackMsg } from './reactions.js';

/** A reply in the thread is a short summary: the rest stays behind the link. */
export const SLACK_ANSWER_MAX = 700;

/** A Slack ask whose run ended: the message it answers, whether it was the chat's first, and whether it asked for a reply. */
export interface SlackAskEnd {
  readonly msg: SlackMsg;
  readonly first: boolean;
  readonly wantsReply: boolean;
}

/**
 * The runs asked from Slack, and the message each answers: a follow-up's run (by its request id),
 * and a new chat's first run (its brief). A turn you ask in Beluga isn't one of them.
 */
export class SlackTurns {
  private readonly ids = new Map<string, { readonly msg: SlackMsg; readonly wantsReply: boolean }>();
  private readonly firsts = new Map<string, SlackMsg>();
  /** Each chat's Slack ask that hasn't ended yet: an approval or a question in it is that ask's. */
  private readonly open = new Map<string, SlackMsg>();
  /** A chat's first ask whose run ended while threads it started still worked: its summary waits for them. */
  private readonly waiting = new Map<string, SlackMsg>();
  constructor(private readonly keep: number) {}

  /** A follow-up from Slack (`msg`) was asked in `chat` as run `id`; `wantsReply`: it asked for an answer in the thread. */
  asked(chat: string, id: string, msg: SlackMsg, wantsReply = false): void {
    trimmed(this.ids, this.keep).set(id, { msg, wantsReply });
    trimmed(this.open, this.keep).set(chat, msg);
  }

  /** A chat was started from Slack (`msg`): its first run to end is that ask. */
  started(chat: string, msg: SlackMsg): void {
    trimmed(this.firsts, this.keep).set(chat, msg);
    trimmed(this.open, this.keep).set(chat, msg);
  }

  /** The Slack ask `chat` is working on now, if any. */
  current(chat: string): SlackMsg | undefined {
    return this.open.get(chat) ?? this.waiting.get(chat);
  }

  /** Run `id` in `chat` ended. → the Slack ask it answered (each answers once), or undefined. */
  ended(chat: string, id: string): SlackAskEnd | undefined {
    const follow = this.ids.get(id);
    const msg = follow?.msg ?? this.firsts.get(chat);
    if (!msg) return undefined;
    if (follow) this.ids.delete(id);
    else this.firsts.delete(chat);
    if (this.open.get(chat) === msg) this.open.delete(chat);
    return { msg, first: !follow, wantsReply: follow?.wantsReply ?? true };
  }

  /** The first ask's summary waits until the chat's threads are done. */
  wait(chat: string, msg: SlackMsg): void {
    trimmed(this.waiting, this.keep).set(chat, msg);
  }

  /** The first ask still waiting for its summary in `chat`, taken (once). */
  takeWaiting(chat: string): SlackMsg | undefined {
    const msg = this.waiting.get(chat);
    this.waiting.delete(chat);
    return msg;
  }

  /** Whether `chat` (or, with none, any chat) has a first ask waiting for its summary. */
  isWaiting(chat?: string): boolean {
    return chat === undefined ? this.waiting.size > 0 : this.waiting.has(chat);
  }
}

/** Words in a later mention that ask for the answer in the thread ("reply here", "let me know", "report back"). */
const ASKS_REPLY = /\b(reply|answer|respond|post|write)\b[^.?!\n]{0,20}\b(here|back|in (this|the) thread|in slack)\b|\b(let (me|us) know|report back|tell (me|us)|update (me|us|here|the thread)|keep (me|us) posted|ping (me|us))\b/i;

/** Whether a later mention from Slack asks for its answer in the thread. */
export const asksForReply = (text: string): boolean => ASKS_REPLY.test(text);

/** A remembered map with room for one more (the oldest goes first). */
function trimmed<K, V>(map: Map<K, V>, keep: number): Map<K, V> {
  while (map.size >= keep) map.delete(map.keys().next().value!);
  return map;
}

/** What Claude said last in the run (its card's text), else the event's own text. */
export function answerOf(log: readonly LogItem[], chat: string, requestId: string, fallback: string): string {
  const card = log.find((l) => l.type === 'agent' && l.channel === chat && l.requestId === requestId);
  return (card?.type === 'agent' && card.text.trim()) || fallback;
}

/** Markdown from Claude as Slack mrkdwn: bold, links, headings and fences Slack draws. */
export function toMrkdwn(markdown: string): string {
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part.replace(/^```[^\n]*\n/, '```\n');
      return part
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>');
    })
    .join('');
}

/** The reply for a run's end: Claude's answer (cut short) and the chat's link, or why it stopped. */
export function endReply(event: 'done' | 'error', answer: string, link?: string): string {
  const open = link ? `<${link}|Open in Beluga>` : 'Open the chat in Beluga';
  if (event === 'error') return `Stopped with an error. ${open} to see why.`;
  const text = answer.trim();
  if (!text) return `Done. ${open} to see what changed.`;
  if (text.length <= SLACK_ANSWER_MAX) return toMrkdwn(text);
  const head = text.slice(0, SLACK_ANSWER_MAX).replace(/\s+\S*$/, '');
  // A code block cut in two is closed, so the link after it isn't drawn as code.
  const closed = (head.match(/```/g) ?? []).length % 2 === 1 ? `${head}\n\`\`\`` : `${head}…`;
  return `${toMrkdwn(closed)}\n\n${open} for the rest.`;
}

/** What the summary reads at most, newest kept. */
const TRANSCRIPT_MAX = 16_000;

/**
 * A copy of a chat's work, as a model reads it for the Slack summary: each turn's ask and answer,
 * oldest first, across the chat and its threads (`channels`). Taken when the work ends, so a chat
 * deleted after Send still gets its summary.
 */
export function chatTranscript(log: readonly LogItem[], channels: ReadonlySet<string>): string {
  const parts: string[] = [];
  for (const l of log) {
    if (l.type !== 'agent' || !channels.has(l.channel)) continue;
    if (l.prompt?.trim()) parts.push(`You: ${l.prompt.trim()}`);
    if (l.text.trim()) parts.push(`Claude: ${l.text.trim()}`);
  }
  return parts.join('\n\n').slice(-TRANSCRIPT_MAX);
}

/** A pull request opened or merged, as a line for the thread (undefined: neither). */
export function shipLine(mark: { readonly shipped?: ShippedMark; readonly merged?: MergedMark }): string | undefined {
  const pr = (n: number | undefined, url: string | undefined): string => (n === undefined ? 'the pull request' : url?.startsWith('https://') ? `<${url}|#${n}>` : `#${n}`);
  if (mark.merged) return `Merged into \`${esc(mark.merged.into)}\`${mark.merged.number === undefined ? '' : ` (${pr(mark.merged.number, mark.merged.url)})`}.`;
  if (mark.shipped) return `Opened pull request ${pr(mark.shipped.number, mark.shipped.url)} into \`${esc(mark.shipped.into)}\`.`;
  return undefined;
}

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/`/g, "'");
