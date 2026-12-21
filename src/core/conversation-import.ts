import type { AgentRef } from '../protocol.js';
import { APP_AGENTS, APP_NAMES, type ExportApp, type ImportedConversation, importedTurns } from '../agent/imports/messages.js';
import type { LogItem } from './store.js';

/**
 * Bringing a conversation from another AI app into Beluga (BLG-1597), the parts the workspace
 * controller doesn't need to know: which app goes on how, what the chat says, and the key that
 * marks a workspace as brought in (so the same conversation opens it again, and a delete never
 * touches the app's own copy).
 *
 * - Claude Code: a copy of its session, which Claude resumes (BLG-321, workspace-controller.ts).
 * - Codex: the same thread, which Codex resumes (Codex can't branch one).
 * - Gemini CLI and export files: the messages are shown, and your agent gets them with your next
 *   message (the quiet handoff's carry, BLG-592): Gemini CLI finds sessions by project folder, so it
 *   can't load one in a new worktree, and a cloud chat has no session on this computer.
 */

/** Apps on this computer whose conversations are listed by folder. */
export const LOCAL_SOURCES = ['claude', 'codex', 'gemini'] as const;
export type LocalSource = (typeof LOCAL_SOURCES)[number];

/** The workspace mark (importedSession) for a conversation: Claude Code's and Codex's own ids, others' prefixed. */
export function importKey(source: LocalSource | `export-${ExportApp}`, id: string): string {
  if (source === 'claude' || source === 'codex') return id;
  return source === 'gemini' ? `gemini-cli:${id}` : `${source}:${id}`;
}

/** Each app's name as people know it. */
export const sourceName = (source: LocalSource): string => (source === 'claude' ? 'Claude Code' : source === 'codex' ? APP_NAMES.codex : APP_NAMES['gemini-cli']);

/** The agent that goes on with a conversation from `source` (undefined: the workspace's own, your default). */
export const resumingAgent = (source: LocalSource): AgentRef | undefined => (source === 'codex' ? APP_AGENTS.codex : undefined);

const when = (ms: number): string => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export interface BroughtHistory {
  /** The chat items: the conversation, then a note that says where it came from. */
  readonly items: LogItem[];
  /** Who the agent takes over from (carryFrom), when it can't resume the conversation. */
  readonly carryFrom?: string;
}

/**
 * What a workspace shows of a conversation brought in, and whether its agent gets it with your
 * next message. `app`: 'codex' resumes; the rest are carried.
 */
export function broughtHistory(conv: ImportedConversation, app: ExportApp | 'codex' | 'gemini-cli', self: { readonly id: string; readonly name: string }): BroughtHistory {
  const name = APP_NAMES[app];
  const items = importedTurns(conv.messages, { selfId: self.id, selfName: self.name, agent: APP_AGENTS[app], lastModified: conv.lastModified });
  const resumes = app === 'codex';
  const goesOn = resumes ? 'Codex goes on in the same conversation, so what you say here is in Codex too.' : 'Your agent gets this conversation with your next message.';
  const note: LogItem = { id: `import-${app}-${conv.id}`, type: 'system', channel: '', text: `Brought in “${conv.title}” from ${name} (last active ${when(conv.lastModified)}). ${goesOn}`, ts: Date.now(), level: 'info' };
  return { items: [...items, note], ...(resumes ? {} : { carryFrom: name }) };
}
