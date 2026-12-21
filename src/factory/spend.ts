import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * A daily spend limit per member on the factory's own API key (BLG-1574). Usage in money (what the
 * runs report, agent/usage.ts) is counted per member for the factory's own day (its own midnight,
 * in its own time zone). Past the limit, that member's work on the key waits in the queue with why
 * until tomorrow; others' work, and their own work on their own subscription, goes on. A run already
 * going is asked to stop at the end of its step, then waits. Subscriptions have no price to count:
 * only keys are limited.
 */

const SpendFile = z.object({ day: z.string().max(10), by: z.record(z.string().max(200), z.number().nonnegative()).catch({}) });

/** The factory's own day for a moment: YYYY-MM-DD in its time zone. */
export const dayOf = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const overWords = (factory: string, limit: number): string =>
  `Waiting: you reached today’s limit (${limit.toFixed(2)}) on ${factory}’s key: it goes on tomorrow, or pick another Runs With`;

export class SpendBook {
  private state: z.infer<typeof SpendFile>;

  constructor(
    private readonly dir: string | undefined,
    private readonly now: () => number = Date.now,
  ) {
    this.state = this.read() ?? { day: dayOf(now()), by: {} };
  }

  /** What a member spent on the factory's key today. */
  spent(peer: string): number {
    this.roll();
    return this.state.by[peer] ?? 0;
  }

  /** A run on the key reported more usage: added to its owner's day. Answers whether they are past `limit` now. */
  add(peer: string, cost: number, limit?: number): boolean {
    this.roll();
    if (cost > 0) {
      this.state = { ...this.state, by: { ...this.state.by, [peer]: (this.state.by[peer] ?? 0) + cost } };
      this.save();
    }
    return this.over(peer, limit);
  }

  over(peer: string, limit: number | undefined): boolean {
    return limit !== undefined && this.spent(peer) >= limit;
  }

  /** A new day: everyone starts again. */
  private roll(): void {
    const today = dayOf(this.now());
    if (this.state.day === today) return;
    this.state = { day: today, by: {} };
    this.save();
  }

  private get file(): string | undefined {
    return this.dir && path.join(this.dir, 'spend.json');
  }

  private read(): z.infer<typeof SpendFile> | undefined {
    if (!this.file) return undefined;
    try {
      const parsed = SpendFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(`${this.file}.tmp`, `${JSON.stringify(this.state)}\n`, { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // Kept in memory.
    }
  }
}
