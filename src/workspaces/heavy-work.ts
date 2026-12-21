import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { HEAVY_KINDS, HEAVY_WORK_DEFAULT, type HeavyBudget, type HeavyKind, type HeavyRun, type HeavyStatus, type HeavyWaiting, type HeavyWhat, type HeavyWork, type MachineSize, heavyBudget } from '../shared/heavy-work.js';
import { AMP, keepsRunning, simpleCommands } from './test-procs.js';

/**
 * Heavy work takes turns (BLG-1212). Every Claude run's Bash call passes Beluga's PreToolUse hook
 * (agent/runtime/claude/runner.ts); a heavy one (tests, builds, type checks) is wrapped in the shell
 * so it first takes one of this computer's slots, from a small plain-Node gate script, and gives it
 * back when it ends. A slot carries the shell's pid: a command killed outright frees its slot too.
 * While it waits, the command's output says what it waits for; a foreground one gives up before
 * Claude Code's own timeout would and says to do other work, a background one waits its turn.
 * The gated run gets its share of workers through the variables test runners and builds read, exported
 * in its shell so a package manager's script inherits them: VITEST_MAX_WORKERS (vitest reads it over its
 * config), TEST_CONCURRENCY (a script's own `--test-concurrency=${TEST_CONCURRENCY:-4}` for node --test),
 * KLAUD_TEST_WORKERS (Beluga's own suite), CARGO_BUILD_JOBS, GOMAXPROCS, PYTEST_XDIST_AUTO_NUM_WORKERS.
 */

// ── Which commands are heavy ─────────────────────────────────────────────────────────────────────

/** Programs that are heavy whatever their arguments (watch mode aside). */
const HEAVY_PROGRAMS = new Set(['vitest', 'jest', 'mocha', 'ava', 'karma', 'tsc', 'vue-tsc', 'svelte-check', 'eslint', 'pytest', 'mypy', 'pyright', 'rspec', 'phpunit', 'pest', 'ctest', 'xcodebuild', 'gradle', 'gradlew', 'mvn', 'mvnw', 'tox', 'nox']);
/** Programs heavy with one of these subcommands. */
const HEAVY_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  cargo: ['build', 'test', 'check', 'clippy', 'bench', 'nextest'],
  go: ['test', 'build', 'vet'],
  swift: ['build', 'test'],
  playwright: ['test'],
  next: ['build'],
  vite: ['build'],
  astro: ['build', 'check'],
  nuxt: ['build'],
  bun: ['test'],
  deno: ['test'],
  dotnet: ['build', 'test'],
  bazel: ['build', 'test'],
  bazelisk: ['build', 'test'],
  mix: ['test', 'compile'],
  flutter: ['test', 'build'],
  dart: ['test'],
  rails: ['test'],
  cmake: ['--build'],
};
/** A package script (or make target) that is: `test`, `test:unit`, `build`, `typecheck`, `lint`, `e2e`, `check`, `verify`. */
const HEAVY_SCRIPT = /(^|[:_.-])(test|tests|t|build|typecheck|type-check|types|tsc|lint|check|e2e|verify|ci)([:_.-]|$)/i;
/** …unless it serves or watches. */
const LIGHT_SCRIPT = /(^|[:_.-])(dev|watch|start|serve|preview|storybook)([:_.-]|$)/i;
/** Package managers and task runners whose first word is a script. */
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'make', 'just', 'turbo', 'nx', 'rake', 'task', 'mise']);
/** What runs a program for you: skipped to find the program (`bundle exec rspec`, `uv run pytest` take two words). */
const WRAPPERS = new Set(['env', 'time', 'exec', 'command', 'nice', 'npx', 'bunx', 'pnpx']);

/** `pnpm exec`, `bundle exec`, `uv run`, `poetry run`…: the program comes after both words. */
const TWO_WORD_WRAPPERS: Readonly<Record<string, readonly string[]>> = {
  pnpm: ['exec', 'dlx'],
  yarn: ['exec', 'dlx'],
  npm: ['exec'],
  bundle: ['exec'],
  uv: ['run'],
  poetry: ['run'],
  pipenv: ['run'],
  pdm: ['run'],
  hatch: ['run'],
  rye: ['run'],
};

const base = (word: string | undefined): string => (word ?? '').replace(/^\(+/, '').split('/').pop() ?? '';

/** The program and its arguments, past variables (`CI=1 npm test`) and wrappers (`npx`, `pnpm exec`). */
function programOf(words: readonly string[]): string[] {
  let w = [...words];
  for (;;) {
    const next = w.findIndex((x) => !/^\w+=/.test(x));
    w = next < 0 ? [] : w.slice(next);
    const head = base(w[0]);
    const skip = WRAPPERS.has(head) ? 1 : (TWO_WORD_WRAPPERS[head] ?? []).includes(w[1] ?? '') ? 2 : 0;
    if (!skip) return w;
    w = w.slice(skip);
    while (w[0]?.startsWith('-')) w = w.slice(1);
  }
}

/** Whether one simple command is heavy. */
function heavyWords(words: readonly string[]): boolean {
  const w = programOf(words);
  const program = base(w[0]);
  const args = w.slice(1);
  // `pytest -v` and `jest -w 4` are heavy: a short flag only says "just asking" when it's the only word.
  if (!program || args.some((a) => ['--watch', '--watchAll', '--help', '--version', '--init'].includes(a)) || (args.length === 1 && ['-h', '-v', '-V'].includes(args[0]!))) return false;
  if (HEAVY_PROGRAMS.has(program)) return !(program === 'vitest' && ['dev', 'watch'].includes(args[0] ?? ''));
  const subs = HEAVY_SUBCOMMANDS[program];
  if (subs && subs.includes(args[0] ?? '')) return true;
  if (/^(node|nodejs|tsx)$/.test(program) && args.includes('--test')) return true;
  if (/^python[\d.]*$/.test(program) && args[0] === '-m' && ['pytest', 'unittest', 'mypy'].includes(args[1] ?? '')) return true;
  if (program === 'php' && args[0] === 'artisan' && args[1] === 'test') return true;
  // A project's own script, by its name: `./scripts/test.sh`, `bash run_tests.sh`, `sh ci/build.sh`.
  const file = /^(bash|sh|zsh)$/.test(program) ? args.find((a) => !a.startsWith('-')) : w[0]?.includes('/') ? w[0] : undefined;
  if (file && /\.(sh|bash)$|^[^.]*$/.test(base(file)) && HEAVY_SCRIPT.test(base(file).replace(/\.(sh|bash)$/, '')) && !LIGHT_SCRIPT.test(base(file))) return true;
  if (RUNNERS.has(program)) {
    const plain = args.filter((x) => !x.startsWith('-'));
    // `npm test`, `npm run test:unit`, `pnpm build`, `turbo run lint`, `nx run app:build`, `make check`.
    const script = ['run', 'run-script', 'run-many'].includes(plain[0] ?? '') ? plain[1] : plain[0];
    if (!script || ['install', 'i', 'ci', 'add', 'remove', 'exec', 'dlx', 'x'].includes(script)) return false;
    return HEAVY_SCRIPT.test(script) && !LIGHT_SCRIPT.test(script);
  }
  return false;
}

/**
 * Whether a Bash command is heavy work: a test runner, a package's test/build/typecheck/lint script,
 * a compiler's build. Never a dev server, watch mode, an install, or a command sent off with `&`
 * (it goes on after the command returns: its slot couldn't be given back at the right time).
 */
export function isHeavyCommand(command: unknown): boolean {
  if (typeof command !== 'string' || !command.trim()) return false;
  if (AMP.test(command) || keepsRunning(command)) return false;
  return simpleCommands(command).some(heavyWords);
}

// ── What a heavy command is, in words (BLG-1427) ─────────────────────────────────────────────────

/** A test file or spec a runner was given: `foo.test.ts`, `e2e/x.spec.ts`, `foo_test.go`, `test_x.py`, `x_spec.rb`, `tests/a.py::name`. */
const TEST_FILE = /(\.(test|spec|e2e)\.[cm]?[jt]sx?$|_test\.go$|(^|\/)test_[\w-]+\.py(::\S+)?$|[\w-]+_test\.py(::\S+)?$|_spec\.rb(:\d+)?$|Test\.(java|kt|swift)$)/;
/** A targeted run touches at most this many files: it is short, so it need not wait while memory is fine. */
const TARGETED_MAX = 3;

/** The kind, from the program and the script or subcommand it runs. */
function kindOf(w: readonly string[]): HeavyKind {
  const program = base(w[0]);
  const plain = w.slice(1).filter((x) => !x.startsWith('-'));
  const script = RUNNERS.has(program) ? (['run', 'run-script', 'run-many'].includes(plain[0] ?? '') ? plain[1] : plain[0]) ?? '' : plain[0] ?? '';
  const name = `${program} ${script}`.toLowerCase();
  if (/playwright|cypress|e2e|detox|maestro/.test(name)) return 'e2e';
  if (/\b(tsc|vue-tsc|svelte-check|mypy|pyright)\b|typecheck|type-check|types/.test(name)) return 'typecheck';
  if (/lint|eslint/.test(name)) return 'lint';
  if (/test|vitest|jest|mocha|ava|karma|pytest|rspec|phpunit|pest|ctest|tox|nox|^\S+ t$/.test(name) || w.includes('--test')) return 'tests';
  if (/build|compile|gradle|xcodebuild|mvn/.test(name)) return 'build';
  return 'check';
}

/** What a heavy command is: its kind, the test files it names, and where it runs. Undefined when it isn't heavy. */
export function describeHeavy(command: unknown, cwd: string): HeavyWhat | undefined {
  if (!isHeavyCommand(command)) return undefined;
  const words = simpleCommands(String(command)).find(heavyWords);
  if (!words) return undefined;
  const w = programOf(words);
  const targets = [...new Set(w.slice(1).filter((a) => !a.startsWith('-') && TEST_FILE.test(a)).map((a) => base(a.replace(/::\S+$|:\d+$/, ''))))];
  return { kind: kindOf(w), targets, where: path.basename(cwd) };
}

/** A short run of a few named test files or specs: it goes ahead past the limit while memory is fine. */
export const isTargetedRun = (what: HeavyWhat | undefined): boolean => Boolean(what && (what.kind === 'tests' || what.kind === 'e2e') && what.targets.length > 0 && what.targets.length <= TARGETED_MAX);

// ── The gate script ──────────────────────────────────────────────────────────────────────────────

/** Exit status of a heavy command that gave up waiting (EX_TEMPFAIL). */
export const GAVE_UP = 75;

/**
 * The gate: plain Node, no Beluga code, so it starts in a moment.
 *   take <dir> <id> <pid> <runs> <workers> <lowMemory> <maxWaitSec> <label> [<meta json>]
 *     waits for a slot (slot-<n>.json, made with O_EXCL), prints the worker variables to export,
 *     and exits 0; after <maxWaitSec> (0: no limit) it says why on stderr and exits 75.
 *     While it waits, wait-<id>.json says so (Settings and the chat read it, BLG-1427).
 *     It goes ahead past the limit, in an extra slot (slot-x-<id>.json), when a go-<id> file
 *     appears (Run now), or at once when meta.light (a short targeted run) and memory isn't low.
 *   give <dir> <id>
 *     frees the slot taken with <id>.
 * A slot whose pid is gone is free. While free memory is under <lowMemory>% only one runs.
 */
export const GATE_SCRIPT = `// Beluga: heavy work (tests, builds) takes turns on this computer (BLG-1212, BLG-1427).
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';

const [verb, dir, id, pidArg, runsArg, workersArg, lowArg, waitArg, label = '', metaArg = '{}'] = process.argv.slice(2);
const proc = process;
const say = (line) => proc.stderr.write('[beluga] ' + line + '\\n');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
};
const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const statSafe = (file) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
};
/** The slots held now; a dead holder's slot is freed on the way. */
const held = () => {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /^slot-[\\w.-]+\\.json$/.test(n));
  } catch {}
  const out = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const slot = read(file);
    if (slot && typeof slot.pid === 'number' && alive(slot.pid)) out.push({ file, ...slot });
    else if (slot || Date.now() - (statSafe(file) ?? 0) > 5000) rmSync(file, { force: true });
  }
  return out;
};
/** Free memory, in percent: macOS's memory level, Linux's MemAvailable; unknown: 100. */
const freeMemory = () => {
  try {
    if (process.platform === 'darwin') return Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { windowsHide: true, encoding: 'utf8', timeout: 2000 }).trim()) || 100;
    if (process.platform === 'linux') {
      const info = readFileSync('/proc/meminfo', 'utf8');
      const kb = (key) => Number((new RegExp('^' + key + ':\\\\s+(\\\\d+)', 'm').exec(info) || [])[1]);
      return Math.round((100 * kb('MemAvailable')) / kb('MemTotal')) || 100;
    }
  } catch {}
  return 100;
};

if (verb === 'give') {
  for (const slot of held()) if (slot.id === id) rmSync(slot.file, { force: true });
  process.exit(0);
}
if (verb !== 'take') process.exit(0);

let meta = {};
try {
  meta = JSON.parse(metaArg) || {};
} catch {}
const what = meta.what;
const pid = Number(pidArg);
const runs = Math.max(1, Number(runsArg) || 1);
const workers = Math.max(1, Number(workersArg) || 1);
const low = Number(lowArg) || 0;
const maxWait = Math.max(0, Number(waitArg) || 0);
mkdirSync(dir, { recursive: true });
const started = Date.now();
const waitFile = path.join(dir, 'wait-' + id + '.json');
const goFile = path.join(dir, 'go-' + id);
process.on('exit', () => {
  rmSync(waitFile, { force: true });
  rmSync(goFile, { force: true });
});
let told = 0;
let saidWhy = '';
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const takeSlot = (name, extra) => {
  try {
    const fd = openSync(path.join(dir, name), 'wx', 0o600);
    writeSync(fd, JSON.stringify({ pid, id, label, since: Date.now(), ...(what ? { what } : {}), ...(extra ? { extra: true } : {}) }));
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
};
const go = (why) => {
  const waited = Math.round((Date.now() - started) / 1000);
  if (why) say(why);
  else if (told) say('got a slot after ' + waited + ' s.');
  const vars = { VITEST_MAX_WORKERS: workers, TEST_CONCURRENCY: workers, KLAUD_TEST_WORKERS: workers, CARGO_BUILD_JOBS: workers, GOMAXPROCS: workers, PYTEST_XDIST_AUTO_NUM_WORKERS: workers };
  proc.stdout.write(Object.entries(vars).map(([k, v]) => 'export ' + k + '="\${' + k + ':-' + v + '}"').join('; ') + '\\n');
  process.exit(0);
};

for (;;) {
  const now = held();
  const free = freeMemory();
  const tight = free < low;
  const limit = tight ? 1 : runs;
  if (now.length < limit) for (let n = 0; n < runs; n++) if (takeSlot('slot-' + n + '.json', false)) go();
  // Run now (Beluga's chat or Settings): past the limit, at once.
  if (existsSync(goFile) && takeSlot('slot-x-' + id + '.json', true)) go('started now, past the limit: you chose Run now in Beluga.');
  // A short run of a few named test files doesn't wait while memory is fine.
  if (meta.light && !tight && takeSlot('slot-x-' + id + '.json', true)) go();
  const why = tight ? 'memory' : 'turns';
  if (why !== saidWhy) {
    saidWhy = why;
    try {
      writeFileSync(waitFile, JSON.stringify({ pid: process.pid, id, label, since: started, reason: why, ...(what ? { what } : {}) }), { mode: 0o600 });
    } catch {}
  }
  const waited = (Date.now() - started) / 1000;
  if (maxWait && waited >= maxWait) {
    say('gave up after ' + Math.round(waited) + ' s: this computer is busy with other tests and builds (' + now.map((s) => s.label).join('; ') + ').');
    say('Do other work and run it again in a few minutes, or run it in the background (it then waits its turn). The limit is in Beluga: Settings › Claude › Working at once.');
    process.exit(${GAVE_UP});
  }
  if (Date.now() - told > 30000) {
    told = Date.now();
    const why = tight ? 'memory is low (' + free + '% free), so one at a time' : runs + ' at once on this computer';
    say('waiting for a turn for heavy work (' + why + '). Running: ' + (now.map((s) => s.label).join('; ') || 'starting') + '. The user can start it now from Beluga.');
  }
  sleep(1000);
}
`;

/** Where the gate keeps its script and slots. */
export const heavyDir = (home = belugaHome()): string => path.join(home, 'heavy');
export const slotsDir = (home = belugaHome()): string => path.join(heavyDir(home), 'slots');

/** The gate's file, written (again when it changed) under Beluga's home. */
export function gateFile(home = belugaHome()): string {
  const file = path.join(heavyDir(home), 'gate.mjs');
  let current: string | undefined;
  try {
    current = readFileSync(file, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== GATE_SCRIPT) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, GATE_SCRIPT, { mode: 0o600 });
  }
  return file;
}

// ── Wrapping a Bash call ─────────────────────────────────────────────────────────────────────────

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Claude Code's own Bash timeout when the call sets none (ms). */
const BASH_TIMEOUT_MS = 120_000;

/** How long a foreground command may wait for its turn: half its timeout, 15 s to 4 min. */
export const maxWaitSec = (timeoutMs: unknown): number => Math.min(240, Math.max(15, Math.floor((typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : BASH_TIMEOUT_MS) / 2000)));

export interface Gate {
  readonly node: string;
  readonly script: string;
  readonly slots: string;
  readonly budget: HeavyBudget;
}

/**
 * A heavy Bash call, wrapped to take its turn: the shell asks the gate for a slot (it may wait), runs
 * the command with the worker variables exported, gives the slot back, and ends with the command's
 * own status. Undefined when there's nothing to change.
 */
export function gatedBashInput(tool: string, input: Readonly<Record<string, unknown>>, gate: Gate, id: string, label: string, what?: HeavyWhat): Record<string, unknown> | undefined {
  const command = input.command;
  if (tool !== 'Bash' || typeof command !== 'string' || command.includes(gate.script) || !isHeavyCommand(command)) return undefined;
  const wait = input.run_in_background === true ? 0 : maxWaitSec(input.timeout);
  const call = (verb: string, ...rest: string[]): string => [q(gate.node), q(gate.script), verb, q(gate.slots), q(id), ...rest].join(' ');
  const { runs, workers, lowMemory } = gate.budget;
  // What it is (for Settings and the chat), and whether it's a short targeted run that needn't wait (BLG-1427).
  const meta = what ? [q(JSON.stringify({ what, ...(isTargetedRun(what) ? { light: true } : {}) }))] : [];
  const take = call('take', '$$', String(runs), String(workers), String(lowMemory), String(wait), q(label.slice(0, 120)), ...meta);
  return {
    ...input,
    command: `if __beluga_gate="$(${take})"; then eval "$__beluga_gate"; {\n${command}\n}; __beluga_rc=$?; ${call('give')}; (exit $__beluga_rc); else (exit ${GAVE_UP}); fi`,
  };
}

// ── This computer's setting ──────────────────────────────────────────────────────────────────────

/** This computer: total memory and cores. */
export const machineSize = (): MachineSize => ({ memGB: os.totalmem() / 1024 ** 3, cores: os.availableParallelism() });

let setting: HeavyWork | undefined;

/** The daemon says what Settings holds (at start and on each change); until then nothing is gated. */
export function configureHeavyWork(pref: HeavyWork | undefined): void {
  setting = pref;
}

/** The gate for this computer now, or undefined when heavy work isn't limited. */
export function currentGate(home = belugaHome()): Gate | undefined {
  const budget = setting ? heavyBudget(setting, machineSize()) : undefined;
  if (!budget) return undefined;
  return { node: process.execPath, script: gateFile(home), slots: slotsDir(home), budget };
}

/** The tool call's id as the gate files it (Run now names it): letters, digits, - and _ only. */
export const gateId = (toolUseId: string): string => toolUseId.replace(/[^\w-]/g, '').slice(-64) || String(Date.now());

/** A Bash call from a Claude run, gated when it's heavy (the hook's patch), or undefined. */
export function heavyBashInput(tool: string, input: Readonly<Record<string, unknown>>, toolUseId: string, cwd: string): Record<string, unknown> | undefined {
  if (tool !== 'Bash' || !isHeavyCommand(input.command)) return undefined;
  const gate = currentGate();
  if (!gate) return undefined;
  const command = String(input.command).replace(/\s+/g, ' ').trim();
  return gatedBashInput(tool, input, gate, gateId(toolUseId), `${path.basename(cwd)}: ${command.slice(0, 80)}`, describeHeavy(input.command, cwd));
}

/** Free memory now, in percent (macOS's memory level, Linux's MemAvailable); undefined when unknown. */
export function freeMemoryPercent(): number | undefined {
  try {
    if (process.platform === 'darwin') {
      const n = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_level'], { windowsHide: true, encoding: 'utf8', timeout: 2000 }).trim());
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
    if (process.platform === 'linux') {
      const info = readFileSync('/proc/meminfo', 'utf8');
      const kb = (key: string): number => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1]);
      const n = Math.round((100 * kb('MemAvailable')) / kb('MemTotal'));
      return Number.isFinite(n) ? n : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const aliveNow = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const SLOT_FILE = /^slot-[\w.-]+\.json$/;
const WAIT_FILE = /^wait-[\w-]+\.json$/;

/** A gate's file, read as an object (undefined when gone, torn or its process is gone). */
function liveRecord(file: string): Record<string, unknown> | undefined {
  try {
    const rec = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!rec || typeof rec !== 'object') return undefined;
    const pid = (rec as { pid?: unknown }).pid;
    return typeof pid === 'number' && aliveNow(pid) ? (rec as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The kind, targets and worktree a gate recorded, checked (it's a file anyone here could write). */
function whatOf(raw: unknown): HeavyWhat | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { kind, targets, where } = raw as { kind?: unknown; targets?: unknown; where?: unknown };
  if (typeof kind !== 'string' || !(HEAVY_KINDS as readonly string[]).includes(kind) || typeof where !== 'string') return undefined;
  const list = Array.isArray(targets) ? targets.filter((t): t is string => typeof t === 'string').map((t) => t.slice(0, 120)).slice(0, 20) : [];
  return { kind: kind as HeavyKind, targets: list, where: where.slice(0, 120) };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

function filesIn(dir: string, pattern: RegExp): string[] {
  try {
    return readdirSync(dir).filter((n) => pattern.test(n));
  } catch {
    return [];
  }
}

/** The heavy commands holding a slot now (a dead holder's slot doesn't count). */
export function runningHeavy(dir = slotsDir()): HeavyRun[] {
  return filesIn(dir, SLOT_FILE).flatMap((name) => {
    const slot = liveRecord(path.join(dir, name));
    if (!slot) return [];
    const what = whatOf(slot.what);
    return [{ label: str(slot.label), since: num(slot.since), ...(str(slot.id) ? { id: str(slot.id) } : {}), ...(what ? { what } : {}), ...(slot.extra === true ? { extra: true } : {}) }];
  }).sort((a, b) => a.since - b.since);
}

/** The heavy commands waiting for a turn now. */
export function waitingHeavy(dir = slotsDir()): HeavyWaiting[] {
  return filesIn(dir, WAIT_FILE).flatMap((name) => {
    const rec = liveRecord(path.join(dir, name));
    if (!rec || !str(rec.id)) return [];
    const what = whatOf(rec.what);
    return [{ id: str(rec.id), label: str(rec.label), since: num(rec.since), reason: rec.reason === 'memory' ? ('memory' as const) : ('turns' as const), ...(what ? { what } : {}) }];
  }).sort((a, b) => a.since - b.since);
}

/**
 * Run now (BLG-1427): the waiting command for this tool call starts at once, past the limit (its
 * gate sees the go file within a second). False when nothing waits for it any more.
 */
export function runHeavyNow(toolUseId: string, dir = slotsDir()): boolean {
  const id = gateId(toolUseId);
  if (!waitingHeavy(dir).some((w) => w.id === id)) return false;
  writeFileSync(path.join(dir, `go-${id}`), String(Date.now()), { mode: 0o600 });
  return true;
}

/** Heavy work on this computer now, for Settings and the chat. */
export function heavyStatus(pref: HeavyWork = setting ?? HEAVY_WORK_DEFAULT, home = belugaHome()): HeavyStatus {
  const size = machineSize();
  const budget = heavyBudget(pref, size);
  const free = freeMemoryPercent();
  const dir = slotsDir(home);
  return { size: { memGB: Math.round(size.memGB), cores: size.cores }, ...(budget ? { budget } : {}), ...(free !== undefined ? { freeMemory: free } : {}), running: runningHeavy(dir), waiting: waitingHeavy(dir) };
}
