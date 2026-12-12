/** The sidebar's chat filter as it's saved in this Mac's prefs (lib/prefs.ts); what it does is in chat-filter.ts. */

export type FilterType = 'chat' | 'question' | 'worktree' | 'plan' | 'shared' | 'message' | 'sentinel';
export type FilterStatus = 'needs' | 'unread' | 'working' | 'pr' | 'later';
export type Starter = 'me' | 'agent' | 'friend';

export interface ChatFilter {
  readonly type: readonly FilterType[];
  readonly status: readonly FilterStatus[];
  /** Project ids; '' is "No project". */
  readonly project: readonly string[];
  /** A runtime ("codex": all its models) or a runtime and model ("claude:claude-opus-5-5"; "claude:" its default). */
  readonly agent: readonly string[];
  readonly started: readonly Starter[];
}

export const NO_FILTER: ChatFilter = { type: [], status: [], project: [], agent: [], started: [] };
export const FILTER_GROUPS = ['type', 'status', 'project', 'agent', 'started'] as const;

/** A filter read back from the saved prefs: only lists of words, the rest dropped. */
export function filterOf(raw: unknown): ChatFilter {
  const r = (raw ?? {}) as Record<string, unknown>;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 64) : []);
  return { type: list(r.type) as FilterType[], status: list(r.status) as FilterStatus[], project: list(r.project), agent: list(r.agent), started: list(r.started) as Starter[] };
}
