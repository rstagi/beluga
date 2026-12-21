import type { ConvSummary, HomeView } from './protocol';

/**
 * Home's Running and Waiting to send across your computers (BLG-1432), as Needs You already is
 * (needs.ts): each computer's own home view, every item saying which computer it is on. Pure:
 * lib/store.ts uses it, tests/companion-homes.test.ts runs it.
 */

/** A computer of yours and the home view the phone has of it (live or kept). */
export interface ComputerHome {
  readonly id: string;
  readonly name: string;
  readonly home: HomeView | undefined;
}

/** A conversation running on one of your computers: a tap opens it there. */
export interface RunningThere {
  readonly c: ConvSummary;
  readonly on: { readonly id: string; readonly name: string };
}

export type WaitingMessage = NonNullable<HomeView['waiting']>[number];

/** A message waiting for a computer that's offline; `on`: the computer it waits on (none: your Mac). */
export interface WaitingHere extends WaitingMessage {
  readonly on?: string;
}

const isRunning = (c: ConvSummary): boolean => c.status === 'working' || c.status === 'waiting';

/** What runs on each computer, newest first per computer, in the order your computers are listed. */
export function runningOn(computers: readonly ComputerHome[]): RunningThere[] {
  return computers.flatMap(({ id, name, home }) => (home?.running ?? []).filter(isRunning).map((c) => ({ c, on: { id, name } })));
}

/**
 * Your Mac's waiting messages, then each computer's (a Mac or PC with the app keeps its own
 * outbox). The same message is listed once, by its id.
 */
export function waitingAll(mac: readonly WaitingMessage[] | undefined, computers: readonly ComputerHome[]): WaitingHere[] {
  const seen = new Set<string>();
  const out: WaitingHere[] = [];
  const add = (w: WaitingMessage, on?: string) => {
    if (seen.has(w.id)) return;
    seen.add(w.id);
    out.push(on ? { ...w, on } : { ...w });
  };
  for (const w of mac ?? []) add(w);
  for (const c of computers) for (const w of c.home?.waiting ?? []) add(w, c.id);
  return out;
}
