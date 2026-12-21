import { describe, expect, it } from 'vitest';
import { branchState } from '../src/core/branch-state.js';
import { type AppState, initialState } from '../src/core/store.js';
import { mergeConflictWords } from '../src/core/workspace-controller.js';
import { aheadWord, startsFrom, unsavedWord } from '../src/shared/copy-choice.js';
import { planInto } from '../src/shared/plan-done.js';
import { projectMenu } from '../src/ui/menus.js';
import { stateOf, workspaceButtons } from '../src/ui/workspace-models.js';
import type { Workspace } from '../src/workspaces/types.js';
import { worktreeRows } from '../packages/mac/src/views/worktrees/worktrees-model.js';

/** Words of git that a project kept on Plastic never shows (B2-107). "PR" is left out: its controls stay, greyed, and say why (B2-101). */
const GIT_WORDS = /\b(commit(s|ted)?|uncommitted|origin|rebase|push(ed)?|stash|hash)\b/i;

describe('the words a Plastic project shows (B2-107)', () => {
  const task = (over: object): Workspace => ({ id: 'w', projectId: 'p', projectRoot: '/game', kind: 'worktree', name: 'hud', path: '/t', branch: '/main/beluga-hud', base: '/main', plasticTask: { rep: 'r', baseCs: 1 }, ...over }) as unknown as Workspace;
  const stateWith = (ws: Workspace): AppState => {
    const project = { id: 'p', name: 'game', root: '/game', base: '/main', plastic: { native: true, branch: '/main' }, workspaces: [ws] };
    return { ...(initialState('test', 'ask') as unknown as AppState), projects: [project] } as unknown as AppState;
  };
  const tasks = [
    task({ status: { changed: 2, ahead: 0, behind: 0 } }),
    task({ status: { changed: 0, ahead: 3, behind: 1 } }),
    task({ status: { changed: 1, ahead: 1, behind: 0 } }),
    task({ status: { changed: 0, ahead: 0, behind: 0 } }),
    task({ status: { changed: 0, ahead: 2, behind: 0, landed: true } }),
    task({ branch: undefined, plasticTask: { rep: 'r', baseCs: 1, pendingMode: { laid: {} } }, status: { changed: 2, ahead: 0, behind: 0, pendingMode: { waiting: 2, inMain: 0 } } }),
    task({ branch: undefined, plasticTask: { rep: 'r', baseCs: 1, pendingMode: { laid: {} } }, status: { changed: 2, ahead: 0, behind: 0, pendingMode: { waiting: 0, inMain: 2 } } }),
  ];

  it('a pending changes task stopped by a file that can’t be merged offers Resolve Conflicts… (B2-108)', () => {
    const ws = task({ branch: undefined, plasticTask: { rep: 'r', baseCs: 1, pendingMode: { laid: {} } }, status: { changed: 1, ahead: 0, behind: 0, pendingMode: { waiting: 1, inMain: 0 } } });
    const stuck = branchState({ ...stateWith(ws), conflicts: { w: ['bin/world.bin'] } } as AppState, ws);
    expect(stuck?.steps.map((s) => s.id)).toContain('merge_claude');
    expect(branchState(stateWith(ws), ws)?.steps.map((s) => s.id)).not.toContain('merge_claude');
  });

  it('a merge conflict’s toast names the file and the button the task then shows (B2-99)', () => {
    const ws = task({ status: { changed: 0, ahead: 1, behind: 1 } });
    const branch = branchState({ ...stateWith(ws), conflicts: { w: ['scenes/main.tscn'] } } as AppState, ws);
    const step = branch?.steps.find((s) => s.id === 'merge_claude');
    expect(step).toBeDefined();
    expect(mergeConflictWords(['scenes/main.tscn'])).toContain(step!.label);
    expect(mergeConflictWords(['scenes/main.tscn'])).toContain('scenes/main.tscn');
    expect(mergeConflictWords(['a', 'b', 'c', 'd'])).toMatch(/4 files \(a, b, c, …\)/);
  });

  it('no label, hint or step of a task says a word of git', () => {
    const said: string[] = [];
    for (const ws of tasks) {
      const state = stateWith(ws);
      // A greyed button is an extra that says why it can't work here: its reason is checked in plastic-policy.test.ts.
      for (const b of workspaceButtons(state, ws)) if (!b.disabled && b.action !== 'pr') said.push(b.label, b.hint);
      const branch = branchState(state, ws);
      if (branch) said.push(branch.label, branch.detail, ...branch.steps.flatMap((s) => [s.label, s.hint]));
      said.push(stateOf(state, ws, 0).label);
      said.push(...worktreeRows(state as never).map((r) => r.work.label));
      said.push(...(projectMenu(state, 'p')?.options ?? []).flatMap((o) => [o.label, o.hint ?? '']));
    }
    said.push(startsFrom({ base: '/main', plastic: { native: true } }), aheadWord(true), unsavedWord(true));
    expect(said.filter((t) => GIT_WORDS.test(t))).toEqual([]);
    expect(said.length).toBeGreaterThan(40);
  });

  it('a plan on Plastic merges into its parent branch on Plastic, never into main here (B2-83)', () => {
    expect(planInto('/main/art pass/beluga-plan-hud')).toBe('into /main/art pass on Plastic');
    expect([planInto('plan/hud'), planInto(undefined)]).toEqual(['into main here', 'into main here']);
  });

  it('a git project keeps its own words', () => {
    expect([startsFrom({ base: 'main' }), aheadWord(undefined), unsavedWord(undefined)]).toEqual(['from the latest origin', 'commit', 'uncommitted file']);
  });
});
