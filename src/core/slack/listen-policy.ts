/**
 * Which of a team's Belugas hold the Slack connection (docs/slack.md, Listeners). Slack sends each
 * event to one open connection of the app, at random, and allows ten. So a few listeners are
 * enough, and Slack itself is the count: each connection's `hello` says how many are open. A Beluga
 * that finds too many closes its own and looks again later; an always-on computer looks again
 * sooner than a laptop, so the listeners drift towards the computers that stay up. No list of
 * members, no vote. Pure.
 */

/** Listeners a team keeps by default. */
export const DEFAULT_LISTENERS = 3;
/** Slack's own limit of open connections per app. */
export const SLACK_MAX_CONNECTIONS = 10;

/** How often a Beluga that stood by looks again whether a listener is needed. */
/** A factory (always on, BLG-1540) looks again soonest: listening drifts to it. */
export const STANDBY_LOOK_MS = { server: 60_000, desktop: 2 * 60_000, laptop: 8 * 60_000 } as const;
/** After a connection failed: waits that grow, to this. */
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

export type ComputerKind = keyof typeof STANDBY_LOOK_MS;

/** After `hello`: keep the connection, or close it and stand by. `count` includes this one. */
export function keepListening(count: number | undefined, wanted = DEFAULT_LISTENERS): boolean {
  if (count === undefined) return true;
  return count <= Math.min(Math.max(1, wanted), SLACK_MAX_CONNECTIONS);
}

/** When to look again after standing by, with a little jitter so the team's Belugas don't all come at once. */
export function standbyWait(kind: ComputerKind, random: () => number = Math.random): number {
  const base = STANDBY_LOOK_MS[kind];
  return Math.round(base * (0.8 + random() * 0.4));
}

/** When to try again after the `failures`-th failure in a row (1 is the first). */
export function retryWait(failures: number, random: () => number = Math.random): number {
  const exp = RETRY_FIRST_MS * 2 ** Math.max(0, Math.min(failures - 1, 10));
  return Math.round(Math.min(exp, RETRY_MAX_MS) * (0.75 + random() * 0.5));
}
