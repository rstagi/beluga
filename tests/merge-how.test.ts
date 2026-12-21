import { describe, expect, it } from 'vitest';
import { buildCommitAppend } from '../src/agent/prompt.js';
import { mergeHowOf } from '../src/workspaces/pr.js';

/** How a merged PR went in (BLG-1451): worked out from GitHub, then told to its agent as fact. */
describe('mergeHowOf', () => {
  const subjects = ['fix: keep the file small', 'feat: a range for new commands'];

  it('tells a rebase, a squash and a merge commit apart', () => {
    expect(mergeHowOf(874, subjects, { parents: 1, subject: 'feat: a range for new commands' })).toEqual({ method: 'rebase', commits: 2 });
    expect(mergeHowOf(874, subjects, { parents: 1, subject: 'Analyze long running tasks (#874)' })).toEqual({ method: 'squash', commits: 2 });
    expect(mergeHowOf(874, subjects, { parents: 1, subject: 'An edited title' })).toEqual({ method: 'squash', commits: 2 });
    expect(mergeHowOf(874, subjects, { parents: 2, subject: 'Merge pull request #874 from o/b' })).toEqual({ method: 'merge', commits: 2 });
    expect(mergeHowOf(874, [], { parents: 1, subject: 'x' })).toBeUndefined();
  });

  it('reads a subject GitHub cut short, but not a one-commit squash of it', () => {
    const long = ['feat(chat): a slow command never seen gets the range of its kind of w…'];
    expect(mergeHowOf(874, long, { parents: 1, subject: 'feat(chat): a slow command never seen gets the range of its kind of work (BLG-1449)' })).toEqual({ method: 'rebase', commits: 1 });
    expect(mergeHowOf(874, long, { parents: 1, subject: 'feat(chat): a slow command never seen gets the range of its kind of work (BLG-1449) (#874)' })).toEqual({ method: 'squash', commits: 1 });
  });
});

describe('a merged PR in the agent’s prompt', () => {
  it('says how it merged, and that new work needs a new PR', () => {
    const text = buildCommitAppend(undefined, undefined, { number: 874, into: 'origin/main', method: 'rebase', commits: 2 });
    expect(text).toContain('#874 already merged into origin/main, rebased');
    expect(text).toContain('never #874');
    expect(text).not.toContain('no pull request yet');
  });

  it('asks Claude to check when GitHub didn’t say how', () => {
    expect(buildCommitAppend(undefined, undefined, { number: 874, into: 'origin/main' })).toContain('gh pr view 874');
  });
});
