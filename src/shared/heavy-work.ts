import { z } from 'zod';

/**
 * Heavy work (BLG-1212): tests, builds and type checks your agents start take turns, machine-wide,
 * so ten worktrees testing at once don't push the Mac into swap. How many run at once, and with how
 * many workers each, follows the Mac's memory and cores (Auto), a preset, or your own numbers
 * (Settings › Claude › Working at once). While memory is tight, only one starts at a time.
 * Browser-safe: zod only. The gate itself is src/workspaces/heavy-work.ts.
 */

export const HEAVY_MODES = ['auto', 'gentle', 'fast', 'custom', 'off'] as const;
export type HeavyMode = (typeof HEAVY_MODES)[number];

export const HEAVY_RUNS_MAX = 8;
export const HEAVY_WORKERS_MAX = 32;

export const HeavyWork = z.object({
  mode: z.enum(HEAVY_MODES),
  /** Custom: heavy commands at once on this computer. */
  runs: z.number().int().min(1).max(HEAVY_RUNS_MAX),
  /** Custom: workers each one may use (vitest, cargo, go, pytest-xdist). */
  workers: z.number().int().min(1).max(HEAVY_WORKERS_MAX),
});
export type HeavyWork = z.infer<typeof HeavyWork>;

export const HEAVY_WORK_DEFAULT: HeavyWork = { mode: 'auto', runs: 2, workers: 4 };

/** What this computer has. */
export interface MachineSize {
  /** Total memory, in GB. */
  readonly memGB: number;
  readonly cores: number;
}

/** What heavy work gets on this computer. */
export interface HeavyBudget {
  /** Heavy commands at once. */
  readonly runs: number;
  /** Workers each one may use. */
  readonly workers: number;
  /** Below this much free memory (percent), only one starts at a time. */
  readonly lowMemory: number;
}

/** Memory kept for macOS, your apps and the agents themselves (GB). */
const KEPT_GB = 6;
/** What one heavy run takes, at most, before workers (GB). */
const RUN_GB = 5;
/** What one test worker takes (GB). */
const WORKER_GB = 0.75;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.floor(n)));

/** Auto: a run per 4 cores and per 5 GB to spare; workers share the cores and the memory left. */
function autoBudget(size: MachineSize): HeavyBudget {
  const cores = Math.max(1, Math.floor(size.cores));
  const spare = Math.max(0, size.memGB - KEPT_GB);
  const runs = clamp(Math.min(cores / 4, spare / RUN_GB), 1, HEAVY_RUNS_MAX);
  const workers = clamp(Math.min(cores / runs, spare / runs / WORKER_GB), 1, Math.min(cores, HEAVY_WORKERS_MAX));
  return { runs, workers, lowMemory: 20 };
}

/** What heavy work gets on a computer of this size; undefined: Off (nothing waits). */
export function heavyBudget(pref: HeavyWork, size: MachineSize): HeavyBudget | undefined {
  const cores = Math.max(1, Math.floor(size.cores));
  const auto = autoBudget(size);
  switch (pref.mode) {
    case 'off':
      return undefined;
    case 'gentle':
      return { runs: Math.max(1, Math.ceil(auto.runs / 2)), workers: Math.max(1, Math.ceil(auto.workers / 2)), lowMemory: 35 };
    case 'fast':
      return { runs: Math.min(HEAVY_RUNS_MAX, auto.runs * 2), workers: clamp(Math.max(auto.workers, cores / 2), 1, Math.min(cores, HEAVY_WORKERS_MAX)), lowMemory: 10 };
    case 'custom':
      return { runs: clamp(pref.runs, 1, HEAVY_RUNS_MAX), workers: clamp(pref.workers, 1, Math.min(cores, HEAVY_WORKERS_MAX)), lowMemory: 20 };
    default:
      return auto;
  }
}

/** What kind of heavy command it is, for the words people read. */
export const HEAVY_KINDS = ['tests', 'e2e', 'build', 'typecheck', 'lint', 'check'] as const;
export type HeavyKind = (typeof HEAVY_KINDS)[number];

const KIND_WORDS: Readonly<Record<HeavyKind, string>> = {
  tests: 'Tests',
  e2e: 'E2E tests',
  build: 'Build',
  typecheck: 'Type check',
  lint: 'Lint',
  check: 'Checks',
};

/** A heavy command, said plainly (BLG-1427): what it is, what it runs, in which worktree. */
export interface HeavyWhat {
  readonly kind: HeavyKind;
  /** The test files or specs it names ("one-you.spec.ts"); empty: the whole suite or build. */
  readonly targets: readonly string[];
  /** The worktree or folder it runs in. */
  readonly where: string;
}

/** One heavy command running now (the gate's slot). */
export interface HeavyRun {
  /** The raw label ("worktree: command"), kept for slots taken by an older gate. */
  readonly label: string;
  readonly since: number;
  /** The tool call it runs for (its tool_use id). */
  readonly id?: string;
  readonly what?: HeavyWhat;
  /** Started past the limit: a short targeted run, or Run now. */
  readonly extra?: boolean;
}

/** One heavy command waiting for a turn. */
export interface HeavyWaiting {
  /** The tool call it waits for (its tool_use id): Run now names it. */
  readonly id: string;
  readonly label: string;
  readonly since: number;
  readonly what?: HeavyWhat;
  /** Why: every turn is taken, or memory is low (one at a time). */
  readonly reason: 'turns' | 'memory';
}

/** Heavy work on this computer now (heavyWork.status). */
export interface HeavyStatus {
  readonly size: MachineSize;
  /** What it gets with the setting now; undefined: Off. */
  readonly budget?: HeavyBudget;
  /** Free memory now, in percent (macOS: the kernel's memory level). */
  readonly freeMemory?: number;
  readonly running: readonly HeavyRun[];
  readonly waiting: readonly HeavyWaiting[];
}

/** A status from an older computer (no `waiting` yet), read as one with nothing waiting. */
export const withWaiting = (status: HeavyStatus): HeavyStatus => ({ ...status, waiting: Array.isArray(status.waiting) ? status.waiting : [] });

/** "E2E tests · one-you.spec.ts" (or the old label when the gate didn't say). */
export function heavyTitle(run: Pick<HeavyRun, 'label' | 'what'>): string {
  if (!run.what) return run.label.replace(/^[^:]*:\s*/, '').slice(0, 60);
  const { kind, targets } = run.what;
  const first = targets[0];
  const target = first ? ` · ${first}${targets.length > 1 ? ` and ${targets.length - 1} more` : ''}` : kind === 'build' || kind === 'typecheck' || kind === 'lint' ? '' : ' · all';
  return `${KIND_WORDS[kind]}${target}`;
}

/** The worktree it runs in ("blg-1426-two-your-dev"). */
export const heavyWhere = (run: Pick<HeavyRun, 'label' | 'what'>): string => run.what?.where ?? run.label.split(':')[0] ?? '';

/** "4 min", "12 s": how long it has run or waited. */
export function heavyFor(since: number, now: number): string {
  const s = Math.max(0, Math.round((now - since) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Why a command waits, in a sentence. */
export function heavyWaitReason(status: Pick<HeavyStatus, 'budget' | 'freeMemory' | 'running'>, reason: HeavyWaiting['reason']): string {
  const free = status.freeMemory !== undefined ? `${status.freeMemory}% memory free` : 'memory unknown';
  if (reason === 'memory') return `Memory is low (${status.freeMemory ?? '?'}% free), so heavy work runs one at a time.`;
  const runs = status.budget?.runs ?? status.running.length;
  return `${status.running.length} of ${runs} turns are taken (${free}).`;
}

/** The line Settings shows: "3 at once, 4 workers each (24 GB, 14 cores)". */
export function heavyBudgetLine(status: Pick<HeavyStatus, 'size' | 'budget'>): string {
  const size = `${Math.round(status.size.memGB)} GB, ${status.size.cores} cores`;
  if (!status.budget) return `Not limited. Every agent runs its tests and builds at once (${size}).`;
  const { runs, workers } = status.budget;
  return `${runs} at once, ${workers} worker${workers === 1 ? '' : 's'} each (${size}). When memory is low, one at a time.`;
}
