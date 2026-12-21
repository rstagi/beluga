import { isPlanOwned } from '../plans/owner.js';
import { sentinelOfChannel } from '../sentinel/model.js';
import type { DomainState } from '../store.js';
import type { Workspace } from '../../workspaces/types.js';

/**
 * Whose row stands for a conversation that has none of its own: a thread's, a worktree a chat works
 * in, and a worktree made by hand in a chat's folder, are part of the chat they came from. The sidebar, the categories, the
 * badges and the phone's Work list all read this one rule. Pure and browser-safe.
 */

export type HolderSource = Pick<DomainState, 'projects' | 'plans' | 'board' | 'prefs' | 'sentinel'>;

interface Held {
  readonly plans: unknown;
  readonly board: unknown;
  readonly sentinel: unknown;
  readonly on: boolean;
  readonly holders: ReadonlyMap<string, string>;
  readonly held: ReadonlyMap<string, readonly string[]>;
}

const WS = 'ws:';
const NONE: readonly string[] = [];

/** Once per projects list, plans, board and sentinels: every row asks. */
const known = new WeakMap<object, Held>();

/**
 * Each conversation with no row (by workspace id) → the chat whose row stands for it, at the top of
 * its tree. A thread whose chat has no row itself (gone, archived, Your Mac, a main folder, a plan's
 * own, a sentinel run's) is not here: it keeps its row, so nothing is ever out of reach. A worktree a chat's agent
 * made by hand is held by a plan's chat too (the plan's row stands for it). With Agent threads off, only the
 * worktrees a chat made are: no screen shows a chat's threads then.
 */
export const rowHolders = (state: HolderSource): ReadonlyMap<string, string> => heldOf(state).holders;

/** The conversations that a chat's row stands for, besides its own. */
export const heldIn = (state: HolderSource, id: string): readonly string[] => heldOf(state).held.get(id) ?? NONE;

/** The id of the chat a thread links to: none for a kept thread, or one that Your Mac started. */
export function parentIdOf(ws: Pick<Workspace, 'thread'>): string | undefined {
  const parent = ws.thread?.parentGone ? undefined : ws.thread?.parent;
  return parent?.startsWith(WS) ? parent.slice(WS.length) : undefined;
}

function heldOf(state: HolderSource): Held {
  const on = state.prefs.agentThreads === true;
  const was = known.get(state.projects);
  if (was?.plans === state.plans && was.board === state.board && was.sentinel === state.sentinel && was.on === on) return was;
  const now: Held = { plans: state.plans, board: state.board, sentinel: state.sentinel, on, ...work(state, on) };
  known.set(state.projects, now);
  return now;
}

function work(state: HolderSource, on: boolean): Pick<Held, 'holders' | 'held'> {
  const byId = new Map(state.projects.flatMap((p) => p.workspaces).map((w) => [w.id, w]));
  const homes = new Set(state.plans.plans.map((p) => p.home));
  const ofPlan = (id: string): boolean => homes.has(`${WS}${id}`) || isPlanOwned(state, id);
  const ofSentinel = (id: string): boolean => sentinelOfChannel(state.sentinel, `${WS}${id}`) !== undefined;
  const chatOf = (w: Workspace): Workspace | undefined => {
    const thread = on ? parentIdOf(w) : undefined;
    // A worktree a chat works in is part of that chat (it has no conversation of its own).
    const id = thread ?? w.chat ?? w.inChat;
    const chat = id === undefined || w.archived ? undefined : byId.get(id);
    if (!chat || chat.archived || chat.kind === 'main' || ofPlan(w.id) || ofSentinel(chat.id)) return undefined;
    // A worktree its agent made by hand (a milestone check's temporary one) stays inside a plan's chat too: the plan stands for both (BLG-1377).
    const handmade = thread === undefined && w.external;
    return handmade || !ofPlan(chat.id) ? chat : undefined;
  };
  const holders = new Map<string, string>();
  const held = new Map<string, string[]>();
  for (const w of byId.values()) {
    const top = topOf(w, chatOf);
    if (!top) continue;
    holders.set(w.id, top);
    held.set(top, [...(held.get(top) ?? []), w.id]);
  }
  return { holders, held };
}

/** The last chat on the way up. None when there is no way up, or when a damaged file makes it a circle. */
function topOf(w: Workspace, chatOf: (w: Workspace) => Workspace | undefined): string | undefined {
  const seen = new Set([w.id]);
  let top: string | undefined;
  for (let at = chatOf(w); at; at = chatOf(at)) {
    if (seen.has(at.id)) return undefined;
    seen.add(at.id);
    top = at.id;
  }
  return top;
}
