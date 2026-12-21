import type { AgentRef } from '../../protocol.js';
import type { LogItem } from '../../core/store.js';

/**
 * A conversation brought in from another AI app (BLG-1597): Codex or Gemini CLI on this computer,
 * or an export file from claude.ai, ChatGPT or Gemini. Each reader turns its app's format into
 * these plain messages; the chat shows them as its earlier conversation.
 */

/** Where a conversation came from: an app on this computer, or an app's export file. */
export const IMPORT_SOURCES = ['claude', 'codex', 'gemini', 'export'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/** The apps whose export files Beluga reads. */
export type ExportApp = 'claude' | 'chatgpt' | 'gemini';

export interface ImportedMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** When it was said (ms), when the app kept it. */
  readonly ts?: number;
  /** What the assistant did on its way to this answer ("Ran npm test"). */
  readonly steps?: readonly string[];
}

/** One conversation in a list, without its messages. */
export interface ImportSummary {
  readonly id: string;
  readonly title: string;
  readonly lastModified: number;
  readonly createdAt?: number;
}

export interface ImportedConversation extends ImportSummary {
  readonly messages: readonly ImportedMessage[];
}

/** Names people know the apps by. */
export const APP_NAMES: Readonly<Record<ExportApp | 'codex' | 'gemini-cli', string>> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  codex: 'Codex',
  'gemini-cli': 'Gemini CLI',
};

/** Who answered in an imported conversation, as its cards name it. */
export const APP_AGENTS: Readonly<Record<ExportApp | 'codex' | 'gemini-cli', AgentRef>> = {
  claude: { runtime: 'claude', label: 'Claude' },
  chatgpt: { runtime: 'codex', label: 'ChatGPT' },
  gemini: { runtime: 'gemini', label: 'Gemini' },
  codex: { runtime: 'codex', label: 'Codex' },
  'gemini-cli': { runtime: 'gemini', label: 'Gemini CLI' },
};

const TITLE_MAX = 80;
/** The newest items kept in the chat (as for Claude Code's, transcript.ts). */
const MAX_ITEMS = 200;
const MAX_STEPS = 40;

/** A title people read: one line, not too long. */
export function titleOf(raw: string | undefined, fallback = 'Untitled conversation'): string {
  const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

/** A time as milliseconds: ISO text, or seconds/milliseconds since 1970. */
export function msOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

export interface TurnOptions {
  readonly selfId: string;
  readonly selfName: string;
  /** Who answered (its cards' name). */
  readonly agent: AgentRef;
  /** When the conversation was last active: messages without a time spread out before it. */
  readonly lastModified: number;
}

/**
 * The messages as chat items: yours as your messages, the app's as finished agent cards (several
 * answers in a row make one card, which shows the last: the ones before are its progress notes, as
 * Codex writes them between its steps). Ids start with "t-", so they count as imported (isImportedItem)
 * and a run never mistakes them for its own.
 */
export function importedTurns(messages: readonly ImportedMessage[], opts: TurnOptions): LogItem[] {
  const items: LogItem[] = [];
  const span = Math.max(1, messages.length);
  const known = messages.map((m) => m.ts).filter((t): t is number => t !== undefined);
  const start = known.length ? Math.min(...known) : opts.lastModified - span * 60_000;
  const tsAt = (i: number): number => messages[i]?.ts ?? Math.round(start + ((opts.lastModified - start) * i) / span);
  let turn: { id: string; texts: string[]; steps: string[]; ts: number; endTs: number } | undefined;
  const flush = (): void => {
    if (!turn) return;
    const text = turn.texts.at(-1) ?? '';
    if (text || turn.steps.length) {
      items.push({
        id: turn.id,
        type: 'agent',
        channel: '',
        subagents: [],
        requestId: turn.id,
        owner: opts.selfId,
        ownerName: opts.selfName,
        requesterName: opts.selfName,
        agent: opts.agent,
        status: 'done',
        text: text || '(worked without a written answer)',
        steps: turn.steps.slice(-MAX_STEPS),
        ts: turn.ts,
        endTs: turn.endTs,
      });
    }
    turn = undefined;
  };
  messages.forEach((m, i) => {
    const ts = tsAt(i);
    if (m.role === 'user') {
      flush();
      const text = m.text.trim();
      if (text) items.push({ id: `t-${i}`, type: 'chat', channel: '', from: opts.selfId, name: opts.selfName, text, ts, byAgent: false });
      return;
    }
    turn ??= { id: `t-${i}`, texts: [], steps: [], ts, endTs: ts };
    turn.endTs = ts;
    if (m.text.trim()) turn.texts.push(m.text.trim());
    if (m.steps?.length) turn.steps.push(...m.steps);
  });
  flush();
  return items.slice(-MAX_ITEMS);
}
