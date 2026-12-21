import type { AppState } from '../../../../src/core/store.js';
import { isListedPlan, isLivePlan } from '../../../../src/core/plans/owner.js';
import { planPlaces, planPrs, planTitle } from '../../../../src/core/plans/model.js';
import type { SearchHit } from '../../../../src/core/work-store.js';
import { isSearchWord } from '../../../../src/shared/text-search.js';

/** Sent to focus the field (⌥⌘F). */
export const FOCUS_SIDEBAR_SEARCH = 'beluga:sidebar-search';
/** A message search reads every history file, so it waits for a pause and for a real word. */
export const MESSAGE_SEARCH_DEBOUNCE_MS = 200;
/** The rest are on the Search page. */
const MAX_MESSAGES = 30;
/** How much of an older computer's message to keep around its match. */
const OLD_HIT_LEAD = 40;
const OLD_HIT_WIDTH = 160;

/** What a computer with an older Beluga sends for each message found. */
export interface OldSearchHit {
  readonly channel: string;
  readonly place: string;
  readonly who: string;
  readonly text: string;
  readonly at: number;
  readonly ts: number;
  readonly id?: string;
  readonly archived?: boolean;
}

export type SidebarSearchSources = Pick<AppState, 'projects' | 'plans' | 'shared' | 'prs'>;

export type ChatTarget = { readonly kind: 'workspace'; readonly id: string } | { readonly kind: 'plan'; readonly id: string } | { readonly kind: 'shared'; readonly owner: string; readonly id: string };

export interface ChatMatch {
  readonly key: string;
  readonly target: ChatTarget;
  readonly label: string;
  /** "api · feat/auth · #412" */
  readonly detail: string;
  readonly archived?: boolean;
}

/** A conversation or a message on one of your computers (BLG-785): which computer, and its page there. */
export interface RemoteMatch {
  readonly machine: { readonly id: string; readonly name: string };
  /** Its worktree there. */
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly hit?: SearchHit;
}

export type SidebarResult =
  | { readonly type: 'chat'; readonly key: string; readonly chat: ChatMatch }
  | { readonly type: 'remote'; readonly key: string; readonly match: RemoteMatch }
  /** A chat found by what was said in it. `index`: the hit's place in `state.search.hits`, which opening it names. */
  | { readonly type: 'message'; readonly key: string; readonly hit: SearchHit; readonly index: number }
  | { readonly type: 'all'; readonly key: string }
  /** The last row (BLG-63): ask about the query in a new Ask chat. */
  | { readonly type: 'ask'; readonly key: string; readonly question: string };

/** What can be found by name: its label comes first, the other fields only have to contain a word. */
interface Candidate extends ChatMatch {
  readonly others: readonly string[];
}

/** The conversations whose name, branch, PR or project has every word; the best names first, archived ones last. */
export function matchChats(query: string, sources: SidebarSearchSources): ChatMatch[] {
  const words = wordsOf(query);
  if (!words.length) return [];
  const ranked = candidates(sources).flatMap((c) => {
    const name = c.label.toLowerCase();
    const fields = [name, ...c.others.map((o) => o.toLowerCase())];
    if (!words.every((w) => fields.some((f) => f.includes(w)))) return [];
    return [{ chat: c, rank: (c.archived ? 3 : 0) + (name.startsWith(words[0]!) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2) }];
  });
  return ranked.sort((a, b) => a.rank - b.rank).map(({ chat: { others: _others, ...match } }) => match);
}

/** Whether a query is worth a message search: one of its words has 3 letters or more (2 characters of Chinese or Japanese). */
export const searchesMessages = (query: string): boolean => wordsOf(query).some(isSearchWord);

/**
 * What the sidebar lists for a query: the chats by name, the chats found by what was said in them (ranked)
 * for this very query, the way to all of them. A chat can be in both: by name it opens, by its words it jumps there.
 */
export function sidebarResults(query: string, chats: readonly ChatMatch[], search: Pick<AppState['search'], 'query' | 'hits'>, remote: { readonly chats: readonly RemoteMatch[]; readonly messages: readonly RemoteMatch[] } = { chats: [], messages: [] }): SidebarResult[] {
  const hits = searchesMessages(query) && search.query === query ? search.hits.slice(0, MAX_MESSAGES).map((hit, index) => ({ hit, index })) : [];
  const tagged = (m: RemoteMatch, i: number): SidebarResult => ({ type: 'remote', key: `${m.machine.id}:${m.id}:${m.hit ? `${m.hit.ts}:${i}` : 'chat'}`, match: m });
  return [
    ...chats.map((chat): SidebarResult => ({ type: 'chat', key: chat.key, chat })),
    // Your computers' conversations after this Mac's, each tagged; their messages after this Mac's too.
    ...remote.chats.map(tagged),
    ...hits.map(({ hit, index }): SidebarResult => ({ type: 'message', key: `${hit.channel}:${index}`, hit, index })),
    ...remote.messages.slice(0, MAX_MESSAGES).map(tagged),
    { type: 'all', key: 'all' },
    { type: 'ask', key: 'ask', question: query.trim() },
  ];
}

/** Your computers' worktrees and chats with every word in their name or project (by computer, best names first). */
export function matchRemoteChats(query: string, sources: ReadonlyArray<{ readonly machine: { readonly id: string; readonly name: string }; readonly snapshot?: { readonly projects: ReadonlyArray<{ readonly name: string; readonly workspaces: ReadonlyArray<{ readonly id: string; readonly name: string; readonly kind: string }> }> } }>): RemoteMatch[] {
  const words = wordsOf(query);
  if (!words.length) return [];
  return sources.flatMap((src) =>
    (src.snapshot?.projects ?? []).flatMap((p) =>
      p.workspaces
        .filter((w) => w.kind !== 'main' && words.every((word) => w.name.toLowerCase().includes(word) || p.name.toLowerCase().includes(word)))
        .map((w) => ({ machine: { id: src.machine.id, name: src.machine.name }, id: w.id, label: w.name, detail: `${p.name} · ${src.machine.name}` })),
    ),
  );
}

/** A hit from one of your computers in this version's shape: one that runs an older Beluga sends one per message. */
export function chatHitOf(raw: SearchHit | OldSearchHit): SearchHit {
  if ('excerpts' in raw) return raw;
  const word = raw.text.slice(raw.at).match(/^[\p{L}\p{N}]+/u)?.[0].length ?? 0;
  const start = Math.max(0, raw.at - OLD_HIT_LEAD);
  const text = raw.text.slice(start, raw.at + OLD_HIT_WIDTH);
  const lead = start > 0 ? 1 : 0;
  const excerpt = { ...(raw.id ? { id: raw.id } : {}), ts: raw.ts, who: raw.who, text: (lead ? '…' : '') + text, ranges: word ? [[raw.at - start + lead, raw.at - start + lead + word] as const] : [] };
  return { channel: raw.channel, place: raw.place, ...(raw.archived ? { archived: true } : {}), ts: raw.ts, count: 1, titleRanges: [], excerpts: [excerpt] };
}

/** The next selected row, going round at the ends. */
export const moveSelection = (selected: number, count: number, by: 1 | -1): number => (count ? (selected + by + count) % count : 0);

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

function candidates({ projects, plans, shared, prs }: SidebarSearchSources): Candidate[] {
  const homes = new Set(plans.plans.filter(isLivePlan).map((p) => p.home));
  const workspaces = projects.flatMap((project) => {
    const projectName = project.root ? project.name : '';
    return project.workspaces
      .filter((w) => w.kind !== 'main' && !homes.has(`ws:${w.id}`))
      .map((w): Candidate => {
        const pr = prs[w.id];
        const number = pr ? `#${pr.number}` : '';
        return { key: `ws:${w.id}`, target: { kind: 'workspace', id: w.id }, label: w.name, detail: joined(projectName, w.branch, number), others: [w.branch ?? '', number, pr?.title ?? '', projectName], ...(w.archived ? { archived: true } : {}) };
      });
  });
  const livePlans = plans.plans.filter(isListedPlan).map((plan): Candidate => {
    const projectName = planPlaces(plan).flatMap((id) => projects.find((p) => p.id === id)?.name ?? []).join(', ');
    const prs = planPrs(plan).map((x) => x.pr);
    const number = prs.map((pr) => `#${pr.number}`).join(' ');
    return { key: `plan:${plan.id}`, target: { kind: 'plan', id: plan.id }, label: planTitle(plan), detail: joined(projectName, plan.branch, number), others: [plan.branch ?? '', number, prs.map((pr) => pr.title).join(' '), projectName] };
  });
  const sharedChats = shared.map((w): Candidate => ({ key: `shared:${w.owner}:${w.id}`, target: { kind: 'shared', owner: w.owner, id: w.id }, label: w.name, detail: joined(w.project, w.branch), others: [w.branch ?? '', w.project] }));
  return [...workspaces, ...livePlans, ...sharedChats];
}

const joined = (...parts: ReadonlyArray<string | undefined>): string => parts.filter(Boolean).join(' · ');
