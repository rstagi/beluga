import { plasticSolvePrompt } from '../src/agent/sync-main.js';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type FolderCloner, KEEP_OVER_DELETE, bringIntoTask, bringIntoPendingTask, pendingBinarySides, taskBinarySides, combineOnPlastic, createTask, followBranch, ignoreScratch, layPending, mergeTask, onChangeset, patchCounts, pendingFiles, putAwayTask, removeTask, reopenTask, rewindTask, serverBranches, taskMergePreview, taskReview, taskStatus, updateMainFolder, withoutBinaries } from '../src/workspaces/plastic-tasks.js';
import { plasticCopy, plasticPick, plasticWhy } from '../src/shared/copy-choice.js';
import { toastsFailure } from '../src/ipc/client.js';
import { fingerprint } from '../src/workspaces/carried.js';
import { fakeCm, verb } from './fake-cm.js';

/** Plastic-mode tasks against a fake cm that answers with real cm 11 output. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-tasks-'));
  dirs.push(d);
  return d;
};

const REP = 'Cloud Repositories/game@team@unity';
const HEAD = `/main/dev@${REP} (cs:7 - head)\n`;

describe('the server’s branches', () => {
  it('are one query, newest first, full names only, each once', async () => {
    const { cm, calls } = fakeCm(() => '/main/dev\n/main\n\n/main/dev\nTotal: 3\n');
    expect(await serverBranches(cm, 'w', 50)).toEqual(['/main/dev', '/main']);
    expect(calls.map((c) => c.args)).toEqual([['find', 'branch', 'order by date desc limit 50', '--format={name}', '--nototal']]);
  });
});

describe('creating a task', () => {
  it('makes its branch under the main folder’s, then its workspace, and a taken name gets a number', async () => {
    const base = tmp();
    const root = path.join(base, 'game');
    const dir = path.join(base, 'tasks', 'jump');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'branch' && args[2] === 'br:/main/dev/beluga-jump') throw new Error('The branch /main/dev/beluga-jump already exists');
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      return args[0] === 'status' ? HEAD : '';
    });
    const made = await createTask(cm, { root, dir, name: 'beluga-jump', title: 'Jump higher', workspace: 'beluga-task-1', codeOnly: false });
    expect(made).toEqual({ branch: '/main/dev/beluga-jump-2', base: '/main/dev', baseCs: 7, rep: REP });
    expect(calls.map((c) => verb(c))).toEqual(['status --header', 'branch create', 'branch create', 'workspace create', 'switch br:/main/dev/beluga-jump-2', 'status --header']);
    expect(calls.find((c) => c.args[0] === 'workspace')!.args).toEqual(['workspace', 'create', 'beluga-task-1', dir, `rep:${REP}`]);
    expect(calls.find((c) => c.args[0] === 'switch')!.cwd).toBe(dir);
  });

  it('a main folder pinned to a changeset starts under that changeset’s branch (Windows paths)', async () => {
    const root = path.win32.join('C:\\', 'Users', 'me', 'Unity Projects', 'game');
    const dir = path.join(tmp(), 'task');
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      if (args[0] === 'find') return '/main/design-prototype/Map\n';
      if (args[0] === 'status') return cwd === root ? `cs:603@${REP} (head:610)\n` : `/main/design-prototype/Map/beluga-x@${REP} (cs:610 - head)\n`;
      return '';
    });
    const made = await createTask(cm, { root, dir, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false });
    expect(made).toEqual({ branch: '/main/design-prototype/Map/beluga-x', base: '/main/design-prototype/Map', baseCs: 610, rep: REP });
    expect(calls.find((c) => c.args[0] === 'find')).toMatchObject({ cwd: root, args: ['find', 'changeset', 'where changesetid=603', '--format={branch}', '--nototal'] });
  });

  it('is refused while pinned to a changeset whose branch cm can’t say, before anything is made', async () => {
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? `cs:50@${REP} (head:51)\n` : ''));
    await expect(createTask(cm, { root: tmp(), dir: path.join(tmp(), 't'), name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false })).rejects.toThrow(/Switch the main folder to a branch/);
    expect(calls.map((c) => verb(c))).not.toContain('branch create');
  });

  it('a refusal on a pinned folder names the branch to switch to', () => {
    expect(onChangeset({ changeset: 603 }, '/main/design-prototype/Map')).toMatch(/cs:603.*\/main\/design-prototype\/Map/);
  });

  it('starts from a branch whose name has spaces', async () => {
    const dir = path.join(tmp(), 'task');
    const { cm } = fakeCm((args) => {
      if (args[0] === 'workspace') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      return args[0] === 'status' ? `/main/design/Map and Party Updates@${REP} (cs:7 - head)\n` : '';
    });
    const made = await createTask(cm, { root: tmp(), dir, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false });
    expect(made).toMatchObject({ branch: '/main/design/Map and Party Updates/beluga-x', base: '/main/design/Map and Party Updates', rep: REP });
  });

  it('code only: art is cloaked from the first switch, and the cloak file stays for later updates', async () => {
    const dir = path.join(tmp(), 'task');
    let cloaked = '';
    const { cm } = fakeCm((args) => {
      if (args[0] === 'workspace') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      if (args[0] === 'switch') cloaked = readFileSync(path.join(dir, 'cloaked.conf'), 'utf8');
      return args[0] === 'status' ? HEAD : '';
    });
    await createTask(cm, { root: tmp(), dir, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: true });
    expect(cloaked.split('\n')).toContain('*.png');
    expect(existsSync(path.join(dir, 'cloaked.conf'))).toBe(true);
  });

  it('a failed switch takes the workspace, its folder and the new branch back', async () => {
    const dir = path.join(tmp(), 'task');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      if (args[0] === 'switch') throw new Error('The server is unreachable');
      return args[0] === 'status' ? HEAD : '';
    });
    await expect(createTask(cm, { root: tmp(), dir, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false })).rejects.toThrow(/unreachable/);
    expect(calls.slice(-2).map((c) => verb(c))).toEqual(['workspace delete', 'branch delete']);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('a task made as an instant copy of the main folder', () => {
  // A plain copy that keeps modification times, as a clone does (no Dev Drive needed).
  const copy: FolderCloner = async (from, to, entries) => {
    for (const e of entries) cpSync(path.join(from, e), path.join(to, e), { recursive: true, preserveTimestamps: true });
    return { ok: true };
  };
  /** A main folder with a tracked file, the owner's new file, an ignored cache, and Plastic's and Beluga's own folders. */
  const mainFolder = (): string => {
    const root = path.join(tmp(), 'game');
    for (const d of ['.plastic', '.beluga', 'Library']) mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ['Main.cs', 'mine.txt', '.plastic/plastic.workspace', '.beluga/note', 'Library/cache']) writeFileSync(path.join(root, f), f);
    utimesSync(path.join(root, 'Main.cs'), 1_700_000_000, 1_700_000_000);
    return root;
  };
  /** cm as it answered on a real copy: the switch renames a file that differs, and status lists it and the owner's new file once. */
  const cmOn = (dir: string, stillListed = '') => {
    let asked = 0;
    const seen: string[] = [];
    const fake = fakeCm((args) => {
      if (args[0] === 'workspace' && args[1] === 'create') {
        seen.push(existsSync(path.join(dir, '.plastic')) ? 'copied .plastic' : 'own .plastic');
        mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      }
      if (args[0] === 'switch' && existsSync(path.join(dir, 'Main.cs'))) writeFileSync(path.join(dir, 'Main.cs.private.0'), 'what the main folder had');
      if (args[0] === 'status' && args[1] === '--machinereadable') return asked++ ? `STATUS 7 game\n${stillListed}` : `STATUS 7 game\nPR ${path.join(dir, 'mine.txt')} False NO_MERGES\nPR ${path.join(dir, 'Main.cs.private.0')} False NO_MERGES\n`;
      return args[0] === 'status' ? HEAD : '';
    });
    return { ...fake, seen };
  };

  it('copies all but Plastic’s and Beluga’s folders, becomes its own workspace, and keeps only what the branch and Plastic’s ignore list have', async () => {
    const root = mainFolder();
    const dir = path.join(tmp(), 'task');
    const { cm, calls, seen } = cmOn(dir);
    const made = await createTask(cm, { root, dir, name: 'beluga-jump', title: 'Jump', workspace: 'beluga-task-1', codeOnly: false, instant: copy });
    expect(made).toMatchObject({ branch: '/main/dev/beluga-jump', baseCs: 7, instant: true });
    expect(calls.map((c) => verb(c))).toEqual(['status --header', 'branch create', 'workspace create', 'switch br:/main/dev/beluga-jump', 'status --machinereadable', 'status --machinereadable', 'status --header']);
    expect(seen).toEqual(['own .plastic']);
    expect(existsSync(path.join(dir, '.beluga'))).toBe(false);
    expect(statSync(path.join(dir, 'Main.cs')).mtimeMs).toBe(statSync(path.join(root, 'Main.cs')).mtimeMs);
    // The owner's new file and what the switch set aside go; what Plastic ignores stays.
    expect(['mine.txt', 'Main.cs.private.0', 'Library/cache'].map((f) => existsSync(path.join(dir, f)))).toEqual([false, false, true]);
    expect(existsSync(path.join(root, 'mine.txt'))).toBe(true);
  });

  it('is never half made: a copy Plastic still sees changes in, or one that fails, is taken away and the task is a normal workspace', async () => {
    const root = mainFolder();
    const dir = path.join(tmp(), 'task');
    const { cm, calls } = cmOn(dir, `CH ${path.join(dir, 'Main.cs')} False NO_MERGES\n`);
    const made = await createTask(cm, { root, dir, name: 'beluga-jump', title: 'Jump', workspace: 'w', codeOnly: true, instant: copy });
    expect(made.instant).toBeUndefined();
    expect(made.notInstant).toMatch(/Main\.cs/);
    expect(calls.map((c) => verb(c)).slice(-5)).toEqual(['status --machinereadable', 'workspace delete', 'workspace create', 'switch br:/main/dev/beluga-jump', 'status --header']);
    expect(calls.filter((c) => verb(c) === 'branch create')).toHaveLength(1);
    // The normal workspace has none of the copy's files, and is code only as asked.
    expect(['Main.cs', 'Library', 'cloaked.conf'].map((f) => existsSync(path.join(dir, f)))).toEqual([false, false, true]);

    const other = path.join(tmp(), 'task');
    const failing = fakeCm((args) => (args[0] === 'status' ? HEAD : ''));
    const plain = await createTask(failing.cm, { root, dir: other, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false, instant: async () => ({ ok: false, error: 'the disk is full' }) });
    expect(plain.notInstant).toBe('the disk is full');
    expect(failing.calls.map((c) => verb(c))).toEqual(['status --header', 'branch create', 'workspace create', 'switch br:/main/dev/beluga-x', 'status --header']);
  });

  it('is what Automatic picks where the disk clones, and never where it can’t', () => {
    const light = { bytes: 5e6, art: 1e6, files: 40 };
    const heavy = { bytes: 8e9, art: 7e9, files: 9000 };
    const uses = (clones: boolean) => ([['auto', light], ['auto', heavy], ['instant', heavy], ['full', heavy], ['lean', light]] as const).map(([mode, w]) => plasticCopy(mode, 'default', w, clones).use);
    expect(uses(true)).toEqual(['instant', 'instant', 'instant', 'full', 'lean']);
    expect(uses(false)).toEqual(['full', 'lean', 'lean', 'full', 'lean']);
    expect(plasticCopy('auto', 'default', heavy, false).instantPossible).toBe(false);
  });

  it('a mode picked in Project Settings is previewed as what it would give, before it is saved (B2-81)', () => {
    const saved = plasticCopy('auto', 'default', { bytes: 8e9, art: 7e9, files: 9000 }, true);
    // The saved choice said "copied in seconds" under every pick.
    for (const mode of ['auto', 'instant', 'full', 'lean'] as const) {
      const picked = plasticPick({ ...saved, devDriveHelps: true }, mode);
      expect(picked).toMatchObject({ mode, use: plasticCopy(mode, 'default', { bytes: 8e9, art: 7e9, files: 9000 }, true).use, devDriveHelps: true });
      expect(picked.why).toBe(plasticCopy(mode, 'default', { bytes: 8e9, art: 7e9, files: 9000 }, true).why);
    }
    expect(new Set((['auto', 'full', 'lean'] as const).map((m) => plasticPick(saved, m).why)).size).toBe(3);
  });

  it('only a failed read the screen answers itself raises no error toast (B2-81)', () => {
    // The Add projects row adds a Plastic folder on its current branch when the server's branches can't be read.
    expect([toastsFailure('projects.plasticBranches'), toastsFailure('projects.moveToDevDrive'), toastsFailure('projects.add')]).toEqual([false, false, true]);
    // A git project's branch list still says when it fails, as before.
    expect(toastsFailure('workspaces.branches')).toBe(true);
  });

  it('promises no branch where tasks keep their work as pending changes, whichever way they are made', () => {
    const w = { bytes: 8e9, art: 7e9, files: 9000 };
    for (const [mode, clones] of [['auto', true], ['full', false], ['lean', false]] as const) {
      const { why } = plasticCopy(mode, 'default', w, clones);
      expect(plasticWhy(why, false)).toBe(why);
      expect(why).toMatch(/branch/);
      expect(plasticWhy(why, true)).not.toMatch(/branch/);
    }
  });
});

describe('a task’s numbers and files', () => {
  const dir = path.join(os.tmpdir(), 'Beluga Tasks', 'jump');
  const status = [
    'STATUS 9 Cloud Repositories/game team@unity',
    `PR ${path.join(dir, 'new file.txt')} False NO_MERGES`,
    `MV 100% ${path.join(dir, 'a.txt')} ${path.join(dir, 'sub', 'a moved.txt')} False NO_MERGES`,
    `LD ${path.join(dir, 'c.txt')} False NO_MERGES`,
    `CO ${path.join(dir, 'm.txt')} False Merge from 3`,
  ].join('\r\n');

  it('reads cm status lines with spaces in paths, a move once with where it came from', async () => {
    const { cm } = fakeCm(() => status);
    expect(await pendingFiles(cm, dir)).toEqual([
      { path: 'new file.txt', added: 0, removed: 0, state: 'untracked' },
      { path: 'sub/a moved.txt', added: 0, removed: 0, state: 'renamed', from: 'a.txt' },
      { path: 'c.txt', added: 0, removed: 0, state: 'deleted' },
      { path: 'm.txt', added: 0, removed: 0, state: 'modified' },
    ]);
  });

  it('counts changed, ahead, behind and landed from cm’s answers', async () => {
    const answers = (integration: string) =>
      fakeCm((args) => {
        if (args[0] === 'status') return status;
        if (args[0] === 'find') return /beluga-jump/.test(args[2]!) ? '8\n9\n' : '10\n11\n12\n';
        if (args[0] === 'diff') return integration;
        return '';
      });
    const t = { dir, branch: '/main/beluga-jump', base: '/main', baseCs: 7 };
    expect(await taskStatus(answers('C|"m.txt"').cm, t)).toEqual({ branch: '/main/beluga-jump', changed: 4, ahead: 2, behind: 3 });
    const { cm, calls } = answers('');
    expect(await taskStatus(cm, t)).toMatchObject({ landed: true });
    expect(calls.find((c) => c.args[0] === 'find' && /\/main'/.test(c.args[2]!))!.args[2]).toBe("where branch='/main' and changesetid > 7");
  });

  it('the Changes tab joins what’s checked in (with counts from cm patch) and what isn’t', async () => {
    const patch = ['diff -rauN --binary a/m.txt b/m.txt', '--- a/m.txt\t2026-12-06 02:18:08 +0300', '+++ b/m.txt\t2026-12-06 02:18:08 +0300', '@@ -1,2 +1,2 @@', ' l1', '-l2', '+TASK'].join('\n');
    const { cm } = fakeCm((args) => {
      if (args[0] === 'status') return status;
      if (args[0] === 'diff') return 'C|"m.txt"\nD|"a.txt"\n';
      if (args[0] === 'patch') return patch;
      if (args[0] === 'find') return 'cs:8 2026-12-06T02:18:08 kay Jump higher\ncs:9 2026-12-06T02:20:00 kay Land softly\n';
      return '';
    });
    const review = await taskReview(cm, { dir, branch: '/main/beluga-jump', base: '/main' });
    expect(review.commits).toEqual([
      { hash: 'cs:9', subject: 'Land softly' },
      { hash: 'cs:8', subject: 'Jump higher' },
    ]);
    expect(review.files.find((f) => f.path === 'm.txt')).toEqual({ path: 'm.txt', added: 1, removed: 1, state: 'modified' });
    expect(review.files.map((f) => f.path).sort()).toEqual(['a.txt', 'c.txt', 'm.txt', 'new file.txt', 'sub/a moved.txt']);
  });
});

describe('merging a task', () => {
  const t = { dir: '/p/tasks/jump', branch: '/main/beluga-jump', into: '/main', comment: 'Jump higher' };

  it('lands on the server, or reads cm’s conflict line as a conflict with its files', async () => {
    const ok = fakeCm(() => "The file /m.txt#cs:4 was modified on source and will replace the destination version\nCreated changeset cs:5@/main@Cloud Repositories/game@team@unity (mount:'/')\n");
    expect(await mergeTask(ok.cm, t)).toEqual({ ok: true, changeset: 5 });
    expect(ok.calls.find((c) => c.args[0] === 'merge' && c.args.includes('--merge'))!.args).toEqual(['merge', 'br:/main/beluga-jump', '--to=br:/main', '--merge', '--nointeractiveresolution', '-c=Jump higher']);
    const stuck = fakeCm(() => 'The file /m.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.\nThere are pending file conflicts that must be resolved before processing the merge-to.\n');
    expect(await mergeTask(stuck.cm, t)).toEqual({ ok: false, reason: 'conflict', files: ['m.txt'] });
  });

  it('finds a real conflict before merging, so cm never starts its merge tool and waits on it (B2-78)', async () => {
    const texts: Record<string, string> = { 'm.txt#cs:1': 'l1\nl2\nl3\n', 'm.txt#cs:2': 'l1\nTASK\nl3\n', 'm.txt#cs:3': 'l1\nMAIN\nl3\n', 'n.txt#cs:1': 'a\nb\nc\nd\n', 'n.txt#cs:2': 'A\nb\nc\nd\n', 'n.txt#cs:3': 'a\nb\nc\nD\n' };
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'cat') return texts[/serverpath:\/(.+)@/.exec(args[1]!)![1]!.replace(/@.*/, '')];
      if (args[0] === 'status') return `/main/beluga-jump@${REP} (cs:2 - head)\n`;
      return args[0] === 'merge' ? 'The file /m.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.\nThe file /n.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.\n' : '';
    });
    expect(await mergeTask(cm, t)).toEqual({ ok: false, reason: 'conflict', files: ['m.txt'] });
    expect(calls.some((c) => c.args.includes('--merge'))).toBe(false);
  });

  it('the preview calls a file both sides changed a conflict only when the same lines changed', async () => {
    const texts: Record<string, string> = { 'm.txt#cs:1': 'l1\nl2\nl3\nl4\n', 'm.txt#cs:2': 'l1\nTASK\nl3\nl4\n', 'm.txt#cs:3': 'l1\nMAIN\nl3\nl4\n', 'n.txt#cs:1': 'a\nb\nc\nd\n', 'n.txt#cs:2': 'A\nb\nc\nd\n', 'n.txt#cs:3': 'a\nb\nc\nD\n' };
    const { cm } = fakeCm((args) => {
      if (args[0] === 'cat') return texts[/serverpath:\/(.+)@/.exec(args[1]!)![1]!.replace(/@.*/, '')];
      if (args[0] === 'merge') return 'The file /m.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.\nThe file /n.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.\nThe item /new.txt#cs:2 has been added on source and will be added as result of the merge\n';
      if (args[0] === 'find') return args[2]!.includes('changesetid') ? '3\n' : 'cs:2 2026-12-06T02:18:08 kay Jump\n';
      return '';
    });
    const preview = await taskMergePreview(cm, { ...t, root: '/p/game', base: '/main', baseCs: 1, rep: REP, uncommitted: 0 });
    expect(preview).toMatchObject({ from: '/main/beluga-jump', into: '/main', files: 3, commitCount: 1, newOnTarget: 1, conflicts: ['m.txt'], folderChanges: [] });
  });

  it('bringing the parent in writes conflict markers where both changed the same lines, after Plastic records the merge', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'm.txt'), 'l1\nTASK\nl3\n');
    const said = 'The file /m.txt needs to be merged from cs:3 to cs:2 base cs:1. Changed by both contributors.\n';
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'merge') return args.includes('--merge') ? `${said}Merging ${path.join(dir, 'm.txt')}\nMerge done\n` : said;
      if (args[0] === 'cat') return args[1]!.includes('#cs:1@') ? 'l1\nl2\nl3\n' : 'l1\nMAIN\nl3\n';
      if (args[0] === 'find') return '1\n3\n';
      return args[0] === 'status' ? 'STATUS 2 Cloud Repositories/game team@unity\n' : '';
    });
    const out = await bringIntoTask(cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' });
    expect(out).toEqual({ conflicts: ['m.txt'], baseCs: 3 });
    expect(readFileSync(path.join(dir, 'm.txt'), 'utf8')).toBe('l1\n<<<<<<< /main/beluga-jump\nTASK\n=======\nMAIN\n>>>>>>> /main\nl3\n');
    expect(calls.find((c) => c.args.includes('--merge'))!.args).toEqual(['merge', 'br:/main', '--merge', '--keepdestination', `--automaticresolution=${KEEP_OVER_DELETE}`, '--nointeractiveresolution']);
  });

  it('a pending changes task comes up to its branch with its work kept: a file both changed is merged with markers, and nothing is checked in (B2-102)', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'm.txt'), 'l1\nTASK\nl3\n');
    writeFileSync(path.join(dir, 'own.txt'), 'only here\n');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'status') return args.includes('--header') ? `/main@${REP} (cs:7 - head:9)\n` : `CH ${path.join(dir, 'm.txt')} False NO_MERGES\nCH ${path.join(dir, 'own.txt')} False NO_MERGES\n`;
      if (args[0] === 'find') return '9\n';
      if (args[0] === 'diff') return 'm.txt\nother.txt\n';
      if (args[0] === 'cat') return args[1]!.includes('#cs:7@') ? 'l1\nl2\nl3\n' : 'l1\nMAIN\nl3\n';
      return '';
    });
    const out = await bringIntoPendingTask(cm, { dir, rep: REP, name: 'jump' });
    expect(out).toEqual({ conflicts: ['m.txt'], baseCs: 9 });
    expect(readFileSync(path.join(dir, 'm.txt'), 'utf8')).toBe('l1\n<<<<<<< jump\nTASK\n=======\nMAIN\n>>>>>>> /main\nl3\n');
    // Only the file both changed steps out for the update; nothing goes to the server.
    expect(calls.map((c) => c.args[0]).filter((a) => ['undo', 'update', 'checkin', 'merge'].includes(a!))).toEqual(['undo', 'update']);
    expect(calls.find((c) => c.args[0] === 'undo')!.input).toBe(path.join(dir, 'm.txt'));
    // A file that isn't text is refused before anything changes.
    writeFileSync(path.join(dir, 'm.txt'), 'PNG\0');
    const before = calls.length;
    await expect(bringIntoPendingTask(cm, { dir, rep: REP, name: 'jump' })).rejects.toThrow(/m\.txt .*can’t be merged as text/);
    expect(calls.slice(before).some((c) => c.args[0] === 'undo' || c.args[0] === 'update')).toBe(false);
  });

  it('a file that isn’t text, changed on both sides, stops it before anything changes', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'pic.png'), '\x89PNG\0');
    const { cm, calls } = fakeCm((args) => (args[0] === 'merge' ? 'The file /pic.png needs to be merged from cs:3 to cs:2 base cs:1. Changed by both contributors.\n' : args[0] === 'cat' ? '\x89PNG\0\x01' : ''));
    await expect(bringIntoTask(cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' })).rejects.toThrow(/pic\.png .*pick which side to keep/);
    expect(calls.some((c) => c.args.includes('--merge'))).toBe(false);
  });

  it('a file that isn’t text, changed on both sides: both sides are listed, and the picked side is what stays, whole (B2-108)', async () => {
    const dir = tmp();
    const file = path.join(dir, 'pic.png');
    const TASK = '\x89PNG\0task';
    const BRANCH = '\x89PNG\0branch!';
    const cmFor = () =>
      fakeCm((args) => {
        if (args[0] === 'merge') return 'The file /pic.png needs to be merged from cs:3 to cs:2 base cs:1. Changed by both contributors.\n';
        if (args[0] === 'cat') {
          const to = args.find((x) => x.startsWith('--file='))?.slice('--file='.length);
          if (to) writeFileSync(to, BRANCH, 'latin1');
          return BRANCH;
        }
        if (args[0] === 'ls') return `${BRANCH.length}|3\n`;
        if (args[0] === 'find' && args[1] === 'changeset' && /changesetid=3/.test(args[2]!)) return '2026-12-06T02:18:08\n';
        return '';
      });
    writeFileSync(file, TASK, 'latin1');
    const first = cmFor();
    // Both sides, with nothing changed: size and time of each.
    const sides = await taskBinarySides(first.cm, { dir, rep: REP, from: '/main' });
    expect(sides).toEqual([{ file: 'pic.png', task: { size: TASK.length, at: expect.any(Number) }, branch: { size: BRANCH.length, at: Date.parse('2026-12-06T02:18:08') } }]);
    expect(first.calls.some((c) => c.args.includes('--merge') || c.args[0] === 'checkin')).toBe(false);

    // Keep the task's: the merge is made (recorded in Plastic), the file is the task's, and no markers are written.
    expect(await bringIntoTask(first.cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' }, { 'pic.png': 'task' })).toMatchObject({ conflicts: [] });
    expect(first.calls.some((c) => c.args.includes('--merge'))).toBe(true);
    expect(readFileSync(file, 'latin1')).toBe(TASK);

    // Keep the branch's: its revision is laid over the file, byte for byte.
    const second = cmFor();
    expect(await bringIntoTask(second.cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' }, { 'pic.png': 'branch' })).toMatchObject({ conflicts: [] });
    expect(second.calls.find((c) => c.args[0] === 'cat' && c.args.some((x) => x.startsWith('--file=')))!.args.slice(0, 2)).toEqual(['cat', `serverpath:/pic.png#cs:3@${REP}`]);
    expect(readFileSync(file, 'latin1')).toBe(BRANCH);
  });

  it('the agent that checks the merge in is told which side the owner picked, and to leave it (B2-108)', () => {
    const text = plasticSolvePrompt({ branch: '/main/beluga-jump', into: '/main', conflicts: [], kept: { 'bin/world.bin': 'branch', 'pic.png': 'task' } });
    expect(text).toContain('bin/world.bin (/main’s version)');
    expect(text).toContain('pic.png (this task’s version)');
    expect(text).toMatch(/leave them exactly as they are/);
    expect(plasticSolvePrompt({ branch: '/main/beluga-jump', into: '/main', conflicts: [] })).not.toMatch(/picked/);
  });

  it('a pending changes task keeps the picked side of a file that isn’t text, and checks nothing in (B2-108)', async () => {
    const dir = tmp();
    const file = path.join(dir, 'pic.png');
    const TASK = '\x89PNG\0task';
    const cmFor = () =>
      fakeCm((args) => {
        if (args[0] === 'status') return args.includes('--header') ? `/main@${REP} (cs:7 - head:9)\n` : `CH ${file} False NO_MERGES\n`;
        if (args[0] === 'find' && /changesetid=9/.test(args[2] ?? '')) return '2026-12-06T02:18:08\n';
        if (args[0] === 'find') return '9\n';
        if (args[0] === 'diff') return 'pic.png\n';
        if (args[0] === 'cat') return '\x89PNG\0branch';
        if (args[0] === 'ls') return '11|9\n';
        // The update brings the branch's file.
        if (args[0] === 'update') writeFileSync(file, '\x89PNG\0branch', 'latin1');
        return '';
      });
    writeFileSync(file, TASK, 'latin1');
    const a = cmFor();
    expect(await pendingBinarySides(a.cm, { dir, rep: REP })).toEqual([{ file: 'pic.png', task: { size: TASK.length, at: expect.any(Number) }, branch: { size: 11, at: Date.parse('2026-12-06T02:18:08') } }]);
    await expect(bringIntoPendingTask(a.cm, { dir, rep: REP, name: 'jump' })).rejects.toThrow(/pic\.png .*pick which side to keep/);
    expect(await bringIntoPendingTask(a.cm, { dir, rep: REP, name: 'jump' }, { 'pic.png': 'task' })).toEqual({ conflicts: [], baseCs: 9 });
    expect(readFileSync(file, 'latin1')).toBe(TASK);
    // Same size, written right after the update: its time is later than the update's, or cm would not see it as changed.
    expect(statSync(file).mtimeMs).toBeGreaterThan(Date.now() + 500);
    const b = cmFor();
    expect(await bringIntoPendingTask(b.cm, { dir, rep: REP, name: 'jump' }, { 'pic.png': 'branch' })).toEqual({ conflicts: [], baseCs: 9 });
    expect(readFileSync(file, 'latin1')).toBe('\x89PNG\0branch');
    expect([...a.calls, ...b.calls].some((c) => c.args[0] === 'checkin' || c.args[0] === 'merge')).toBe(false);
  });
});

describe('bringing the parent in never keeps one side only', () => {
  const said = 'The file /m.txt needs to be merged from cs:3 to cs:2 base cs:1. Changed by both contributors.\n';
  const run = (dir: string, cat: (args: readonly string[]) => string) =>
    fakeCm((args) => {
      if (args[0] === 'merge') return args.includes('--merge') ? `${said}Merge done\n` : said;
      if (args[0] === 'cat') return cat(args);
      return args[0] === 'status' ? 'STATUS 2 game\n' : '';
    });

  it('a file the task deleted, one cm can’t read, or one that turns out not to be text: the merge is undone and the file named', async () => {
    const gone = tmp();
    const a = run(gone, () => 'l1\n');
    await expect(bringIntoTask(a.cm, { dir: gone, branch: '/main/beluga-jump', rep: REP, from: '/main' })).rejects.toThrow(/m\.txt changed on both .*Plastic client/);
    expect(a.calls.at(-1)!.args).toEqual(['undo', '.', '-r']);

    const unread = tmp();
    writeFileSync(path.join(unread, 'm.txt'), 'l1\nTASK\n');
    const b = run(unread, (args) => {
      if (args[1]!.includes('#cs:1@')) throw new Error('cm cat failed');
      return 'l1\nMAIN\n';
    });
    await expect(bringIntoTask(b.cm, { dir: unread, branch: '/main/beluga-jump', rep: REP, from: '/main' })).rejects.toThrow(/m\.txt/);
    expect(readFileSync(path.join(unread, 'm.txt'), 'utf8')).toBe('l1\nTASK\n');

    const binary = tmp();
    writeFileSync(path.join(binary, 'm.txt'), 'l1\nTASK\n');
    // Text in the preview, not text by the time it merges.
    const c = fakeCm((args) => {
      if (args[0] === 'merge') return args.includes('--merge') ? `${said}Merge done\n` : said;
      if (args[0] === 'cat') return c.calls.some((x) => x.args.includes('--merge')) ? 'l1\0\n' : 'l1\nMAIN\n';
      return args[0] === 'status' ? 'STATUS 2 game\n' : '';
    });
    await expect(bringIntoTask(c.cm, { dir: binary, branch: '/main/beluga-jump', rep: REP, from: '/main' })).rejects.toThrow(/m\.txt/);
    expect(readFileSync(path.join(binary, 'm.txt'), 'utf8')).toBe('l1\nTASK\n');
  });

  it('a change or a move against a delete keeps the item; one cm didn’t bring back undoes the merge and is named (BF-4)', async () => {
    // As cm 11 says them.
    const clash = 'Delete/Change conflict: \n\tSource: Deleted /old.cs\n\tDestination: Modified /old.cs\nMove/Delete conflict: \n\tSource: Moved from /mv.cs to /moved.cs\n\tDestination: Deleted /mv.cs\n';
    const run = () => fakeCm((args) => (args[0] === 'merge' ? (args.includes('--merge') ? `${clash}Merge done\n` : clash) : args[0] === 'status' ? 'STATUS 2 game\n' : ''));
    const kept = tmp();
    writeFileSync(path.join(kept, 'old.cs'), 'task\n');
    writeFileSync(path.join(kept, 'moved.cs'), 'branch\n');
    const ok = run();
    expect(await bringIntoTask(ok.cm, { dir: kept, branch: '/main/beluga-jump', rep: REP, from: '/main' })).toMatchObject({ conflicts: [] });
    expect(ok.calls.find((c) => c.args.includes('--merge'))!.args).toContain(`--automaticresolution=${KEEP_OVER_DELETE}`);

    const lost = tmp();
    writeFileSync(path.join(lost, 'old.cs'), 'task\n');
    const no = run();
    await expect(bringIntoTask(no.cm, { dir: lost, branch: '/main/beluga-jump', rep: REP, from: '/main' })).rejects.toThrow(/didn’t keep moved\.cs .*Plastic client/);
    expect(no.calls.at(-1)!.args).toEqual(['undo', '.', '-r']);
  });

  it('a code-only task merges what the source changed, art too: cm loads the cloaked art it merges', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'cloaked.conf'), '*.png\n');
    const said = 'The file /Art/hero.png#cs:4 was modified on source and will replace the destination version\nThe item /gone.txt#cs:1 has been deleted on source and will be deleted as result of the merge\n';
    const { cm, calls } = fakeCm((args) => (args[0] === 'merge' ? said : args[0] === 'status' ? 'STATUS 2 game\n' : ''));
    await bringIntoTask(cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' });
    expect(calls.some((c) => c.args[0] === 'merge' && c.args.includes('--merge'))).toBe(true);
  });
});

describe('merging branches into a plan’s branch', () => {
  it('a file that isn’t text, changed on both sides, is the Plastic client’s: nothing is left half-merged', async () => {
    const base = tmp();
    const dir = path.join(base, 'bases', 'plan');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'status') return `/main@${REP} (cs:7 - head)\n`;
      if (args[0] === 'merge') return `The file /pic.png needs to be merged from cs:9 to cs:8 base cs:7. Changed by both contributors.\n${args.includes('--to=br:/main/beluga-plan-x') ? 'There are pending file conflicts that must be resolved before processing the merge-to.\n' : ''}`;
      return args[0] === 'cat' ? '\x89PNG\0\x01' : '';
    });
    const o = { root: path.join(base, 'game'), dir, workspace: 'beluga-merge-x', branch: '/main/beluga-plan-x', branches: ['/main/beluga-plan-x/beluga-a'] };
    await expect(combineOnPlastic(cm, o)).rejects.toThrow(/pic\.png .*Plastic client/);
    expect(calls.some((c) => c.args.includes('--keepdestination'))).toBe(false);
    // The owner merged it in the Plastic client: the next try finds nothing to merge, and the workspace goes.
    const after = fakeCm((args) => (args[0] === 'merge' ? 'No merges detected\n' : args[0] === 'status' ? 'STATUS 9 game\n' : ''));
    expect(await combineOnPlastic(after.cm, o)).toEqual({ ok: true, branch: '/main/beluga-plan-x' });
    expect(after.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['status --machinereadable', 'diff br:/main/beluga-plan-x/beluga-a', 'merge br:/main/beluga-plan-x/beluga-a', 'merge br:/main/beluga-plan-x/beluga-a', 'workspace delete']);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('putting a task away', () => {
  it('archive is refused while something isn’t checked in; delete keeps a branch with changesets', async () => {
    const dir = tmp();
    const pending = fakeCm(() => `STATUS 2 game team\nCH ${path.join(dir, 'a.txt')} False NO_MERGES\n`);
    await expect(putAwayTask(pending.cm, dir)).rejects.toThrow(/check it in first/);
    expect(existsSync(dir)).toBe(true);
    const { cm } = fakeCm((args) => {
      if (args[0] === 'branch') throw new Error('Can’t remove this branch because it has changesets.');
      return '';
    });
    expect(await removeTask(cm, { root: '/p/game', dir, branch: '/main/beluga-x' })).toEqual({ branchKept: true });
    expect(existsSync(dir)).toBe(false);
  });

  it('the scratch folder and a task’s own cloak file are ignored once in the user’s ignore.conf', () => {
    const file = path.join(tmp(), 'plastic4', 'ignore.conf');
    writeFileSync((mkdirSync(path.dirname(file), { recursive: true }), file), 'Library');
    ignoreScratch(file);
    ignoreScratch(file);
    expect(readFileSync(file, 'utf8')).toBe('Library\n.beluga\n/cloaked.conf\n');
  });
});

describe('updating the main folder', () => {
  const root = path.join(os.tmpdir(), 'Beluga Main', 'game');
  const BEHIND = `/main@${REP} (cs:7 - head:9)\n`;
  const run = (mine: string, incoming: string, update = '') =>
    fakeCm((args) => {
      if (args[0] === 'status' && args[1] === '--header') return BEHIND;
      if (args[0] === 'status') return mine;
      if (args[0] === 'diff') return incoming;
      if (args[0] === 'find') return '9\n';
      return args[0] === 'update' ? update : '';
    });

  it('an up-to-date main folder asks cm only its head: no cm update (B2-128)', async () => {
    const { cm, calls } = fakeCm(() => `/main@${REP} (cs:9 - head)\n`);
    expect(await updateMainFolder(cm, root)).toMatchObject({ kind: 'up_to_date', branch: '/main' });
    expect(calls.map((c) => c.args)).toEqual([['status', '--header']]);
  });

  it('keeps your changes in place when the update doesn’t touch them', async () => {
    const { cm, calls } = run(`CH ${path.join(root, 'b.txt')} False NO_MERGES`, '"/a.txt"\n');
    expect(await updateMainFolder(cm, root)).toMatchObject({ kind: 'updated', branch: '/main' });
    expect(calls.find((c) => c.args[0] === 'diff')!.args).toEqual(['diff', 'cs:7', 'cs:9', '--format={path}']);
    expect(calls.at(-1)!.args).toEqual(['update']);
  });

  it('is refused before cm runs when a file you changed is newer on the server, and says when cm stopped on one', async () => {
    const both = run(`CH ${path.join(root, 'm.txt')} False NO_MERGES`, '"/m.txt"\n');
    expect(await updateMainFolder(both.cm, root)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/newer versions of a file you changed here \(m\.txt\)/) });
    expect(both.calls.some((c) => c.args[0] === 'update')).toBe(false);
    const stuck = run('', '', `Not merged file 1 of 1: ${path.join(root, 'm.txt')}\n`);
    expect(await updateMainFolder(stuck.cm, root)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/stopped at m\.txt/) });
  });

  it('after a merge: updates past your own changes, skips with a reason on overlap or another branch, and reports a failed update', async () => {
    expect(await followBranch(run(`CH ${path.join(root, 'b.txt')} False NO_MERGES`, '"/a.txt"\n').cm, root, '/main')).toMatchObject({ kind: 'updated' });
    const both = run(`CH ${path.join(root, 'm.txt')} False NO_MERGES`, '"/m.txt"\n');
    expect(await followBranch(both.cm, root, '/main')).toMatchObject({ kind: 'skipped', clash: true, message: expect.stringMatching(/m\.txt/) });
    expect(both.calls.some((c) => c.args[0] === 'update')).toBe(false);
    // Another branch is not your changes in the way: nothing for an agent to get past.
    const other = await followBranch(run('', '').cm, root, '/main/other');
    expect(other).toMatchObject({ kind: 'skipped', message: expect.stringMatching(/\/main/) });
    expect(other.clash).toBeUndefined();
    const broken = fakeCm((args) => {
      if (args[0] === 'status' && args[1] === '--header') return BEHIND;
      if (args[0] === 'update') throw new Error('The workspace is locked');
      return '';
    });
    expect(await followBranch(broken.cm, root, '/main')).toMatchObject({ kind: 'failed', message: expect.stringMatching(/locked/) });
  });

  // B2-146: a file you changed that the merge changed too.
  describe('a file changed here and on the server', () => {
    const overlap = (ours: string, theirs: string, update: () => string = () => '') => {
      const dir = tmp();
      writeFileSync(path.join(dir, 'm.txt'), ours);
      const fake = fakeCm((args) => {
        if (args[0] === 'status' && args[1] === '--header') return BEHIND;
        if (args[0] === 'status') return `CH ${path.join(dir, 'm.txt')} False NO_MERGES`;
        if (args[0] === 'diff') return '"/m.txt"\n';
        if (args[0] === 'find') return '9\n';
        if (args[0] === 'cat') return args[1]!.includes('#cs:7') ? 'a\nb\nc\n' : theirs;
        return args[0] === 'update' ? update() : '';
      });
      return { dir, ...fake, file: () => readFileSync(path.join(dir, 'm.txt'), 'utf8') };
    };

    it('merges by itself when your lines and the server’s differ, keeping your change', async () => {
      const t = overlap('A\nb\nc\n', 'a\nb\nC\n');
      expect(await followBranch(t.cm, t.dir, '/main')).toMatchObject({ kind: 'updated' });
      expect(t.file()).toBe('A\nb\nC\n');
      const order = t.calls.map((c) => c.args[0]);
      expect(order.indexOf('undo')).toBeGreaterThan(-1);
      expect(order.indexOf('undo')).toBeLessThan(order.indexOf('update'));
    });

    it('is skipped, untouched, when both changed the same lines', async () => {
      const t = overlap('X\nb\nc\n', 'Y\nb\nc\n');
      expect(await followBranch(t.cm, t.dir, '/main')).toMatchObject({ kind: 'skipped', clash: true, message: expect.stringMatching(/m\.txt/) });
      expect(t.file()).toBe('X\nb\nc\n');
      expect(t.calls.some((c) => c.args[0] === 'update' || c.args[0] === 'undo')).toBe(false);
    });

    it('puts your version back when the update fails after it was undone', async () => {
      const t = overlap('A\nb\nc\n', 'a\nb\nC\n', () => {
        throw new Error('The workspace is locked');
      });
      expect(await followBranch(t.cm, t.dir, '/main')).toMatchObject({ kind: 'failed', message: expect.stringMatching(/locked/) });
      expect(t.file()).toBe('A\nb\nc\n');
    });
  });

  // cm update keeps a private file where the merge adds one, with no conflict: it never does that silently.
  describe('a private file where the merge adds a file', () => {
    const rel = 'board/items/T-204.json';
    const added = (ours: string, theirs: string, update: () => string = () => '') => {
      const dir = tmp();
      const file = path.join(dir, ...rel.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, ours);
      const fake = fakeCm((args) => {
        if (args[0] === 'status' && args[1] === '--header') return BEHIND;
        if (args[0] === 'status') return `PR ${path.join(dir, 'board')} False NO_MERGES`;
        if (args[0] === 'diff') return `"/${rel}"\n`;
        if (args[0] === 'find') return '9\n';
        if (args[0] === 'cat') return theirs;
        if (args[0] === 'update') {
          const out = update();
          if (!existsSync(file)) writeFileSync(file, theirs);
          return out;
        }
        return '';
      });
      return { dir, ...fake, file: () => readFileSync(file, 'utf8') };
    };

    it('is a clash, untouched, when it isn’t the merged task’s and differs', async () => {
      const t = added('todo', 'check');
      expect(await followBranch(t.cm, t.dir, '/main')).toMatchObject({ kind: 'skipped', clash: true, message: expect.stringMatching(/T-204\.json/) });
      expect(t.file()).toBe('todo');
      expect(t.calls.some((c) => c.args[0] === 'update')).toBe(false);
    });

    it('gives way to the merge when it came along into the task and is still as it came', async () => {
      const t = added('todo', 'check');
      const came = [{ path: rel, hash: fingerprint(t.dir, rel) }];
      expect(await followBranch(t.cm, t.dir, '/main', came)).toMatchObject({ kind: 'updated' });
      expect(t.file()).toBe('check');
    });

    it('updates as before when it already has the merge’s content, and comes back when the update fails', async () => {
      const same = added('check', 'check');
      expect(await followBranch(same.cm, same.dir, '/main')).toMatchObject({ kind: 'updated' });
      const t = added('todo', 'check', () => {
        throw new Error('The workspace is locked');
      });
      expect(await followBranch(t.cm, t.dir, '/main', [{ path: rel, hash: fingerprint(t.dir, rel) }])).toMatchObject({ kind: 'failed' });
      expect(t.file()).toBe('todo');
    });
  });
});

describe('forking and rewinding a task', () => {
  it('a fork starts under the task’s base at one of its changesets, and its pending files come along', async () => {
    const base = tmp();
    const from = path.join(base, 'jump');
    const dir = path.join(base, 'jump-2');
    mkdirSync(path.join(from, 'src'), { recursive: true });
    writeFileSync(path.join(from, 'src', 'a.cs'), 'mine');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'workspace') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      return '';
    });
    const made = await createTask(cm, { root: base, dir, name: 'beluga-try', title: 'Try', workspace: 'w', codeOnly: false, from: { base: '/main', baseCs: 4, rep: REP, cs: 6 } });
    expect(made).toEqual({ branch: '/main/beluga-try', base: '/main', baseCs: 4, rep: REP });
    expect(calls.map((c) => verb(c))).toEqual(['branch create', 'workspace create', 'switch br:/main/beluga-try']);
    expect(calls[0]!.args).toContain('--changeset=cs:6');
    writeFileSync(path.join(dir, 'gone.txt'), 'x');
    layPending(
      [
        { path: 'src/a.cs', added: 0, removed: 0, state: 'modified' },
        { path: 'gone.txt', added: 0, removed: 0, state: 'deleted' },
        { path: '../out.txt', added: 0, removed: 0, state: 'added' },
        { path: '.beluga/scratch/n.md', added: 0, removed: 0, state: 'untracked' },
      ],
      from,
      dir,
    );
    expect(readFileSync(path.join(dir, 'src', 'a.cs'), 'utf8')).toBe('mine');
    expect(existsSync(path.join(dir, 'gone.txt'))).toBe(false);
    expect(existsSync(path.join(base, 'out.txt'))).toBe(false);
  });

  it('a rewind moves what came after to an -undone branch (the next free one) and updates; pending work goes with it', async () => {
    const dir = '/p/tasks/jump';
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'status' && args[1] !== '--header') return `CH ${path.join(dir, 'a.txt')} False NO_MERGES`;
      if (args[0] === 'find') return '9\n11\n';
      // Not merged up: something is left to merge.
      if (args[0] === 'diff') return 'C|"a.txt"\n';
      if (args[0] === 'changeset' && args[3] === 'br:/main/beluga-jump-undone-1') throw new Error('The destination branch is not empty.');
      return '';
    });
    expect(await rewindTask(cm, { dir, branch: '/main/beluga-jump', to: 8 })).toBe('/main/beluga-jump-undone-2');
    expect(calls.map((c) => c.args[0])).toEqual(['find', 'diff', 'find', 'status', 'checkin', 'find', 'changeset', 'changeset', 'update']);
    expect(calls.find((c) => c.args[3] === 'br:/main/beluga-jump-undone-2')!.args).toEqual(['changeset', 'move', 'cs:9', 'br:/main/beluga-jump-undone-2']);
  });

  it('a rewind past a merge is refused, and with nothing after it nothing moves', async () => {
    const quiet = fakeCm(() => '');
    await expect(rewindTask(quiet.cm, { dir: '/p/t', branch: '/main/x', to: 8, merged: 9 })).rejects.toThrow(/merged already/);
    expect(quiet.calls).toHaveLength(0);
    expect(await rewindTask(quiet.cm, { dir: '/p/t', branch: '/main/x', to: 8, merged: 8 })).toBeUndefined();
    expect(quiet.calls.some((c) => c.args[0] === 'changeset')).toBe(false);
  });
});

describe('a cm patch with paths outside ASCII (B2-102)', () => {
  it('counts the lines of a file cm names in quotes with octal bytes, and of one with a space', () => {
    const patch = [
      'diff -rauN --binary "a/assets/oyun dosyalar\\304\\261/yeni \\305\\237ey.gd" "b/assets/oyun dosyalar\\304\\261/yeni \\305\\237ey.gd"',
      '--- "a/assets/oyun dosyalar\\304\\261/yeni \\305\\237ey.gd"\t2026-12-12',
      '+++ "b/assets/oyun dosyalar\\304\\261/yeni \\305\\237ey.gd"\t2026-12-12',
      '@@ -1,2 +1,3 @@',
      ' extends Node',
      '+# one',
      'diff -rauN --binary a/odd names/a b.gd b/odd names/a b.gd',
      '-gone',
      '+here',
    ].join('\n');
    expect([...patchCounts(patch)]).toEqual([
      ['assets/oyun dosyaları/yeni şey.gd', { added: 1, removed: 0 }],
      ['odd names/a b.gd', { added: 1, removed: 1 }],
    ]);
    // A binary's bytes are never counted as lines.
    expect([...patchCounts(withoutBinaries('diff -rauN --binary a/bin/w.bin b/bin/w.bin\n-\0old\n+\0new\n'))]).toEqual([['bin/w.bin', { added: 0, removed: 0 }]]);
  });
});

describe('review fixes (PR 11)', () => {
  it('a Restore that fails takes its workspace and folder back, so the next one can start again', async () => {
    const dir = path.join(tmp(), 'jump');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(dir, '.plastic'), { recursive: true });
      if (args[0] === 'switch') throw new Error('The server could not be reached');
      return '';
    });
    await expect(reopenTask(cm, { dir, workspace: 'w', rep: REP, branch: '/main/beluga-jump', codeOnly: false })).rejects.toThrow('could not be reached');
    expect(calls.map((c) => verb(c))).toEqual(['workspace create', 'switch br:/main/beluga-jump', 'workspace delete']);
    expect(existsSync(dir)).toBe(false);
  });

  it('reads a move cm names by the folder’s real path, shorter than the link the task is known by', async () => {
    const base = tmp();
    const realDir = path.join(base, 'r');
    mkdirSync(realDir);
    const dir = path.join(base, 'a-task-folder-known-by-a-much-longer-link');
    symlinkSync(realDir, dir, 'junction');
    const real = realpathSync.native(dir);
    const { cm } = fakeCm(() => `MV 100% ${path.join(real, 'a.txt')} ${path.join(real, 'b.txt')} False NO_MERGES`);
    expect(await pendingFiles(cm, dir)).toEqual([{ path: 'b.txt', added: 0, removed: 0, state: 'renamed', from: 'a.txt' }]);
  });

  it('a fork takes a moved folder whole', () => {
    const base = tmp();
    const from = path.join(base, 'jump');
    const to = path.join(base, 'jump-2');
    mkdirSync(path.join(from, 'new', 'deep'), { recursive: true });
    writeFileSync(path.join(from, 'new', 'deep', 'a.cs'), 'mine');
    mkdirSync(path.join(to, 'old', 'deep'), { recursive: true });
    writeFileSync(path.join(to, 'old', 'deep', 'a.cs'), 'base');
    layPending([{ path: 'new', added: 0, removed: 0, state: 'renamed', from: 'old' }], from, to);
    expect(existsSync(path.join(to, 'old'))).toBe(false);
    expect(readFileSync(path.join(to, 'new', 'deep', 'a.cs'), 'utf8')).toBe('mine');
  });
});
