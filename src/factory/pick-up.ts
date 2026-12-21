import { z } from 'zod';
import type { Store } from '../core/store.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type FactoryView, type PickUp, pickUpNeedId } from '../shared/factory.js';

/**
 * Ready to pick up (BLG-1617): the work a factory ran for you while you were away waits as a card
 * when one of your computers is back, and Continue Here brings it home with Continue On.
 *
 * The rule, kept by the factory (docs/factory.md, "Ready to pick up"):
 * - You are away while none of your devices is linked to the factory (your id has left its
 *   `askers`, src/machines/asker-presence.ts: 15 minutes after your last link went).
 * - When you are back, each chat or worktree of yours (you own it, not archived) that ran there
 *   while you were away (an agent message in it since you went) is marked ready to pick up.
 * - A mark goes when it is moved or archived (it's no longer there), or when a new turn starts in
 *   it after it was marked (you, or whom you let in, wrote in it there). Not Now is your own
 *   computer's: it hides that card there and the chat stays on the factory.
 */

const Mark = z.object({ owner: z.string().max(128), at: z.number().int().nonnegative() }).strict();
const PickUpFile = z.object({
  v: z.literal(1),
  /** When each member went (no linked device), until they're back. */
  away: z.record(z.string().max(128), z.number().int().nonnegative()).default({}),
  /** Work ready to pick up, by its workspace id. */
  marks: z.record(z.string().max(64), Mark).default({}),
});
export type PickUpState = z.infer<typeof PickUpFile>;

/** One chat or worktree as the rule reads it. */
export interface PickUpItem {
  readonly id: string;
  readonly owner: string;
}

/** Its runs, from the log: when the newest started, and when anything was last heard in it. */
export interface RunTimes {
  readonly start: number;
  readonly heard: number;
}

export interface PickUpInput {
  /** The members' chats and worktrees there now (not archived). */
  readonly items: readonly PickUpItem[];
  readonly runs: (id: string) => RunTimes | undefined;
  /** Whether a member has a device linked (or one that went less than 15 minutes ago). */
  readonly present: (peer: string) => boolean;
  /** The members now. */
  readonly members: readonly string[];
  readonly now: number;
}

/** The rule, on fixed inputs: who went, who came back (their work that ran is marked), and which marks go. */
export function stepPickUp(prev: PickUpState, input: PickUpInput): PickUpState {
  const away: Record<string, number> = {};
  const marks: Record<string, z.infer<typeof Mark>> = {};
  const here = new Map(input.items.map((i) => [i.id, i]));
  // Marks stay while their item is there, still theirs, and nobody started a turn in it since.
  for (const [id, m] of Object.entries(prev.marks)) {
    const item = here.get(id);
    if (!item || item.owner !== m.owner) continue;
    if ((input.runs(id)?.start ?? 0) > m.at) continue;
    marks[id] = m;
  }
  for (const peer of input.members) {
    const went = prev.away[peer];
    if (!input.present(peer)) {
      away[peer] = went ?? input.now;
      continue;
    }
    if (went === undefined) continue;
    // Back: what ran while they were away waits for them.
    for (const item of input.items) {
      if (item.owner !== peer || marks[item.id]) continue;
      const runs = input.runs(item.id);
      if (runs && runs.heard >= went) marks[item.id] = { owner: peer, at: input.now };
    }
  }
  return { v: 1, away, marks };
}

const same = (a: PickUpState, b: PickUpState): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The marks and who's away (~/.beluga/factory/pick-up.json). */
export class PickUpBook {
  private state: PickUpState;

  constructor(private readonly file: string) {
    const parsed = PickUpFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, away: {}, marks: {} };
  }

  step(input: PickUpInput): void {
    const next = stepPickUp(this.state, input);
    if (same(next, this.state)) return;
    this.state = next;
    writeJson(this.file, next);
  }

  /** A member's marks: workspace id → when it was marked. */
  marksOf(peer: string): ReadonlyArray<readonly [string, number]> {
    return Object.entries(this.state.marks).flatMap(([id, m]) => (m.owner === peer ? [[id, m.at] as const] : []));
  }
}

/** Each conversation's runs, from the log's agent messages. */
export function runTimes(log: ReadonlyArray<{ readonly type: string; readonly channel: string; readonly ts: number; readonly lastAt?: number }>): Map<string, RunTimes> {
  const out = new Map<string, RunTimes>();
  for (const l of log) {
    if (l.type !== 'agent') continue;
    const had = out.get(l.channel);
    out.set(l.channel, { start: Math.max(had?.start ?? 0, l.ts), heard: Math.max(had?.heard ?? 0, l.ts, l.lastAt ?? 0) });
  }
  return out;
}

/** On your computer: a notification once for each new card (and the phone with it). */
export function watchPickUps(store: Pick<Store, 'getState' | 'subscribe'>, tell: (p: PickUp, factory: FactoryView, need: string) => void): () => void {
  const told = new Set<string>();
  let last: unknown;
  return store.subscribe(() => {
    const factories = (store.getState() as { factories?: readonly FactoryView[] }).factories;
    if (factories === last) return;
    last = factories;
    for (const f of factories ?? []) {
      for (const p of f.pickUp ?? []) {
        const need = pickUpNeedId(f.id, p);
        if (told.has(need)) continue;
        told.add(need);
        tell(p, f, need);
      }
    }
  });
}
