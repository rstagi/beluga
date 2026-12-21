import type { Pending } from './serve.js';

/**
 * A friend's task's time limit, with more time if you allow it (BLG-1504). A while before the end,
 * you're asked whether it may keep working: Allow gives it another limit's worth (and asks again
 * before that ends), Decline or no answer stops it at the end as before. A deadline the asker set
 * is never passed: no ask when it comes first, and more time stops at it.
 */

/** How long before the end you're asked (a quarter of the limit when the limit is short). */
export const MORE_TIME_ASK_AHEAD_MS = 5 * 60_000;

export interface RunClockOpts {
  readonly limitMs: number;
  /** The asker's deadline (epoch ms), if any. */
  readonly deadline?: number;
  readonly now: () => number;
  /** Ask you for more time (`workedMs` so far, `moreMs` it would get). */
  readonly ask: (workedMs: number, moreMs: number) => Pending;
  /** You allowed more time: it now runs until `until`. */
  readonly extended: (until: number) => void;
  /** Time is up: `why` for the requester. */
  readonly stop: (why: string) => void;
  /** What your name reads as (in the stop's words). */
  readonly owner: string;
}

const minutes = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);

/** Start the clock: → stop it (the run ended), which withdraws a card still open. */
export function startRunClock(opts: RunClockOpts): () => void {
  const start = opts.now();
  const { deadline, limitMs } = opts;
  const byDeadline = deadline !== undefined && deadline - start < limitMs;
  let end = byDeadline ? deadline! : start + limitMs;
  let open: Pending | undefined;
  let refused = false;
  let over = false;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  const aheadMs = Math.min(MORE_TIME_ASK_AHEAD_MS, Math.floor(limitMs / 4));

  const later = (fn: () => void, at: number): ReturnType<typeof setTimeout> => {
    const t = setTimeout(fn, Math.max(0, at - opts.now()));
    t.unref?.();
    return t;
  };

  const finish = (): void => {
    if (over) return;
    over = true;
    clearTimeout(askTimer);
    open?.withdraw();
    open = undefined;
    const why = byDeadline
      ? 'Stopped: its deadline passed'
      : end === deadline
        ? `Stopped: its deadline passed (after ${minutes(end - start)})`
        : `Stopped after ${minutes(end - start)}: ${refused ? `${opts.owner} didn't give it more time` : `${opts.owner} wasn't there to give it more time`}`;
    opts.stop(why);
  };

  const askMore = (): void => {
    if (over) return;
    const more = deadline !== undefined ? Math.min(limitMs, deadline - end) : limitMs;
    if (more <= 0) return;
    const pending = opts.ask(opts.now() - start, more);
    open = pending;
    void pending.answer.then(
      (answer) => {
        if (over || open !== pending) return;
        open = undefined;
        if (answer === 'no') {
          refused = !pending.expired?.();
          return;
        }
        end += more;
        clearTimeout(endTimer);
        endTimer = later(finish, end);
        opts.extended(end);
        schedule();
      },
      () => undefined,
    );
  };

  const schedule = (): void => {
    if (byDeadline || aheadMs <= 0) return;
    askTimer = later(askMore, end - aheadMs);
  };

  endTimer = later(finish, end);
  schedule();
  return () => {
    over = true;
    clearTimeout(endTimer);
    clearTimeout(askTimer);
    open?.withdraw();
    open = undefined;
  };
}
