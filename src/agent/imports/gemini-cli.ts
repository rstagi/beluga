import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathVariants } from '../runtime/claude/claude-sessions.js';
import { isUnder } from '../../shared/path-inside.js';
import { type ImportedConversation, type ImportedMessage, msOf, titleOf } from './messages.js';

/**
 * Gemini CLI conversations on this computer (BLG-1597). Gemini CLI keeps each project's in
 * ~/.gemini/tmp/<project>/chats/session-<time>-<id>.json(l): <project> is a short name
 * (projects.json maps folders to it, and the folder's .project_root says which) or, in older
 * versions, the SHA-256 of the folder. A .jsonl holds records: the session's details, messages,
 * and changes to them ($rewindTo, $patch, $set). Reads only.
 */

export interface GeminiCliConversation {
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string;
  readonly lastModified: number;
  readonly createdAt?: number;
  readonly bytes: number;
  readonly file: string;
}

/** Where Gemini CLI keeps its data (GEMINI_CLI_HOME's .gemini, else ~/.gemini). */
export const geminiDataDir = (): string => path.join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini');

/** Files bigger than this aren't read (a chat file is text; this is far past any real one). */
const MAX_BYTES = 200 * 1024 * 1024;
const LIST_MAX = 300;

interface MessageRecord {
  readonly id?: string;
  readonly type?: string;
  readonly timestamp?: string;
  readonly content?: unknown;
  readonly displayContent?: unknown;
  readonly toolCalls?: ReadonlyArray<{ readonly name?: string; readonly displayName?: string }>;
}

interface Recording {
  sessionId?: string;
  startTime?: string;
  lastUpdated?: string;
  summary?: string;
  kind?: string;
  messages: MessageRecord[];
}

/** The text of a message's content: a string, or parts with text. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('');
  return '';
}

/** What Gemini CLI wraps around its own context in a user message. */
const MACHINE_BLOCK = /<(session_context|system-reminder)>[\s\S]*?(<\/\1>|$)/g;

const isMessage = (r: unknown): r is MessageRecord => typeof r === 'object' && r !== null && typeof (r as MessageRecord).id === 'string' && typeof (r as MessageRecord).type === 'string';

/** A chat file's records into one recording (pure: tests feed text). `.json` is one object; `.jsonl` a record a line. */
export function parseGeminiChat(text: string, jsonl: boolean): Recording | undefined {
  if (!jsonl) {
    try {
      const d = JSON.parse(text) as Partial<Recording>;
      return { ...d, messages: Array.isArray(d.messages) ? d.messages.filter(isMessage) : [] };
    } catch {
      return undefined;
    }
  }
  const rec: Recording = { messages: [] };
  const byId = new Map<string, MessageRecord>();
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof r.$rewindTo === 'string') {
      // That message and every one after it are gone.
      let gone = false;
      for (const id of [...byId.keys()]) {
        if (id === r.$rewindTo) gone = true;
        if (gone) byId.delete(id);
      }
      if (!gone) byId.clear();
      continue;
    }
    if (r.$patch && typeof r.$patch === 'object') {
      const patch = r.$patch as { id?: string; content?: unknown; updates?: Array<{ id?: string; content?: unknown }>; removeIds?: unknown[] };
      for (const u of [patch, ...(Array.isArray(patch.updates) ? patch.updates : [])]) {
        const was = typeof u.id === 'string' ? byId.get(u.id) : undefined;
        if (was && u.content !== undefined) byId.set(u.id!, { ...was, content: u.content });
      }
      for (const id of Array.isArray(patch.removeIds) ? patch.removeIds : []) if (typeof id === 'string') byId.delete(id);
      continue;
    }
    if (r.$set && typeof r.$set === 'object') {
      const set = r.$set as { messages?: unknown[]; summary?: unknown; lastUpdated?: unknown };
      if (Array.isArray(set.messages)) {
        byId.clear();
        for (const m of set.messages) if (isMessage(m)) byId.set(m.id!, m);
      }
      if (typeof set.summary === 'string') rec.summary = set.summary;
      if (typeof set.lastUpdated === 'string') rec.lastUpdated = set.lastUpdated;
      continue;
    }
    if (isMessage(r)) {
      byId.set((r as MessageRecord).id!, r as MessageRecord);
      continue;
    }
    const meta = r as { sessionId?: unknown; startTime?: unknown; lastUpdated?: unknown; summary?: unknown; kind?: unknown };
    if (typeof meta.sessionId === 'string') {
      rec.sessionId = meta.sessionId;
      if (typeof meta.startTime === 'string') rec.startTime = meta.startTime;
      if (typeof meta.lastUpdated === 'string') rec.lastUpdated = meta.lastUpdated;
      if (typeof meta.summary === 'string') rec.summary = meta.summary;
      if (typeof meta.kind === 'string') rec.kind = meta.kind;
    }
  }
  return { ...rec, messages: [...byId.values()] };
}

/** A recording's messages: yours and Gemini's (its info, warnings and errors left out). */
export function geminiMessages(rec: Recording): ImportedMessage[] {
  const out: ImportedMessage[] = [];
  for (const m of rec.messages) {
    const ts = msOf(m.timestamp);
    if (m.type === 'user') {
      // Gemini CLI sends its own context first (<session_context>…): not something you typed.
      const text = textOf(m.displayContent ?? m.content).replace(MACHINE_BLOCK, '').trim();
      if (text) out.push({ role: 'user', text, ...(ts ? { ts } : {}) });
    } else if (m.type === 'gemini') {
      const steps = (m.toolCalls ?? []).map((t) => `Used ${t.displayName || t.name || 'a tool'}`);
      const text = textOf(m.content).trim();
      if (text || steps.length) out.push({ role: 'assistant', text, ...(ts ? { ts } : {}), ...(steps.length ? { steps } : {}) });
    }
  }
  return out;
}

/** Gemini CLI's project folders, each with the folder it's for (when it says). */
async function projectFolders(home: string): Promise<Array<{ dir: string; root?: string }>> {
  const tmp = path.join(home, 'tmp');
  const named = new Map<string, string>();
  try {
    const reg = JSON.parse(await readFile(path.join(home, 'projects.json'), 'utf8')) as { projects?: Record<string, unknown> };
    for (const [root, slug] of Object.entries(reg.projects ?? {})) if (typeof slug === 'string') named.set(slug, root);
  } catch {
    // No list of projects (an older Gemini CLI): the folders' own names say.
  }
  const out: Array<{ dir: string; root?: string }> = [];
  for (const e of await readdir(tmp, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name === 'bin') continue;
    const dir = path.join(tmp, e.name);
    const own = (await readFile(path.join(dir, '.project_root'), 'utf8').catch(() => '')).trim();
    const root = own || named.get(e.name);
    out.push(root ? { dir, root } : { dir });
  }
  return out;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The chat files of a project folder (sub-agents' own, in folders inside, left out). */
async function chatFiles(dir: string): Promise<string[]> {
  const chats = path.join(dir, 'chats');
  return (await readdir(chats, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isFile() && e.name.startsWith('session-') && (e.name.endsWith('.json') || e.name.endsWith('.jsonl')))
    .map((e) => path.join(chats, e.name));
}

async function readRecording(file: string): Promise<Recording | undefined> {
  const st = await stat(file).catch(() => undefined);
  if (!st?.isFile() || st.size > MAX_BYTES) return undefined;
  return parseGeminiChat(await readFile(file, 'utf8'), file.endsWith('.jsonl'));
}

/**
 * The Gemini CLI conversations that ran in `dir` or a folder inside it, newest first. An older
 * Gemini CLI's folders (named by hash) are matched with `dir` itself only.
 */
export async function geminiConversationsUnder(dir: string, home: string = geminiDataDir()): Promise<GeminiCliConversation[]> {
  const roots = pathVariants(dir);
  const hashes = new Set(roots.map(sha256));
  const inside = (cwd: string): boolean => pathVariants(cwd).some((c) => roots.some((r) => isUnder(r, c)));
  const files: Array<{ file: string; cwd: string; mtime: number; size: number }> = [];
  for (const p of await projectFolders(home)) {
    const cwd = p.root && inside(p.root) ? p.root : hashes.has(path.basename(p.dir)) ? path.resolve(dir) : undefined;
    if (!cwd) continue;
    for (const file of await chatFiles(p.dir)) {
      const st = await stat(file).catch(() => undefined);
      if (st?.isFile() && st.size > 0) files.push({ file, cwd, mtime: st.mtimeMs, size: st.size });
    }
  }
  const out: GeminiCliConversation[] = [];
  for (const f of files.sort((a, b) => b.mtime - a.mtime).slice(0, LIST_MAX)) {
    const rec = await readRecording(f.file).catch(() => undefined);
    if (!rec?.sessionId || rec.kind === 'subagent') continue;
    const messages = geminiMessages(rec);
    if (!messages.length) continue;
    const first = messages.find((m) => m.role === 'user')?.text.split('\n')[0];
    const createdAt = msOf(rec.startTime);
    out.push({ sessionId: rec.sessionId, title: titleOf(rec.summary || first, 'Gemini CLI conversation'), cwd: f.cwd, lastModified: msOf(rec.lastUpdated) ?? f.mtime, ...(createdAt ? { createdAt } : {}), bytes: f.size, file: f.file });
  }
  return out.sort((a, b) => b.lastModified - a.lastModified);
}

/** One Gemini CLI conversation's messages. */
export async function readGeminiConversation(file: string): Promise<ImportedConversation | undefined> {
  const rec = await readRecording(file);
  if (!rec) return undefined;
  const st = await stat(file);
  const messages = geminiMessages(rec);
  const createdAt = msOf(rec.startTime);
  return { id: rec.sessionId ?? path.basename(file), title: titleOf(rec.summary || messages.find((m) => m.role === 'user')?.text.split('\n')[0], 'Gemini CLI conversation'), lastModified: msOf(rec.lastUpdated) ?? st.mtimeMs, ...(createdAt ? { createdAt } : {}), messages };
}
