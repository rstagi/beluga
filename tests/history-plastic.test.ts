import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GIT_API } from '../src/ipc/git-api.js';
import { GIT_HANDLERS } from '../src/ipc/git-handlers.js';
import type { Session } from '../src/core/session.js';
import { MAX_FILE_DIFF_BYTES } from '../src/workspaces/history.js';
import { changesetBranch, plasticCommit, plasticLog } from '../src/workspaces/history-plastic.js';
import { createTask } from '../src/workspaces/plastic-tasks.js';
import { CM_TOO_MUCH, withPatchTool } from '../src/workspaces/plastic.js';
import { fakeCm, verb } from './fake-cm.js';

/** History on a Plastic project: changesets from a fake cm that answers as cm 11 does. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-history-plastic-'));
  dirs.push(d);
  return d;
};

const REP = 'Cloud Repositories/game@team@example.com';
const END = '~~cs-end~~';
const row = (id: number, branch: string, owner: string, comment: string): string => `${id}#2026-12-06T10:52:0${id % 10}#${owner}#${branch}#${id - 1}#${comment}${END}\n`;
const at = { dir: 'w', root: 'w' };

describe('Plastic history', () => {
  it('parses a page with a two-line comment and one with the separator in it', async () => {
    const { cm } = fakeCm(() => row(7, '/main/dev', 'ana@example.com', 'fix: a#b in the HUD') + row(6, '/main/dev', 'ana@example.com', 'dev first line\ndev second line') + row(5, '/main', 'bo@example.com', 'start'));
    const page = await plasticLog(cm, at, { branch: 'all' });
    expect(page.commits.map((c) => [c.hash, c.short, c.subject, c.body, c.parents])).toEqual([
      ['7', 'cs:7', 'fix: a#b in the HUD', undefined, ['6']],
      ['6', 'cs:6', 'dev first line', 'dev second line', ['5']],
      ['5', 'cs:5', 'start', undefined, ['4']],
    ]);
    // Each branch's newest changeset carries its pill.
    expect(page.commits.map((c) => c.refs.map((r) => r.name))).toEqual([['/main/dev'], [], ['/main']]);
    expect(page.commits[0]!.author).toEqual({ name: 'ana@example.com', email: 'ana@example.com' });
  });

  it('asks for the next page at its offset, and "all" has no where', async () => {
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? `/main/dev@${REP} (cs:7 - head)\n` : row(9, '/main/dev', 'a', 'x') + row(8, '/main/dev', 'a', 'y') + row(7, '/main/dev', 'a', 'z')));
    const first = await plasticLog(cm, at, { branch: 'current', limit: 2 });
    expect(first.next).toBe('2');
    await plasticLog(cm, at, { branch: 'current', limit: 2, before: first.next! });
    await plasticLog(cm, at, { branch: 'all', limit: 2 });
    const queries = calls.filter((c) => c.args[0] === 'find').map((c) => c.args[2]);
    expect(queries).toEqual(["where branch='/main/dev' order by changesetid desc limit 3 offset 0", "where branch='/main/dev' order by changesetid desc limit 3 offset 2", 'order by changesetid desc limit 3 offset 0']);
  });

  it('matches the author filter on part of a name, any case', async () => {
    const { cm } = fakeCm(() => row(3, '/main', 'Ana.Lee@example.com', 'a') + row(2, '/main', 'bo@example.com', 'b'));
    const page = await plasticLog(cm, at, { author: 'ANA.l' });
    expect(page.commits.map((c) => c.hash)).toEqual(['3']);
  });

  it('joins a changeset’s files with the patch’s counts; a binary is marked and a huge diff truncates', async () => {
    const big = `+${'y'.repeat(MAX_FILE_DIFF_BYTES)}\n`;
    const patch = [
      'diff -rauN --binary a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n l1\n-l2\n+l3\n+l4\n',
      'diff -rauN --binary a/big.bin b/big.bin\n--- a/big.bin\n+++ b/big.bin\n@@ -1,1 +1,1 @@\n-\u0000\u0001\n+\u0000\u0002\n',
      `diff -rauN --binary a/gen.cs b/gen.cs\n--- a/gen.cs\n+++ b/gen.cs\n@@ -0,0 +1,1 @@\n${big}`,
    ].join('');
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'find') return row(8, '/main/dev/t1', 'ana@example.com', 'change a and the art');
      if (args[0] === 'diff') return 'C|"a.txt"\r\nC|"big.bin"\r\nA|"gen.cs"\r\n';
      return patch;
    });
    const detail = await plasticCommit(cm, 'w', '8');
    expect(detail.files.map((f) => [f.path, f.state, f.added, f.removed, Boolean(f.binary), Boolean(f.diff)])).toEqual([
      ['a.txt', 'modified', 2, 1, false, true],
      ['big.bin', 'modified', 0, 0, true, false],
      ['gen.cs', 'added', 1, 0, false, false],
    ]);
    expect(detail.truncated).toBe(true);
    expect(detail.against).toBe('7');
    // One spec, no path: cm diff never opens its window.
    expect(calls.find((c) => c.args[0] === 'diff')!.args).toEqual(['diff', 'cs:8', '--format={status}|{path}']);
  });

  it('a changeset whose patch is over cm’s cap still lists its files, with no diffs', async () => {
    const { cm } = fakeCm((args) => {
      if (args[0] === 'find') return row(8, '/main/dev/t1', 'ana@example.com', 'a huge texture');
      if (args[0] === 'diff') return 'C|"a.txt"\r\nA|"Art/huge.psd"\r\n';
      throw new Error(CM_TOO_MUCH);
    });
    const detail = await plasticCommit(cm, 'w', '8');
    expect(detail.files.map((f) => [f.path, Boolean(f.diff)])).toEqual([['a.txt', false], ['Art/huge.psd', false]]);
    expect(detail.truncated).toBe(true);
  });

  it('refuses a branch name with a quote before cm runs', async () => {
    const { cm, calls } = fakeCm(() => '');
    await expect(plasticLog(cm, at, { branch: "/main' or '1'='1" })).rejects.toThrow(/no branch called/);
    expect(calls).toEqual([]);
  });

  it('starts a task from a changeset: branch create at it, then the workspace, then the switch', async () => {
    const base = tmp();
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'find') return row(6, '/main/dev', 'ana@example.com', 'dev');
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      return '';
    });
    const branch = await changesetBranch(cm, base, '6');
    await createTask(cm, { root: base, dir: path.join(base, 'task'), name: 'beluga-from-cs6', title: 'from cs6', workspace: 'w1', codeOnly: false, from: { base: branch, baseCs: 6, rep: REP, cs: 6 } });
    expect(calls.map((c) => verb(c))).toEqual(['find changeset', 'branch create', 'workspace create', 'switch br:/main/dev/beluga-from-cs6']);
    expect(calls[1]!.args).toContain('--changeset=cs:6');
  });

  it('leaves a git project’s history to git, and the API takes a changeset number', async () => {
    const { cm, calls } = fakeCm(() => '');
    const manager = { cm, list: [], plasticHistoryAt: () => undefined, historyDir: () => tmp() };
    const s = { workspaces: { manager } } as unknown as Session;
    expect(await GIT_HANDLERS['git.log'](s, 'p', {})).toEqual({ commits: [] });
    expect(calls).toEqual([]);
    const hash = GIT_API['git.commit'].args;
    expect(hash.safeParse(['p', '12']).success).toBe(true);
    expect(hash.safeParse(['p', 'a1b2c3d']).success).toBe(true);
    expect(hash.safeParse(['p', 'cs:12']).success).toBe(false);
  });

  it('gives cm patch a diff tool when it makes a patch and names none', () => {
    const tool = path.join('Git', 'usr', 'bin', 'diff.exe');
    expect(withPatchTool(['patch', 'cs:8'], tool)).toEqual(['patch', 'cs:8', `--tool=${tool}`]);
    expect(withPatchTool(['patch', '--apply', 'x.patch'], tool)).toEqual(['patch', '--apply', 'x.patch']);
    expect(withPatchTool(['patch', 'cs:8', '--tool=d'], tool)).toEqual(['patch', 'cs:8', '--tool=d']);
    expect(withPatchTool(['diff', 'cs:8'], tool)).toEqual(['diff', 'cs:8']);
    expect(withPatchTool(['patch', 'cs:8'], undefined)).toEqual(['patch', 'cs:8']);
  });
});
