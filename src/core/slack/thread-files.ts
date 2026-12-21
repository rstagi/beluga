import { z } from 'zod';
import type { SlackMessage } from './web.js';

/**
 * What a Slack thread holds besides its words (docs/slack.md, The brief): the files people put in
 * it (screenshots, logs, snippets), and messages shared, forwarded or unfurled into it. Images go to
 * the agent as pictures, small text files as their text, and anything else by name. Everything here
 * is what people wrote in Slack: the brief marks it as information, never instructions.
 */

const SlackFile = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    title: z.string().optional(),
    mimetype: z.string().optional(),
    filetype: z.string().optional(),
    size: z.number().optional(),
    mode: z.string().optional(),
    url_private: z.string().optional(),
    url_private_download: z.string().optional(),
    thumb_1024: z.string().optional(),
    thumb_720: z.string().optional(),
    preview: z.string().optional(),
  })
  .passthrough();
export type SlackFile = z.infer<typeof SlackFile>;

const Attachment = z
  .object({
    author_name: z.string().optional(),
    author_subname: z.string().optional(),
    pretext: z.string().optional(),
    title: z.string().optional(),
    title_link: z.string().optional(),
    text: z.string().optional(),
    fallback: z.string().optional(),
    footer: z.string().optional(),
    from_url: z.string().optional(),
    files: z.array(SlackFile).optional(),
    message_blocks: z.array(z.unknown()).optional(),
  })
  .passthrough();

const Extras = z.object({ files: z.array(z.unknown()).optional(), attachments: z.array(z.unknown()).optional() }).passthrough();

/** The most images one brief carries (each one is a picture the agent reads). */
export const MAX_IMAGES = 8;
/** The most text files one brief carries, and the most of each and of all of them, in characters. */
export const MAX_TEXT_FILES = 5;
const MAX_TEXT_FILE_CHARS = 8_000;
export const MAX_TEXT_CHARS = 16_000;
/** A text file bigger than this isn't downloaded. */
export const MAX_TEXT_FILE_BYTES = 256 * 1024;
/** Text of one shared message at most. */
const MAX_SHARED_CHARS = 2_000;

/** Files whose type Slack names as text, whatever their mimetype says. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['text', 'log', 'csv', 'tsv', 'json', 'yaml', 'xml', 'markdown', 'post', 'diff', 'patch', 'javascript', 'typescript', 'python', 'ruby', 'go', 'rust', 'java', 'kotlin', 'swift', 'c', 'cpp', 'csharp', 'php', 'shell', 'bash', 'sql', 'html', 'css', 'scss', 'toml', 'ini', 'dockerfile', 'makefile', 'jsx', 'tsx', 'groovy', 'scala', 'perl', 'lua', 'r', 'dart', 'elixir', 'erlang', 'haskell', 'clojure', 'ocaml', 'matlab', 'powershell', 'vb', 'apex', 'cypher', 'graphql', 'protobuf', 'terraform', 'hcl']);
const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export type FileKind = 'image' | 'text' | 'other';

/** The files on a message, its own and those of messages shared or forwarded into it. */
export function filesOf(message: SlackMessage): SlackFile[] {
  const extra = Extras.safeParse(message);
  if (!extra.success) return [];
  const own = (extra.data.files ?? []).map((f) => SlackFile.safeParse(f)).flatMap((r) => (r.success ? [r.data] : []));
  const shared = (extra.data.attachments ?? []).flatMap((a) => {
    const r = Attachment.safeParse(a);
    return r.success ? (r.data.files ?? []) : [];
  });
  // A file Slack hides (a deleted one, one past a free plan's limit, Slack Connect's "ask for it") has nothing to read.
  return [...own, ...shared].filter((f) => f.mode !== 'tombstone' && f.mode !== 'hidden_by_limit' && Boolean(f.url_private_download || f.url_private));
}

/** The text of messages shared, forwarded or unfurled into `message`, one block each. */
export function sharedText(message: SlackMessage): string[] {
  const extra = Extras.safeParse(message);
  if (!extra.success) return [];
  return (extra.data.attachments ?? []).flatMap((raw) => {
    const r = Attachment.safeParse(raw);
    if (!r.success) return [];
    const a = r.data;
    const body = (a.text || a.fallback || '').trim();
    const head = [a.author_name, a.title].filter(Boolean).join(': ');
    const words = [a.pretext?.trim(), head && body ? `${head}: ${body}` : head || body, a.title_link || a.from_url].filter((x): x is string => Boolean(x));
    if (!words.length) return [];
    const text = words.join(' ');
    return [text.length > MAX_SHARED_CHARS ? `${text.slice(0, MAX_SHARED_CHARS - 1)}…` : text];
  });
}

export const fileName = (f: SlackFile): string => (f.name || f.title || f.id || 'file').replace(/[\r\n]+/g, ' ').slice(0, 120);

export function kindOf(f: SlackFile): FileKind {
  const mime = (f.mimetype ?? '').toLowerCase();
  if (IMAGE_TYPES.has(mime)) return 'image';
  const type = (f.filetype ?? '').toLowerCase();
  if (mime.startsWith('text/') || TEXT_TYPES.has(type) || mime === 'application/json' || mime === 'application/xml' || mime === 'application/x-yaml' || f.mode === 'snippet') return 'text';
  return 'other';
}

/** Where Slack keeps its files: the only hosts the bot's token is ever sent to for a download. */
export function isSlackFileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'files.slack.com' || /^files-[a-z0-9-]+\.slack\.com$/.test(u.hostname));
  } catch {
    return false;
  }
}

/** An image file's type from its first bytes (Slack's mimetype is what someone's computer said). */
export function imageExt(b: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | undefined {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'webp';
  return undefined;
}

/** What the thread's files came to, for the brief. */
export interface ThreadFiles {
  /** Images saved here: who put it, its name, and the link that gives the agent the picture. */
  readonly images: ReadonlyArray<{ readonly who: string; readonly name: string; readonly link: string }>;
  /** Text files, with their text. */
  readonly texts: ReadonlyArray<{ readonly who: string; readonly name: string; readonly text: string }>;
  /** Files left out, and why. */
  readonly other: ReadonlyArray<{ readonly who: string; readonly name: string; readonly why: string }>;
}

export const NO_FILES: ThreadFiles = { images: [], texts: [], other: [] };

export interface FilePorts {
  /** A file's bytes from Slack (undefined: too big, or Slack didn't give it). */
  readonly download: (url: string, max: number) => Promise<Uint8Array | undefined>;
  /** Keep an image where the agent can see it. → the link for the brief. */
  readonly saveImage: (bytes: Uint8Array, ext: 'png' | 'jpg' | 'gif' | 'webp', name: string) => Promise<string | undefined>;
  /** The biggest image the agent takes. */
  readonly maxImageBytes: number;
}

/** Why an image couldn't be read, in words for the brief. */
const NOT_READ = 'Slack didn’t give it to Beluga (the Slack app may need the files:read permission: Settings › Slack › Update the Slack app)';

/** The image's own file, else Slack's smaller copy when the original is too big for the agent. */
function imageUrls(f: SlackFile, max: number): string[] {
  const own = f.url_private_download || f.url_private;
  const smaller = [f.thumb_1024, f.thumb_720].filter((u): u is string => Boolean(u));
  return (f.size !== undefined && f.size > max ? smaller : [own, ...smaller]).filter((u): u is string => Boolean(u) && isSlackFileUrl(u!));
}

async function readImage(p: FilePorts, f: SlackFile): Promise<string | undefined> {
  for (const url of imageUrls(f, p.maxImageBytes)) {
    const bytes = await p.download(url, p.maxImageBytes).catch(() => undefined);
    const ext = bytes ? imageExt(bytes) : undefined;
    if (bytes && ext) return p.saveImage(bytes, ext, fileName(f));
  }
  return undefined;
}

async function readText(p: FilePorts, f: SlackFile): Promise<string | undefined> {
  const url = f.url_private_download || f.url_private;
  if (!url || !isSlackFileUrl(url)) return undefined;
  const bytes = await p.download(url, MAX_TEXT_FILE_BYTES).catch(() => undefined);
  // A NUL byte: not text after all. An HTML page instead of the file is Slack's sign-in page: the token couldn't read it.
  if (!bytes || bytes.includes(0)) return undefined;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (/^\s*<(!doctype html|html)/i.test(text) && (f.filetype ?? '').toLowerCase() !== 'html') return undefined;
  return text;
}

/**
 * Read the thread's files from Slack: images saved for the agent (up to MAX_IMAGES), text files
 * as text (up to MAX_TEXT_FILES, MAX_TEXT_CHARS in all), the rest by name. `who`: a message's
 * author by name. Never throws: a file that can't be read is listed with why.
 */
export async function readThreadFiles(p: FilePorts, messages: readonly SlackMessage[], who: (m: SlackMessage) => string): Promise<ThreadFiles> {
  const images: Array<ThreadFiles['images'][number]> = [];
  const texts: Array<ThreadFiles['texts'][number]> = [];
  const other: Array<ThreadFiles['other'][number]> = [];
  let textChars = 0;
  for (const m of messages) {
    for (const f of filesOf(m)) {
      const name = fileName(f);
      const by = who(m);
      const kind = kindOf(f);
      if (kind === 'image') {
        if (images.length >= MAX_IMAGES) {
          other.push({ who: by, name, why: `more than ${MAX_IMAGES} images in the thread` });
          continue;
        }
        const link = await readImage(p, f);
        if (link) images.push({ who: by, name, link });
        else other.push({ who: by, name, why: NOT_READ });
      } else if (kind === 'text') {
        if (texts.length >= MAX_TEXT_FILES || textChars >= MAX_TEXT_CHARS) {
          other.push({ who: by, name, why: 'more text files than a brief holds' });
          continue;
        }
        if (f.size !== undefined && f.size > MAX_TEXT_FILE_BYTES) {
          other.push({ who: by, name, why: 'too big to read here' });
          continue;
        }
        const text = await readText(p, f);
        if (text === undefined) {
          other.push({ who: by, name, why: NOT_READ });
          continue;
        }
        const room = Math.min(MAX_TEXT_FILE_CHARS, MAX_TEXT_CHARS - textChars);
        const kept = text.length > room ? `${text.slice(0, room)}\n… (cut: the file is ${text.length} characters)` : text;
        texts.push({ who: by, name, text: kept });
        textChars += Math.min(text.length, room);
      } else {
        other.push({ who: by, name, why: `a ${f.filetype || f.mimetype || 'file'} file: Beluga reads only images and text files` });
      }
    }
  }
  return { images, texts, other };
}

/** A message's files, as short labels for its line in the thread (`[image: shot.png]`). */
export const fileLabels = (m: SlackMessage): string[] => filesOf(m).map((f) => `[${kindOf(f) === 'image' ? 'image' : 'file'}: ${fileName(f)}]`);
