import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tarCommand } from '../src/shared/tar.js';
import { pack, unpackKeeping } from '../src/workspaces/archive-git.js';

/** B2-97: archives work on Windows whichever tar is first on PATH (Git Bash puts GNU tar there, which reads C:\ as a host). */

describe('the tar Beluga runs', () => {
  it('is the PATH tar off Windows, and Windows’ own tar.exe by full path on it', () => {
    expect(tarCommand('darwin', {}, () => true)).toBe('tar');
    expect(tarCommand('linux', {}, () => true)).toBe('tar');
    expect(tarCommand('win32', { SystemRoot: 'D:\\Win' }, () => true)).toBe('D:\\Win\\System32\\tar.exe');
    expect(tarCommand('win32', { SystemRoot: 'D:\\Win' }, () => false)).toBe('tar');
  });
});

const GNU_TAR_DIR = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

// Windows' own bsdtar crashed on this name, so an archive of a worktree with Playwright results failed.
describe('a kept file named outside the ANSI code page', () => {
  it('packs and unpacks', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'tar-utf8-'));
    dirs.push(base);
    const from = path.join(base, 'from');
    mkdirSync(path.join(from, 'results', 'by-⌘-key'), { recursive: true });
    writeFileSync(path.join(from, 'results', 'by-⌘-key', 'a.txt'), 'kept');
    const file = await pack(from, ['results/'], path.join(base, 'kept.tar'));
    const to = path.join(base, 'to');
    mkdirSync(to);
    await unpackKeeping(file, to);
    expect(readFileSync(path.join(to, 'results', 'by-⌘-key', 'a.txt'), 'utf8')).toBe('kept');
  });
});

// Skipped where Git for Windows' GNU tar isn't installed (every system but Windows with Git).
describe.skipIf(process.platform !== 'win32' || !existsSync(path.join(GNU_TAR_DIR, 'tar.exe')))('with GNU tar first on PATH (Git Bash)', () => {
  it('packs and unpacks a folder by its C:\\ path', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'tar-gnu-'));
    dirs.push(base);
    const from = path.join(base, 'from');
    mkdirSync(path.join(from, 'sub'), { recursive: true });
    writeFileSync(path.join(from, 'sub', 'a.txt'), 'kept');
    const was = process.env.PATH;
    process.env.PATH = `${GNU_TAR_DIR}${path.delimiter}${was ?? ''}`;
    try {
      const file = await pack(from, ['sub/'], path.join(base, 'kept.tar'));
      const to = path.join(base, 'to');
      mkdirSync(to);
      await unpackKeeping(file, to);
      expect(readFileSync(path.join(to, 'sub', 'a.txt'), 'utf8')).toBe('kept');
    } finally {
      process.env.PATH = was;
    }
  });
});

// The app's PATH outside Git Bash has Git's cmd folder only: GNU tar must still find gzip and xz.
describe.skipIf(process.platform !== 'win32' || !existsSync(path.join(GNU_TAR_DIR, 'tar.exe')))('with only Git\'s cmd folder on PATH (the app)', () => {
  it('packs, and unpacks an archive Windows\' own tar wrote with xz', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'tar-app-'));
    dirs.push(base);
    const from = path.join(base, 'from');
    mkdirSync(path.join(from, 'sub'), { recursive: true });
    writeFileSync(path.join(from, 'sub', 'a.txt'), 'kept');
    const old = path.join(base, 'old.tar.xz');
    execFileSync(tarCommand(), ['-c', '-J', '-f', old, '-C', from, 'sub']);
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const was = process.env[key];
    process.env[key] = [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), path.join(GNU_TAR_DIR, '..', '..', 'cmd')].join(path.delimiter);
    try {
      const file = await pack(from, ['sub/'], path.join(base, 'kept.tar'));
      for (const [archive, into] of [[file, 'to'], [old, 'old']] as const) {
        mkdirSync(path.join(base, into));
        await unpackKeeping(archive, path.join(base, into));
        expect(readFileSync(path.join(base, into, 'sub', 'a.txt'), 'utf8')).toBe('kept');
      }
    } finally {
      process.env[key] = was;
    }
  });
});
