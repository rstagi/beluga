import { execFileSync } from 'node:child_process';
import { readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';

/**
 * Whether a factory keeps up (BLG-1525), and the rule that moves each gate's limit by itself.
 *
 * The readings come through a port, so tests pass fixed numbers and each system reads its own:
 * on Linux the kernel's pressure stall information (/proc/pressure: the share of time work stood
 * still waiting for memory, CPU or disk), swap in use and free disk; elsewhere free memory, load
 * and free disk as the system reports them. The readings are the whole machine's, so work outside
 * agent runs (a test run, a dev server, a build in a terminal) counts too.
 *
 * The rule moves a limit the way network congestion control does: after a calm spell one more is
 * let in; on pressure no new run starts and the limit is cut by a third (at least one) until calm
 * returns. It never swings on one reading. It's a pure function over a window, with the clock passed in.
 */

export type Resource = 'memory' | 'cpu' | 'io' | 'disk';
export type Level = 'calm' | 'pressure' | 'severe';

/** One reading of the whole machine. Shares are 0..100 (PSI avg10) or 0..1 (free and swap); undefined: not known here. */
export interface Reading {
  readonly at: number;
  /** % of the last 10 s some work stood still on it (Linux PSI `some avg10`). */
  readonly memory?: number;
  readonly cpu?: number;
  readonly io?: number;
  /** Share of memory free (0..1). */
  readonly memFree?: number;
  /** Share of swap in use (0..1). */
  readonly swapUsed?: number;
  /** Bytes free on the disk work is done on. */
  readonly diskFree?: number;
}

export interface Judged {
  readonly at: number;
  readonly level: Level;
  readonly short?: Resource;
}

const GB = 1024 ** 3;

/** What one reading says: calm, or short of what. The first that is short wins, memory first. */
export function judge(r: Reading): Judged {
  const at = r.at;
  if ((r.memFree !== undefined && r.memFree < 0.03) || (r.memory ?? 0) >= 40) return { at, level: 'severe', short: 'memory' };
  if ((r.memory ?? 0) >= 10 || (r.memFree !== undefined && r.memFree < 0.1) || (r.swapUsed ?? 0) > 0.5) return { at, level: 'pressure', short: 'memory' };
  if (r.diskFree !== undefined && r.diskFree < 2 * GB) return { at, level: 'pressure', short: 'disk' };
  if ((r.io ?? 0) >= 40) return { at, level: 'pressure', short: 'io' };
  if ((r.cpu ?? 0) >= 60) return { at, level: 'pressure', short: 'cpu' };
  return { at, level: 'calm' };
}

/** A gate's limit and how it got there. Kept across a restart (queue.ts). */
export interface Gate {
  readonly limit: number;
  /** An admin's: this number always (Auto otherwise). */
  readonly pinned?: number;
  /** An admin's: Auto never passes it. */
  readonly ceiling?: number;
  /** Starts held back: what's short now. */
  readonly holding?: Resource;
  readonly changedAt: number;
  /** The limit over the last day, at each change. */
  readonly history: ReadonlyArray<{ readonly at: number; readonly limit: number }>;
}

export const GATE_MAX = 64;
/** A calm spell this long lets one more in. */
export const CALM_MS = 30_000;
/** A cut at most this often: the last one has to take effect first. */
export const CUT_GAP_MS = 10_000;
const DAY_MS = 86_400_000;
/** At least this many readings in a calm spell. */
const CALM_READINGS = 3;

export const newGate = (limit: number, now: number): Gate => ({ limit, changedAt: now, history: [{ at: now, limit }] });

const capOf = (g: Pick<Gate, 'ceiling'>, plateau?: number): number => Math.min(GATE_MAX, g.ceiling ?? GATE_MAX, plateau ?? GATE_MAX);

/** By a third, at least one, never under one. */
export const cut = (limit: number): number => Math.max(1, limit - Math.max(1, Math.round(limit / 3)));

function withLimit(g: Gate, limit: number, now: number): Gate {
  if (limit === g.limit) return g;
  return { ...g, limit, changedAt: now, history: [...g.history.filter((h) => now - h.at < DAY_MS), { at: now, limit }].slice(-200) };
}

/**
 * The gate after the readings in `window` (oldest first). `busy`: every slot it lets in is taken, so
 * one more would be used. Two readings in a row decide; one odd reading changes nothing.
 */
export function stepGate(g: Gate, window: readonly Judged[], now: number, busy: boolean, plateau?: number): Gate {
  const [prev, last] = window.slice(-2);
  if (!last) return g;
  if (prev && prev.level !== 'calm' && last.level !== 'calm') {
    const held: Gate = { ...g, holding: last.short ?? prev.short ?? 'memory' };
    if (g.pinned !== undefined) return withLimit(held, g.pinned, now);
    return now - g.changedAt >= CUT_GAP_MS || g.holding === undefined ? withLimit({ ...held, changedAt: now }, cut(g.limit), now) : held;
  }
  const calmNow = prev ? prev.level === 'calm' && last.level === 'calm' : last.level === 'calm';
  const { holding: _was, ...free } = g;
  const g2: Gate = calmNow ? free : g;
  if (g.pinned !== undefined) return withLimit(g2, g.pinned, now);
  const spell = window.filter((j) => now - j.at <= CALM_MS);
  const calmSpell = spell.length >= CALM_READINGS && spell.every((j) => j.level === 'calm') && now - spell[0]!.at >= CALM_MS * 0.8;
  const cap = capOf(g, plateau);
  if (g2.limit > cap) return withLimit(g2, cap, now);
  if (calmNow && calmSpell && busy && now - g.changedAt >= CALM_MS && g2.limit < cap) return withLimit(g2, g2.limit + 1, now);
  return g2;
}

/** In plain words, for the queue page and a waiting item's card. */
export function gateSays(g: Gate, name: string): string {
  if (g.holding) return `Holding at ${g.limit}: ${name} is short of ${RESOURCE_WORDS[g.holding]}`;
  return g.pinned !== undefined ? `${g.limit} at once (set by an admin)` : 'All well';
}

export const RESOURCE_WORDS: Readonly<Record<Resource, string>> = { memory: 'memory', cpu: 'processor time', io: 'disk speed', disk: 'disk space' };

// ---- a local model server

/** One look at a model server: how many requests ran on it then, their total speed, and errors since the last. */
export interface EndpointSample {
  readonly at: number;
  readonly running: number;
  /** Tokens a second over all of its requests. */
  readonly total: number;
  readonly errors?: number;
}

export interface EndpointGate extends Gate {
  /** The level past which one more no longer raised the total. */
  readonly plateau?: number;
}

/** It starts at 4 for a server that takes several requests at once and at 1 for one that takes a single one. */
export const newEndpointGate = (parallel: boolean, now: number): EndpointGate => newGate(parallel ? 4 : 1, now);

/** A level's total speed, as the samples at it say (their mean); undefined: never seen. */
const totalAt = (samples: readonly EndpointSample[], level: number): number | undefined => {
  const at = samples.filter((s) => s.running === level);
  return at.length ? at.reduce((n, s) => n + s.total, 0) / at.length : undefined;
};

/** Less than this much more in all from one more request: it's full. */
const RISE = 1.05;

/**
 * A model server's gate after its samples: errors (two or more) cut it; when one more request no
 * longer raised the total, it's held at the level before; else it rises after a calm spell at its limit.
 */
export function stepEndpoint(g: EndpointGate, samples: readonly EndpointSample[], now: number): EndpointGate {
  const recent = samples.filter((s) => now - s.at <= CALM_MS * 2);
  const errors = recent.reduce((n, s) => n + (s.errors ?? 0), 0);
  if (errors >= 2) return now - g.changedAt >= CUT_GAP_MS ? withLimit({ ...g, changedAt: now }, cut(g.limit), now) : g;
  let plateau = g.plateau;
  for (let level = 2; level <= g.limit; level++) {
    const here = totalAt(samples, level);
    const before = totalAt(samples, level - 1);
    if (here !== undefined && before !== undefined && here < before * RISE) {
      plateau = level - 1;
      break;
    }
  }
  const at: EndpointGate = plateau === g.plateau ? g : { ...g, plateau };
  const busy = recent.length > 0 && recent[recent.length - 1]!.running >= g.limit;
  const calm: Judged[] = recent.map((s) => ({ at: s.at, level: 'calm' }));
  return { ...stepGate(at, calm, now, busy, plateau), ...(plateau !== undefined ? { plateau } : {}) };
}

// ---- the port

export interface PressurePort {
  read(): Reading;
}

/** `some avg10=` of one /proc/pressure file; undefined: not there (an older kernel, not Linux). */
function psi(file: string): number | undefined {
  try {
    const m = /^some avg10=([\d.]+)/m.exec(readFileSync(file, 'utf8'));
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

function swapUsed(): number | undefined {
  try {
    const info = readFileSync('/proc/meminfo', 'utf8');
    const kb = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? 0);
    const total = kb('SwapTotal');
    return total ? (total - kb('SwapFree')) / total : undefined;
  } catch {
    return undefined;
  }
}

function diskFree(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return undefined;
  }
}

/** macOS's own memory pressure (1 normal, 2 warning, 4 critical), as a share like PSI's; undefined: it didn't say. */
function macMemory(): number | undefined {
  try {
    const level = Number(execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 2000, windowsHide: true }).trim());
    return level >= 4 ? 50 : level >= 2 ? 20 : 0;
  } catch {
    return undefined;
  }
}

/** Load per core as a share like PSI's: two runnable per core is work standing still most of the time. */
const loadShare = (): number => Math.min(100, (os.loadavg()[0]! / Math.max(1, os.cpus().length)) * 40);

/**
 * This machine's own readings: PSI on Linux; macOS's memory pressure and load; elsewhere free memory
 * and load (Windows reports it that way). Free disk everywhere.
 */
export function systemPressure(dir: string = os.homedir(), now: () => number = Date.now): PressurePort {
  return {
    read: () => {
      const at = now();
      const disk = { diskFree: diskFree(dir) };
      if (process.platform === 'linux') {
        const memory = psi('/proc/pressure/memory');
        if (memory !== undefined) return { at, memory, cpu: psi('/proc/pressure/cpu') ?? 0, io: psi('/proc/pressure/io') ?? 0, swapUsed: swapUsed(), ...disk };
      }
      const memory = process.platform === 'darwin' ? macMemory() : undefined;
      return { at, ...(memory !== undefined ? { memory } : { memFree: os.freemem() / os.totalmem() }), cpu: loadShare(), ...disk };
    },
  };
}
