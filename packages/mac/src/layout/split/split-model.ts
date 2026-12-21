// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { View } from '../../../../../src/core/store.js';

/**
 * Chats side by side in the center (BLG-1498), as plain data. A split is a group of chats that
 * stay together. One pane has the focus: it is the window's own page (its view), so the sidebar,
 * the toolbar, the right panel and Back/Forward follow it as they always did; the others are drawn
 * live beside it. Going to a chat of the split focuses its pane; going anywhere else (another
 * chat, Tasks) shows that alone and keeps the split for later; going back to any of its chats
 * brings the whole split back. Opening a chat beside one that's alone starts another split: the
 * one before waits with the others (each has a row in the sidebar). No DOM here
 * (tests/mac-split-view.test.ts).
 */

export interface Pane {
  /** Stays with the pane while its chat changes (React's key, its own message box). */
  readonly id: string;
  readonly view: View;
}

/** Chats that stay side by side. */
export interface Group {
  /** Left to right; two or more. */
  readonly panes: readonly Pane[];
  /** The pane that is (or, back on screen, will be) the window's page. */
  readonly focus: number;
  /** Each pane's share of the width, left to right (they add up to 1). */
  readonly sizes: readonly number[];
}

/** The split last on screen (none while `panes` is empty), and the ones waiting. */
export interface SplitState extends Group {
  /** The panes fill the window: no sidebar, panel or toolbar. */
  readonly full: boolean;
  /** The other splits, last shown first: each comes back when you go to one of its chats. */
  readonly others: readonly Group[];
}

export const NO_SPLIT: SplitState = { panes: [], focus: 0, sizes: [], full: false, others: [] };

/** The most splits kept waiting (the oldest goes past this). */
const MAX_WAITING = 5;

/** The most chats side by side, however wide the window. */
export const MAX_PANES = 4;
/** The narrowest a pane gets as more are opened (its message box still fits its controls). */
export const PANE_MIN_PX = 300;
/** The narrowest share a divider leaves a pane. */
const SHARE_MIN = 0.15;

/** Which conversation a page is, as a pane holds it (a worktree or chat whatever its tab); none for pages that are no chat. */
export function paneKey(view: View): string | undefined {
  switch (view.kind) {
    case 'workspace':
      return `ws:${view.id}`;
    case 'assistant':
      return 'assistant';
    case 'draft':
      return `draft:${view.projectId}:${view.dir ?? ''}`;
    case 'draft_worktree':
      return `draft_worktree:${view.projectId}`;
    default:
      return undefined;
  }
}

/** A page a pane can show: a chat, or a new one being written (⌘N in a pane). */
export const splittable = (view: View): boolean => paneKey(view) !== undefined;

/** What can be opened beside: a chat that's already there (not a draft). */
export const besideable = (view: View): boolean => view.kind === 'workspace' || view.kind === 'assistant';

export const isSplit = (split: Group): boolean => split.panes.length >= 2;

const indexOf = (group: Group, view: View): number => {
  const key = paneKey(view);
  return key ? group.panes.findIndex((p) => paneKey(p.view) === key) : -1;
};

/** The panes are on screen: the window's page is one of their chats. */
export const splitShowing = (split: SplitState, windowView: View): boolean => isSplit(split) && indexOf(split, windowView) >= 0;

const groupOf = (split: SplitState): Group => ({ panes: split.panes, focus: split.focus, sizes: split.sizes });

/** No split on screen; the waiting ones stay. */
const cleared = (split: SplitState): SplitState => ({ ...split, panes: [], focus: 0, sizes: [], full: false });

/** The splits waiting, with the one on screen put among them first (it's put away for another). */
const parked = (split: SplitState): readonly Group[] => (isSplit(split) ? [groupOf(split), ...split.others] : split.others).slice(0, MAX_WAITING);

/**
 * The groups without these chats (a chat is in one split at most): a group left with one chat is
 * no split any more.
 */
function without(groups: readonly Group[], keys: readonly (string | undefined)[]): Group[] {
  return groups.flatMap((g) => {
    let next: Group = g;
    for (let i = g.panes.length - 1; i >= 0; i--) if (keys.includes(paneKey(g.panes[i]!.view))) next = dropPane(next, i).group ?? { panes: [], focus: 0, sizes: [] };
    return isSplit(next) ? [next] : [];
  });
}

/** Every split, the one last on screen first: the sidebar's rows for them. */
export const allSplits = (split: SplitState): readonly Group[] => (isSplit(split) ? [groupOf(split), ...split.others] : split.others);

/** How many panes fit in `width` px (at least two, at most MAX_PANES). */
export const paneRoom = (width: number): number => Math.max(2, Math.min(MAX_PANES, Math.floor(width / PANE_MIN_PX)));

const even = (n: number): number[] => Array.from({ length: n }, () => 1 / n);

/** Shares that add up to 1 again, each at least SHARE_MIN (or even shares when they don't fit). */
export function normalSizes(sizes: readonly number[], n: number): number[] {
  if (sizes.length !== n || sizes.some((x) => !Number.isFinite(x) || x <= 0)) return even(n);
  const sum = sizes.reduce((a, b) => a + b, 0);
  const shares = sizes.map((x) => x / sum);
  return shares.every((x) => x >= SHARE_MIN - 1e-9) ? shares : even(n);
}

/**
 * The window went to `windowView` (a sidebar row, Back, a notification): a chat of the split on
 * screen focuses its pane; a chat of a waiting split brings that whole split back, at its pane;
 * anything else changes nothing (it shows alone, the splits wait).
 */
export function follow(split: SplitState, windowView: View): SplitState {
  if (!splittable(windowView)) return split;
  const at = isSplit(split) ? indexOf(split, windowView) : -1;
  if (at >= 0) {
    const pane = split.panes[at]!;
    if (at === split.focus && sameView(pane.view, windowView)) return split;
    return { ...split, focus: at, panes: replaceAt(split.panes, at, { ...pane, view: windowView }) };
  }
  const g = split.others.findIndex((group) => indexOf(group, windowView) >= 0);
  if (g < 0) return split;
  const back = split.others[g]!;
  const there = indexOf(back, windowView);
  const others = [...(isSplit(split) ? [groupOf(split)] : []), ...split.others.filter((_, i) => i !== g)].slice(0, MAX_WAITING);
  return { ...split, panes: replaceAt(back.panes, there, { ...back.panes[there]!, view: windowView }), focus: there, sizes: back.sizes, others };
}

export type BesideResult =
  /** Open `view` as usual: the window shows no chat to open it beside. */
  | { readonly kind: 'alone' }
  /** No room for another pane. */
  | { readonly kind: 'full'; readonly room: number }
  /** The panes as they are now; go to `view` (it has the focus). */
  | { readonly kind: 'split'; readonly split: SplitState };

/**
 * Open `view` beside the focused chat (`room`: how many panes fit). A chat already in a pane gets
 * the focus there; a new one goes right of the focused pane (`side`: or left) and takes half its width.
 */
export function openBeside(split: SplitState, windowView: View, view: View, room: number, newId: () => string, side: 'left' | 'right' = 'right'): BesideResult {
  if (!besideable(view)) return { kind: 'alone' };
  if (!splitShowing(split, windowView)) {
    // A chat alone: a new split of the two (the one on screen before waits with the others).
    if (!besideable(windowView) || paneKey(windowView) === paneKey(view)) return { kind: 'alone' };
    const pair = [{ id: newId(), view: windowView }, { id: newId(), view }];
    const others = without(parked(split), [paneKey(windowView), paneKey(view)]);
    return { kind: 'split', split: { ...split, panes: side === 'left' ? [pair[1]!, pair[0]!] : pair, focus: side === 'left' ? 0 : 1, sizes: [0.5, 0.5], full: false, others } };
  }
  const at = indexOf(split, view);
  if (at >= 0) return { kind: 'split', split: { ...split, focus: at } };
  const cap = Math.min(MAX_PANES, room);
  if (split.panes.length >= cap) return { kind: 'full', room: cap };
  const focus = Math.min(split.focus, split.panes.length - 1);
  const sizes = normalSizes(split.sizes, split.panes.length);
  const half = sizes[focus]! / 2;
  const nextSizes = [...sizes.slice(0, focus), half, half, ...sizes.slice(focus + 1)];
  // Right of the focused pane, or (dropped at the left edge) left of it.
  const into = side === 'left' ? focus : focus + 1;
  const panes = [...split.panes.slice(0, into), { id: newId(), view }, ...split.panes.slice(into)];
  // A chat is in one split at most: it leaves a waiting one to come here.
  return { kind: 'split', split: { ...split, panes, focus: into, sizes: normalSizes(nextSizes, panes.length), others: without(split.others, [paneKey(view)]) } };
}

/**
 * Several chats at once, side by side (the sidebar's selection): the first `room` of them, the
 * first focused. Fewer than two is no split.
 */
export function openTogether(split: SplitState, views: readonly View[], room: number, newId: () => string): SplitState | undefined {
  const seen = new Set<string>();
  const panes = views.filter((v) => {
    const key = besideable(v) ? paneKey(v) : undefined;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const n = Math.min(panes.length, Math.min(MAX_PANES, room));
  if (n < 2) return undefined;
  const chosen = panes.slice(0, n);
  return { ...split, panes: chosen.map((view) => ({ id: newId(), view })), focus: 0, sizes: even(n), full: false, others: without(parked(split), chosen.map(paneKey)) };
}

/**
 * Close the pane at `at`: its width goes to its neighbour. With one chat left the split ends and
 * that chat is the page. `go`: where the window goes, when the focused pane closed.
 */
export function closePane(split: SplitState, at: number): { readonly split: SplitState; readonly go?: View } {
  if (!split.panes[at]) return { split };
  const { group, go } = dropPane(groupOf(split), at);
  return { split: group ? { ...split, ...group } : cleared(split), ...(go ? { go } : {}) };
}

/** A group without its pane `at` (none: one chat left), and where the window goes when it was the focused one. */
function dropPane(g: Group, at: number): { readonly group?: Group; readonly go?: View } {
  const panes = g.panes.filter((_, i) => i !== at);
  if (panes.length < 2) {
    const left = panes[0];
    // The one left is the page now, whichever was focused.
    return left && at === g.focus ? { go: left.view } : {};
  }
  const sizes = normalSizes(g.sizes, g.panes.length);
  const gone = sizes[at]!;
  const into = at > 0 ? at - 1 : 0;
  const rest = sizes.filter((_, i) => i !== at).map((x, i) => (i === into ? x + gone : x));
  // The neighbour that takes its width takes its focus too.
  const focus = at < g.focus ? g.focus - 1 : at === g.focus ? into : g.focus;
  const group = { panes, sizes: normalSizes(rest, panes.length), focus };
  return at === g.focus ? { group, go: panes[focus]!.view } : { group };
}

/** The split that's the `at`th in `allSplits` taken apart: its chats are just chats again. */
export function endGroup(split: SplitState, at: number): SplitState {
  if (isSplit(split)) {
    if (at === 0) return cleared(split);
    return { ...split, others: split.others.filter((_, i) => i !== at - 1) };
  }
  return { ...split, others: split.others.filter((_, i) => i !== at) };
}

/** The pane `step` away from the focused one (wrapping): its view, to go to. */
export function stepPane(split: SplitState, step: 1 | -1): View | undefined {
  if (!isSplit(split)) return undefined;
  const n = split.panes.length;
  return split.panes[(split.focus + step + n) % n]!.view;
}

/**
 * The divider right of pane `at` moved to `share` (its left edge's share of the whole width, from
 * the left of pane `at`): the two panes beside it trade width, each keeping its least.
 */
export function moveDivider(split: SplitState, at: number, share: number): SplitState {
  const sizes = normalSizes(split.sizes, split.panes.length);
  if (at < 0 || at >= sizes.length - 1) return split;
  const pair = sizes[at]! + sizes[at + 1]!;
  const left = Math.min(pair - SHARE_MIN, Math.max(SHARE_MIN, share));
  const next = sizes.map((x, i) => (i === at ? left : i === at + 1 ? pair - left : x));
  return { ...split, sizes: next };
}

/** Every pane as wide as the others (a divider double-clicked). */
export const evenOut = (split: SplitState): SplitState => ({ ...split, sizes: even(split.panes.length) });

/** The splits without the chats that are gone (archived, deleted): one left with fewer than two is no split. */
export function prune(split: SplitState, alive: (view: View) => boolean): SplitState {
  const all = [...split.panes, ...split.others.flatMap((g) => g.panes)];
  if (all.every((p) => alive(p.view))) return split;
  const dead = all.filter((p) => !alive(p.view)).map((p) => paneKey(p.view));
  let next = split;
  for (let i = split.panes.length - 1; i >= 0; i--) if (!alive(split.panes[i]!.view)) next = closePane(next, i).split;
  return { ...next, others: without(split.others, dead) };
}

/** The conversations the panes beside the focused one show (seen there too: no unread, no notification). */
export function besideChannels(split: SplitState, windowView: View): string[] {
  if (!splitShowing(split, windowView)) return [];
  return split.panes.filter((_, i) => i !== split.focus).flatMap((p) => (p.view.kind === 'workspace' ? [`ws:${p.view.id}`] : []));
}

const replaceAt = <T>(list: readonly T[], at: number, item: T): T[] => list.map((x, i) => (i === at ? item : x));

const sameView = (a: View, b: View): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What's kept between launches: the splits, their chats and their widths (never Full Screen). */
export function savedSplit(raw: unknown): SplitState {
  if (!raw || typeof raw !== 'object') return NO_SPLIT;
  const current = savedGroup(raw, 'saved');
  const list = (raw as { others?: unknown }).others;
  const waiting = Array.isArray(list) ? list.flatMap((g, i) => savedGroup(g, `saved-${i}`) ?? []) : [];
  // A chat is in one split at most: the first to name it keeps it.
  const others = without(waiting, current ? current.panes.map((p) => paneKey(p.view)) : []).slice(0, MAX_WAITING);
  return current ? { ...current, full: false, others } : { ...NO_SPLIT, others };
}

/** What a group's saved as, for the next launch. */
export const groupToSave = (g: Group): unknown => ({ panes: g.panes.map((p) => ({ view: p.view })), focus: g.focus, sizes: g.sizes });

function savedGroup(raw: unknown, tag: string): Group | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { panes?: unknown; focus?: unknown; sizes?: unknown };
  if (!Array.isArray(r.panes)) return undefined;
  const panes = r.panes.flatMap((p: unknown, i): Pane[] => {
    const view = (p as { view?: unknown } | null)?.view as View | undefined;
    if (!view || typeof view !== 'object') return [];
    if (view.kind === 'workspace' && typeof view.id === 'string') return [{ id: `${tag}-${i}`, view: { kind: 'workspace', id: view.id, tab: 'chat' } }];
    if (view.kind === 'assistant') return [{ id: `${tag}-${i}`, view: { kind: 'assistant' } }];
    return [];
  });
  if (panes.length < 2) return undefined;
  const kept = panes.slice(0, MAX_PANES);
  const focus = typeof r.focus === 'number' && r.focus >= 0 && r.focus < kept.length ? Math.floor(r.focus) : 0;
  const sizes = Array.isArray(r.sizes) ? normalSizes(r.sizes.slice(0, kept.length).map(Number), kept.length) : even(kept.length);
  return { panes: kept, focus, sizes };
}

/** Whether "Open Beside" means something for the chat `wsId`: a chat is on screen and it's another one. */
export function besideOffered(windowView: View, wsId: string): boolean {
  if (!besideable(windowView)) return false;
  return !(windowView.kind === 'workspace' && windowView.id === wsId);
}

/** Hues closer than this look the same on a header's faint tint. */
const HUE_NEAR = 14;
/** How far a pane's tint moves from another pane's of the same colour. */
const HUE_STEP = 22;

/**
 * The panes' tints, left to right: each its project's hue, except that one too close to a pane's
 * before it moves a little, so two chats of the same project still tell apart. Undefined: no tint.
 */
export function distinctHues(hues: readonly (number | undefined)[]): (number | undefined)[] {
  const taken: number[] = [];
  return hues.map((h) => {
    if (h === undefined) return undefined;
    let hue = h;
    for (let i = 0; i < 6 && taken.some((t) => Math.abs((((hue - t) % 360) + 540) % 360 - 180) < HUE_NEAR); i++) hue = (hue + HUE_STEP) % 360;
    taken.push(hue);
    return hue;
  });
}
