import { describe, expect, it } from 'vitest';
import { branchState } from '../src/core/branch-state.js';
import { landingWords } from '../src/core/land-on-base.js';
import { type AppState, initialState } from '../src/core/store.js';
import { branchRows, shortBranch, shortBranches } from '../src/shared/branch-label.js';
import { addedLine } from '../src/shared/copy-choice.js';
import { reviewMerge } from '../src/workspaces/merge-review.js';
import type { Workspace } from '../src/workspaces/types.js';

describe('a branch in a label (B2-110, decision short-branch-label)', () => {
  it('a Plastic branch is its own name with its slash; a git branch is as it is', () => {
    expect(['/main', '/main/dev', '/main/art pass', '/main/a/b/deep', 'main', 'feat/x'].map(shortBranch)).toEqual(['/main', '/dev', '/art pass', '/deep', 'main', 'feat/x']);
  });

  it('two branches with the same own name are told apart in a list', () => {
    expect(shortBranches(['/main', '/main/a/fix', '/main/b/fix', '/main/dev', 'main'])).toEqual(['/main', '/a/fix', '/b/fix', '/dev', 'main']);
    // The same branch listed twice is one branch: it needs no parent.
    expect(shortBranches(['/main/dev', '/main/dev'])).toEqual(['/dev', '/dev']);
  });

  const task = (over: object): Workspace => ({ id: 'w', projectId: 'p', projectRoot: '/game', kind: 'worktree', name: 'hud', path: '/t', branch: '/main/dev/beluga-hud', base: '/main/dev', plasticTask: { rep: 'r', baseCs: 1 }, ...over }) as unknown as Workspace;
  const stateWith = (ws: Workspace): AppState => {
    // The main folder is on /main: the task still names the branch it began from.
    const project = { id: 'p', name: 'game', root: '/game', base: '/main', plastic: { native: true, branch: '/main' }, workspaces: [ws] };
    return { ...(initialState('test', 'ask') as unknown as AppState), projects: [project] } as unknown as AppState;
  };
  /** A label names /dev: never its parent, its full path or a bare "main" ("the main folder" is the folder, not a branch). */
  const wrong = /\/main\b|(^|[^/\w])main\b(?! folder)/;

  it('every label of a task that lands on /main/dev says /dev, and the full path is in its hint', () => {
    const pendingMode = { branch: undefined, plasticTask: { rep: 'r', baseCs: 1, pendingMode: { laid: {} } } };
    const tasks = [
      task({ status: { changed: 2, ahead: 0, behind: 0 } }),
      task({ status: { changed: 0, ahead: 3, behind: 1 } }),
      task({ status: { changed: 0, ahead: 2, behind: 0 } }),
      task({ landOnBase: true, status: { changed: 1, ahead: 1, behind: 0 } }),
      task({ landOnBase: true, status: { changed: 0, ahead: 0, behind: 0 } }),
      task({ ...pendingMode, status: { changed: 2, ahead: 0, behind: 0, pendingMode: { waiting: 0, inMain: 2 } } }),
    ];
    const labels: string[] = [];
    const hints: string[] = [];
    for (const ws of tasks) {
      const b = branchState(stateWith(ws), ws);
      expect(b).toBeDefined();
      labels.push(b!.label, ...b!.steps.map((s) => s.label));
      hints.push(b!.detail, ...b!.steps.map((s) => s.hint));
    }
    labels.push(
      addedLine('cached', 'plastic', '/main/dev').text,
      landingWords({ ok: true, landed: 1 } as never, '/main/dev', false, true)!.text,
      landingWords({ ok: true, landed: 1, pending: true } as never, '/main/dev', true, true)!.text,
      reviewMerge({ plastic: { mainOn: '/main' }, into: '/main/dev', from: '/main/dev/beluga-hud', commitCount: 1, newOnTarget: 0, conflicts: [], uncommitted: 0, folderChanges: [] } as never).confirm,
    );
    expect(labels.filter((l) => wrong.test(l))).toEqual([]);
    for (const text of ['Straight to /dev', 'Merge into /dev…', 'Merge into /dev']) expect(labels).toContain(text);
    expect(hints.some((h) => h.includes('/main/dev'))).toBe(true);
  });

  it('a picker shows own names, with the full path under one that is shortened; a git branch is as it was', () => {
    const rows = branchRows(['/main', '/main/dev', '/main/a/fix', '/main/b/fix', 'origin/feat/x']);
    expect(rows.map((o) => o.label)).toEqual(['/main', '/dev', '/a/fix', '/b/fix', 'origin/feat/x']);
    expect(rows.map((o) => o.value)).toEqual(['/main', '/main/dev', '/main/a/fix', '/main/b/fix', 'origin/feat/x']);
    expect(rows.map((o) => o.description)).toEqual([undefined, '/main/dev', '/main/a/fix', '/main/b/fix', undefined]);
  });
});
