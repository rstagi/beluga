/**
 * Move to This Mac (BLG-1466): a worktree that runs on another computer of yours comes here with
 * its branch, changes not committed, scratch folder and conversation (Continue On, src/machines/move.ts).
 * The move needs that computer on, so one asked for while it's off waits here (Move When It's
 * Back) and starts by itself once it answers. Kept in localStorage, so a wait outlives the window.
 * Browser-safe and pure, apart from the store at the bottom.
 */

export interface MoveHere {
  /** The computer the worktree runs on. */
  readonly machine: string;
  readonly machineName: string;
  readonly wsId: string;
  readonly wsName: string;
  /** waiting: for the computer to answer; moving: on its way; failed: it stayed there; done: it's here as `made`. */
  readonly phase: 'waiting' | 'moving' | 'failed' | 'done';
  /** The step it's on, or why it failed. */
  readonly words?: string;
  /** The new worktree's id on This Mac, once done. */
  readonly made?: string;
}

export type MoveHereMap = Readonly<Record<string, MoveHere>>;

export const moveKey = (machine: string, wsId: string): string => `${machine}:${wsId}`;

/** The moves that can start now: waiting, on a computer that answers. */
export function dueMoves(moves: MoveHereMap, online: ReadonlySet<string>): readonly MoveHere[] {
  return Object.values(moves).filter((m) => m.phase === 'waiting' && online.has(m.machine));
}

/** What is kept past the window: only waits (a move cut off halfway waits again; done and failed are this window's). */
export function keptMoves(raw: unknown): MoveHereMap {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, MoveHere> = {};
  for (const v of Object.values(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const m = v as Partial<MoveHere>;
    if (typeof m.machine !== 'string' || typeof m.wsId !== 'string' || typeof m.machineName !== 'string' || typeof m.wsName !== 'string') continue;
    if (m.phase !== 'waiting' && m.phase !== 'moving') continue;
    out[moveKey(m.machine, m.wsId)] = { machine: m.machine, machineName: m.machineName, wsId: m.wsId, wsName: m.wsName, phase: 'waiting' };
  }
  return out;
}

export function withMove(moves: MoveHereMap, key: string, next: MoveHere | undefined): MoveHereMap {
  const { [key]: _gone, ...rest } = moves;
  return next ? { ...rest, [key]: next } : rest;
}

const KEY = 'beluga.moveHere.v1';
let moves: MoveHereMap = read();
const listeners = new Set<() => void>();

function read(): MoveHereMap {
  try {
    return keptMoves(JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}'));
  } catch {
    return {};
  }
}

export function putMove(key: string, next: MoveHere | undefined): void {
  moves = withMove(moves, key, next);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(moves));
  } catch {
    // Not kept past this window (private storage): the wait still holds while it's open.
  }
  for (const l of [...listeners]) l();
}

export const getMoves = (): MoveHereMap => moves;

export const subscribeMoves = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
