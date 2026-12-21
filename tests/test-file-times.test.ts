import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandTimes } from '../src/core/command-times.js';
import { fileTimesOf, filesEstimate, testRunOf, withFileRun } from '../src/core/test-file-times.js';
import { commandEta } from '../src/shared/command-eta.js';

const vitestOut = (files: ReadonlyArray<readonly [string, string]>, total = files.length): string =>
  [' RUN  v5.0.5 /w', '', ...files.map(([f, t]) => ` \u001b[32m✓\u001b[39m ${f} (4 tests) ${t}`), '', ` Test Files  ${total} passed (${total})`, '      Tests  9 passed (9)'].join('\n');

describe('test file times', () => {
  it('reads which files a test step runs, and leaves out runs of part of a file', () => {
    expect(testRunOf('vitest run tests/a.test.ts ./tests/team/ --reporter dot')).toEqual({ runner: 'vitest', filters: ['tests/a.test.ts', 'tests/team/'] });
    expect(testRunOf('playwright test e2e/git.spec.ts --workers 2')).toEqual({ runner: 'playwright', filters: ['e2e/git.spec.ts'] });
    expect(testRunOf('vitest run tests/a.test.ts -t "merges"')).toBeUndefined();
    expect(testRunOf('playwright test e2e/git.spec.ts:12')).toBeUndefined();
    expect(testRunOf('tsc --noEmit')).toBeUndefined();
  });

  it('learns from output only when it lists every file', () => {
    const out = vitestOut([['tests/a.test.ts', '1.5s'], ['tests/b.test.ts', '500ms']]);
    expect([...fileTimesOf('vitest', out)!]).toEqual([['tests/a.test.ts', 1500], ['tests/b.test.ts', 500]]);
    expect(fileTimesOf('vitest', vitestOut([['tests/a.test.ts', '1.5s']], 40))).toBeUndefined();
    const pw = ['Running 3 tests using 2 workers', '  ✓  1 [chromium] › e2e/git.spec.ts:5:3 › opens (4.0s)', '  ✓  2 [chromium] › e2e/git.spec.ts:20:3 › merges (6.0s)', '  ✘  3 [chromium] › e2e/chat.spec.ts:9:1 › sends (2.0s)'].join('\n');
    expect([...fileTimesOf('playwright', pw)!]).toEqual([['e2e/git.spec.ts', 10_000], ['e2e/chat.spec.ts', 2_000]]);
    expect(fileTimesOf('playwright', pw.replace('Running 3', 'Running 30'))).toBeUndefined();
    // Two projects run the same test; a retry is the same test again.
    const projects = ['Running 2 tests using 2 workers', '  ✓  1 [chromium] › e2e/git.spec.ts:5:3 › opens (4.0s)', '  ✘  2 [firefox] › e2e/git.spec.ts:5:3 › opens (3.0s)', '  ✓  3 [firefox] › e2e/git.spec.ts:5:3 › opens (retry #1) (3.0s)'].join('\n');
    expect([...fileTimesOf('playwright', projects)!]).toEqual([['e2e/git.spec.ts', 10_000]]);
    expect(fileTimesOf('vitest', vitestOut([['|unit| tests/a.test.ts', '2s 40 MB heap used']]))?.get('tests/a.test.ts')).toBe(2_000);
  });

  it('splits a run between its files and adds up the files a new run picks', () => {
    const files = withFileRun({}, 'vitest', new Map([['tests/a.test.ts', 3_000], ['tests/b.test.ts', 1_000], ['tests/team/c.test.ts', 4_000]]), 160_000, 1);
    expect(files['vitest:tests/a.test.ts']![0]!.ms).toBe(60_000);
    expect(filesEstimate(files, { runner: 'vitest', filters: ['tests/a.test.ts', 'tests/team/'] })?.ms).toBe(140_000);
    // A new file, a run of all files, or another runner: nothing to add up.
    expect(filesEstimate(files, { runner: 'vitest', filters: ['tests/new.test.ts'] })).toBeUndefined();
    expect(filesEstimate(files, { runner: 'vitest', filters: [] })).toBeUndefined();
    expect(filesEstimate(files, { runner: 'playwright', filters: ['tests/a.test.ts'] })).toBeUndefined();
    // A run of all files forgets the ones it no longer has.
    const after = withFileRun(files, 'vitest', new Map([['tests/a.test.ts', 1_000]]), 60_000, 2, true);
    expect(Object.keys(after)).toEqual(['vitest:tests/a.test.ts']);
  });

  it('gives a run of files never run together a range from what its files took', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ct-files-'));
    const times = new CommandTimes({ now: () => 1_000 });
    const out = vitestOut([['tests/a.test.ts', '3s'], ['tests/b.test.ts', '1s'], ['tests/c.test.ts', '4s']]);
    times.record(dir, 'npx vitest run', 4 * 60_000, out);
    const est = times.estimate(dir, 'npx vitest run tests/a.test.ts tests/c.test.ts 2>&1 | tail -5');
    expect(est).toMatchObject({ ms: 210_000, files: 2 });
    expect(commandEta(est!, 0)).toMatchObject({ bar: false, words: 'usually about 3m30s' });
    expect(times.estimate(dir, 'sleep 5; npx vitest run tests/a.test.ts tests/c.test.ts')).toMatchObject({ ms: 215_000, files: 2 });
    // Output cut short teaches nothing.
    const other = mkdtempSync(path.join(tmpdir(), 'ct-files-'));
    times.record(other, 'npx vitest run', 4 * 60_000, out.split('\n').slice(-3).join('\n'));
    expect(times.estimate(other, 'npx vitest run tests/a.test.ts tests/c.test.ts')).toBeUndefined();
  });
});
