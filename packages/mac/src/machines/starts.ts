import type { View } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { ReadyRun } from '@beluga/machines/ready-model.js';

/**
 * Work starting on one of your computers (BLG-788), each kept until it's made or you let it go
 * (BLG-1435): its page shows while you're on it, and its sidebar row ("Being made on build-box")
 * stays when you go elsewhere. A start that fails keeps what you sent and what you added, with Try
 * Again, whether you watched it or not: a sent message never vanishes.
 */

export interface Starting {
  /** Its own key: Try Again keeps it, so its row and page stay the same one. */
  readonly id: string;
  readonly machine: MachineView;
  readonly kind: 'worktree' | 'chat' | 'plan' | 'sentinel';
  /** What's being started, in words ("a worktree in bob-api"). */
  readonly what: string;
  /** The project it's in, by this Mac's name (its row sits under it); none: outside a project. */
  readonly project?: string;
  readonly phase: 'connecting' | 'ready' | 'starting' | 'failed';
  /** Getting the project ready there (its steps). */
  readonly run?: ReadyRun;
  /** The computer's client, once it's there (GettingReady follows the run with it). */
  readonly client?: SocketClient;
  readonly error?: string;
  /** The window shows its page (going elsewhere leaves it to finish on its own, with its row). */
  readonly shown: boolean;
  /** Where the window was when its page was shown. */
  readonly from: View;
  /** Start it again, the same way (Try Again, on its page). */
  readonly retry?: () => void;
  /** What you sent to start it: shown at once as yours, before it's there (BLG-1419). */
  readonly first?: string;
  /** What you added while it gets there: sent to it, in order, as soon as it's made. */
  readonly queued: readonly string[];
}

let starts: readonly Starting[] = [];
const listeners = new Set<() => void>();
const set = (next: readonly Starting[]): void => {
  starts = next;
  for (const l of [...listeners]) l();
};

export const startsNow = (): readonly Starting[] => starts;
export const startOf = (id: string): Starting | undefined => starts.find((s) => s.id === id);
export function subscribeStarts(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

let seq = 0;
export const newStartId = (): string => `start-${Date.now().toString(36)}-${++seq}`;

/** Add a start, or put it back in its place (Try Again). One page at a time: a shown one hides the rest. */
export function putStart(s: Starting): void {
  const rest = starts.map((x) => (s.shown && x.shown && x.id !== s.id ? { ...x, shown: false } : x));
  set(rest.some((x) => x.id === s.id) ? rest.map((x) => (x.id === s.id ? s : x)) : [...rest, s]);
}

export function patchStart(id: string, p: Partial<Omit<Starting, 'id'>>): void {
  if (startOf(id)) set(starts.map((x) => (x.id === id ? { ...x, ...p } : x)));
}

/** It's made (its messages go to it), or you let it go. */
export const removeStart = (id: string): void => set(starts.filter((x) => x.id !== id));

/** It couldn't start: kept, with its messages and why, page or not (its row says so). */
export const failStart = (id: string, error: string): void => patchStart(id, { phase: 'failed', error });

/** Its page, from its row: shown where the window is now. */
export function showStart(id: string, from: View): void {
  if (startOf(id)) set(starts.map((x) => (x.id === id ? { ...x, shown: true, from } : x.shown ? { ...x, shown: false } : x)));
}

/** Leave its page: it goes on (or waits, failed) in its row. */
export const hideStart = (id: string): void => patchStart(id, { shown: false });

/**
 * You asked for something new (New worktree, New chat): every start's page steps aside, and each
 * goes on in its own row with its messages. Its page shows again only from its row, never because
 * the new page looks like the one it was started from (a second New worktree in the same project).
 */
export function leaveStarts(): void {
  if (starts.some((x) => x.shown)) set(starts.map((x) => (x.shown ? { ...x, shown: false } : x)));
}

/** Add a message while it gets there: it waits here and goes to the new chat as soon as it's made. */
export function queueOnStart(id: string, text: string): void {
  const s = startOf(id);
  if (s && text.trim()) patchStart(id, { queued: [...s.queued, text] });
}

/** Take a waiting message back out (it isn't sent anywhere yet). */
export function dropQueuedOnStart(id: string, at: number): void {
  const s = startOf(id);
  if (s) patchStart(id, { queued: s.queued.filter((_, i) => i !== at) });
}

/** Tests only: start from nothing. */
export const resetStarts = (): void => set([]);
