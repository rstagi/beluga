import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import { canonical, readJson, writeJson } from '../../net/mesh/files.js';
import type { Sentinel } from './model.js';
import { SavedSentinelSchema } from './schema.js';

/**
 * Your sentinels, the same on every computer of yours (BLG-1499): one made, changed, turned on or
 * off, or deleted on one computer is the same on the others ("sentinels", net/mesh/account-sync.ts).
 * Who runs it is decided apart (machines/own-work.ts): each scheduled slot and each event runs on
 * one computer.
 *
 * What goes along is the sentinel itself, its on/off and why Beluga paused it, and its project by
 * name and origin (each computer has its own project ids). Its runs, failures in a row, what its
 * trigger saw last and a webhook's secrets stay on each computer. Merging:
 *
 *  - the sentinel: the later change wins (`updatedAt`; the same moment, the higher digest);
 *  - a delete: a tombstone, which wins over a change made before it;
 *  - the last scheduled slot: the latest one, so a computer that takes over never runs a slot again.
 *
 * Some sentinels belong to one computer and never go: a webhook's (its address is that computer's),
 * one that wakes a chat (the chat is that computer's) and one another device asked for.
 */

export const SENTINELS_STORE = 'sentinels';

/** How long a delete is remembered, so a computer that was off for a while doesn't bring it back. */
const TOMBSTONE_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_TOMBSTONES = 2_000;

const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Id = z.string().min(1).max(100);

export const ProjectRef = z.object({ name: z.string().min(1).max(200), origin: z.string().max(500).optional() });
export type ProjectRef = z.infer<typeof ProjectRef>;

export const SentinelItem = z.union([
  z.object({ id: Id, at: Ts, gone: z.literal(true) }),
  z.object({ id: Id, at: Ts, s: z.unknown(), project: ProjectRef.optional(), slot: Ts.optional() }),
]);
export type SentinelItem = z.infer<typeof SentinelItem>;

const TombstoneFile = z.object({ v: z.literal(1), gone: z.record(Id, Ts) });

/** What a computer of yours can keep in step: never one that belongs to this computer only. */
export function syncable(s: Sentinel): boolean {
  return !s.askedBy && s.trigger.kind !== 'webhook' && !s.steps.some((st) => st.kind === 'chat');
}

/** The part of a sentinel that is the same everywhere: without what each computer keeps for itself. */
export function portable(s: Sentinel): Omit<Sentinel, 'projectId' | 'away' | 'askedBy' | 'failures' | 'lastScheduledAt'> {
  const { projectId: _p, away: _a, askedBy: _b, failures: _f, lastScheduledAt: _l, ...rest } = s;
  return rest;
}

const digest = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('base64url').slice(0, 16);

/** Does a change at `a` win over one at `b`? Later wins; the same moment, the higher digest. */
const wins = (a: { at: number; h: string }, b: { at: number; h: string }): boolean => a.at > b.at || (a.at === b.at && a.h > b.h);

/** What the store needs of Sentinels (Sentinels.syncPort). */
export interface SentinelSyncPort {
  list(): readonly Sentinel[];
  /** This computer's project by its id, as another computer would find it. */
  projectRef(projectId: string): ProjectRef | undefined;
  /** The project here that is the same as another computer's (same origin, else same name). */
  findProject(ref: ProjectRef): string | undefined;
  /** A sentinel as another computer of yours has it: added here, or put over the one here. */
  put(next: Sentinel): void;
  /** Deleted on another computer of yours. */
  drop(id: string): void;
}

/** One change here: the sentinels that changed, and whether it came from another computer. */
export interface SentinelChange {
  readonly ids: readonly string[];
  readonly removed?: boolean;
  readonly remote?: boolean;
}

export class SentinelSync implements SyncStore {
  readonly name = SENTINELS_STORE;
  private gone: Record<string, number>;

  constructor(
    private readonly port: SentinelSyncPort,
    /** Where deletes are kept (none: in memory, as in tests and the demo). */
    private readonly dir: string | null,
    private readonly now: () => number = Date.now,
  ) {
    const parsed = dir ? TombstoneFile.safeParse(readJson(this.file)) : undefined;
    this.gone = parsed?.success ? parsed.data.gone : {};
  }

  private get file(): string {
    return path.join(this.dir ?? '', 'sentinel-sync.json');
  }

  /** A sentinel deleted here: remembered, so your other computers delete it too. */
  removed(id: string): void {
    this.setGone({ ...this.gone, [id]: this.now() });
  }

  versions(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [id, at] of Object.entries(this.gone)) out.set(id, `x.${at}`);
    for (const s of this.port.list()) {
      if (!syncable(s)) continue;
      out.set(s.id, `${s.updatedAt}.${digest(portable(s))}.${s.lastScheduledAt ?? 0}`);
    }
    return out;
  }

  items(keys: readonly string[]): SentinelItem[] {
    const byId = new Map(this.port.list().map((s) => [s.id, s]));
    return keys.flatMap((id): SentinelItem[] => {
      const s = byId.get(id);
      if (s && syncable(s)) {
        const project = s.projectId ? this.port.projectRef(s.projectId) : s.away;
        return [{ id, at: s.updatedAt, s: portable(s), ...(project ? { project } : {}), ...(s.lastScheduledAt !== undefined ? { slot: s.lastScheduledAt } : {}) }];
      }
      const at = this.gone[id];
      return at !== undefined ? [{ id, at, gone: true }] : [];
    });
  }

  take(raw: readonly unknown[]): void {
    for (const one of raw) {
      const parsed = SentinelItem.safeParse(one);
      if (!parsed.success) continue;
      const item = parsed.data;
      if ('gone' in item) this.takeGone(item.id, item.at);
      else this.takeSentinel(item);
    }
  }

  private takeGone(id: string, at: number): void {
    const here = this.port.list().find((s) => s.id === id);
    if (here && !syncable(here)) return;
    if (here && here.updatedAt > at) return;
    if ((this.gone[id] ?? -1) < at) this.setGone({ ...this.gone, [id]: at });
    if (here) this.port.drop(id);
  }

  private takeSentinel(item: Extract<SentinelItem, { s: unknown }>): void {
    const parsed = SavedSentinelSchema.safeParse(item.s);
    if (!parsed.success || parsed.data.id !== item.id) return;
    const theirs = parsed.data as unknown as Sentinel;
    if (!syncable(theirs)) return;
    const deletedAt = this.gone[item.id];
    if (deletedAt !== undefined && deletedAt >= theirs.updatedAt) return;
    const here = this.port.list().find((s) => s.id === item.id);
    if (here && !syncable(here)) return;
    const slot = Math.max(here?.lastScheduledAt ?? 0, item.slot ?? 0) || undefined;
    const newer = !here || wins({ at: theirs.updatedAt, h: digest(portable(theirs)) }, { at: here.updatedAt, h: digest(portable(here)) });
    if (!newer) {
      // Only a later slot to take: the rest here is newer (or the same).
      if (here && slot !== undefined && slot > (here.lastScheduledAt ?? 0)) this.port.put({ ...here, lastScheduledAt: slot });
      return;
    }
    if (deletedAt !== undefined) this.setGone(withoutKey(this.gone, item.id));
    const place = this.placeOf(item.project);
    this.port.put({ ...portableOnly(theirs), ...place, failures: here?.failures ?? 0, ...(slot !== undefined ? { lastScheduledAt: slot } : {}) });
  }

  /** Its project here: found by origin or name, or said missing (`away`) so it never runs here. */
  private placeOf(ref: ProjectRef | undefined): Pick<Sentinel, 'projectId' | 'away'> {
    if (!ref) return {};
    const projectId = this.port.findProject(ref);
    return projectId ? { projectId } : { away: ref };
  }

  private setGone(next: Record<string, number>): void {
    const cutoff = this.now() - TOMBSTONE_MS;
    const kept = Object.entries(next)
      .filter(([, at]) => at >= cutoff)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_TOMBSTONES);
    this.gone = Object.fromEntries(kept);
    if (this.dir) writeJson(this.file, { v: 1, gone: this.gone });
  }
}

function portableOnly(s: Sentinel): Sentinel {
  return portable(s) as Sentinel;
}

function withoutKey(record: Readonly<Record<string, number>>, key: string): Record<string, number> {
  const { [key]: _drop, ...rest } = record;
  return rest;
}
