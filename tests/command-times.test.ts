import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandTimes, FORGET_ONE_RUN_AFTER_MS, MAX_TOTAL, commandKey, commandShape, estimateOf, projectOf, trimBook, withRun } from '../src/core/command-times.js';
import { commandEta } from '../src/shared/command-eta.js';
import type { StepRecord } from '../src/shared/steps.js';

const MIN = 60_000;

describe('commandKey', () => {
  it('treats small changes in how a command is run as the same command', () => {
    const base = commandKey('npm test', '/w/a');
    expect(commandKey('cd /w/b && npm test 2>&1 | tail -20', '/w/b')).toBe(base);
    expect(commandKey('CI=1 npm test > /tmp/out.log', '/w/a')).toBe(base);
    const wait = (n: number): string | undefined => commandKey(`until grep -q "^exit " /tmp/onb-full-tests${n}.log; do sleep 5; done; tail -1 /tmp/onb-full-tests${n}.log; grep -E "^ℹ (tests|pass|fail)" /tmp/x.log | tail -3`, '/w');
    expect(wait(3)).toBe(wait(4));
  });

  it('keeps commands that run different things apart', () => {
    expect(commandKey('npx vitest run tests/a.test.ts')).not.toBe(commandKey('npx vitest run'));
    expect(commandKey('npm run build')).not.toBe(commandKey('npm test'));
    expect(commandKey('   ')).toBeUndefined();
  });

  it('counts an inline script by its text, and finds the slow part among quick steps', () => {
    const edit = (words: string): string => `python3 - <<'EOF'\nopen('a.md','w').write("${words}")\nEOF\ncd .. && git diff --stat | tail -3; lsof -ti :3210 | xargs kill 2>/dev/null; sleep 2; VERIFY_OUT=$PWD/.beluga/scratch/v .claude/skills/verify/verify.sh 2>&1 | tail -3`;
    expect(commandKey(edit('one'), '/w')).toBe(commandKey(edit('one'), '/w'));
    expect(commandKey(edit('one'), '/w')).not.toBe(commandKey(edit('two'), '/w'));
    expect(commandKey(edit('one'), '/w')).not.toContain('write');
    expect(commandShape(edit('one'), '/w')?.slowPart).toBe('.claude/skills/verify/verify.sh');
    expect(commandShape('npm run build && npm test')?.slowPart).toBeUndefined();
    expect(commandKey(`python3 -c "${'x'.repeat(200)}"`)).not.toBe(commandKey(`python3 -c "${'y'.repeat(200)}"`));
  });

  it('keeps a chain of slow parts without the edit script and quick git steps before them', () => {
    const work = 'npm run build && (cd packages/mac && tsc --noEmit -p . && vitest run)';
    const chain = (words: string): string => `python3 - <<'EOF'\nopen('a.md','w').write("${words}")\nEOF\ngit -C $W status --short; git add a.md; git merge --no-edit main; grep -n foo a.md; ${work}`;
    expect(commandShape(chain('one'), '/w')?.work).toBe(commandKey(work, '/w'));
    expect(commandShape(chain('two'), '/w')?.work).toBe(commandShape(chain('one'), '/w')?.work);
    expect(commandShape(work, '/w')?.work).toBeUndefined();
  });

  it('counts npx tool as tool, and an npm script as the command it runs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ct-npm-'));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', typecheck: 'tsc --noEmit', build: 'tsc && vite build' } }));
    expect(commandKey('npm test', dir)).toBe(commandKey('npx vitest run', dir));
    expect(commandKey('npm run test', dir)).toBe('vitest run');
    expect(commandKey('npm test -- tests/a.test.ts', dir)).toBe(commandKey('npx vitest run tests/a.test.ts', dir));
    expect(commandKey('npm run -s typecheck; npm test', dir)).toBe(commandKey('npx tsc --noEmit; npx vitest run', dir));
    // A chained script, or a cd to another package, keeps its npm name.
    expect(commandKey('npm run build', dir)).toBe('npm run build');
    // npm runs a pre script too, and --prefix runs another package's script.
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', pretest: 'npm run build', typecheck: 'tsc --noEmit' } }));
    expect(commandKey('npm test', dir)).toBe('npm test');
    expect(commandKey('npm run typecheck --prefix packages/mac', dir)).toBe('npm run typecheck --prefix packages/mac');
    expect(commandKey('cd packages/mac && npm test', dir)).toBe('npm test');
  });
});

describe('estimates', () => {
  const now = 100 * 24 * 3_600_000;
  it('remembers a command only once it is slow, then counts its slower runs', () => {
    expect(withRun([], 30_000, now)).toBeUndefined();
    const first = withRun([], 2 * MIN, now)!;
    expect(withRun(first, 40_000, now)).toHaveLength(2);
    expect(withRun(first, 3_000, now)).toBeUndefined();
  });

  it('drops old runs only when two new ones agree the command changed', () => {
    const old = [{ at: 0, ms: 2 * MIN }, { at: 1, ms: 2 * MIN }];
    const odd = withRun(old, 8 * MIN, now)!;
    expect(odd).toHaveLength(3);
    const changed = withRun(odd, 7 * MIN, now)!;
    expect(changed.map((x) => x.ms)).toEqual([8 * MIN, 7 * MIN]);
  });

  it('gives the median of recent runs, and nothing for old, quick or unsteady ones', () => {
    expect(estimateOf([{ at: now, ms: 3 * MIN }, { at: now, ms: 2 * MIN }, { at: now, ms: 5 * MIN }], now)?.ms).toBe(3 * MIN);
    expect(estimateOf([{ at: now - 30 * 24 * 3_600_000, ms: 3 * MIN }], now)?.ms).toBe(3 * MIN);
    expect(estimateOf([{ at: now - 200 * 24 * 3_600_000, ms: 3 * MIN }], now)).toBeUndefined();
    expect(estimateOf([{ at: now, ms: 40_000 }], now)).toBeUndefined();
    expect(estimateOf([{ at: now, ms: MIN }, { at: now, ms: MIN }, { at: now, ms: 9 * MIN }], now)).toBeUndefined();
  });
});

describe('CommandTimes', () => {
  const step = (over: Partial<StepRecord>): StepRecord => ({ id: 't1', kind: 'tool', tool: 'Bash', title: 'npm test', status: 'running', startedAt: 0, input: { command: 'npm test' }, ...over });

  it('puts the usual time on the next run, in any worktree of the project, and not on background ones', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ct-'));
    mkdirSync(path.join(root, 'repo', '.git', 'worktrees', 'w1'), { recursive: true });
    const wt = path.join(root, 'w1');
    mkdirSync(wt);
    writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(root, 'repo', '.git', 'worktrees', 'w1')}\n`);
    expect(projectOf(wt)).toBe(path.join(root, 'repo'));

    const file = path.join(root, 'times.json');
    const times = new CommandTimes({ file, now: () => 5 * MIN });
    times.observe(step({ status: 'done', durationMs: 2 * MIN, output: 'ok' }), path.join(root, 'repo'));
    const next = times.observe(step({ id: 't2' }), wt);
    expect(next.estimate?.ms).toBe(2 * MIN);
    expect(times.observe(step({ id: 't3', input: { command: 'npm test', run_in_background: true } }), wt).estimate).toBeUndefined();
    // A stopped run isn't a time.
    times.observe(step({ id: 't2', status: 'error', isError: true, durationMs: 5_000, output: 'Stopped before it finished' }), wt);
    times.flush();
    expect(new CommandTimes({ file, now: () => 5 * MIN }).estimate(wt, 'npm test')?.runs).toBe(1);
  });

  it('shares one history between a slow command alone and behind quick steps', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', `python3 - <<'EOF'\nprint(1)\nEOF\ngit diff --stat; sleep 2; ./verify.sh 2>&1 | tail -3`, 2 * MIN);
    expect(times.estimate('/w', './verify.sh')?.ms).toBe(2 * MIN - 2_000);
    times.record('/w', './verify.sh', 3 * MIN);
    expect(times.estimate('/w', `python3 - <<'EOF'\nprint(2)\nEOF\nrm -rf out; ./verify.sh`)?.runs).toBe(2);
  });

  it('stays small: one-off commands go first, and a chain around one slow part keeps only that part', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', `python3 - <<'EOF'\nprint(1)\nEOF\n./verify.sh`, 2 * MIN);
    expect(times.estimate('/w', `python3 - <<'EOF'\nprint(1)\nEOF\n./verify.sh`)?.ms).toBe(2 * MIN);

    const run = (at: number, ms = 2 * MIN) => ({ at, ms });
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`./once-${i}.sh`, { samples: [run(i)] }]));
    const book = Object.fromEntries(Array.from({ length: 10 }, (_, p) => [`/p${p}`, { usedAt: p, commands: { ...many, './often.sh': { samples: [run(1), run(2)] } } }]));
    const trimmed = trimBook(book, 100);
    const kept = Object.values(trimmed).flatMap((p) => Object.entries(p.commands));
    expect(kept).toHaveLength(MAX_TOTAL);
    // Every project's repeated command stays; of the one-offs, the newest stay.
    expect(kept.filter(([k]) => k === './often.sh')).toHaveLength(10);
    expect(kept.some(([k]) => k === './once-0.sh')).toBe(false);
    // A command run once is forgotten after a month; one run twice is not.
    const later = trimBook(book, FORGET_ONE_RUN_AFTER_MS + 100);
    expect(Object.values(later).flatMap((p) => Object.keys(p.commands))).toEqual(Array(10).fill('./often.sh'));
  });
});

describe('waits', () => {
  it('takes a plain sleep out of the time kept and adds it back exactly', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', 'sleep 240; ./render.sh', 6 * MIN);
    expect(times.estimate('/w', './render.sh')?.ms).toBe(2 * MIN);
    const next = times.estimate('/w', 'sleep 30; ./render.sh');
    expect(next).toMatchObject({ ms: 2 * MIN + 30_000, sleepMs: 30_000, runs: 1 });
    expect(commandEta(next!, 0).why).toContain('a 30s sleep, plus the rest from the last run');
    // A sleep alone is known without any runs, once it is long enough to show.
    expect(times.estimate('/w', 'sleep 2m && ls out')).toMatchObject({ ms: 2 * MIN, runs: 0 });
    expect(times.estimate('/w', 'sleep 20; ls out')).toBeUndefined();
  });

  it('neither keeps nor estimates a loop that waits for something else', () => {
    const loop = `until ls .beluga/scratch/done.png >/dev/null 2>&1 || ! pgrep -f "render" >/dev/null; do sleep 3; done; ls .beluga/scratch | grep done`;
    expect(commandShape(loop, '/w')?.waits).toBe(true);
    expect(commandShape('for i in 1 2 3; do curl -s localhost:3000 && break; sleep 5; done')?.waits).toBe(true);
    expect(commandShape('for f in *.ts; do npx tsc $f; done')?.waits).toBe(false);
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', loop, 4 * MIN);
    times.record('/w', 'ls .beluga/scratch', 4 * MIN);
    expect(times.estimate('/w', loop)).toBeUndefined();
  });

  it('forgets times kept before sleeps and wait loops were left out', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'ct-')), 'times.json');
    const samples = [{ at: 4 * MIN, ms: 4 * MIN }];
    writeFileSync(file, JSON.stringify({ version: 1, projects: { [path.resolve('/w')]: { usedAt: 4 * MIN, commands: { 'sleep #; ls <scratch>': { samples }, 'until ls x; do sleep #; done': { samples }, 'npm test': { samples } } } } }));
    const times = new CommandTimes({ file, now: () => 5 * MIN });
    expect(times.estimate('/w', 'sleep 5; ls .beluga/scratch/a')).toBeUndefined();
    expect(times.estimate('/w', 'npm test')?.ms).toBe(4 * MIN);
  });
});

describe('similar commands', () => {
  it('counts an inline script by its code, not its comments, spacing or long text', () => {
    const run = (note: string, words: string): string | undefined => commandKey(`python3 - <<'EOF'\n# ${note}\nimport json\n\nfor row in load('data.csv'):  # ${note}\n    send(row, "${words}")\nEOF`, '/w');
    expect(run('first try', 'x'.repeat(60))).toBe(run('again, with a fix', 'y'.repeat(80)));
    expect(run('a', 'x'.repeat(60))).not.toBe(commandKey(`python3 - <<'EOF'\nimport json\nfor row in load('other.csv'):\n    send(row, "")\nEOF`, '/w'));
    // In JavaScript `//` starts a comment; in Python it divides.
    expect(commandKey(`node -e "${'let total = 0; '.repeat(10)}// one"`)).toBe(commandKey(`node -e "${'let total = 0; '.repeat(10)}// two"`));
  });

  it('gives a never-seen command the time of a very similar one of the same program', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', 'pnpm -s exec tsc --noEmit -p packages/api/tsconfig.json', 2 * MIN);
    expect(times.estimate('/w', 'pnpm -s exec tsc --noEmit -p packages/api/tsconfig.json --pretty')?.ms).toBe(2 * MIN);
    expect(times.estimate('/w', 'npx tsc --noEmit -p packages/api/tsconfig.json --pretty')).toBeUndefined();
    times.record('/w', 'npx vitest run', 3 * MIN);
    expect(times.estimate('/w', 'npx vitest run tests/a.test.ts')).toBeUndefined();
  });

  it('adds up the parts of a chain, and learns the one part it did not know', () => {
    const times = new CommandTimes({ now: () => 5 * MIN });
    times.record('/w', 'npm run build', 2 * MIN);
    times.record('/w', 'npm run build && npm run e2e', 5 * MIN);
    expect(times.estimate('/w', 'npm run e2e')?.ms).toBe(3 * MIN);
    expect(times.estimate('/w', 'npm run e2e; npm run build')?.ms).toBe(5 * MIN);
  });
});

describe('kinds of work', () => {
  it('sorts commands by the work they do, and leaves anything else out', () => {
    const g = (c: string) => commandShape(c, '/w')?.group;
    expect(g('npm run e2e -- e2e/machines.spec.ts --reporter=line ; grep -v WebServer /w/log')).toBe('group:e2e:1');
    expect(g('npm run e2e -- e2e/a.spec.ts e2e/b.spec.ts -g "Set Up" --project=app')).toBe('group:e2e:2-3');
    expect(g('npx playwright test --workers=2')).toBe('group:e2e:all');
    expect(g('npm run typecheck ; (cd packages/mac && npx tsc --noEmit -p . ; npx vitest run tests/machine')).toBe('group:typecheck+vitest:some');
    expect(g('npx vitest run')).toBe('group:vitest:all');
    expect(g('./verify.sh')).toBeUndefined();
    expect(g('npm run e2e -- a.spec.ts ; ./render.sh')).toBeUndefined();
  });

  it('gives a never-seen command the range of its kind, once the kind has a few runs', () => {
    const times = new CommandTimes({ now: () => 50 * MIN });
    times.record('/w', 'npm run e2e -- e2e/a.spec.ts', 1 * MIN);
    times.record('/w', 'npm run e2e -- e2e/b.spec.ts', 3 * MIN);
    expect(times.estimate('/w', 'npm run e2e -- e2e/new.spec.ts')).toBeUndefined();
    times.record('/w', 'npm run e2e -- e2e/c.spec.ts --reporter=line', 2 * MIN);
    const range = times.estimate('/w', 'npm run e2e -- e2e/new.spec.ts');
    expect(range).toMatchObject({ lowMs: 1 * MIN, highMs: 3 * MIN, runs: 3, group: 'e2e, 1 spec' });
    // The command's own runs still win, with a bar.
    expect(times.estimate('/w', 'npm run e2e -- e2e/b.spec.ts')?.group).toBeUndefined();
    const eta = commandEta(range!, 30_000);
    expect(eta).toMatchObject({ bar: false, over: false, words: 'usually 1m00s to 3m00s' });
    expect(commandEta(range!, 4 * MIN)).toMatchObject({ over: true, words: '1m00s over usual' });
  });
});

describe('commandEta', () => {
  it('fills up to the usual time and then says it is over', () => {
    const est = { ms: 2 * MIN, runs: 3, lowMs: 2 * MIN, highMs: 2 * MIN };
    expect(commandEta(est, MIN).fraction).toBeCloseTo(0.5);
    const late = commandEta(est, 3 * MIN);
    expect(late.over).toBe(true);
    expect(late.fraction).toBe(1);
  });
});
