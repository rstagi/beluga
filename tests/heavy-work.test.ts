import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HEAVY_WORK_DEFAULT, heavyBudget } from '../src/shared/heavy-work.js';
import { GATE_SCRIPT, GAVE_UP, type Gate, describeHeavy, gatedBashInput, isHeavyCommand, isTargetedRun, maxWaitSec, runHeavyNow, runningHeavy, waitingHeavy } from '../src/workspaces/heavy-work.js';
import { spawn } from 'node:child_process';

describe('which commands are heavy work', () => {
  it.each([
    'npm test',
    'npm t',
    'npm run test:unit -- --reporter=dot',
    'pnpm build',
    'yarn typecheck',
    'bun test',
    'npx vitest run tests/foo.test.ts',
    'pnpm exec vitest run',
    'CI=1 npx tsc --noEmit',
    'cd web && npm run lint 2>&1 | tail -20',
    'cargo test --workspace',
    'go test ./...',
    'swift build',
    'xcodebuild -scheme App test',
    './gradlew assembleDebug',
    'python3 -m pytest -q',
    'node --test tests/',
    'npx playwright test',
    'next build',
    'turbo run build',
    'make check',
    'pytest -v tests/',
    'npx jest -w 4',
    'bundle exec rspec spec/models',
    'uv run pytest -x',
    'poetry run mypy .',
    'php artisan test',
    './vendor/bin/phpunit',
    'bazel test //...',
    'mix test',
    'flutter test',
    'cmake --build build',
    './scripts/test.sh',
    'bash run_tests.sh',
    'sh ci/build.sh',
    'task test',
  ])('%s is heavy', (command) => expect(isHeavyCommand(command)).toBe(true));

  it.each([
    'npm run dev',
    'npm start',
    'pnpm run build:watch',
    'npx vitest --watch',
    'vitest dev',
    'tsc --watch',
    'tsc --version',
    'npm install',
    'npm ci',
    'git status',
    'cat src/test.ts',
    'ls tests',
    'npm test &',
    'BELUGA_KEEP=1 npm run build',
    'go run main.go',
    'next dev',
    'pytest -h',
    'jest --watchAll',
    'uv run python manage.py runserver',
    'bash scripts/dev.sh',
    './scripts/setup.sh',
    'bundle install',
    '',
  ])('%s is not', (command) => expect(isHeavyCommand(command)).toBe(false));
});

describe('a heavy command in words (BLG-1427)', () => {
  it.each([
    ['npm run e2e -- e2e/zz-blg1423-shots.spec.ts --project=chromium 2>&1 | tail -30', 'e2e', ['zz-blg1423-shots.spec.ts'], true],
    ['cd packages/mac && npx vitest run tests/foo.test.ts tests/bar.test.ts', 'tests', ['foo.test.ts', 'bar.test.ts'], true],
    ['go test ./pkg/x_test.go', 'tests', ['x_test.go'], true],
    ['uv run pytest tests/test_api.py::test_login', 'tests', ['test_api.py'], true],
    ['npm test', 'tests', [], false],
    ['npm run e2e -- e2e/machines', 'e2e', [], false],
    ['npx tsc --noEmit', 'typecheck', [], false],
    ['pnpm build', 'build', [], false],
    ['npm run lint', 'lint', [], false],
    ['npx vitest run a.test.ts b.test.ts c.test.ts d.test.ts', 'tests', ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'], false],
  ] as const)('%s', (command, kind, targets, targeted) => {
    const what = describeHeavy(command, '/w/blg-1426-two-your-dev');
    expect(what).toEqual({ kind, targets, where: 'blg-1426-two-your-dev' });
    expect(isTargetedRun(what)).toBe(targeted);
  });

  it('says nothing about a light command', () => expect(describeHeavy('git status', '/w')).toBeUndefined());
});

describe('what heavy work gets', () => {
  const mac = { memGB: 24, cores: 14 };

  it('Auto sizes runs and workers from memory and cores', () => {
    expect(heavyBudget(HEAVY_WORK_DEFAULT, mac)).toEqual({ runs: 3, workers: 4, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 8, cores: 8 })).toEqual({ runs: 1, workers: 2, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 128, cores: 32 })).toEqual({ runs: 8, workers: 4, lowMemory: 20 });
    // Always at least one run with one worker, however small.
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 2, cores: 1 })).toEqual({ runs: 1, workers: 1, lowMemory: 20 });
  });

  it('Gentle does less than Auto, Fast more; Off limits nothing', () => {
    const auto = heavyBudget(HEAVY_WORK_DEFAULT, mac)!;
    const gentle = heavyBudget({ ...HEAVY_WORK_DEFAULT, mode: 'gentle' }, mac)!;
    const fast = heavyBudget({ ...HEAVY_WORK_DEFAULT, mode: 'fast' }, mac)!;
    expect(gentle.runs).toBeLessThan(auto.runs);
    expect(gentle.workers).toBeLessThan(auto.workers);
    expect(gentle.lowMemory).toBeGreaterThan(auto.lowMemory);
    expect(fast.runs).toBeGreaterThan(auto.runs);
    expect(fast.workers).toBeGreaterThanOrEqual(auto.workers);
    expect(heavyBudget({ ...HEAVY_WORK_DEFAULT, mode: 'off' }, mac)).toBeUndefined();
  });

  it('Custom keeps your numbers, workers never past the cores', () => {
    expect(heavyBudget({ mode: 'custom', runs: 2, workers: 6 }, mac)).toMatchObject({ runs: 2, workers: 6 });
    expect(heavyBudget({ mode: 'custom', runs: 2, workers: 30 }, { memGB: 16, cores: 8 })).toMatchObject({ workers: 8 });
  });

});

describe('a heavy Bash call, wrapped', () => {
  const gate: Gate = { node: '/n/node', script: '/h/gate.mjs', slots: '/h/slots', budget: { runs: 2, workers: 3, lowMemory: 20 } };

  it('takes a turn, runs the command and gives the turn back', () => {
    const out = gatedBashInput('Bash', { command: 'npm test', description: 'Run tests' }, gate, 'abc', 'w: npm test');
    expect(out?.description).toBe('Run tests');
    const command = String(out?.command);
    expect(command).toContain(`'/n/node' '/h/gate.mjs' take '/h/slots' 'abc' $$ 2 3 20 60 'w: npm test'`);
    expect(command).toContain('{\nnpm test\n}');
    expect(command).toContain(`'/n/node' '/h/gate.mjs' give '/h/slots' 'abc'`);
    expect(command).toContain(`(exit ${GAVE_UP})`);
  });

  it('waits its turn without a limit in the background, and within its timeout in front', () => {
    expect(String(gatedBashInput('Bash', { command: 'npm test', run_in_background: true }, gate, 'a', 'l')?.command)).toContain(' 2 3 20 0 ');
    expect(maxWaitSec(undefined)).toBe(60);
    expect(maxWaitSec(600_000)).toBe(240);
    expect(maxWaitSec(10_000)).toBe(15);
  });

  it('leaves light commands, other tools and gated ones alone', () => {
    expect(gatedBashInput('Bash', { command: 'git status' }, gate, 'a', 'l')).toBeUndefined();
    expect(gatedBashInput('Read', { command: 'npm test' }, gate, 'a', 'l')).toBeUndefined();
    const once = gatedBashInput('Bash', { command: 'npm test' }, gate, 'a', 'l')!;
    expect(gatedBashInput('Bash', once, gate, 'b', 'l')).toBeUndefined();
  });
});

// Real shells and a real gate script: not on Windows (Claude Code's Bash there is Git Bash; the gate is POSIX-only for now).
describe.skipIf(process.platform === 'win32')('the gate script', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const setup = () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
    dirs.push(home);
    const script = path.join(home, 'gate.mjs');
    writeFileSync(script, GATE_SCRIPT);
    const slots = path.join(home, 'slots');
    const gate = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 });
    return { home, script, slots, gate };
  };
  // lowMemory 0: the test never depends on how much memory this machine has free.
  const take = (g: ReturnType<typeof setup>, id: string, pid: number, wait = 0, runs = 1) => g.gate('take', g.slots, id, String(pid), String(runs), '3', '0', String(wait), `label ${id}`);

  it('hands out turns up to the limit, then makes the next wait and give up', () => {
    const g = setup();
    const first = take(g, 'one', process.pid);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-3}"');
    expect(first.stdout).toContain('export TEST_CONCURRENCY="${TEST_CONCURRENCY:-3}"');
    expect(runningHeavy(g.slots)).toEqual([expect.objectContaining({ label: 'label one' })]);
    const second = take(g, 'two', process.pid, 1);
    expect(second.status).toBe(GAVE_UP);
    expect(second.stderr).toMatch(/gave up after \d+ s: .*label one/);
    expect(second.stderr).toContain('run it in the background');
    // Given back: the next one gets it at once.
    expect(g.gate('give', g.slots, 'one').status).toBe(0);
    expect(take(g, 'three', process.pid, 1).status).toBe(0);
  });

  it('lets a short targeted run go ahead past the limit, still counted as running', () => {
    const g = setup();
    expect(take(g, 'one', process.pid).status).toBe(0);
    const meta = JSON.stringify({ what: { kind: 'tests', targets: ['a.test.ts'], where: 'w' }, light: true });
    const light = g.gate('take', g.slots, 'two', String(process.pid), '1', '3', '0', '1', 'label two', meta);
    expect(light.status).toBe(0);
    expect(runningHeavy(g.slots)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'two', extra: true, what: { kind: 'tests', targets: ['a.test.ts'], where: 'w' } })]));
    // The next full run still waits: the targeted one holds a turn too.
    expect(take(g, 'three', process.pid, 1).status).toBe(GAVE_UP);
  });

  it('shows a waiting command and starts it on Run now', async () => {
    const g = setup();
    expect(take(g, 'one', process.pid).status).toBe(0);
    const what = { kind: 'e2e', targets: [], where: 'w' };
    const child = spawn(process.execPath, [g.script, 'take', g.slots, 'two', String(process.pid), '1', '3', '0', '20', 'label two', JSON.stringify({ what })], { stdio: 'pipe' });
    const done = new Promise<number | null>((resolve) => child.on('exit', resolve));
    for (let i = 0; i < 50 && !waitingHeavy(g.slots).length; i++) await new Promise((r) => setTimeout(r, 100));
    expect(waitingHeavy(g.slots)).toEqual([expect.objectContaining({ id: 'two', reason: 'turns', what })]);
    expect(runHeavyNow('two', g.slots)).toBe(true);
    expect(await done).toBe(0);
    expect(waitingHeavy(g.slots)).toEqual([]);
    expect(runningHeavy(g.slots)).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'two', extra: true })]));
    expect(runHeavyNow('two', g.slots)).toBe(false);
  });

  it('frees a turn whose shell is gone', () => {
    const g = setup();
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    expect(take(g, 'gone', dead).status).toBe(0);
    expect(runningHeavy(g.slots)).toEqual([]);
    expect(take(g, 'next', process.pid, 1).status).toBe(0);
  });

  it('runs the wrapped command with its workers, keeps its exit status and gives the turn back', () => {
    const g = setup();
    const gate: Gate = { node: process.execPath, script: g.script, slots: g.slots, budget: { runs: 1, workers: 5, lowMemory: 0 } };
    const wrapped = String(gatedBashInput('Bash', { command: 'npm test' }, gate, 'run', 'w: npm test')?.command).replace('{\nnpm test\n}', `{\necho "workers=$VITEST_MAX_WORKERS"; sh -c 'echo "inherited=$TEST_CONCURRENCY"'; (exit 3)\n}`);
    // The gate keeps a count already set, so a suite run under a gate (Beluga's own) must not pass its counts on.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'VITEST_MAX_WORKERS' && k !== 'TEST_CONCURRENCY'));
    for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((sh) => existsSync(sh))) {
      const run = spawnSync(shell, ['-c', wrapped], { encoding: 'utf8', timeout: 20_000, env });
      expect(run.stdout.trim(), shell).toBe('workers=5\ninherited=5');
      expect(run.status, shell).toBe(3);
      expect(readdirSync(g.slots), shell).toEqual([]);
    }
  });
});
