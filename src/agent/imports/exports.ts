import { execFile } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { type ExportApp, type ImportedConversation, type ImportedMessage, msOf, titleOf } from './messages.js';

/**
 * Conversations from an AI app's data export (BLG-1597): the zip (or its conversations.json)
 * that claude.ai and ChatGPT send from their privacy settings, and Gemini's activity from Google
 * Takeout (My Activity › Gemini Apps, as JSON). Cloud chats live on the app's servers, so the
 * export is the one way they come to this computer. Reads only; zips are read with macOS's unzip.
 */

const run = promisify(execFile);

/** The most a conversations file may hold (a string can't be much bigger). */
const MAX_BYTES = 512 * 1024 * 1024;
/** Gemini's activity has no conversations: prompts this far apart start a new one. */
const GEMINI_GAP_MS = 30 * 60_000;

export interface ExportContents {
  readonly app: ExportApp;
  readonly conversations: readonly ImportedConversation[];
}

/** Said when a file isn't an export Beluga can read (shown as is). */
export class ExportError extends Error {}

// ------------------------------------------------------------------ claude.ai

interface ClaudeBlock {
  readonly type?: string;
  readonly text?: unknown;
  readonly name?: unknown;
}
interface ClaudeMessage {
  readonly sender?: string;
  readonly text?: unknown;
  readonly content?: readonly ClaudeBlock[];
  readonly created_at?: string;
}
interface ClaudeConversation {
  readonly uuid?: string;
  readonly name?: string;
  readonly created_at?: string;
  readonly updated_at?: string;
  readonly chat_messages?: readonly ClaudeMessage[];
}

function claudeMessage(m: ClaudeMessage): ImportedMessage | undefined {
  const blocks = Array.isArray(m.content) ? m.content : [];
  const texts = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string);
  const text = (texts.length ? texts.join('\n\n') : typeof m.text === 'string' ? m.text : '').trim();
  const steps = blocks.filter((b) => b.type === 'tool_use' && typeof b.name === 'string').map((b) => `Used ${b.name as string}`);
  const ts = msOf(m.created_at);
  if (m.sender === 'human') return text ? { role: 'user', text, ...(ts ? { ts } : {}) } : undefined;
  if (m.sender === 'assistant' && (text || steps.length)) return { role: 'assistant', text, ...(ts ? { ts } : {}), ...(steps.length ? { steps } : {}) };
  return undefined;
}

export function claudeConversations(data: readonly ClaudeConversation[]): ImportedConversation[] {
  return data.flatMap((c, i) => {
    const messages = (c.chat_messages ?? []).map(claudeMessage).filter((m): m is ImportedMessage => Boolean(m));
    if (!messages.length) return [];
    const createdAt = msOf(c.created_at);
    const lastModified = msOf(c.updated_at) ?? messages.at(-1)?.ts ?? createdAt ?? 0;
    return [{ id: c.uuid ?? `claude-${i}`, title: titleOf(c.name || messages[0]!.text.split('\n')[0]), lastModified, ...(createdAt ? { createdAt } : {}), messages }];
  });
}

// ------------------------------------------------------------------ ChatGPT

interface GptNode {
  readonly parent?: string | null;
  readonly message?: {
    readonly author?: { readonly role?: string; readonly name?: string | null };
    readonly content?: { readonly content_type?: string; readonly parts?: readonly unknown[]; readonly text?: unknown; readonly language?: unknown };
    readonly create_time?: number | null;
    readonly recipient?: string;
    readonly metadata?: { readonly is_visually_hidden_from_conversation?: boolean };
  } | null;
}
interface GptConversation {
  readonly id?: string;
  readonly conversation_id?: string;
  readonly title?: string;
  readonly create_time?: number;
  readonly update_time?: number;
  readonly current_node?: string;
  readonly mapping?: Readonly<Record<string, GptNode>>;
}

/** A ChatGPT message's words (text and code; images, thoughts and the rest left out). */
function gptText(content: NonNullable<NonNullable<GptNode['message']>['content']>): string {
  const type = content.content_type;
  if (type === 'text' || type === 'multimodal_text') return (content.parts ?? []).filter((p): p is string => typeof p === 'string').join('\n').trim();
  if (type === 'code' && typeof content.text === 'string') return `\`\`\`${typeof content.language === 'string' && content.language !== 'unknown' ? content.language : ''}\n${content.text}\n\`\`\``;
  return '';
}

/** The conversation as you last saw it: from its current message back to the first (edits made branches). */
function gptPath(c: GptConversation): GptNode[] {
  const mapping = c.mapping ?? {};
  const out: GptNode[] = [];
  const seen = new Set<string>();
  let at = c.current_node ?? Object.keys(mapping).at(-1);
  while (at && mapping[at] && !seen.has(at)) {
    seen.add(at);
    out.push(mapping[at]!);
    at = mapping[at]!.parent ?? undefined;
  }
  return out.reverse();
}

export function chatgptConversations(data: readonly GptConversation[]): ImportedConversation[] {
  return data.flatMap((c, i) => {
    const messages: ImportedMessage[] = [];
    let steps: string[] = [];
    for (const node of gptPath(c)) {
      const m = node.message;
      if (!m?.content || m.metadata?.is_visually_hidden_from_conversation) continue;
      const role = m.author?.role;
      const ts = msOf(m.create_time);
      if (role === 'tool') {
        steps.push(`Used ${m.author?.name || 'a tool'}`);
        continue;
      }
      // Calling a tool (search, code): a step, not an answer.
      if (role === 'assistant' && m.recipient && m.recipient !== 'all') continue;
      const text = gptText(m.content);
      if (role === 'user' && text) messages.push({ role: 'user', text, ...(ts ? { ts } : {}) });
      if (role === 'assistant' && (text || steps.length)) {
        messages.push({ role: 'assistant', text, ...(ts ? { ts } : {}), ...(steps.length ? { steps } : {}) });
        steps = [];
      }
    }
    if (!messages.length) return [];
    const createdAt = msOf(c.create_time);
    return [{ id: c.conversation_id ?? c.id ?? `chatgpt-${i}`, title: titleOf(c.title || messages[0]!.text.split('\n')[0]), lastModified: msOf(c.update_time) ?? messages.at(-1)?.ts ?? createdAt ?? 0, ...(createdAt ? { createdAt } : {}), messages }];
  });
}

// ------------------------------------------------------------------ Gemini (Google Takeout)

interface GeminiActivity {
  readonly header?: string;
  readonly title?: string;
  readonly time?: string;
  readonly products?: readonly string[];
  readonly safeHtmlItem?: ReadonlyArray<{ readonly html?: string }>;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Takeout's answer HTML as plain text, its paragraphs and list items on their own lines. */
export function htmlText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|li|tr|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (all, e: string) => {
      if (e.startsWith('#x') || e.startsWith('#X')) return String.fromCodePoint(parseInt(e.slice(2), 16));
      if (e.startsWith('#') && e !== '#39') return String.fromCodePoint(parseInt(e.slice(1), 10));
      return ENTITIES[e.toLowerCase()] ?? all;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const PROMPTED = /^Prompted\s+/;

export function geminiConversations(data: readonly GeminiActivity[]): ImportedConversation[] {
  const turns = data
    .filter((a) => typeof a.title === 'string' && PROMPTED.test(a.title) && msOf(a.time))
    .map((a) => ({ ts: msOf(a.time)!, prompt: a.title!.replace(PROMPTED, '').trim(), answer: htmlText((a.safeHtmlItem ?? []).map((h) => h.html ?? '').join('\n')) }))
    .sort((a, b) => a.ts - b.ts);
  const out: ImportedConversation[] = [];
  let group: typeof turns = [];
  const close = (): void => {
    if (!group.length) return;
    const messages = group.flatMap((t): ImportedMessage[] => [{ role: 'user', text: t.prompt, ts: t.ts }, ...(t.answer ? [{ role: 'assistant' as const, text: t.answer, ts: t.ts }] : [])]);
    out.push({ id: `gemini-${group[0]!.ts}`, title: titleOf(group[0]!.prompt.split('\n')[0]), createdAt: group[0]!.ts, lastModified: group.at(-1)!.ts, messages });
    group = [];
  };
  for (const t of turns) {
    if (group.length && t.ts - group.at(-1)!.ts > GEMINI_GAP_MS) close();
    group.push(t);
  }
  close();
  return out;
}

// ------------------------------------------------------------------ reading a file

/** Which app's export a parsed file is (undefined: none Beluga reads). */
export function exportAppOf(data: unknown): ExportApp | undefined {
  if (!Array.isArray(data)) return undefined;
  const first = data.find((x) => x && typeof x === 'object') as Record<string, unknown> | undefined;
  if (!first) return undefined;
  if ('chat_messages' in first) return 'claude';
  if ('mapping' in first) return 'chatgpt';
  if (data.some((x: GeminiActivity) => x?.header === 'Gemini Apps' || x?.products?.includes('Gemini Apps'))) return 'gemini';
  return undefined;
}

/** The conversations in parsed export data (newest first). */
export function conversationsIn(data: unknown): ExportContents {
  const app = exportAppOf(data);
  if (!app) throw new ExportError('That file isn’t an export from claude.ai, ChatGPT or Gemini');
  const list = data as never[];
  const conversations = app === 'claude' ? claudeConversations(list) : app === 'chatgpt' ? chatgptConversations(list) : geminiConversations(list);
  return { app, conversations: [...conversations].sort((a, b) => b.lastModified - a.lastModified) };
}

/** The files in an export that hold its conversations, by their path in it. */
const CONVERSATIONS = /(^|\/)conversations(-\d+)?\.json$/i;
const GEMINI_JSON = /(^|\/)Gemini Apps\/My ?Activity\.json$/i;
const GEMINI_HTML = /(^|\/)Gemini Apps\/My ?Activity\.html$/i;

/** Which of an export's files to read (several: ChatGPT splits a big export). */
export function pickExportEntries(names: readonly string[]): string[] {
  const convos = names.filter((n) => CONVERSATIONS.test(n));
  if (convos.length) return convos.sort();
  const gemini = names.filter((n) => GEMINI_JSON.test(n));
  if (gemini.length) return gemini;
  if (names.some((n) => GEMINI_HTML.test(n))) throw new ExportError('This Takeout has Gemini’s activity as HTML. Export it again with JSON picked as the format for My Activity.');
  throw new ExportError('No conversations in that export: pick the zip claude.ai, ChatGPT or Google Takeout sent you');
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ExportError('That file isn’t readable JSON');
  }
};

/** Every file of a folder, as paths inside it (an unzipped export). */
async function filesUnder(dir: string, depth = 4): Promise<string[]> {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) out.push(...(await filesUnder(path.join(dir, e.name), depth - 1)).map((f) => `${e.name}/${f}`));
    else if (e.isFile()) out.push(e.name);
  }
  return out;
}

async function unzipText(file: string, entry: string): Promise<string> {
  const { stdout } = await run('/usr/bin/unzip', ['-p', file, entry], { maxBuffer: MAX_BYTES, encoding: 'utf8', windowsHide: true }).catch((err: unknown) => {
    throw new ExportError((err as { code?: string }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'That export is too big to read' : 'That zip couldn’t be opened');
  });
  return stdout;
}

/** Parsed export data, put together from each of its conversation files. */
function joined(parts: readonly unknown[]): unknown {
  return parts.flatMap((p) => (Array.isArray(p) ? p : []));
}

/** What an export holds: a zip, a folder it was unzipped to, or its conversations file. */
async function readExportUncached(file: string): Promise<ExportContents> {
  const st = await stat(file).catch(() => undefined);
  if (!st) throw new ExportError('That file isn’t there any more');
  if (st.isDirectory()) {
    const entries = pickExportEntries(await filesUnder(file));
    return conversationsIn(joined(await Promise.all(entries.map(async (e) => parseJson(await readFile(path.join(file, e), 'utf8'))))));
  }
  if (/\.zip$/i.test(file)) {
    const { stdout } = await run('/usr/bin/unzip', ['-Z1', file], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }).catch(() => {
      throw new ExportError('That zip couldn’t be opened');
    });
    const entries = pickExportEntries(stdout.split('\n').map((l) => l.trim()).filter(Boolean));
    const parts: unknown[] = [];
    for (const e of entries) parts.push(parseJson(await unzipText(file, e)));
    return conversationsIn(joined(parts));
  }
  if (/\.html?$/i.test(file)) throw new ExportError('That’s Gemini’s activity as HTML. Export it again from Google Takeout with JSON picked as the format for My Activity.');
  if (st.size > MAX_BYTES) throw new ExportError('That export is too big to read');
  return conversationsIn(parseJson(await readFile(file, 'utf8')));
}

/** The last export read (the sheet lists it, then one of it is brought in). */
let last: { key: string; contents: Promise<ExportContents> } | undefined;

/** What an export holds (the same file read once while it doesn't change). */
export async function readExport(file: string): Promise<ExportContents> {
  const st = await stat(file).catch(() => undefined);
  const key = `${path.resolve(file)}:${st?.mtimeMs}:${st?.size}`;
  if (last?.key !== key) {
    const contents = readExportUncached(file);
    last = { key, contents };
    contents.catch(() => {
      if (last?.contents === contents) last = undefined;
    });
  }
  return last.contents;
}
