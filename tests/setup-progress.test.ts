import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { feedProgress, instrumentSetup, lastLine, progressLine, setupSteps, singleUnits, startProgress, stepWords, withoutMarks } from '../src/shared/setup-progress.js';
import { installsAlone, planSetup } from '../src/workspaces/setup-plan.js';
import { SetupRuns, setupRunningWords, setupStatusWords } from '../src/core/setup-runs.js';
import type { SetupRun } from '../src/core/work-store.js';

const BELUGA = 'npm ci && npm ci --prefix packages/companion && npm ci --prefix packages/mac && npm install --prefix packages/mailbox';

describe('a setup command’s steps (BLG-1457)', () => {
  it('splits at the top-level && only, quotes and brackets respected', () => {
    expect(setupSteps(BELUGA)).toEqual(['npm ci', 'npm ci --prefix packages/companion', 'npm ci --prefix packages/mac', 'npm install --prefix packages/mailbox']);
    expect(setupSteps(`echo 'a && b' && (cd app && npm i) && make`)).toEqual([`echo 'a && b'`, '(cd app && npm i)', 'make']);
    // An order that can't be shown step by step stays one step.
    expect(setupSteps('npm ci || yarn && make')).toEqual(['npm ci || yarn && make']);
    expect(setupSteps('npm ci; make')).toEqual(['npm ci; make']);
    expect(setupSteps('pnpm install')).toEqual(['pnpm install']);
  });

  it('reads the step from its marker, keeps the last lines without colours, and a redrawn line as it ends', () => {
    let p = startProgress(BELUGA, 1_000, '/tmp/x.log');
    p = feedProgress(p, '\u001b]7799;beluga-step=1/4\u0007\u001b[32madded 300 packages\u001b[0m\n');
    p = feedProgress(p, '\u001b]7799;beluga-step=2/4\u0007⠋ reify\r⠙ reify: timing');
    expect(p.step).toBe(2);
    expect(p.tail).toEqual(['added 300 packages']);
    expect(lastLine(p)).toBe('⠙ reify: timing');
    p = feedProgress(p, ' done\nnpm warn deprecated glob@7\n');
    expect(p.tail).toEqual(['added 300 packages', '⠙ reify: timing done', 'npm warn deprecated glob@7']);
    expect(progressLine(p, 73_000)).toBe('2/4 npm ci --prefix packages/companion · 1m 12s');
    expect(feedProgress(p, '\u001b]7799;beluga-step=2-4/4\u0007')).toMatchObject({ step: 2, stepTo: 4 });
    expect(stepWords({ steps: setupSteps(BELUGA), step: 2, stepTo: 3 })).toBe('2–3/4 npm ci --prefix packages/companion, npm ci --prefix packages/mac (at once)');
    expect(progressLine(startProgress('make', 0), 5_000)).toBe('Running · 5s');
  });

  // Markers go in only where the setup runs in a POSIX shell (setupScript); these run /bin/sh.
  it.skipIf(process.platform === 'win32')('runs in sh as written, and its markers say each step as it starts', async () => {
    const script = instrumentSetup(singleUnits(['echo one', 'echo two', 'echo three']));
    const out = await sh(script);
    let p = startProgress('echo one && echo two && echo three', 0);
    for (const ch of out.match(/[\s\S]{1,7}/g) ?? []) p = feedProgress(p, ch);
    expect(p).toMatchObject({ step: 3, tail: ['one', 'two', 'three'] });
    expect(withoutMarks(out)).toBe('one\ntwo\nthree\n');
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const repo = (packages: Record<string, object>): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'setup-plan-'));
  dirs.push(dir);
  for (const [rel, pkg] of Object.entries(packages)) {
    mkdirSync(path.join(dir, rel), { recursive: true });
    writeFileSync(path.join(dir, rel, 'package.json'), JSON.stringify(pkg));
  }
  return dir;
};

describe('installs at once', () => {
  it('runs sub-package npm installs that stand alone together, after the root one', () => {
    const dir = repo({ '.': { workspaces: ['x'] }, 'packages/companion': {}, 'packages/mac': { dependencies: { react: '^19' } }, 'packages/mailbox': {} });
    expect(planSetup(BELUGA, dir)).toEqual([
      { from: 1, to: 1, commands: ['npm ci'] },
      { from: 2, to: 4, commands: ['npm ci --prefix packages/companion', 'npm ci --prefix packages/mac', 'npm install --prefix packages/mailbox'] },
    ]);
  });

  it('keeps one after the other what may depend on another: a local dependency, nesting, a missing package, anything else between', () => {
    const dir = repo({ 'packages/a': { dependencies: { b: 'file:../b' } }, 'packages/b': {}, 'packages/c': {}, 'packages/c/d': {} });
    expect(installsAlone(dir, 'packages/a')).toBe(false);
    expect(installsAlone(dir, 'packages/b')).toBe(true);
    expect(installsAlone(dir, 'packages/zzz')).toBe(false);
    const units = planSetup('npm ci --prefix packages/a && npm ci --prefix packages/b && npm ci --prefix packages/c && npm ci --prefix packages/c/d && node x.mjs && npm ci --prefix packages/b', dir);
    expect(units.map((u) => [u.from, u.to])).toEqual([[1, 1], [2, 3], [4, 4], [5, 5], [6, 6]]);
  });

  it.skipIf(process.platform === 'win32')('waits for every install it started, and fails when one did (after the others end)', async () => {
    const dir = repo({});
    const marker = path.join(dir, 'slow-ended');
    const units = [{ from: 1, to: 2, commands: ['exit 3', `sleep 0.2 && touch '${marker}'`] }];
    const failed = await sh(`${instrumentSetup(units)} && echo after`, true);
    expect(failed.code).not.toBe(0);
    expect(failed.out).not.toContain('after');
    expect(readFileSync(marker, 'utf8')).toBe('');
    const ok = await sh(`${instrumentSetup([{ from: 1, to: 2, commands: ['echo a', 'echo b'] }])} && echo after`, true);
    expect(ok.code).toBe(0);
    expect(withoutMarks(ok.out).split('\n').filter(Boolean).sort()).toEqual(['a', 'after', 'b']);
  });
});

describe('a worktree’s setup in the background', () => {
  const source = () => {
    let hear: (data: string) => void = () => undefined;
    return { emit: (d: string) => hear(d), onData: (l: (d: string) => void) => ((hear = l), () => (hear = () => undefined)) };
  };
  const runs = () => {
    const state: Record<string, SetupRun> = {};
    const timers: Array<() => void> = [];
    const setup = new SetupRuns({
      get: (id) => state[id],
      set: (id, run) => {
        if (run) state[id] = run;
        else delete state[id];
        setup.changed(id);
      },
      now: () => 10_000,
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => undefined,
    });
    return { state, setup, tick: () => timers.splice(0).forEach((t) => t()) };
  };

  it('shows its progress at most once a tick, logs it all, and keeps the last lines when it ends', async () => {
    const { state, setup, tick } = runs();
    const dir = repo({});
    const log = path.join(dir, 'logs', 'ws1.log');
    const out = source();
    setup.track('ws1', 'npm ci && make', out, log);
    expect(state.ws1).toMatchObject({ status: 'running', command: 'npm ci && make' });
    out.emit('\u001b]7799;beluga-step=2/2\u0007cc -o app\n');
    expect(state.ws1!.progress?.step).toBeUndefined();
    tick();
    expect(state.ws1!.progress).toMatchObject({ step: 2, tail: ['cc -o app'], log });
    expect(setupRunningWords(state.ws1, 25_000)).toBe('Setup is still running in this worktree (2/2 make · 15s); its last line: cc -o app.');
    const kept = setup.finish('ws1', '# ended: exit code 0');
    state.ws1 = { status: 'done', command: 'npm ci && make', ...(kept ? { progress: kept } : {}) };
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(readFileSync(log, 'utf8')).toContain('cc -o app\n\n# ended: exit code 0');
    expect(await setup.log('ws1')).toContain('$ npm ci && make');
    expect(setupStatusWords(state.ws1, 0, false)).toBe(`Setup finished: \`npm ci && make\` worked. Dependencies are installed. Its full output: ${log}`);
  });

  it('wait returns when setup ends, or says it is still running when time is up', async () => {
    const { state, setup } = runs();
    expect(await setup.wait('none', 1000)).toBe(false);
    state.ws2 = { status: 'running', command: 'npm ci' };
    expect(await setup.wait('ws2', 10)).toBe(true);
    const waiting = setup.wait('ws2', 60_000);
    state.ws2 = { status: 'failed', command: 'npm ci', detail: 'exit code 1' };
    setup.changed('ws2');
    expect(await waiting).toBe(false);
    expect(setupStatusWords(state.ws2, 0, false)).toBe('Setup failed: `npm ci` exit code 1. Install what your task needs yourself.');
  });

  it('holds a project’s setup until it ends, for new worktrees to wait on', async () => {
    const { setup } = runs();
    let end!: () => void;
    const done = new Promise<void>((r) => (end = r));
    setup.holdProject('p1', { done, progress: () => undefined, command: () => 'npm ci' });
    expect(setup.projectSetup('p1')?.command()).toBe('npm ci');
    end();
    await done;
    await Promise.resolve();
    expect(setup.projectSetup('p1')).toBeUndefined();
  });
});

function sh(script: string, withCode: true): Promise<{ code: number; out: string }>;
function sh(script: string): Promise<string>;
function sh(script: string, withCode?: boolean): Promise<string | { code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', script], (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve(withCode ? { code, out: stdout } : stdout);
    });
  });
}
