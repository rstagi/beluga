import { describe, expect, it } from 'vitest';
import { reviewMerge } from '../packages/mac/src/lib/merge-review.js';
import type { MergePreview } from '../src/workspaces/merge-preview.js';

const ready: MergePreview = { from: 'klaud/auth', into: 'main', folder: '/p', folderOn: 'main', folderChanges: [], uncommitted: 0, commits: [], commitCount: 2, files: 3, insertions: 10, deletions: 1, newOnTarget: 0, conflicts: [] };

describe('the merge checks', () => {
  it('lets a clean merge go, naming how many commits', () => {
    const r = reviewMerge(ready);
    expect(r.canMerge).toBe(true);
    expect(r.confirm).toBe('Squash and Merge');
    expect(r.checks.map((c) => [c.id, c.tone])).toEqual([
      ['conflicts', 'ok'],
      ['folder', 'ok'],
    ]);
    expect(reviewMerge({ ...ready, commitCount: 1 }).confirm).toBe('Merge 1 Commit');
  });

  it('stops for uncommitted work here, a busy main folder, the wrong branch, conflicts or nothing to merge', () => {
    const blocked = (p: Partial<MergePreview>) => {
      const r = reviewMerge({ ...ready, ...p });
      expect(r.canMerge).toBe(false);
      expect(r.confirm).toBe('Merge');
      return r.checks.filter((c) => c.tone === 'block');
    };
    expect(blocked({ uncommitted: 2 })[0]).toMatchObject({ id: 'uncommitted', fix: 'commit' });
    expect(blocked({ folderChanges: ['a', 'b', 'c', 'd'] })[0]!.text).toContain('a, b, c and 1 more');
    // Changes in files the merge changes too: git tries them line by line, so no reason to stop; Move is there if they clash.
    const tried = reviewMerge({ ...ready, folderChanges: ['a', 'b'], folderOverlap: ['b'] });
    expect(tried.canMerge).toBe(true);
    expect(tried.checks.find((c) => c.id === 'dirty')).toMatchObject({ tone: 'info', fix: 'move', text: expect.stringContaining('changes too (b)') });
    // Changes the merge doesn't touch stay as they are: no reason to stop.
    const kept = reviewMerge({ ...ready, folderChanges: ['a'], folderOverlap: [] });
    expect(kept.canMerge).toBe(true);
    expect(kept.checks.find((c) => c.id === 'dirty')?.tone).toBe('info');
    expect(blocked({ folderOn: 'experiment' })[0]!.text).toContain('on experiment, not main');
    expect(blocked({ conflicts: ['x.ts'] })[0]).toMatchObject({ id: 'conflicts', fix: 'claude' });
    expect(blocked({ commitCount: 0 })[0]!.id).toBe('nothing');
  });

  it('offers to switch a clean main folder back, and names a detached HEAD in words', () => {
    const wrong = reviewMerge({ ...ready, folderOn: 'experiment' }).checks.find((c) => c.id === 'branch');
    expect(wrong).toMatchObject({ tone: 'block', fix: 'switch' });
    const detached = reviewMerge({ ...ready, folderOn: 'HEAD' }).checks.find((c) => c.id === 'branch');
    expect(detached?.text).toContain('isn’t on a branch (a detached HEAD), not main');
    expect(detached?.fix).toBe('switch');
    // Changes in the main folder come first: no one-click switch then.
    expect(reviewMerge({ ...ready, folderOn: 'HEAD', folderChanges: ['a'] }).checks.find((c) => c.id === 'branch')?.fix).toBeUndefined();
  });

  it('says when main has moved on, without stopping the merge', () => {
    const r = reviewMerge({ ...ready, newOnTarget: 3 });
    expect(r.canMerge).toBe(true);
    expect(r.checks.find((c) => c.id === 'newer')).toMatchObject({ tone: 'info' });
  });

  it('leaves out the conflict check when git can’t tell', () => {
    const { conflicts: _, ...unknown } = ready;
    expect(reviewMerge(unknown).checks.some((c) => c.id === 'conflicts')).toBe(false);
  });

  it('names conflicting files by name, keeping their paths to open them', () => {
    const c = reviewMerge({ ...ready, conflicts: ['packages/companion/components/Voice.tsx', 'a/b.ts', 'c.ts', 'd.ts'] }).checks.find((x) => x.id === 'conflicts')!;
    expect(c.text).toBe('4 files would conflict: Voice.tsx, b.ts, c.ts and 1 more. Claude can merge it and resolve them.');
    expect(c.files).toMatchObject({ in: 'worktree', paths: ['packages/companion/components/Voice.tsx', 'a/b.ts', 'c.ts'] });
    expect(`${c.files!.before}${c.files!.paths.map((p) => p.split('/').pop()).join(', ')}${c.files!.after}`).toBe(c.text);
  });

  it('stops on untracked files in the main folder that the merge adds, with your agent to fix it', () => {
    const r = reviewMerge({ ...ready, folderUntracked: ['packages/mailbox/package-lock.json'] });
    expect(r.canMerge).toBe(false);
    const c = r.checks.find((x) => x.id === 'untracked')!;
    expect(c).toMatchObject({ tone: 'block', fix: 'claude' });
    expect(c.text).toBe('Your main folder has files git doesn’t track that this merge adds (package-lock.json). Delete or move them there first, or your agent can.');
  });
});
