import { z } from 'zod';

/**
 * Work that needs exactly one of your computers (BLG-1482): the scheduled sentinels, answering a
 * friend's ask, keeping the account's old address open for friends on an older Beluga. Never the
 * friends network itself, never delivering messages: every computer does those.
 *
 * Each duty has at most one owner among the computers linked to each other, picked without a
 * server and without a vote:
 *
 *  - An owner keeps it while it's linked to the others. Nobody else claims a duty a linked
 *    computer holds, except that a computer with the app takes it from one without (a server that
 *    stood in while your Macs slept gives it back when one wakes).
 *  - When nobody linked holds it, the first computer by rank claims it: one with the app before a
 *    computer without (`app`), then the lowest address. Only that one claims, so two never race.
 *  - The owner goes away (it sleeps, quits, drops off): its link goes, and the next by rank claims
 *    within a round. That is the takeover, and nobody sees it.
 *  - Two computers that lost each other may both hold a duty while apart. When they meet again,
 *    the earlier claim keeps it (then the lower address) and the other lets go at once.
 *
 * A computer that just started waits `settleMs` to hear the others before claiming, unless it has
 * no other computers at all.
 */

export const DutyNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);

/** What one computer says about its duties to the others (in an `acct` frame, `k: 'duty'`). */
export const DutyFrame = z.object({
  k: z.literal('duty'),
  /** It has the app (it goes before a computer without one). */
  app: z.boolean(),
  /** The duties it may take. */
  can: z.array(DutyNameSchema).max(32),
  /** The duties it holds, each since when (its own clock: only compared with the other claim's). */
  held: z.array(z.object({ d: DutyNameSchema, since: z.number().int().min(0) })).max(32),
});
export type DutyFrame = z.infer<typeof DutyFrame>;

interface Sibling {
  readonly addr: string;
  frame?: DutyFrame;
}

export interface DutiesOptions {
  /** This computer's address (ties go to the lower one). */
  readonly self: string;
  readonly app: boolean;
  /** Say this computer's duties to the others linked now. */
  readonly broadcast: (frame: DutyFrame) => void;
  /** This computer has other computers in its account (none: it claims at once). */
  readonly hasSiblings: () => boolean;
  readonly settleMs?: number;
  readonly now?: () => number;
}

const SETTLE_MS = 3_000;

export class Duties {
  private readonly can = new Set<string>();
  private readonly held = new Map<string, number>();
  private readonly siblings = new Map<string, Sibling>();
  private readonly listeners = new Set<(duty: string, held: boolean) => void>();
  private readonly startedAt: number;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly opts: DutiesOptions) {
    this.startedAt = this.now();
  }

  /** This computer may take `duty` (or no longer may: it lets go). */
  offer(duty: string, on = true): void {
    DutyNameSchema.parse(duty);
    if (on) this.can.add(duty);
    else {
      this.can.delete(duty);
      this.drop(duty);
    }
    this.decide();
    this.say();
  }

  holds(duty: string): boolean {
    return this.held.has(duty);
  }

  /** Hear when this computer takes or lets go of a duty. */
  onChange(fn: (duty: string, held: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** Which computer holds `duty`, as far as this one knows (its address), or undefined. */
  holder(duty: string): string | undefined {
    if (this.held.has(duty)) return this.opts.self;
    for (const s of this.siblings.values()) if (s.frame?.held.some((h) => h.d === duty)) return s.addr;
    return undefined;
  }

  /** A link to another computer of yours came up (it says its duties next). */
  linked(addr: string): void {
    if (!this.siblings.has(addr)) this.siblings.set(addr, { addr });
    this.say();
  }

  /** That computer's link went: its duties are free for the next by rank. */
  unlinked(addr: string): void {
    if (this.siblings.delete(addr)) this.decide();
  }

  /** What another computer of yours said. */
  heard(addr: string, raw: unknown): void {
    const frame = DutyFrame.safeParse(raw);
    if (!frame.success) return;
    this.siblings.set(addr, { addr, frame: frame.data });
    this.decide();
  }

  /** Decide again now (a round: after starting, and now and then). */
  tick(): void {
    this.decide();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const duty of [...this.held.keys()]) this.drop(duty);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private decide(): void {
    if (this.closed) return;
    let changed = false;
    for (const duty of this.can) {
      const mine = this.held.get(duty);
      const others = [...this.siblings.values()].flatMap((s) => {
        const h = s.frame?.held.find((x) => x.d === duty);
        return h && s.frame ? [{ addr: s.addr, since: h.since, app: s.frame.app }] : [];
      });
      if (mine !== undefined) {
        // A computer with the app goes before one without; between two alike (they lost each other
        // for a while), the earlier claim keeps it, then the lower address.
        const beaten = others.some((o) => (o.app && !this.opts.app) || (o.app === this.opts.app && (o.since < mine || (o.since === mine && o.addr < this.opts.self))));
        if (beaten) {
          this.drop(duty);
          changed = true;
        }
        continue;
      }
      // Held by a computer at least as fit: it keeps it. One without the app gives way to one with it.
      if (others.some((o) => o.app || !this.opts.app)) continue;
      if (!this.firstFor(duty)) continue;
      if (this.opts.hasSiblings() && this.now() - this.startedAt < (this.opts.settleMs ?? SETTLE_MS)) {
        this.later();
        continue;
      }
      this.held.set(duty, this.now());
      for (const fn of this.listeners) fn(duty, true);
      changed = true;
    }
    if (changed) this.say();
  }

  /** This computer comes first for `duty` among the linked ones that may take it. */
  private firstFor(duty: string): boolean {
    const rank = (app: boolean, addr: string): string => `${app ? 0 : 1}:${addr}`;
    const mine = rank(this.opts.app, this.opts.self);
    for (const s of this.siblings.values()) {
      if (!s.frame) {
        // Linked but not heard yet: wait for what it says.
        if (this.opts.hasSiblings()) return false;
        continue;
      }
      if (s.frame.can.includes(duty) && rank(s.frame.app, s.addr) < mine) return false;
    }
    return true;
  }

  private drop(duty: string): void {
    if (!this.held.delete(duty)) return;
    for (const fn of this.listeners) fn(duty, false);
  }

  private later(): void {
    if (this.timer) return;
    const wait = Math.max(50, (this.opts.settleMs ?? SETTLE_MS) - (this.now() - this.startedAt));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.decide();
    }, wait);
    this.timer.unref?.();
  }

  private say(): void {
    if (this.closed) return;
    this.opts.broadcast({ k: 'duty', app: this.opts.app, can: [...this.can], held: [...this.held].map(([d, since]) => ({ d, since })) });
  }
}
