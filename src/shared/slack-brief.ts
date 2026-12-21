/**
 * A Slack brief read back for the screen (src/core/slack/brief.ts writes it). The brief is the
 * agent's prompt, with tags and a safety note for the agent; people see it as a card instead: who
 * asked and where, the thread post by post (who wrote each, what was shared into it, its photos and
 * files), and a link. Pure and browser-safe.
 */

export type SlackFileKind = 'image' | 'text' | 'other';

export interface SlackBriefFile {
  readonly who: string;
  readonly name: string;
  readonly kind: SlackFileKind;
  /** An image Beluga saved (`klaud-attachment:…`). */
  readonly href?: string;
}

export interface SlackBriefLine {
  /** Who wrote it. Absent: a note such as "3 earlier messages left out". */
  readonly who?: string;
  readonly text: string;
  /** Messages shared, forwarded or unfurled into it. */
  readonly shared: readonly string[];
  /** Its photos and files. */
  readonly files: readonly SlackBriefFile[];
  /** The post that asked Beluga. */
  readonly asked: boolean;
}

export interface SlackBriefView {
  readonly asker: string;
  /** `#bugs`, or a DM. Absent on a follow-up. */
  readonly where?: string;
  readonly ask: string;
  readonly thread: readonly SlackBriefLine[];
  /** Files the brief lists that no post in the thread names. */
  readonly files: readonly SlackBriefFile[];
  readonly link?: string;
  /** A later mention in a thread that already has this chat. */
  readonly followUp: boolean;
}

const FIRST = /^(.{1,80}?) asked you in Slack \(([^)\n]{1,120})\): ([^\n]*)$/;
const FOLLOW = /^(.{1,80}?) in Slack: ([^\n]*)$/;
/** A thread line's author: a short name before ": ". Anything else continues the message above. */
const AUTHOR = /^([^:\n]{1,60}): (.*)$/;
const GAP = /^\((\d+ earlier messages? left out)\)$/;
const LABEL = /\s?\[(image|file): ([^\]\n]+)\]/g;
const SHARED = ' (shared: ';
const IMAGE = /^(.+?)'s image (.+?): \[[^\]\n]*\]\((\S+)\)$/;
const TEXT_FILE = /^--- (.+?)'s file (.+?) ---$/;
const OTHER_FILE = /^(.+?)'s file (.+?): not read \(/;

/** The lines between `<tag ...>` and `</tag>`, or none. */
function section(lines: readonly string[], tag: string): string[] {
  const start = lines.findIndex((l) => l === `<${tag}>` || l.startsWith(`<${tag}> `));
  if (start < 0) return [];
  const end = lines.indexOf(`</${tag}>`, start + 1);
  return end < 0 ? [] : lines.slice(start + 1, end);
}

interface RawLine {
  readonly who?: string;
  readonly text: string;
}

function rawThread(raw: readonly string[]): RawLine[] {
  const seen = new Set<string>();
  return raw.reduce<RawLine[]>((out, line) => {
    const gap = GAP.exec(line);
    if (gap) return [...out, { text: gap[1]! }];
    const m = AUTHOR.exec(line);
    // "see: the log" inside a message isn't an author: one is the first line, a name already seen, or a capitalised name.
    if (m && (!out.length || seen.has(m[1]!) || /^[\p{Lu}\d]/u.test(m[1]!))) {
      seen.add(m[1]!);
      return [...out, { who: m[1]!, text: m[2]! }];
    }
    const last = out[out.length - 1];
    // A message that runs over more than one line.
    return last?.who ? [...out.slice(0, -1), { ...last, text: `${last.text}\n${line}` }] : out;
  }, []);
}

function fileLines(raw: readonly string[]): SlackBriefFile[] {
  const files: SlackBriefFile[] = [];
  let inText = '';
  for (const line of raw) {
    if (inText) {
      if (line === `--- end of ${inText} ---`) inText = '';
      continue;
    }
    const text = TEXT_FILE.exec(line);
    if (text) {
      files.push({ who: text[1]!, name: text[2]!, kind: 'text' });
      inText = text[2]!;
      continue;
    }
    const image = IMAGE.exec(line);
    if (image) files.push({ who: image[1]!, name: image[2]!, kind: 'image', href: image[3]! });
    else {
      const other = OTHER_FILE.exec(line);
      if (other) files.push({ who: other[1]!, name: other[2]!, kind: 'other' });
    }
  }
  return files;
}

/** Words without @mentions or extra spaces, to find the post an ask came from. */
const bare = (text: string): string => text.replace(/@[\w.-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** A thread line as a post: its words, what was shared into it, and its files (matched to what the brief saved). */
function post(line: RawLine, saved: readonly SlackBriefFile[]): SlackBriefLine {
  if (!line.who) return { text: line.text, shared: [], files: [], asked: false };
  const who = line.who;
  const files = [...line.text.matchAll(LABEL)].map((m): SlackBriefFile => {
    const name = m[2]!.trim();
    const found = saved.find((f) => f.who === who && f.name === name) ?? saved.find((f) => f.name === name);
    return found ?? { who, name, kind: m[1] === 'image' ? 'image' : 'other' };
  });
  const [words = '', ...shared] = line.text.replace(LABEL, '').split(SHARED);
  return { who, text: words.trim(), shared: shared.map((x) => x.replace(/\)\s*$/, '').trim()).filter(Boolean), files, asked: false };
}

/** Marks the asker's last post whose words hold the ask. */
function markAsked(thread: readonly SlackBriefLine[], asker: string, ask: string): SlackBriefLine[] {
  const want = bare(ask);
  let at = -1;
  if (want) thread.forEach((l, i) => (l.who === asker && bare(l.text).includes(want) ? (at = i) : undefined));
  return thread.map((l, i) => (i === at ? { ...l, asked: true } : l));
}

const same = (a: SlackBriefFile, b: SlackBriefFile): boolean => a.who === b.who && a.name === b.name;

/** The brief as a card, or undefined when `text` isn't one. */
export function parseSlackBrief(text: string): SlackBriefView | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const head = lines[0] ?? '';
  const first = FIRST.exec(head);
  const follow = first ? undefined : FOLLOW.exec(head);
  if (!first && !follow) return undefined;
  const saved = fileLines(section(lines, 'slack_files'));
  const asker = (first ?? follow)![1]!;
  const rawAsk = first ? first[3]! : follow![2]!;
  const ask = rawAsk.startsWith('(no words:') ? '' : rawAsk;
  const thread = markAsked(rawThread(section(lines, 'slack_thread')).map((l) => post(l, saved)), asker, ask);
  // A follow-up of words alone is one line; one with more carries the note for the agent.
  if (follow && lines.length > 1 && !thread.length && !saved.length) return undefined;
  const link = lines.find((l) => l.startsWith('Thread: https://'))?.slice('Thread: '.length).trim();
  const named = thread.flatMap((l) => l.files);
  return {
    asker,
    ...(first ? { where: first[2]! } : {}),
    ask,
    thread,
    files: saved.filter((f) => !named.some((n) => same(n, f))),
    ...(link ? { link } : {}),
    followUp: !first,
  };
}
