import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { type HoldScope, holdKey } from './health.js';
import {
  type EndpointGate,
  type EndpointSample,
  type Gate,
  type Judged,
  type PressurePort,
  RESOURCE_WORDS,
  judge,
  newEndpointGate,
  newGate,
  stepEndpoint,
  stepGate,
} from './pressure.js';

/**
 * A factory's queue (BLG-1525): how many runs start at once, and who goes next. The agent host's
 * pump (core/agent-host.ts) asks it before each run on a factory; outside a factory none is
 * attached and prefs.parallelRuns holds as it always did.
 *
 * Two kinds of gate, each with a limit that moves by itself (pressure.ts) unless an admin pins it:
 * the computer (every run, on a subscription too: each is processes, memory and builds here), and
 * each local model server. The order when something waits: the oldest waiting item of the member
 * who runs the least, so one person with fifty tasks can't starve the others; with nobody else
 * waiting they get every slot. The order and the learned limits are kept in the factory's own file.
 *
 * It never stops running work to make room.
 */

/** One waiting at a gate: whose it is, and since when. */
export interface Waiter {
  readonly key: string;
  readonly owner: string;
  readonly at: number;
  /** An admin put it at this place in line: it goes before the fair order. */
  readonly place?: number;
}

/** Who goes next: one an admin placed first (by place); else the member running the least, their oldest first; ties to the oldest item. */
export function nextUp(waiting: readonly Waiter[], runningBy: Readonly<Record<string, number>>): string | undefined {
  const placed = (w: Waiter): number => w.place ?? Number.POSITIVE_INFINITY;
  return [...waiting].sort((a, b) => placed(a) - placed(b) || (runningBy[a.owner] ?? 0) - (runningBy[b.owner] ?? 0) || a.at - b.at || a.key.localeCompare(b.key))[0]?.key;
}

/** Readings kept to decide on (a minute at one every five seconds). */
const WINDOW = 12;
const SAMPLES = 60;
/** The computer's limit before it has learned one. */
export const COMPUTER_START = 4;
/** A waiting conversation asks again about every 200 ms (the pump): one that didn't for this long isn't waiting any more. */
const ASKED_MS = 2_000;

const GateFile = z.object({
  limit: z.number().int().min(1).max(64),
  pinned: z.number().int().min(1).max(64).optional(),
  ceiling: z.number().int().min(1).max(64).optional(),
  changedAt: z.number(),
  plateau: z.number().int().min(1).max(64).optional(),
  history: z.array(z.object({ at: z.number(), limit: z.number() })).max(200).catch([]),
});
const QueueFile = z.object({
  waiting: z.array(z.object({ key: z.string().min(1).max(200), owner: z.string().max(200), at: z.number(), place: z.number().optional() })).max(5000).catch([]),
  computer: GateFile.optional().catch(undefined),
  endpoints: z.record(z.string().max(400), GateFile).catch({}),
  perMember: z.number().int().min(1).max(64).optional().catch(undefined),
});

export interface FactoryQueueDeps {
  /** The factory's name, as its members read it ("build-box"). */
  readonly name: string;
  /** Where its file is kept; undefined: kept in memory only. */
  readonly dir?: string;
  readonly now?: () => number;
  /** Whose work a conversation is (its item's owner, never whoever sent the last message). */
  readonly ownerOf?: (channel: string) => string | undefined;
  /** The local model server a conversation runs on, and whether it takes several requests at once; undefined: none. */
  readonly endpointOf?: (channel: string) => { readonly url: string; readonly parallel: boolean } | undefined;
  /**
   * Under severe memory pressure (memory nearly gone): ask a conversation's run to stop at the end of
   * its current step, its work put back at the front of its line (agent-host.ts yieldRun). False: it couldn't.
   */
  readonly yieldRun?: (channel: string, why: string) => boolean;
  /** The sign-in a conversation's work runs on (its stateKey), for a sign-in's hold (health.ts); undefined: none. */
  readonly signInOf?: (channel: string) => string | undefined;
  /** Another reason a conversation's next run waits (a member past today's spend on the factory's key, spend.ts); undefined: none. */
  readonly gateOf?: (channel: string) => string | undefined;
}

/** One running now, or one that ended in the last day. */
export interface Ran {
  readonly key: string;
  readonly owner: string;
  readonly at: number;
  readonly ended?: number;
}

/** Severe pressure asks one more run to yield at most this often. */
const YIELD_GAP_MS = 30_000;
const DAY_MS = 86_400_000;

/** May a conversation's next run start now; if not, why, in plain words. */
export type Admission = { readonly go: true } | { readonly go: false; readonly why: string; readonly limit: number; readonly running: number };

export class FactoryQueue {
  private computer: Gate;
  private readonly endpoints = new Map<string, EndpointGate>();
  private readonly waiting = new Map<string, Waiter>();
  /** Where kept items were in line before a restart: they keep their place when they come back. */
  private readonly before = new Map<string, Waiter>();
  private readonly running = new Map<string, { readonly key: string; readonly owner: string; readonly at: number; readonly endpoint?: string }>();
  /** What ended in the last day, newest last. */
  private ended: Ran[] = [];
  /** An admin's ceiling for each member (undefined: none). */
  private perMember?: number;
  private yieldedAt = 0;
  private readonly window: Judged[] = [];
  private readonly samples = new Map<string, EndpointSample[]>();
  private timer?: NodeJS.Timeout;
  /** When each waiting one last asked to start. */
  private readonly asked = new Map<string, number>();
  private slots = 0;
  /** Parts of the queue on hold (health.ts: a full disk, a model server down, a sign-in out), by holdKey: why. */
  private readonly holds = new Map<string, string>();

  /** The factory's name, as its members read it. */
  get name(): string {
    return this.deps.name;
  }

  constructor(private readonly deps: FactoryQueueDeps) {
    const kept = this.read();
    this.computer = kept?.computer ?? newGate(COMPUTER_START, this.now);
    for (const [url, g] of Object.entries(kept?.endpoints ?? {})) this.endpoints.set(url, g);
    for (const w of kept?.waiting ?? []) this.before.set(w.key, w);
    this.perMember = kept?.perMember;
  }

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- what the pump asks and tells

  /** A conversation's next run waits for a slot (said again each time it asks: its place stays). */
  wait(key: string, owner?: string): void {
    if (this.waiting.has(key)) return;
    const was = this.before.get(key);
    this.waiting.set(key, { key, owner: this.deps.ownerOf?.(key) ?? owner ?? was?.owner ?? key, at: was?.at ?? this.now });
    this.before.delete(key);
    this.save();
  }

  /** It won't run after all (dropped, the chat gone). */
  leave(key: string): void {
    this.asked.delete(key);
    if (this.waiting.delete(key)) this.save();
  }

  admit(key: string, owner?: string): Admission {
    this.wait(key, owner);
    this.asked.set(key, this.now);
    const runningNow = this.running.size;
    const all = this.computer;
    const held = this.heldFor(key);
    if (held) return { go: false, why: held, limit: all.limit, running: runningNow };
    if (all.holding) return { go: false, why: `Waiting: ${this.deps.name} is short of ${RESOURCE_WORDS[all.holding]}`, limit: all.limit, running: runningNow };
    if (runningNow >= all.limit) return { go: false, why: `Waiting: ${this.deps.name} runs ${all.limit} at once now`, limit: all.limit, running: runningNow };
    const mine = this.waiting.get(key)!.owner;
    const theirs = this.runningBy()[mine] ?? 0;
    if (this.perMember !== undefined && theirs >= this.perMember) return { go: false, why: `Waiting: each member runs ${this.perMember} at once here`, limit: this.perMember, running: theirs };
    const full = this.endpointFull(key);
    if (full) return { go: false, why: `Waiting: the local model is at its speed limit (${full.limit} running)`, limit: full.limit, running: full.on };
    // Among those that could start now and still ask (a conversation that stopped asking left the line).
    const now = this.now;
    const candidates = [...this.waiting.values()].filter((w) => w.key === key || (now - (this.asked.get(w.key) ?? 0) <= ASKED_MS && !this.endpointFull(w.key) && !this.heldFor(w.key)));
    const first = nextUp(candidates, this.runningBy());
    if (first !== key) return { go: false, why: 'Waiting: others waited longer, or run less now', limit: all.limit, running: runningNow };
    return { go: true };
  }

  /** It starts: out of line, holding a slot until the returned function is called. */
  start(key: string): () => void {
    const w = this.waiting.get(key);
    this.waiting.delete(key);
    const endpoint = this.deps.endpointOf?.(key)?.url;
    this.asked.delete(key);
    const slot = `${++this.slots}`;
    const ran = { key, owner: w?.owner ?? this.deps.ownerOf?.(key) ?? key, at: this.now };
    this.running.set(slot, { ...ran, ...(endpoint ? { endpoint } : {}) });
    this.save();
    return () => {
      if (!this.running.delete(slot)) return;
      const now = this.now;
      this.ended = [...this.ended.filter((r) => now - (r.ended ?? r.at) < DAY_MS), { ...ran, ended: now }].slice(-200);
    };
  }

  // ---- readings

  /** One reading of the machine: the computer's gate moves by the rule. */
  observe(port: PressurePort | { readonly read: () => ReturnType<PressurePort['read']> }): void {
    const reading = port.read();
    this.window.push(judge(reading));
    if (this.window.length > WINDOW) this.window.shift();
    const busy = this.running.size >= this.computer.limit && this.waiting.size > 0;
    const was = this.computer;
    this.computer = stepGate(this.computer, this.window, reading.at, busy);
    if (was.limit !== this.computer.limit) this.save();
    this.yieldIfSevere(reading.at);
  }

  /** Two severe readings in a row: the newest run is asked to stop at the end of its step (one at a time). Running work is never killed. */
  private yieldIfSevere(now: number): void {
    const [prev, last] = this.window.slice(-2);
    if (prev?.level !== 'severe' || last?.level !== 'severe' || !this.deps.yieldRun || now - this.yieldedAt < YIELD_GAP_MS) return;
    const newest = [...this.running.values()].sort((a, b) => b.at - a.at);
    for (const r of newest) {
      if (this.deps.yieldRun(r.key, `${this.deps.name} is nearly out of memory: this run stops at the end of its step and goes on, first in line, when there’s room`)) {
        this.yieldedAt = now;
        return;
      }
    }
  }

  /** A model server's speed now, measured from the runs on it. */
  sample(url: string, sample: EndpointSample, parallel = true): void {
    const list = [...(this.samples.get(url) ?? []), sample].slice(-SAMPLES);
    this.samples.set(url, list);
    const was = this.endpointGate(url, parallel);
    const next = stepEndpoint(was, list, sample.at);
    this.endpoints.set(url, next);
    if (was.limit !== next.limit) this.save();
  }

  /** Reads the machine every `everyMs` until stopped. */
  watch(port: PressurePort, everyMs = 5_000): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.observe(port), everyMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  // ---- admins

  /** An admin's ceiling for each member (undefined: none). */
  setPerMember(n: number | undefined): void {
    this.perMember = n;
    this.save();
  }

  /** An admin moves a waiting one to a place in line (from 1): it and the ones before it keep those places, ahead of the fair order. */
  move(key: string, position: number): boolean {
    const w = this.waiting.get(key);
    if (!w) return false;
    const line = this.line().filter((x) => x.key !== key);
    const at = Math.max(0, Math.min(line.length, position - 1));
    const order = [...line.slice(0, at), w, ...line.slice(at)];
    order.forEach((x, i) => {
      const had = this.waiting.get(x.key)!;
      this.waiting.set(x.key, i <= at ? { ...had, place: i + 1 } : (({ place: _p, ...rest }) => rest)(had));
    });
    this.save();
    return true;
  }

  /** Auto (both undefined), a pinned number, or a ceiling Auto may not pass. */
  setLimits(gate: { readonly pinned?: number; readonly ceiling?: number }, endpoint?: string): void {
    const set = <G extends Gate>(g: G): G => {
      const { pinned: _p, ceiling: _c, ...rest } = g;
      const limit = gate.pinned ?? Math.min(g.limit, gate.ceiling ?? g.limit);
      return { ...rest, ...gate, limit } as G;
    };
    if (endpoint) this.endpoints.set(endpoint, set(this.endpointGate(endpoint, true)));
    else this.computer = set(this.computer);
    this.save();
  }

  // ---- what screens read

  gates(): { readonly computer: Gate; readonly endpoints: Readonly<Record<string, EndpointGate>> } {
    return { computer: this.computer, endpoints: Object.fromEntries(this.endpoints) };
  }

  /** What runs now, oldest first, and what ended in the last day. */
  runs(): { readonly running: readonly Ran[]; readonly ended: readonly Ran[] } {
    const now = this.now;
    return { running: [...this.running.values()].map(({ key, owner, at }) => ({ key, owner, at })).sort((a, b) => a.at - b.at), ended: this.ended.filter((r) => now - (r.ended ?? r.at) < DAY_MS) };
  }

  limits(): { readonly running: number; readonly perMember?: number } {
    return { running: this.computer.limit, ...(this.perMember !== undefined ? { perMember: this.perMember } : {}) };
  }

  /** How much of each owner's work runs and waits now (members' rows): no ordering, so cheap. */
  countsBy(): Record<string, { running: number; queued: number }> {
    const by: Record<string, { running: number; queued: number }> = {};
    const of = (owner: string) => (by[owner] ??= { running: 0, queued: 0 });
    for (const r of this.running.values()) of(r.owner).running++;
    for (const w of this.waiting.values()) of(w.owner).queued++;
    return by;
  }

  /** Who waits, in the order they'll go. */
  line(): Waiter[] {
    const runningBy = this.runningBy();
    const left = [...this.waiting.values()];
    const out: Waiter[] = [];
    while (left.length) {
      const key = nextUp(left, runningBy)!;
      const w = left.splice(left.findIndex((x) => x.key === key), 1)[0]!;
      out.push(w);
      runningBy[w.owner] = (runningBy[w.owner] ?? 0) + 1;
    }
    return out;
  }

  /** Hold a part of the queue (why), or let it go (undefined). Running work goes on; only what would start waits. */
  hold(scope: HoldScope, why: string | undefined): void {
    if (why) this.holds.set(holdKey(scope), why);
    else this.holds.delete(holdKey(scope));
  }

  /** Why a conversation's next run is on hold now (undefined: it isn't). */
  heldFor(key: string): string | undefined {
    const gated = this.deps.gateOf?.(key);
    if (gated) return gated;
    if (!this.holds.size) return undefined;
    const all = this.holds.get('update') ?? this.holds.get('all');
    if (all) return all;
    const endpoint = this.deps.endpointOf?.(key)?.url;
    const onEndpoint = endpoint ? this.holds.get(holdKey({ kind: 'endpoint', url: endpoint })) : undefined;
    if (onEndpoint) return onEndpoint;
    const signIn = this.deps.signInOf?.(key);
    return signIn ? this.holds.get(holdKey({ kind: 'signIn', key: signIn })) : undefined;
  }

  // ---- inside

  /** The model server a conversation runs on, when it has no room now. */
  private endpointFull(key: string): { readonly limit: number; readonly on: number } | undefined {
    const endpoint = this.deps.endpointOf?.(key);
    if (!endpoint) return undefined;
    const g = this.endpointGate(endpoint.url, endpoint.parallel);
    const on = [...this.running.values()].filter((r) => r.endpoint === endpoint.url).length;
    return on >= g.limit ? { limit: g.limit, on } : undefined;
  }

  private runningBy(): Record<string, number> {
    const by: Record<string, number> = {};
    for (const r of this.running.values()) by[r.owner] = (by[r.owner] ?? 0) + 1;
    return by;
  }

  private endpointGate(url: string, parallel: boolean): EndpointGate {
    const had = this.endpoints.get(url);
    if (had) return had;
    const g = newEndpointGate(parallel, this.now);
    this.endpoints.set(url, g);
    return g;
  }

  private get file(): string | undefined {
    return this.deps.dir && path.join(this.deps.dir, 'queue.json');
  }

  private read(): z.infer<typeof QueueFile> | undefined {
    if (!this.file) return undefined;
    try {
      const parsed = QueueFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  private save(): void {
    if (!this.file) return;
    const strip = ({ holding: _h, ...g }: Gate): Omit<Gate, 'holding'> => g;
    const body = { waiting: [...this.before.values(), ...this.waiting.values()], ...(this.perMember !== undefined ? { perMember: this.perMember } : {}), computer: strip(this.computer), endpoints: Object.fromEntries([...this.endpoints].map(([u, g]) => [u, strip(g)])) };
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Kept in memory: the next change writes it again.
    }
  }
}
