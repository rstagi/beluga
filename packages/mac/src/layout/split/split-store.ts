import { useSyncExternalStore } from 'react';
import type { View } from '@beluga/core/store.js';
import { NO_SPLIT, type SplitState, groupToSave, isSplit, savedSplit } from './split-model.js';

/**
 * The window's chats side by side (split-model.ts), kept for the window and saved between
 * launches (the chats and their widths; Full Screen starts off).
 */

const KEY = 'beluga.split.v1';

let state: SplitState = load();
const listeners = new Set<() => void>();
let nextId = 0;

function load(): SplitState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? savedSplit(JSON.parse(raw)) : NO_SPLIT;
  } catch {
    return NO_SPLIT;
  }
}

function save(next: SplitState): void {
  try {
    if (!isSplit(next) && !next.others.length) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ ...(isSplit(next) ? (groupToSave(next) as object) : {}), others: next.others.map(groupToSave) }));
  } catch {
    // Private mode, or full: the split just isn't kept.
  }
}

export const getSplit = (): SplitState => state;

export function setSplit(next: SplitState): void {
  if (next === state) return;
  const was = state;
  // One chat left is no split on screen (the waiting ones stay).
  state = next.panes.length < 2 && (next.panes.length || next.sizes.length || next.full) ? { ...next, panes: [], focus: 0, sizes: [], full: false } : next;
  if (state === was) return;
  save(state);
  for (const l of [...listeners]) l();
}

export const subscribeSplit = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A new pane's id (its React key). */
export const newPaneId = (): string => `pane-${++nextId}`;

/**
 * The chat on screen alone is drawn as a pane too (SplitView.tsx), with this id: opening a chat
 * beside it gives its pane this id, and the pane left when the split ends passes its id back. So
 * that chat stays drawn (its list, its scroll, its images) as the split comes and goes.
 */
let soloId = newPaneId();

export const soloPaneId = (): string => soloId;

/** The pane `id` is the chat left on screen as the split ends. */
export const keepAsSolo = (id: string | undefined): void => {
  if (id) soloId = id;
};

/** `split`, its pane holding the chat on screen (`onScreen` says which) given the solo pane's id. */
export function carrySolo(split: SplitState, onScreen: (view: View) => boolean): SplitState {
  if (split.panes.some((p) => p.id === soloId)) return split;
  const at = split.panes.findIndex((p) => onScreen(p.view));
  if (at < 0) return split;
  return { ...split, panes: split.panes.map((p, i) => (i === at ? { ...p, id: soloId } : p)) };
}

export function useSplit<T>(pick: (s: SplitState) => T): T {
  return useSyncExternalStore(subscribeSplit, () => pick(state));
}

/*
 * How panes come and go (SplitView.tsx): a pane opened just now grows in from nothing; a pane
 * closing shrinks away before it's gone. Window-only, never saved.
 */
const entering = new Set<string>();
const leaving = new Set<string>();
const motionListeners = new Set<() => void>();
let motionVersion = 0;

function moved(): void {
  motionVersion++;
  for (const l of [...motionListeners]) l();
}

/** The pane `id` was opened just now: it grows in. */
export function markEntering(id: string): void {
  if (entering.has(id)) return;
  entering.add(id);
  moved();
}

/** Whether the pane `id` grows in (read as it's first drawn; `doneEntering` once it has). */
export const isEntering = (id: string): boolean => entering.has(id);

export function doneEntering(id: string): void {
  if (entering.delete(id)) moved();
}

export function markLeaving(id: string, on: boolean): void {
  if (on === leaving.has(id)) return;
  if (on) leaving.add(id);
  else leaving.delete(id);
  moved();
}

const subscribeMotion = (l: () => void): (() => void) => {
  motionListeners.add(l);
  return () => void motionListeners.delete(l);
};

/** Whether the pane `id` is on its way out. */
export function useLeaving(id: string): boolean {
  useSyncExternalStore(subscribeMotion, () => motionVersion);
  return leaving.has(id);
}

/** A pane is growing in or shrinking away now: the others hold their chats at their new widths meanwhile. */
export function useSplitMoving(): boolean {
  return useSyncExternalStore(subscribeMotion, () => entering.size > 0 || leaving.size > 0);
}

/** Whether the pane `id` is on its way out (read in a draw that `useSplitMoving` keeps current). */
export const isLeaving = (id: string): boolean => leaving.has(id);
