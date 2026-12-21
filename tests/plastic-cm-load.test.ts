import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FORK_UNREADABLE, unpackFork } from '../src/core/friend-share/fork.js';
import { type CmRunner, cmRunner, dropReviewWorkspace, reviewIdOf, utf8ConsoleLine, inRealFolder } from '../src/workspaces/plastic.js';
import { PENDING_CONFLICTS, PREVIEW_FILES, branchHead, checkinMainPaths, checkinTask, createTask, mapLimit, mergeTask, pendingFiles, rewindTask, taskFileDiff, taskMergePreview, taskStatus, weighArt, type BaseReads } from '../src/workspaces/plastic-tasks.js';
import { TASKS_AT_ONCE } from '../src/workspaces/manager.js';
import { changedFiles, pendingState } from '../src/workspaces/plastic-pending.js';
import { fakeCm } from './fake-cm.js';
import { waitFor } from './helpers.js';
import { tarCommand } from '../src/shared/tar.js';

/** Plastic tasks go easy on cm, read its output strictly, and keep a code-only task's art cloaked. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-cm-load-'));
  dirs.push(d);
  return d;
};
const REP = 'Cloud Repositories/game@team@example.com';
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the cm runner', () => {
  it('returns on the stopOn line of a cm that never exits, and leaves no process behind', async () => {
    const dir = tmp();
    const script = path.join(dir, 'cm.cjs');
    const pidFile = path.join(dir, 'pid');
    // A merge-to that hit a conflict: it says so, then waits for good.
    writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nprocess.stdout.write('The file /m.txt needs to be merged from cs:2 to cs:3 base cs:1.\\nThere are pending file conflicts that must be resolved\\n');\nsetInterval(() => {}, 1000);\n`);
    const out = await cmRunner(process.execPath, [script])(dir, ['merge', 'br:/main/x', '--to=br:/main', '--merge'], undefined, { stopOn: PENDING_CONFLICTS, timeoutMs: 60_000 });
    expect(out).toMatch(PENDING_CONFLICTS);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await waitFor(() => !alive(pid));
  });

  it('stops a cm that never answers at its time limit, and leaves no process behind', async () => {
    const dir = tmp();
    const script = path.join(dir, 'cm.cjs');
    const pidFile = path.join(dir, 'pid');
    // A server that doesn't answer: nothing printed, never exits.
    writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    await expect(cmRunner(process.execPath, [script])(dir, ['status', '--header'], undefined, { timeoutMs: 200 })).rejects.toThrow();
    // Stopped before it started, or gone now.
    await waitFor(() => !existsSync(pidFile) || !alive(Number(readFileSync(pidFile, 'utf8'))));
  });
});

describe('load on cm', () => {
  it('a branch’s head is one query', async () => {
    const { cm, calls } = fakeCm(() => '12\n');
    expect(await branchHead(cm, '/p', '/main')).toBe(12);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[2]).toBe("where branch='/main' order by changesetid desc limit 1");
  });

  it('a merge preview reads at most 50 files, 3 cm at a time', async () => {
    let now = 0;
    let most = 0;
    const cats: string[] = [];
    const both = Array.from({ length: 70 }, (_, n) => `The file /f${n}.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.`).join('\n');
    const cm: CmRunner = async (_cwd, args) => {
      if (args[0] !== 'cat') return args[0] === 'merge' ? both : '';
      most = Math.max(most, ++now);
      cats.push(args[1]!);
      await new Promise((r) => setImmediate(r));
      now--;
      return 'same\n';
    };
    await taskMergePreview(cm, { dir: '/p/t', branch: '/main/x', base: '/main', baseCs: 1, rep: REP, into: '/main', root: '/p/game', uncommitted: 0 });
    expect(new Set(cats.map((c) => /\/(f\d+)\.txt/.exec(c)![1])).size).toBe(PREVIEW_FILES);
    expect(most).toBe(3);
  });

  it('tasks of one round ask the branch they merge into once (B2-99)', async () => {
    const asked: string[] = [];
    const cm: CmRunner = async (_dir, args) => {
      if (args[0] === 'find' && /branch='\/main'/.test(args[2]!)) return asked.push(args[2]!), '61\n70\n84\n';
      return '';
    };
    const round: BaseReads = new Map();
    const behind = [];
    for (const baseCs of [60, 83, 70]) behind.push((await taskStatus(cm, { dir: path.join(os.tmpdir(), 'none'), branch: `/main/t${baseCs}`, base: '/main', baseCs }, round)).behind);
    expect(behind).toEqual([3, 1, 1]);
    expect(asked).toHaveLength(1);
    // Without a round, each task asks for itself, as before.
    await taskStatus(cm, { dir: path.join(os.tmpdir(), 'none'), branch: '/main/t', base: '/main', baseCs: 60 });
    expect(asked).toHaveLength(2);
  });

  it('pending changes tasks of one round read the main folder once (B2-99)', async () => {
    const root = path.join(os.tmpdir(), 'main-none');
    const asked: string[] = [];
    const cm: CmRunner = async (dir) => (asked.push(dir), '');
    const main = changedFiles(cm, root);
    for (const task of ['a', 'b', 'c']) await pendingState(cm, { root, dir: path.join(os.tmpdir(), task), laid: {}, main });
    expect(asked.filter((d) => d === root)).toHaveLength(1);
  });

  it('Check asks two tasks at a time', async () => {
    let now = 0;
    let most = 0;
    await mapLimit([1, 2, 3, 4, 5], TASKS_AT_ONCE, async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setImmediate(r));
      now--;
    });
    expect(TASKS_AT_ONCE).toBe(2);
    expect(most).toBe(2);
  });

  it('weighing a project’s art is async', async () => {
    const root = tmp();
    mkdirSync(path.join(root, 'Assets'));
    writeFileSync(path.join(root, 'Assets', 'a.png'), 'x'.repeat(30));
    writeFileSync(path.join(root, 'Main.cs'), 'x'.repeat(10));
    mkdirSync(path.join(root, 'Library'));
    writeFileSync(path.join(root, 'Library', 'cache.bin'), 'x'.repeat(99));
    const weighing = weighArt(root);
    expect(weighing).toBeInstanceOf(Promise);
    expect(await weighing).toEqual({ bytes: 40, art: 30, files: 2 });
  });
});

describe('strict cm parsing', () => {
  it('a review’s id is a line of its own', () => {
    expect(reviewIdOf('12\n')).toBe(12);
    expect(reviewIdOf('Opened on 2026-12-06\n15\n')).toBe(15);
    expect(reviewIdOf('Review 3 failed')).toBeUndefined();
  });

  it('only "already exists" tries the next branch name', async () => {
    const dir = path.join(tmp(), 't');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'branch' && args[1] === 'create') throw new Error('The parent branch /main/dev does not exist');
      return args[0] === 'status' ? `/main/dev@${REP} (cs:7 - head)\n` : '';
    });
    await expect(createTask(cm, { root: tmp(), dir, name: 'beluga-x', title: 'x', workspace: 'w', codeOnly: false })).rejects.toThrow(/does not exist/);
    expect(calls.filter((c) => c.args[1] === 'create' && c.args[0] === 'branch')).toHaveLength(1);
  });

  it('a file diff never leaves the task’s folder', async () => {
    const { cm } = fakeCm(() => '');
    const t = { dir: tmp(), baseCs: 1, rep: REP };
    await expect(taskFileDiff(cm, t, 'D:/x')).rejects.toThrow(/isn’t in this task/);
    await expect(taskFileDiff(cm, t, '../x')).rejects.toThrow(/isn’t in this task/);
  });
});

describe('a code-only task keeps its art cloaked', () => {
  const cloakIn = (dir: string): string => `PR ${path.join(dir, 'cloaked.conf')} False NO_MERGES`;

  it('its cloak file is never pending and never checked in, and comes back after', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'cloaked.conf'), '*.png\n');
    let atCheckin: boolean | undefined;
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'checkin') atCheckin = existsSync(path.join(dir, 'cloaked.conf'));
      return args[0] === 'status' ? `${cloakIn(dir)}\nCH ${path.join(dir, 'a.cs')} False NO_MERGES\n` : '';
    });
    expect((await pendingFiles(cm, dir)).map((f) => f.path)).toEqual(['a.cs']);
    expect(await checkinTask(cm, dir, 'Jump')).toBe(true);
    expect(atCheckin).toBe(false);
    expect(readFileSync(path.join(dir, 'cloaked.conf'), 'utf8')).toBe('*.png\n');
    // Only the cloak file: nothing to check in.
    const only = fakeCm((args) => (args[0] === 'status' ? cloakIn(dir) : ''));
    expect(await checkinTask(only.cm, dir, 'x')).toBe(false);
    expect(only.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
    expect(calls.filter((c) => c.args[0] === 'checkin')).toHaveLength(1);
  });

  it('a check-in that would carry a shared cloak file, or a merge of a branch that has one, is refused', async () => {
    const dir = tmp();
    const changed = fakeCm(() => `CH ${path.join(dir, 'cloaked.conf')} False NO_MERGES\n`);
    await expect(checkinTask(changed.cm, dir, 'x')).rejects.toThrow(/cloaked\.conf/);
    expect(changed.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
    const carried = fakeCm((args) => (args[0] === 'diff' ? '"/Main.cs"\n"/cloaked.conf"\n' : ''));
    await expect(mergeTask(carried.cm, { dir, branch: '/main/x', into: '/main', comment: 'x' })).rejects.toThrow(/cloaked\.conf/);
    expect(carried.calls.some((c) => c.args[0] === 'merge')).toBe(false);
  });

  it('a rewind updates with the cloak file in place, so no art comes', async () => {
    const dir = tmp();
    let cloaked = false;
    const { cm } = fakeCm((args) => {
      if (args[0] === 'update') cloaked = readFileSync(path.join(dir, 'cloaked.conf'), 'utf8').includes('*.png');
      if (args[0] === 'find' && args[1] === 'changeset') return '9\n';
      return args[0] === 'diff' ? 'C|"a.cs"\n' : '';
    });
    expect(await rewindTask(cm, { dir, branch: '/main/x', to: 8, codeOnly: true })).toBe('/main/x-undone-1');
    expect(cloaked).toBe(true);
  });

  it('a rewind is refused once the task landed, or when anyone merged a later changeset of it', async () => {
    const landed = fakeCm((args) => (args[0] === 'find' ? '9\n' : ''));
    await expect(rewindTask(landed.cm, { dir: '/p/t', branch: '/main/x', to: 8 })).rejects.toThrow(/merged already/);
    const theirs = fakeCm((args) => (args[1] === 'merge' ? '10#br:/main/x\n' : args[0] === 'find' ? '9\n10\n' : args[0] === 'diff' ? 'C|"a.cs"\n' : ''));
    await expect(rewindTask(theirs.cm, { dir: '/p/t', branch: '/main/x', to: 8 })).rejects.toThrow(/merged already/);
    expect(theirs.calls.some((c) => c.args[0] === 'checkin' || c.args[0] === 'changeset')).toBe(false);
    // A merge into it from its parent isn't its work going out.
    const parent = fakeCm((args) => (args[1] === 'merge' ? '10#br:/main\n' : args[0] === 'find' ? '9\n' : args[0] === 'diff' ? 'C|"a.cs"\n' : ''));
    expect(await rewindTask(parent.cm, { dir: '/p/t', branch: '/main/x', to: 8 })).toBe('/main/x-undone-1');
  });
});

describe('checking in named main-folder paths', () => {
  it('brings the newer changesets first when cm wants them, and never past a file changed on both sides', async () => {
    const root = tmp();
    const behind = (incoming: string) => {
      let tries = 0;
      return fakeCm((args) => {
        if (args[0] === 'status') return args.includes('--header') ? '/main@game@example.com (cs:58 - head:59)' : `CH ${path.join(root, 'board', 'c1.md')} False NO_MERGES`;
        if (args[0] === 'find') return '59\n';
        if (args[0] === 'diff') return incoming;
        if (args[0] === 'checkin') {
          if (tries++ === 0) throw new Error("A merge is needed from changeset 'cs:59' to changeset 'cs:58' in order to checkin.");
          return "Created changeset cs:60@br:/main@game@example.com (mount:'/')";
        }
        return '';
      });
    };
    const clear = behind('src/Game.cs\n');
    expect((await checkinMainPaths(clear.cm, root, ['board/c1.md'], 'x')).changeset).toBe(60);
    expect(clear.calls.map((c) => c.args[0]).filter((a) => a === 'checkin' || a === 'update')).toEqual(['checkin', 'update', 'checkin']);
    const clash = behind('board/c1.md\n');
    await expect(checkinMainPaths(clash.cm, root, ['board/c1.md'], 'x')).rejects.toThrow(/before this check-in.*board\/c1\.md/s);
    expect(clash.calls.some((c) => c.args[0] === 'update')).toBe(false);
  });

  it('checks in only the named paths that are pending, and leaves the rest', async () => {
    const root = tmp();
    const { cm, calls } = fakeCm((args) =>
      args[0] === 'status'
        ? [`CH ${path.join(root, 'board', 'cards', 'c1.md')} False NO_MERGES`, `PR ${path.join(root, 'board', 'cards', 'c2.md')} False NO_MERGES`, `CH ${path.join(root, 'src', 'Game.cs')} False NO_MERGES`].join('\n')
        : args[0] === 'checkin' ? 'Created changeset cs:42@br:/main@game@example.com (mount:\'/\')' : '',
    );
    const done = await checkinMainPaths(cm, root, ['board/cards/', 'notes/none.md'], 'Before BOB-1');
    expect(done.checkedIn).toEqual(['board/cards/c1.md', 'board/cards/c2.md']);
    expect(done.changeset).toBe(42);
    const checkin = calls.find((c) => c.args[0] === 'checkin')!;
    expect(checkin.input?.split('\n')).toEqual([path.join(root, 'board', 'cards', 'c1.md'), path.join(root, 'board', 'cards', 'c2.md')]);
    // Nothing named is pending: no check-in at all.
    const none = fakeCm((args) => (args[0] === 'status' ? `CH ${path.join(root, 'src', 'Game.cs')} False NO_MERGES` : ''));
    expect((await checkinMainPaths(none.cm, root, ['board/c1.md'], 'x')).checkedIn).toEqual([]);
    expect(none.calls.some((c) => c.args[0] === 'checkin')).toBe(false);
  });

  it('matches a move by its old path and any case, and never takes a cloak file', async () => {
    const root = tmp();
    const { cm, calls } = fakeCm((args) =>
      args[0] === 'status' ? [`MV 100% ${path.join(root, 'board', 'old.md')} ${path.join(root, 'board', 'done', 'old.md')} False NO_MERGES`, `CH ${path.join(root, 'Cards', 'C1.md')} False NO_MERGES`, `CH ${path.join(root, 'cloaked.conf')} False NO_MERGES`].join('\n') : '',
    );
    expect((await checkinMainPaths(cm, root, ['board/old.md', 'cards/c1.md'], 'x')).checkedIn).toEqual(['board/done/old.md', 'Cards/C1.md']);
    expect(calls.find((c) => c.args[0] === 'checkin')!.input).not.toContain('cloaked.conf');
  });

  it('refuses a path outside the main folder before asking cm anything', async () => {
    for (const bad of ['../other/x.md', '/etc/x', 'C:/x.md', '.plastic/x', '.Beluga/x', 'cloaked.conf', '']) {
      const { cm, calls } = fakeCm(() => '');
      await expect(checkinMainPaths(cm, '/p/root', [bad], 'x')).rejects.toThrow(/Not a path inside|cloaked\.conf/);
      expect(calls).toHaveLength(0);
    }
  });
});

describe('leftovers and older Beluga', () => {
  it('a removed project’s review workspace is unregistered and its folder deleted', async () => {
    const dir = path.join(tmp(), 'game-1a2b3c4d');
    mkdirSync(path.join(dir, '.plastic'), { recursive: true });
    const { cm, calls } = fakeCm(() => '');
    await dropReviewWorkspace(dir, cm);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['workspace delete']);
    expect(existsSync(dir)).toBe(false);
  });

  it('a fork pack this Beluga can’t read says to update Beluga', async () => {
    const base = tmp();
    const src = path.join(base, 'src');
    mkdirSync(src);
    // A newer Beluga's pack: no commit, and a start this one doesn't know.
    writeFileSync(path.join(src, 'meta.json'), JSON.stringify({ v: 1, id: 'f1', name: 'x', branch: '/main/x', changed: 0, scratch: 0, perforce: { cl: 3 } }));
    const { execFileSync } = await import('node:child_process');
    execFileSync(tarCommand(), ['-czf', path.join(base, 'fork.tgz'), '-C', src, 'meta.json']);
    await expect(unpackFork(readFileSync(path.join(base, 'fork.tgz')), path.join(base, 'out'))).rejects.toThrow(FORK_UNREADABLE);
  });
});

describe('cm on a Windows console that is not UTF-8 (B2-102)', () => {
  it('an argument with a line break goes to cm directly: cmd cannot carry one', () => {
    expect(utf8ConsoleLine('cm', ['checkin', '-c=one\ntwo'])).toBeUndefined();
    expect(utf8ConsoleLine('cm', ['status'])).toContain('chcp 65001');
  });

  it.runIf(process.platform === 'win32')('carries every argument as it is through the UTF-8 console: spaces, quotes, %, & and letters outside ASCII, and stdin too', async () => {
    const args = ['hash#at@percent%.gd', 'a "q" b', 'ağaç şekli çöl.gd', '100%PATH%', 'x&y|z^w<v>', 'ends\\', '(paren) !bang; star* q?'];
    const echo = "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>process.stdout.write(JSON.stringify({a:process.argv.slice(1),i})))";
    const out = JSON.parse(await cmRunner(process.execPath, ['-e', echo], true)(process.cwd(), args, 'yeni şey.gd\n'));
    expect(out).toEqual({ a: args, i: 'yeni şey.gd\n' });
  });
});

describe('cm in a folder reached through a junction (B2-102)', () => {
  it('runs the call again from the real folder when cm says it is not inside a workspace, and only then', async () => {
    const seen: string[] = [];
    const cm = inRealFolder(
      async (cwd, args) => {
        seen.push(`${cwd} ${args[0]}`);
        if (cwd === 'link' && args[0] === 'branch') throw new Error("Can't find repository for object 'br:/main/x'. The command has to either include a full object specification or be run inside a workspace.");
        if (args[0] === 'checkin') throw new Error('A merge is needed');
        return `ok in ${cwd}`;
      },
      (dir) => (dir === 'link' ? 'real' : dir),
    );
    expect(await cm('link', ['status'])).toBe('ok in link');
    expect(await cm('link', ['branch', 'create', 'br:/main/x'])).toBe('ok in real');
    await expect(cm('link', ['checkin'])).rejects.toThrow('A merge is needed');
    expect(seen).toEqual(['link status', 'link branch', 'real branch', 'link checkin']);
  });
});
