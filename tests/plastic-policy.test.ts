import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, denyReason, PLASTIC_DIFF_REASON, PLASTIC_PENDING_REASON, PLASTIC_TASK_REASON } from '../src/agent/policy.js';
import { buildPlasticTaskAppend } from '../src/agent/prompt.js';
import { isSyncMainCommand, syncProbes } from '../src/agent/sync-main.js';
import { type AppState, initialState } from '../src/core/store.js';
import { EXTRAS, type Extra, extraWhy, NEEDS_GITHUB } from '../src/shared/copy-choice.js';
import { workspaceButtons } from '../src/ui/workspace-models.js';
import type { Workspace } from '../src/workspaces/types.js';
import { isReady } from '../packages/mac/src/views/project/home-model.js';

describe('a Plastic sync run in a git-worktrees project', () => {
  const scope = { branch: 'main', upstream: 'Plastic /main', plastic: true, midOperation: () => false };

  it('checks in only named paths, never everything pending', () => {
    expect(isSyncMainCommand('cm checkin --all --private -c "fix"', scope)).toBe(false);
    expect(isSyncMainCommand('cm ci -c="fix"', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin . --all --private', scope)).toBe(false);
    expect(isSyncMainCommand('cm checkin src/a.cs src/b.cs --all --private -c "fix"', scope)).toBe(true);
  });

  it('commits named paths only, unless a merge is in progress', () => {
    expect(isSyncMainCommand('git commit -m x', scope)).toBe(false);
    expect(isSyncMainCommand('git commit -m x -- src/a.cs', scope)).toBe(true);
    expect(isSyncMainCommand('git commit --no-edit', { ...scope, midOperation: () => true })).toBe(true);
  });

  it('names files only: never the folder, a folder in it, a path out of it, a root or a pattern', () => {
    const folders = { ...scope, folder: (p: string) => p === 'src' };
    for (const p of ['.', '.\\', './', '..', '../x.cs', 'src/../..', '/', '/etc/x', 'C:\\game\\a.cs', '*', "'*.cs'", 'src/', 'src', ':(glob)*']) {
      expect(isSyncMainCommand(`git add ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`git commit -m x -- ${p}`, folders)).toBe(false);
      expect(isSyncMainCommand(`cm checkin ${p} -c "x"`, folders)).toBe(false);
    }
    expect(isSyncMainCommand('git add src/a.cs', folders)).toBe(true);
    expect(isSyncMainCommand('cm checkin src/a.cs -c "x"', folders)).toBe(true);
  });
});

describe('the Update-from-Plastic run (no git)', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-main-')));
  mkdirSync(path.join(dir, '.beluga', 'scratch', 'src'), { recursive: true });
  writeFileSync(path.join(dir, '.beluga', 'scratch', 'src', 'a.cs'), 'mine\n');
  const syncMain = syncProbes(dir, { branch: '/main', upstream: 'Plastic /main', plastic: true, native: true });
  const ctx = { cwd: dir, roots: [dir], autoEdit: true, scope: 'full' as const, askOnly: true, syncMain };
  const write = (file: string) => decideTool('Write', { file_path: path.join(dir, file), content: 'x' }, ctx);

  it('may update and undo one file it set aside, and never check in or merge', () => {
    expect(isSyncMainCommand('cm update', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm undo src/a.cs', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm undo src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm undo src/a.cs src/b.cs', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm checkin src/a.cs -c "x"', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm merge br:/main/x', syncMain)).toBe(false);
    expect(isSyncMainCommand('git add -A', syncMain)).toBe(false);
  });

  it('may run the steps its prompt gives: list what is new, and compare one file as text (BF-3)', () => {
    expect(isSyncMainCommand('cm diff cs:3 cs:4 --format="{status} {path}"', syncMain)).toBe(true);
    expect(isSyncMainCommand('cm diff cs:3 cs:4 --format="{status} $(rm -rf x)"', syncMain)).toBe(false);
    expect(isSyncMainCommand('cm cat src/a.cs#cs:4 --file=.beluga/scratch/src/a.cs.theirs', syncMain)).toBe(true);
    expect(decideTool('Bash', { command: 'git diff --no-index .beluga/scratch/src/a.cs.theirs src/a.cs' }, ctx)).not.toBe('deny');
  });

  it('writes any file and runs any command', () => {
    for (const f of ['.beluga/scratch/src/b.cs', 'src/a.cs', 'src/b.cs']) expect(write(f), f).toBe('allow');
    expect(decideTool('Bash', { command: 'cm checkin src/a.cs' }, ctx)).not.toBe('deny');
  });
});

describe('a Plastic task’s agent', () => {
  const ctx = { cwd: '/w/task', roots: ['/w/task'], autoEdit: true, scope: 'full' as const, plasticTask: true };
  const bash = (command: string, c: object = ctx) => decideTool('Bash', { command }, c as typeof ctx);

  it('is refused the cm commands Beluga runs itself', () => {
    for (const verb of ['switch', 'update', 'undo /elsewhere', 'merge', 'branch', 'changeset', 'fu', 'fast-update', 'partial update', 'workspace delete', 'wk delete', 'rmrep', 'label', 'shelve', 'lock']) expect(bash(`cm ${verb} x`)).toBe('deny');
    expect(bash('cm status && "cm" switch br:/main')).toBe('deny');
    expect(bash('"C:\\Program Files\\PlasticSCM5\\client\\cm.exe" update')).toBe('deny');
    expect(bash('/opt/plasticscm5/client/cm update')).toBe('deny');
    expect(bash('c\\m update')).toBe('deny');
    for (const ok of ['cm status', 'cm diff cs:3 cs:4', 'cm add a.cs', 'cm find changeset', 'cm cat a.cs', 'cm ls']) expect(bash(ok)).not.toBe('deny');
    expect(denyReason('Bash', { command: 'cm update' }, ctx)).toBe(PLASTIC_TASK_REASON);
    expect(bash('cm checkin --all --private -c="update the docs"')).not.toBe('deny');
    expect(bash('cm update', { ...ctx, plasticTask: false })).not.toBe('deny');
  });

  it('may annotate, see locks and file info, diff changesets and undo its own changes, only in its folder (B2-84)', () => {
    const pending = { ...ctx, plasticTask: 'pending' as const };
    for (const look of ['cm annotate a.cs', 'cm blame "scenes/main level.tscn"', 'cm fileinfo a.cs', 'cm lock list', 'cm lock ls', 'cm diff cs:3 cs:4', 'cm diff br:/main br:/main/t']) {
      expect(bash(look), look).not.toBe('deny');
      expect(bash(look, pending), look).not.toBe('deny');
    }
    for (const undo of ['cm undo a.cs', 'cm undo -r .', 'cm unco "scenes/main level.tscn"', 'cm undo', 'cm undo /w/task/a.cs', 'cm status && cm undo scenes/a.tscn']) expect(bash(undo), undo).not.toBe('deny');
    for (const out of ['cm undo ../other/a.cs', 'cm undo /w/other/a.cs', 'cm undo a.cs ../b.cs', 'c\\m undo /w/other', '"cm" unco ".."']) {
      expect(bash(out), out).toBe('deny');
      expect(denyReason('Bash', { command: out }, ctx), out).toBe(PLASTIC_TASK_REASON);
    }
    // Locks are Beluga's and the owner's: only the list.
    for (const lock of ['cm lock unlock a.png', 'cm lock a.png']) expect(bash(lock), lock).toBe('deny');
    // Pending changes mode keeps its extra refusals: no check-in, and no undo (the owner's pending work is in this folder too).
    for (const no of ['cm checkin --all -c="x"', 'cm ci a.cs', 'cm undo a.cs']) {
      expect(bash(no, pending), no).toBe('deny');
      expect(denyReason('Bash', { command: no }, pending), no).toBe(PLASTIC_PENDING_REASON);
    }
  });

  it('judges Claude Code’s PowerShell tool as it judges Bash (B2-84: `cm switch` ran through it on Windows)', () => {
    const ps = (command: string, c: object = ctx) => decideTool('PowerShell', { command }, c as typeof ctx);
    for (const no of ['cm switch /main; "EXIT=$LASTEXITCODE"', 'cm merge br:/main/x', 'cm shelveset create -c=x', 'cm undo ../other/a.cs']) {
      expect(ps(no), no).toBe('deny');
      expect(denyReason('PowerShell', { command: no }, ctx), no).toBe(PLASTIC_TASK_REASON);
    }
    for (const ok of ['cm annotate scripts/player.gd | Select-Object -First 5', 'cm undo scripts\\player.gd; "EXIT=$LASTEXITCODE"', 'cm lock list']) expect(ps(ok), ok).not.toBe('deny');
    // The read-only main folder too: a PowerShell write there is refused as a Bash one is.
    const main = { cwd: '/w/main', roots: ['/w/main'], autoEdit: true, scope: 'full' as const, askOnly: true };
    expect(ps('Remove-Item a.cs', main)).toBe('deny');
    expect(bash('rm a.cs', main)).toBe('deny');
  });

  it('says what to do instead of switch, merge, shelve and label, and the prompt names the new commands', () => {
    for (const verb of ['switch br:/main', 'merge br:/main/x', 'shelveset create', 'label create lb:v1']) {
      expect(bash(`cm ${verb}`)).toBe('deny');
      expect(denyReason('Bash', { command: `cm ${verb}` }, ctx)).toBe(PLASTIC_TASK_REASON);
    }
    expect(PLASTIC_TASK_REASON).toMatch(/Instead/);
    expect(PLASTIC_TASK_REASON).toMatch(/lands/);
    expect(PLASTIC_TASK_REASON).toMatch(/owner labels it/);
    for (const prompt of [buildPlasticTaskAppend({ branch: '/main/t', into: '/main' }), buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true })]) {
      expect(prompt).toMatch(/cm annotate/);
      expect(prompt).toMatch(/cm lock list` \(run it before you edit a binary/);
    }
    expect(buildPlasticTaskAppend({ branch: '/main/t', into: '/main' })).toMatch(/cm undo <path>/);
    expect(buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true })).not.toMatch(/cm undo/);
  });

  it('never opens Plastic’s diff window: cm diff on a file is refused with the text ways, and the prompt says them (B2-106)', () => {
    // A file, a revision, or nothing to compare: cm starts its diff tool and the turn would wait on it.
    for (const window of ['cm diff ignore.conf', 'cm diff "scenes/main level.tscn"', 'cm diff rev:a.cs#cs:3 rev:a.cs#cs:4', 'cm diff cs:3 cs:4 a.cs', 'cm status && cm diff a.cs', '"C:\\Program Files\\PlasticSCM5\\client\\cm.exe" diff a.cs', 'cm diff']) {
      expect(bash(window), window).toBe('deny');
      expect(denyReason('Bash', { command: window }, ctx), window).toBe(PLASTIC_DIFF_REASON);
      expect(bash(window, { ...ctx, plasticTask: 'pending' }), window).toBe('deny');
    }
    // Changesets, branches, labels and shelves print text.
    for (const text of ['cm diff cs:3 cs:4', 'cm diff cs:3 cs:4 --format="{status} {path}"', 'cm diff br:/main/dev --repositorypaths', 'cm diff lb:v1 cs:4', 'cm diff sh:2', 'cm cat a.cs | diff - a.cs', 'cm cat a.cs#cs:3', 'echo x; cm diff br:/main']) expect(bash(text), text).not.toBe('deny');
    // The refusal and the prompt give the same commands to use instead.
    expect(PLASTIC_DIFF_REASON).toContain('cm cat <file> | diff - <file>');
    for (const prompt of [buildPlasticTaskAppend({ branch: '/main/t', into: '/main' }), buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true })]) expect(prompt).toContain('cm cat <file> | diff - <file>');
    // A git task is not Plastic's business.
    expect(bash('cm diff a.cs', { ...ctx, plasticTask: false })).not.toBe('deny');
  });

  it('is told the truth about check-ins and sub-agents', () => {
    const text = buildPlasticTaskAppend({ branch: '/main/t', into: '/main' });
    expect(text).not.toMatch(/leave out/i);
    expect(text).toMatch(/--all --private/);
    expect(text).toMatch(/no worktree isolation/i);
    // Its branch gets the task's name once Beluga names the task (B2-81): the agent must not report that as a surprise.
    expect(text).toMatch(/renames this branch/);
    expect(buildPlasticTaskAppend({ branch: '/main', into: '/main', pending: true })).not.toMatch(/renames this branch/);
  });
});

describe('extras on a project kept on Plastic (B2-101)', () => {
  const plastic = { id: 'p', name: 'game', plastic: { native: true } };
  const task = { id: 'wt-1', projectId: 'p', name: 'thing', path: process.cwd(), kind: 'worktree', branch: '/main/thing', status: { ahead: 1, changed: 0 } } as unknown as Workspace;
  const stateOf = (project: object): AppState => ({ ...(initialState('test', 'ask') as unknown as AppState), projects: [{ workspaces: [], ...project }] }) as unknown as AppState;
  const pr = (project: object) => workspaceButtons(stateOf(project), task).find((b) => b.action === 'pr');

  it('every extra has its reason there, and none on a git project or a Plastic one with a git remote', () => {
    for (const extra of Object.keys(EXTRAS) as Extra[]) {
      expect(extraWhy(plastic, extra)).toBe(EXTRAS[extra]);
      expect(extraWhy({ plastic: {}, gitOutside: true } as object, extra)).toBe(EXTRAS[extra]);
      expect(extraWhy({}, extra)).toBeUndefined();
      expect(extraWhy({ plastic: {}, sync: { upstream: 'origin/main' } }, extra)).toBeUndefined();
    }
  });

  it('the PR button stays, greyed, with the reason; a git project keeps it on', () => {
    expect(pr(plastic)).toMatchObject({ disabled: true, hint: NEEDS_GITHUB });
    expect(pr({ id: 'p', name: 'web' })?.disabled).toBeFalsy();
  });
});

describe('a Plastic task, in Plastic’s words', () => {
  const state = initialState('test', 'ask') as unknown as AppState;
  const ws = (over: object): Workspace => ({ id: 'w', projectId: 'p', kind: 'worktree', name: 't', path: '/t', branch: '/main/t', plasticTask: {}, ...over }) as unknown as Workspace;
  it('checks in where a git worktree commits, and a merged task is not counted as ready to merge', () => {
    const commit = workspaceButtons({ ...state, projects: [{ id: 'p', name: 'game', plastic: { native: true }, workspaces: [] }] } as unknown as AppState, ws({ status: { changed: 2, ahead: 0, behind: 0 } })).find((b) => b.action === 'commit');
    expect(commit?.label).toBe('Check In');
    const plasticState = { ...state, projects: [{ id: 'p', name: 'game', plastic: { native: true }, workspaces: [] }] } as unknown as AppState;
    expect(workspaceButtons(plasticState, ws({ status: { changed: 0, ahead: 1, behind: 0 } })).find((b) => b.action === 'merge')).toMatchObject({ label: 'Merge', disabled: false });
    // A pending changes task has no branch: no agent check-in and no merge, live or greyed (B2-102).
    const pending = workspaceButtons(plasticState, ws({ branch: undefined, plasticTask: { pendingMode: { laid: {} } }, status: { changed: 2, ahead: 0, behind: 0 } })).map((b) => b.action);
    expect(pending.filter((x) => x === 'commit' || x === 'merge')).toEqual([]);
    expect(pending).toContain('fork');
    expect(isReady(state, ws({ status: { changed: 0, ahead: 2, behind: 0 } }))).toBe(true);
    expect(isReady(state, ws({ status: { changed: 0, ahead: 2, behind: 0, landed: true } }))).toBe(false);
  });
});
