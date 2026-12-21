/**
 * Automatic updates on a factory (BLG-1574), when an admin turned them on in Upkeep: at most once a
 * day, and only when nothing runs. The queue is held for a moment (nothing new starts), the update
 * goes in (`beluga update`, which restarts Beluga through the system's service), and the queue goes on
 * in order when it is back: waiting work keeps its place in the queue's own file. While anything runs
 * it waits and looks again later. When the update can't start, the hold goes and the admins hear why.
 */

export const UPDATING = 'Waiting: Beluga is updating on this factory; it goes on in a minute';
const DAY_MS = 86_400_000;

export interface AutoUpdateDeps {
  /** An admin turned automatic updates on. */
  readonly enabled: () => boolean;
  /** How many runs go on now. */
  readonly running: () => number;
  /** Hold all new work (why) or let it go (undefined). */
  readonly hold: (why: string | undefined) => void;
  /** Start the update (it restarts Beluga); throws when it can't. Undefined: this install can't update itself. */
  readonly run?: () => void;
  readonly notify: (text: string) => void;
  readonly now?: () => number;
}

export type AutoUpdateStep = 'off' | 'notYet' | 'waiting' | 'updating' | 'failed' | 'unsupported';

export class FactoryAutoUpdate {
  private lastTried = Number.NEGATIVE_INFINITY;
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: AutoUpdateDeps) {}

  /** One look: update now if it is on, due, and nothing runs. */
  tick(): AutoUpdateStep {
    if (!this.deps.enabled()) return 'off';
    const now = this.deps.now?.() ?? Date.now();
    if (now - this.lastTried < DAY_MS) return 'notYet';
    if (!this.deps.run) return 'unsupported';
    if (this.deps.running() > 0) return 'waiting';
    this.lastTried = now;
    this.deps.hold(UPDATING);
    try {
      this.deps.run();
      return 'updating';
    } catch (err) {
      this.deps.hold(undefined);
      this.deps.notify(`the automatic update didn’t start, so it stays on this version: ${err instanceof Error ? err.message : String(err)}`);
      return 'failed';
    }
  }

  /** Look every `everyMs` (default 10 minutes). */
  watch(everyMs = 10 * 60_000): this {
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    return this;
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
