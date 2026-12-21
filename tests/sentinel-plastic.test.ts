import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type PrReviewInput, reviewPrompt, reviewTools, reviewVerdict } from '../src/agent/pr-reviewer.js';
import { type PlasticPortDeps, TOO_BIG, plasticPort, reviewPlasticBranch } from '../src/core/sentinel/plastic-port.js';
import { BRANCH_CHANGED } from '../src/core/sentinel/runner.js';
import { CM_OUTPUT_CAP, CM_TOO_MUCH, type CmRunner, cmRunner } from '../src/workspaces/plastic.js';
import { PATCH_CAP, REVIEW_PATCH, withoutBinaries, writeTaskPatch } from '../src/workspaces/plastic-tasks.js';
import { setup, until } from './sentinel-fakes.js';

/** The merge gate on a Plastic task (docs/sentinel.md §5): a Plastic review, a patch file, a merge on the server. */

const PATCH = '/w/.beluga/review/change.patch';
const plasticInput: PrReviewInput = { dir: '/w', number: 0, base: '/main', plastic: { patch: PATCH, branch: '/main/beluga-fix' } };

describe('the reviewer on Plastic', () => {
  it('names the patch file, and gets no shell at all', () => {
    expect(reviewPrompt(plasticInput)).toContain(PATCH);
    expect(reviewPrompt(plasticInput)).not.toContain('git diff');
    expect(reviewTools(plasticInput)).not.toContain('Bash');
    for (const command of ['git diff origin/main...HEAD', 'cm patch br:/main', 'ls']) expect(reviewVerdict('/w', 'Bash', { command }, true)).toBe('deny');
    expect(reviewVerdict('/w', 'Read', { file_path: PATCH }, true)).toBe('allow');
  });

  it('a git review is as it was', () => {
    const git: PrReviewInput = { dir: '/w', number: 7, base: 'main' };
    expect(reviewPrompt(git)).toContain('git diff origin/main...HEAD');
    expect(reviewTools(git)).toContain('Bash');
    expect(reviewVerdict('/w', 'Bash', { command: 'git diff origin/main...HEAD' })).toBe('allow');
  });
});

describe('the patch the agent reads', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-patch-'));
  const writes = (content: string): { cm: CmRunner; calls: string[][] } => {
    const calls: string[][] = [];
    const cm: CmRunner = async (_cwd, args) => (calls.push([...args]), content);
    return { cm, calls };
  };

  it('is the branch’s own change, binaries cut to their header, written again each time', async () => {
    const text = 'diff -r a/src/a.cs b/src/a.cs\n--- a/src/a.cs\n+++ b/src/a.cs\n+x\n';
    const binary = 'diff -r --binary a/Art/b.png b/Art/b.png\nPNG\0\0raw\n';
    const { cm, calls } = writes(text + binary);
    await writeTaskPatch(cm, dir, '/main/t');
    const out = await writeTaskPatch(cm, dir, '/main/t');
    expect(out).toEqual({ file: path.join(dir, REVIEW_PATCH) });
    expect(calls[0]).toEqual(['patch', 'br:/main/t', '--integration']);
    const read = readFileSync(path.join(dir, REVIEW_PATCH), 'utf8');
    expect(read).toContain('+x');
    expect(read).not.toContain('\0');
    expect(withoutBinaries(binary)).toBe('diff -r --binary a/Art/b.png b/Art/b.png\n(a binary file: not shown)\n');
  });

  it('a text file holding a U+FFFD is still text', () => {
    const text = 'diff -r a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n+bad byte shows as �\n';
    expect(withoutBinaries(text)).toBe(text);
  });

  it('over 1.5 MB is too big, and nothing is left to read', async () => {
    const { cm } = writes(`diff -r a/x b/x\n${'+y\n'.repeat(PATCH_CAP / 3 + 10)}`);
    expect(await writeTaskPatch(cm, dir, '/main/t')).toEqual({ tooBig: true });
    expect(existsSync(path.join(dir, REVIEW_PATCH))).toBe(false);
  });

  it('a branch with a huge binary: cm is stopped at the cap, nothing is written, and it is too big', async () => {
    // A stand-in cm printing a binary's raw bytes past the cap, run as cm is.
    const big = cmRunner(process.execPath, ['-e', `process.stdout.write('diff -r --binary a/Art/big.psd b/Art/big.psd\\n'); process.stdout.write(Buffer.alloc(${CM_OUTPUT_CAP + 1}, 1))`]);
    await expect(big(dir, ['patch'])).rejects.toThrow(CM_TOO_MUCH);
    expect(await writeTaskPatch(big, dir, '/main/t')).toEqual({ tooBig: true });
    expect(existsSync(path.join(dir, REVIEW_PATCH))).toBe(false);
  });
});

// ---------------------------------------------------------------- the gate with the Plastic port

function fakePlastic(opts: { heads?: number[]; conflicts?: string[]; tooBig?: boolean; verdict?: 'ship' | 'hold' } = {}) {
  const heads = [...(opts.heads ?? [41])];
  const reviewed: PrReviewInput[] = [];
  const merged: string[] = [];
  const deps: PlasticPortDeps = {
    task: (id) => (id === 'w1' ? { dir: '/w1', branch: '/main/beluga-fix', into: '/main', title: 'fix' } : undefined),
    head: async () => (heads.length > 1 ? heads.shift()! : heads[0]),
    writePatch: async (t) => (opts.tooBig ? { tooBig: true } : { file: path.join(t.dir, REVIEW_PATCH) }),
    review: async (input) => (reviewed.push(input), { verdict: opts.verdict ?? 'ship', line: 'A two-line fix.' }),
    openReview: async () => 22,
    conflicts: async () => opts.conflicts ?? [],
    merge: async (id) => (merged.push(id), { ok: true }),
  };
  return { github: plasticPort(deps), deps, reviewed, merged };
}

const shipping = {
  name: 'Fix it',
  projectId: 'api',
  access: 'ship' as const,
  steps: [
    { kind: 'claude' as const, name: 'Fix', where: 'worktree' as const, prompt: 'Fix the failing test' },
    { kind: 'pr' as const, name: 'Open a review' },
    { kind: 'merge' as const, name: 'Merge', require: { checks: true as const, approval: true }, method: 'squash' as const },
  ],
};

type S = ReturnType<typeof setup>;
const ended = (s: S, runId: string) => () => !['queued', 'running', 'needs-you'].includes(s.sentinels.runGet(runId).run.state);
const waiting = (s: S, runId: string) => () => s.sentinels.runGet(runId).run.state === 'needs-you';

describe('Merge if acceptable, on Plastic', () => {
  it('ship, then your Merge merges on the server; its words say the review', async () => {
    const p = fakePlastic();
    const s = setup({ github: p.github, reply: () => 'Fixed it', changes: true });
    const run = s.sentinels.start(s.sentinels.create(shipping).id, 'you');
    await until(waiting(s, run.id));
    const r = s.sentinels.runGet(run.id).run;
    expect(r).toMatchObject({ headline: 'Merge review 22?', prHead: 'cs:41' });
    expect(r.steps[1]!.output).toBe('Opened review 22');
    expect(r.steps[2]!.why).toBe('No checks on Plastic · The agent’s review: ship, a two-line fix');
    expect(p.reviewed[0]!.plastic).toEqual({ patch: path.join('/w1', REVIEW_PATCH), branch: '/main/beluga-fix' });
    await s.sentinels.decide(run.id, 'merge');
    await until(ended(s, run.id));
    expect(s.sentinels.runGet(run.id).run).toMatchObject({ state: 'done', headline: 'Merged review 22' });
    expect(p.merged).toEqual(['w1']);
  });

  it('a check-in between the review and your Merge fails the run, as on git', async () => {
    // The look and the review see 41; the look right before merging sees 42.
    const p = fakePlastic({ heads: [41, 41, 41, 42] });
    const s = setup({ github: p.github, reply: () => 'Fixed it', changes: true });
    const run = s.sentinels.start(s.sentinels.create(shipping).id, 'you');
    await until(waiting(s, run.id));
    await expect(s.sentinels.decide(run.id, 'merge')).rejects.toThrow(BRANCH_CHANGED);
    expect(s.sentinels.runGet(run.id).run).toMatchObject({ state: 'failed', why: BRANCH_CHANGED });
    expect(p.merged).toEqual([]);
  });

  it('a conflict in the merge preview fails before the review', async () => {
    const p = fakePlastic({ conflicts: ['src/a.cs'] });
    const s = setup({ github: p.github, reply: () => 'Fixed it', changes: true });
    const run = s.sentinels.start(s.sentinels.create(shipping).id, 'you');
    await until(ended(s, run.id));
    expect(s.sentinels.runGet(run.id).run).toMatchObject({ state: 'failed', why: 'review 22 conflicts with its base branch' });
    expect(p.reviewed).toEqual([]);
  });

  it('a patch over the cap is a hold, never a crash', async () => {
    const p = fakePlastic({ tooBig: true });
    expect(await reviewPlasticBranch(p.deps, 'w1')).toEqual({ verdict: 'hold', line: TOO_BIG, head: 'cs:41' });
    expect(p.reviewed).toEqual([]);
    // A check-in while the patch was written: no head, so the gate holds.
    const moved = fakePlastic({ heads: [41, 42] });
    expect(await reviewPlasticBranch(moved.deps, 'w1')).toEqual({ verdict: 'ship', line: 'A two-line fix.' });
  });
});
