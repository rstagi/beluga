import { describe, expect, it } from 'vitest';
import { devDriveHelps, fullSeconds, pickCopy, worthAsking } from '../src/shared/copy-choice.js';
import type { RepoWeight } from '../src/shared/worktree-copy.js';

/**
 * BLG-1051, BLG-1066: Automatic makes an instant copy when a full one costs something you'd notice,
 * and brings the caches along only when there's a lot of them.
 */

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const weight = (w: Partial<RepoWeight> = {}): RepoWeight => ({ trackedFiles: 2_000, trackedBytes: 80 * MB, freeBytes: 400 * GB, canClone: true, ...w });

describe('pickCopy', () => {
  it('gives an ordinary project a full copy, as always', () => {
    const c = pickCopy('auto', 'default', weight());
    expect(c.use).toBe('full');
    expect(c.why).toMatch(/^Full copy: 80 MB in 2,000 files is quick to check out/);
  });

  it('makes a clean instant copy once a full one is noticeable: 15 s, or a gigabyte', () => {
    const slow = pickCopy('auto', 'default', weight({ trackedBytes: 600 * MB, trackedFiles: 60_000 }));
    expect(slow.use).toBe('instant');
    expect(slow.why).toMatch(/^Instant copy: this project is 600 MB in 60,000 files, a full copy takes about 20 s\. An instant copy takes seconds, shares its space with the main folder and starts as clean as a full copy\.$/);
    const big = pickCopy('auto', 'default', weight({ trackedBytes: 3 * GB, trackedFiles: 20_000 }));
    expect(big.use).toBe('instant');
    expect(big.why).toContain('a full copy takes about 40 s and each full copy takes 3.0 GB of space');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 900 * MB, trackedFiles: 300_000 })).use).toBe('instant');
  });

  it('brings the caches along when the main folder holds 5 GB or more that git ignores', () => {
    const c = pickCopy('auto', 'default', weight({ ignoredBytes: 30 * GB }));
    expect(c.use).toBe('cached');
    expect(c.why).toContain('30 GB of caches, builds and data that git ignores would have to be made again');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 14 * GB, trackedFiles: 210_000, ignoredBytes: 2 * GB })).use).toBe('instant');
  });

  it('copies instantly when a full copy would eat into the space left', () => {
    const tight = pickCopy('auto', 'default', weight({ trackedBytes: 700 * MB, trackedFiles: 5_000, freeBytes: 15 * GB }));
    expect(tight.use).toBe('instant');
    expect(tight.why).toContain('it would use 700 MB of the 15 GB free');
    // A small project never counts as too big for the disk.
    expect(pickCopy('auto', 'default', weight({ freeBytes: 5 * GB })).use).toBe('full');
  });

  it('goes by what the last full copy really took, once there was one', () => {
    expect(pickCopy('auto', 'default', weight({ fullSeconds: 25 })).use).toBe('instant');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 900 * MB, trackedFiles: 9_000, fullSeconds: 6 })).use).toBe('full');
    expect(fullSeconds(weight({ trackedBytes: 20 * GB, fullSeconds: 12 }))).toBe(12);
  });

  it('says why a heavy project still gets full copies where clones are impossible', () => {
    const c = pickCopy('auto', 'default', weight({ trackedBytes: 14 * GB, trackedFiles: 210_000, canClone: false, cantClone: 'Windows can’t make instant copies yet' }));
    expect(c.use).toBe('full');
    expect(c.why).toMatch(/^Full copy, although a full copy takes .*: Windows can’t make instant copies yet\.$/);
  });

  it('does what you chose, and says when an instant copy can’t be done here', () => {
    expect(pickCopy('full', 'yours', weight({ trackedBytes: 14 * GB })).use).toBe('full');
    expect(pickCopy('instant', 'beluga.json', weight()).use).toBe('instant');
    expect(pickCopy('cached', 'yours', weight())).toMatchObject({ use: 'cached', why: expect.stringContaining('with everything in it') });
    const no = pickCopy('cached', 'yours', weight({ canClone: false, cantClone: 'the project is on another disk than Beluga’s worktrees' }));
    expect(no.use).toBe('full');
    expect(no.why).toBe('Full copies for now: the project is on another disk than Beluga’s worktrees.');
  });

  it('says whether a full copy fits in the space that is free', () => {
    expect(pickCopy('full', 'yours', weight({ trackedBytes: 10 * GB, freeBytes: 11 * GB })).fullFits).toBe(false);
    expect(pickCopy('full', 'yours', weight()).fullFits).toBe(true);
  });

  it('makes full copies until the project is measured', () => {
    expect(pickCopy('auto', 'default', undefined)).toMatchObject({ use: 'full', instantPossible: false });
  });
});

describe('devDriveHelps (BLG-1062)', () => {
  const heavy = weight({ trackedBytes: 14 * GB, trackedFiles: 210_000, canClone: false, cantClone: 'its drive can’t make instant copies (a Dev Drive can)' });
  it('offers a Dev Drive on Windows 11 for a heavy project on a drive that can’t clone', () => {
    expect(devDriveHelps('win32', '10.0.22631', heavy, false)).toBe(true);
    expect(devDriveHelps('win32', '10.0.26100', heavy, false)).toBe(true);
  });
  it('not before Windows 11 22H2, off Windows, with submodules, where it clones already, or for a quick project', () => {
    expect(devDriveHelps('win32', '10.0.19045', heavy, false)).toBe(false);
    expect(devDriveHelps('darwin', '25.6.0', heavy, false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', heavy, true)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', { ...heavy, canClone: true }, false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', weight({ canClone: false }), false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', undefined, false)).toBe(false);
  });
  it('counts what git ignores and the dependencies in the size: a small repo whose worktrees each install 1 GB again', () => {
    const deps = weight({ canClone: false, trackedBytes: 300 * MB, ignoredBytes: 300 * MB, depBytes: 500 * MB });
    expect(devDriveHelps('win32', '10.0.26100', deps, false)).toBe(true);
    expect(devDriveHelps('win32', '10.0.26100', { ...deps, depBytes: 300 * MB }, false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.26100', { ...deps, canClone: true }, false)).toBe(false);
  });
});

describe('worthAsking (BLG-1069)', () => {
  it('asks unprompted only for a heavy project: a minute or more, or tight on space', () => {
    expect(worthAsking(pickCopy('auto', 'default', weight({ trackedBytes: 15 * GB, trackedFiles: 200_000, canClone: false })))).toBe(true);
    expect(worthAsking(pickCopy('auto', 'default', weight({ trackedBytes: 2 * GB, trackedFiles: 5_000, freeBytes: 12 * GB, canClone: false })))).toBe(true);
    // A 1.2 GB web monorepo: quick enough, no question (Project Settings still says it).
    expect(worthAsking(pickCopy('auto', 'default', weight({ trackedBytes: 1.2 * GB, trackedFiles: 30_000, canClone: false })))).toBe(false);
    expect(worthAsking(pickCopy('auto', 'default', undefined))).toBe(false);
  });
});
