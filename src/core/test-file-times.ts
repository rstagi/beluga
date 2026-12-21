/**
 * How long each test file takes, learned from what Vitest and Playwright print, so a run of test
 * files never run together before still gets an estimate: the sum of its files' times (BLG-1481).
 *
 * A file's time is its share of the run's wall clock (the run's time split by what each file
 * took), as files run side by side. A run is learned from only when its output lists every file
 * (output cut in the middle, or `| tail`, says too little). Kept with command-times, on this
 * computer only.
 */

export type TestRunner = 'vitest' | 'playwright';

/** A test step and what it narrows the run to. */
export interface TestRun {
  readonly runner: TestRunner;
  /** File filters (`tests/a.test.ts`, `tests/team/`): a file runs when its path contains one. */
  readonly filters: readonly string[];
}

export interface FileSample {
  readonly at: number;
  readonly ms: number;
}

/** `vitest:tests/a.test.ts` → its recent shares. */
export type FileTimes = Readonly<Record<string, readonly FileSample[]>>;

/** Shares kept per file. */
export const FILE_SAMPLES = 3;
/** Files kept per project (the least recently run go). */
export const MAX_FILES = 400;

const VITEST = /^\(*\s*vitest(?:\s+run)?(?=\s|$)(.*)$/;
const PLAYWRIGHT = /^\(*\s*playwright\s+test(?=\s|$)(.*)$/;
/** Flags that pick tests by name or line: the run is part of a file, not the files. */
const NARROWS = /^(?:-t|--testNamePattern|-g|--grep|--grep-invert|--last-failed|--only-changed|--changed|--related)(?:=|$)/;
/** Flags whose value is the next word. */
const TAKES_VALUE = /^(?:--reporter|--project|--workers|-j|--retries|--config|-c|--root|--dir|--shard|--pool|--environment|--timeout|--testTimeout|--hookTimeout|--exclude|--outputFile|--max-failures|--repeat-each)$/;
/** A pattern, not a path (Playwright reads its filters as regular expressions). */
const PATTERN = /[|*()[\]^$\\?+{}]/;

/** The test run a step does (`vitest run tests/a.test.ts`), when it runs whole files. */
export function testRunOf(step: string): TestRun | undefined {
  const text = step.trim().replace(/\)+$/, '');
  const vitest = VITEST.exec(text);
  const playwright = vitest ? null : PLAYWRIGHT.exec(text);
  const rest = vitest?.[1] ?? playwright?.[1];
  if (rest === undefined) return undefined;
  const words = rest.trim().split(/\s+/).filter(Boolean);
  const filters: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!.replace(/^['"]|['"]$/g, '');
    if (NARROWS.test(w)) return undefined;
    if (w.startsWith('-')) {
      if (!w.includes('=') && TAKES_VALUE.test(w)) i++;
      continue;
    }
    // A line (`a.spec.ts:12`) is one test in a file; a pattern can't be matched to files here.
    if (/:\d+$/.test(w) || PATTERN.test(w)) return undefined;
    // A bare number is the value of a flag this doesn't know.
    if (/^\d+$/.test(w)) continue;
    filters.push(w.replace(/^\.\//, ''));
  }
  return { runner: vitest ? 'vitest' : 'playwright', filters };
}

// ---- Reading the output ----

/** Colour codes, in output from a terminal. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const UNIT: Readonly<Record<string, number>> = { ms: 1, s: 1_000, m: 60_000 };

const msOf = (n: string, unit: string): number => Number(n) * (UNIT[unit] ?? 1);

/** ` ✓ |unit| tests/a.test.ts (12 tests) 340ms 45 MB heap used` (a skipped file has no time), and `Test Files  2 passed (40)`. */
const VITEST_FILE = /^\s*[✓✗×❯↓]\s+(?:\|[^|\s]+\|\s+)?(\S+\.[cm]?[jt]sx?)\s+\(\d+ tests?[^)]*\)(?:\s+(\d+(?:\.\d+)?)(ms|s|m)\b)?/;
const VITEST_TOTAL = /Test Files\s+.*\((\d+)\)\s*$/;
/** `  ✓  3 [chromium] › e2e/git.spec.ts:12:3 › title (retry #1) (5.2s)`, and `Running 12 tests using 4 workers`. */
const PLAYWRIGHT_TEST = /^\s*[✓✘×-]?\s*\d+\s+((?:\[[^\]]+\]\s+›\s+)?(\S+\.[cm]?[jt]sx?):\d+:\d+\s+›.*?)(?:\s+\(retry #\d+\))?\s+\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/;
const PLAYWRIGHT_TOTAL = /Running (\d+) tests? using/;

/** What each file took in a run, or undefined unless the output lists every file of it. */
export function fileTimesOf(runner: TestRunner, output: string): ReadonlyMap<string, number> | undefined {
  const lines = output.replace(ANSI, '').split('\n');
  const times = new Map<string, number>();
  if (runner === 'vitest') {
    let total = -1;
    for (const line of lines) {
      const file = VITEST_FILE.exec(line);
      if (file) times.set(file[1]!, (times.get(file[1]!) ?? 0) + (file[2] ? msOf(file[2], file[3]!) : 0));
      const sum = VITEST_TOTAL.exec(line);
      if (sum) total = Number(sum[1]);
    }
    return total > 0 && times.size === total ? times : undefined;
  }
  let total = -1;
  const tests = new Set<string>();
  for (const line of lines) {
    const test = PLAYWRIGHT_TEST.exec(line);
    if (test) {
      // One test per project and title: its retries are the same test, and their time counts.
      tests.add(test[1]!);
      times.set(test[2]!, (times.get(test[2]!) ?? 0) + msOf(test[3]!, test[4]!));
    }
    const sum = PLAYWRIGHT_TOTAL.exec(line);
    if (sum) total = Number(sum[1]);
  }
  return total > 0 && tests.size === total ? times : undefined;
}

// ---- Learning and estimating ----

/**
 * The files' times after one run that took `wallMs`: each file gets its share of it. A run of all
 * files (`whole`) also forgets the runner's files it didn't list: they were deleted or renamed.
 */
export function withFileRun(files: FileTimes, runner: TestRunner, perFile: ReadonlyMap<string, number>, wallMs: number, at: number, whole = false): FileTimes {
  const sum = [...perFile.values()].reduce((a, b) => a + b, 0);
  if (!perFile.size || wallMs <= 0) return files;
  const prefix = `${runner}:`;
  const kept = whole ? Object.fromEntries(Object.entries(files).filter(([k]) => !k.startsWith(prefix) || perFile.has(k.slice(prefix.length)))) : files;
  const updates = Object.fromEntries(
    [...perFile].map(([file, ms]) => {
      const key = `${runner}:${file}`;
      const share = Math.round(sum > 0 ? (wallMs * ms) / sum : wallMs / perFile.size);
      return [key, [...(kept[key] ?? []), { at, ms: share }].slice(-FILE_SAMPLES)] as const;
    }),
  );
  return trimFiles({ ...kept, ...updates });
}

/** At most MAX_FILES files, the most recently run kept. */
export function trimFiles(files: FileTimes, forgetBefore = 0): FileTimes {
  const live = Object.entries(files).filter(([, s]) => (s.at(-1)?.at ?? 0) >= forgetBefore);
  if (live.length <= MAX_FILES && live.length === Object.keys(files).length) return files;
  return Object.fromEntries(live.sort((a, b) => (b[1].at(-1)?.at ?? 0) - (a[1].at(-1)?.at ?? 0)).slice(0, MAX_FILES));
}

export interface FilesEstimate {
  readonly ms: number;
  readonly lowMs: number;
  readonly highMs: number;
  /** How many known files it adds up. */
  readonly files: number;
  /** The fewest runs any of those files was seen in. */
  readonly runs: number;
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/**
 * What a run of some files takes: the sum of its files' usual shares. Undefined for a run of all
 * files (its own command time says it better) or when a filter matches no known file (a new file).
 */
export function filesEstimate(files: FileTimes, run: TestRun): FilesEstimate | undefined {
  if (!run.filters.length) return undefined;
  const prefix = `${run.runner}:`;
  const known = Object.keys(files).filter((k) => k.startsWith(prefix));
  const picked = new Set<string>();
  for (const filter of run.filters) {
    const matches = known.filter((k) => k.slice(prefix.length).includes(filter));
    if (!matches.length) return undefined;
    for (const m of matches) picked.add(m);
  }
  const samples = [...picked].map((k) => files[k]!.map((s) => s.ms));
  return {
    ms: Math.round(samples.reduce((sum, s) => sum + median(s), 0)),
    lowMs: samples.reduce((sum, s) => sum + Math.min(...s), 0),
    highMs: samples.reduce((sum, s) => sum + Math.max(...s), 0),
    files: picked.size,
    runs: Math.min(...samples.map((s) => s.length)),
  };
}

/** Files read back from disk, with anything malformed left out. */
export function cleanFiles(raw: unknown): FileTimes {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, readonly FileSample[]> = {};
  for (const [key, samples] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^(?:vitest|playwright):/.test(key) || !Array.isArray(samples)) continue;
    const ok = samples.filter((x): x is FileSample => typeof x?.at === 'number' && typeof x?.ms === 'number' && x.ms >= 0).slice(-FILE_SAMPLES);
    if (ok.length) out[key] = ok;
  }
  return out;
}
