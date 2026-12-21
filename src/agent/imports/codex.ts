import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { codexDataDir } from '../runtime/codex/codex-sessions.js';
import { pathVariants } from '../runtime/claude/claude-sessions.js';
import { codexStepWords } from '../../core/claude-code/codex-watch.js';
import { isUnder } from '../../shared/path-inside.js';
import { type ImportedConversation, type ImportedMessage, msOf, titleOf } from './messages.js';

/**
 * Codex conversations on this computer (the Codex app, `codex` in a terminal), to go on with in
 * Beluga (BLG-1597). Codex writes each to ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl,
 * its first line a session_meta (thread id, folder, originator); newer versions compress it
 * (.jsonl.zst, read with Node's zstd where it has it). Reads only.
 */

export interface CodexConversation {
  /** The thread id (Codex resumes by it). */
  readonly sessionId: string;
  readonly title: string;
  readonly cwd: string;
  readonly lastModified: number;
  readonly createdAt?: number;
  readonly bytes: number;
  readonly file: string;
}

/** Bytes read from a rollout's start to find its folder and first message. */
const HEAD = 256 * 1024;
/** How many of the newest rollouts are looked at for a list. */
const LIST_MAX = 300;
const ID = /^[\w-]{1,100}$/;

/** Every rollout under a folder of Codex's, at any depth. */
async function rollouts(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await rollouts(p)));
    else if (e.isFile() && e.name.startsWith('rollout-') && (e.name.endsWith('.jsonl') || (e.name.endsWith('.jsonl.zst') && canUnzstd))) out.push(p);
  }
  return out;
}

/** Node 22.15 and later read zstd; an older one leaves compressed rollouts out. */
const canUnzstd = typeof (zlib as { createZstdDecompress?: unknown }).createZstdDecompress === 'function';

/** A rollout's text, decompressed when Codex compressed it. */
function rolloutStream(file: string): Readable {
  const raw = createReadStream(file);
  if (!file.endsWith('.zst')) return raw;
  const unzstd = (zlib as unknown as { createZstdDecompress: () => NodeJS.ReadWriteStream }).createZstdDecompress();
  raw.on('error', (err) => unzstd.emit('error', err));
  return raw.pipe(unzstd) as unknown as Readable;
}

/** A rollout's thread id, from its file name (rollout-<time>-<id>.jsonl[.zst]). */
const idOfFile = (file: string): string => path.basename(file).replace(/\.jsonl(\.zst)?$/, '');

/** What Codex sends ahead of what you typed (its instructions, your folder's context): not yours. */
const isMachineText = (t: string): boolean => t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('# Context from my IDE');

/** The text of a response_item message (input_text / output_text parts). */
function partsText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((c: { type?: string; text?: unknown }) => ((c.type === 'input_text' || c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string' ? c.text : ''))
    .filter((t) => t.trim() && !isMachineText(t.trim()))
    .join('\n')
    .trim();
}

interface Line {
  readonly timestamp?: string;
  readonly type?: string;
  readonly payload?: Record<string, unknown>;
}

const parse = (raw: string): Line | undefined => {
  try {
    return JSON.parse(raw) as Line;
  } catch {
    return undefined;
  }
};

/** A rollout's thread id, folder, who started it and its title, from its first lines. */
export function rolloutHead(lines: readonly string[]): { id?: string; cwd?: string; originator?: string; startedAt?: number; title?: string } {
  const out: { id?: string; cwd?: string; originator?: string; startedAt?: number; title?: string } = {};
  for (const raw of lines) {
    const d = parse(raw);
    if (!d) continue;
    const p = d.payload ?? {};
    if (d.type === 'session_meta') {
      if (typeof p.id === 'string') out.id = p.id;
      if (typeof p.cwd === 'string') out.cwd = p.cwd;
      if (typeof p.originator === 'string') out.originator = p.originator;
      out.startedAt = msOf(p.timestamp) ?? msOf(d.timestamp);
    }
    if (out.title) continue;
    if (d.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) out.title = titleOf(p.message.split('\n')[0]);
    if (d.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      const said = partsText(p.content);
      if (said) out.title = titleOf(said.split('\n')[0]);
    }
  }
  return out;
}

/** A rollout's first lines (up to HEAD bytes of its text). */
async function headLines(file: string): Promise<string[]> {
  const stream = rolloutStream(file);
  const chunks: Buffer[] = [];
  let got = 0;
  let whole = true;
  try {
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
      got += (chunk as Buffer).length;
      if (got >= HEAD) {
        whole = false;
        break;
      }
    }
  } finally {
    stream.destroy();
  }
  const lines = Buffer.concat(chunks).subarray(0, HEAD).toString('utf8').split('\n');
  // The last line may be cut short (unless the whole text was read).
  return whole ? lines : lines.slice(0, -1);
}

/**
 * The Codex conversations that ran in `dir` or a folder inside it, newest first. Beluga's own
 * (originator "beluga") are left out: they're its chats already.
 */
export async function codexConversationsUnder(dir: string, home: string = codexDataDir()): Promise<CodexConversation[]> {
  const files: Array<{ file: string; mtime: number; size: number }> = [];
  for (const file of await rollouts(path.join(home, 'sessions'))) {
    const st = await stat(file).catch(() => undefined);
    if (st?.isFile() && st.size > 0) files.push({ file, mtime: st.mtimeMs, size: st.size });
  }
  const roots = pathVariants(dir);
  const inside = (cwd: string): boolean => pathVariants(cwd).some((c) => roots.some((r) => isUnder(r, c)));
  const out: CodexConversation[] = [];
  for (const f of files.sort((a, b) => b.mtime - a.mtime).slice(0, LIST_MAX)) {
    const head = rolloutHead(await headLines(f.file).catch(() => []));
    if (!head.id || !ID.test(head.id) || !head.cwd || head.originator === 'beluga' || !inside(head.cwd)) continue;
    out.push({ sessionId: head.id, title: head.title ?? 'Codex conversation', cwd: head.cwd, lastModified: f.mtime, ...(head.startedAt ? { createdAt: head.startedAt } : {}), bytes: f.size, file: f.file });
  }
  return out;
}

/** What a rollout says, line by line, as messages (pure: tests feed lines). */
export class RolloutReader {
  /** From event_msg lines (the Codex CLI writes them). */
  private readonly events: ImportedMessage[] = [];
  /** From response_item lines (the Codex app writes only these). */
  private readonly items: ImportedMessage[] = [];
  private steps: string[] = [];

  line(raw: string): void {
    const d = parse(raw);
    if (!d) return;
    const p = d.payload ?? {};
    const ts = msOf(d.timestamp);
    if (d.type === 'event_msg') {
      if (p.type === 'user_message' && typeof p.message === 'string' && p.message.trim() && !isMachineText(p.message.trim())) this.events.push({ role: 'user', text: p.message, ...(ts ? { ts } : {}) });
      if (p.type === 'agent_message' && typeof p.message === 'string' && p.message.trim()) this.events.push({ role: 'assistant', text: p.message, ...(ts ? { ts } : {}), steps: this.takeSteps() });
      return;
    }
    if (d.type !== 'response_item') return;
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = partsText(p.content);
      if (!text) return;
      this.items.push(p.role === 'user' ? { role: 'user', text, ...(ts ? { ts } : {}) } : { role: 'assistant', text, ...(ts ? { ts } : {}), steps: this.takeSteps() });
      return;
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') this.steps.push(codexStepWords(String(p.name ?? 'shell'), typeof p.arguments === 'string' ? p.arguments : undefined));
    if (p.type === 'web_search_call') this.steps.push('Searched the web');
  }

  private takeSteps(): string[] {
    const s = this.steps;
    this.steps = [];
    return s;
  }

  /** The conversation: the CLI's events when it wrote them, else what the app wrote. */
  messages(): ImportedMessage[] {
    const base = this.events.some((m) => m.role === 'user') ? this.events : this.items;
    // Steps after the last answer (a turn stopped mid-way): shown on a card of their own.
    return this.steps.length ? [...base, { role: 'assistant', text: '', steps: this.steps }] : base;
  }
}

/** The rollout of one thread, by the id its file name ends in. */
export async function codexRolloutOf(threadId: string, home: string = codexDataDir()): Promise<string | undefined> {
  if (!ID.test(threadId)) return undefined;
  return (await rollouts(path.join(home, 'sessions'))).find((f) => idOfFile(f).endsWith(`-${threadId}`));
}

/** One Codex conversation's messages, read line by line (a long one is hundreds of MB). */
export async function readCodexConversation(file: string): Promise<ImportedConversation> {
  const st = await stat(file);
  const reader = new RolloutReader();
  const head: string[] = [];
  const lines = createInterface({ input: rolloutStream(file), crlfDelay: Infinity });
  for await (const raw of lines) {
    if (head.length < 40) head.push(raw);
    reader.line(raw);
  }
  const info = rolloutHead(head);
  const messages = reader.messages();
  return { id: info.id ?? idOfFile(file), title: info.title ?? 'Codex conversation', lastModified: st.mtimeMs, ...(info.startedAt ? { createdAt: info.startedAt } : {}), messages };
}
