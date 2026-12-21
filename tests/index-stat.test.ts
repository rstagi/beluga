import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adoptIndex, indexTotals, statUnder } from '../src/workspaces/index-stat.js';

/**
 * BLG-1051: a copy of a checkout takes its index over, made its own, so git trusts every file it
 * already knew instead of reading it again. Real git, plain copies (cp -p keeps modification times
 * to the nanosecond), every index format git writes.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
/**
 * cp -R -P -p. Windows has no cp, and there a plain copy (CopyFileW) keeps a file's time to the 100 ns
 * already; preserveTimestamps would set it again through utimes, rounded.
 */
const copy = (from: string, to: string): void => {
  if (process.platform === 'win32') cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  else execFileSync('cp', ['-R', '-P', '-p', from, to]);
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repo whose .bin files go through a clean filter that counts its runs (each one is git reading a file). */
function repo(init: readonly string[] = []): { root: string; log: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'index-stat-')));
  dirs.push(base);
  const root = path.join(base, 'main');
  const log = path.join(base, 'filter.log');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main', ...init);
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 'T');
  git(root, 'config', 'filter.count.clean', `sh -c 'printf x >> "${log}"; cat'`);
  writeFileSync(path.join(root, '.gitattributes'), '*.bin filter=count\n');
  mkdirSync(path.join(root, 'art', 'deep'), { recursive: true });
  for (let i = 0; i < 40; i++) writeFileSync(path.join(root, 'art', i % 2 ? 'deep' : '', `t${i}.bin`), `texture ${i}\n`.repeat(50));
  writeFileSync(path.join(root, 'README.md'), '# game\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'assets');
  return { root, log };
}

const runs = (log: string): number => (existsSync(log) ? readFileSync(log, 'utf8').length : 0);

/** A worktree with no files, the main folder's files copied in, and the index taken over. */
async function copyOf(root: string, hashLen: 20 | 32 = 20) {
  const dir = path.join(path.dirname(root), `copy-${dirs.length}-${Math.random().toString(36).slice(2, 6)}`);
  git(root, 'worktree', 'add', '-q', '--no-checkout', '-b', path.basename(dir), dir, 'HEAD');
  // The index git just wrote is newer than the files: wait so the copy's files aren't "racily clean".
  const indexFile = path.join(root, git(root, 'rev-parse', '--git-path', 'index').trim());
  const index = readFileSync(indexFile);
  const writtenNs = statSync(indexFile, { bigint: true }).mtimeNs;
  for (const e of readdirSync(root).filter((n) => n !== '.git')) copy(path.join(root, e), path.join(dir, e));
  const result = await adoptIndex(index, { hashLen, writtenNs, stat: statUnder(dir) });
  return { dir, result };
}

const install = (dir: string, index: Buffer): void => writeFileSync(path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index').trim()), index);

/** Files written now share the index's second: step past it so they count as older than the index. */
const settle = async (root: string): Promise<void> => {
  await new Promise((r) => setTimeout(r, 1100));
  git(root, 'update-index', '--refresh');
  git(root, 'status', '--porcelain');
};

describe('adoptIndex', () => {
  it('makes a copy clean at once, without git reading a single file again', async () => {
    const { root, log } = repo();
    await settle(root);
    const before = runs(log);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    expect(result.entries).toBe(42);
    expect(result.adopted).toBe(42);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    git(dir, 'diff', '--quiet');
    expect(runs(log)).toBe(before);
    // git can read it whole: every path and object as in the main folder.
    expect(git(dir, 'ls-files', '--stage')).toBe(git(root, 'ls-files', '--stage'));
  });

  it('still sees a file changed in the copy', async () => {
    const { root } = repo();
    await settle(root);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    writeFileSync(path.join(dir, 'README.md'), '# changed\n');
    expect(git(dir, 'status', '--porcelain').trim()).toBe('M README.md');
  });

  it('leaves to git a file the main folder changed after its index was written', async () => {
    const { root, log } = repo();
    await settle(root);
    writeFileSync(path.join(root, 'art', 't0.bin'), 'edited after the index\n');
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    expect(result.adopted).toBe(41);
    install(dir, result.index);
    const before = runs(log);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('M art/t0.bin');
    // Only that one file is ever read again (its new size already says it changed).
    expect(runs(log) - before).toBeLessThanOrEqual(1);
  });

  it('marks files changed in the second the index was written for git to check', async () => {
    const { root } = repo();
    // No settle: the files and the index share their second.
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('reads and writes index version 4 (paths stored against the one before)', async () => {
    const { root, log } = repo();
    git(root, 'update-index', '--index-version', '4');
    await settle(root);
    const before = runs(log);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    expect(result.adopted).toBe(42);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(runs(log)).toBe(before);
  });

  it('works in a SHA-256 repository', async () => {
    const { root, log } = repo(['--object-format=sha256']);
    await settle(root);
    const before = runs(log);
    const { dir, result } = await copyOf(root, 32);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(runs(log)).toBe(before);
  });

  it('keeps an index written without its checksum (index.skipHash) without one', async () => {
    const { root } = repo();
    git(root, 'config', 'index.skipHash', 'true');
    git(root, 'update-index', '--really-refresh');
    writeFileSync(path.join(root, 'new.txt'), 'n\n');
    git(root, 'add', 'new.txt');
    await settle(root);
    // Git before 2.40 has no index.skipHash and still writes the checksum: then it stays too.
    const unhashed = readFileSync(path.join(root, '.git', 'index')).subarray(-20).every((b) => b === 0);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    expect(result.index.subarray(-20).every((b) => b === 0)).toBe(unhashed);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('A  new.txt');
  });

  it('clears the main folder’s assume-unchanged marks for a new copy, so an edit there shows (a fork keeps them)', async () => {
    const { root } = repo();
    git(root, 'update-index', '--assume-unchanged', 'README.md');
    await settle(root);
    const indexFile = path.join(root, '.git', 'index');
    const kept = await copyOf(root);
    if ('cant' in kept.result) throw new Error(kept.result.cant);
    install(kept.dir, kept.result.index);
    expect(git(kept.dir, 'ls-files', '-v', 'README.md').trim()).toBe('h README.md');
    const dir = path.join(path.dirname(root), 'cleared');
    git(root, 'worktree', 'add', '-q', '--no-checkout', '-b', 'cleared', dir, 'HEAD');
    for (const e of readdirSync(root).filter((n) => n !== '.git')) copy(path.join(root, e), path.join(dir, e));
    const cleared = await adoptIndex(readFileSync(indexFile), { hashLen: 20, writtenNs: statSync(indexFile, { bigint: true }).mtimeNs, stat: statUnder(dir), clearAssumed: true });
    if ('cant' in cleared) throw new Error(cleared.cant);
    install(dir, cleared.index);
    expect(git(dir, 'ls-files', '-v', 'README.md').trim()).toBe('H README.md');
    writeFileSync(path.join(dir, 'README.md'), '# edited\n');
    expect(git(dir, 'status', '--porcelain').trim()).toBe('M README.md');
  });

  it('keeps what was staged in the main folder', async () => {
    const { root } = repo();
    writeFileSync(path.join(root, 'README.md'), '# staged\n');
    git(root, 'add', 'README.md');
    await settle(root);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('M  README.md');
  });

  it("won't take over a split index, or one that leaves files out of the checkout", async () => {
    const split = repo();
    git(split.root, 'update-index', '--split-index');
    const a = await copyOf(split.root);
    expect(a.result).toEqual({ cant: 'a split index' });

    const sparse = repo();
    git(sparse.root, 'sparse-checkout', 'set', '--no-cone', '/README.md');
    const b = await copyOf(sparse.root);
    expect(b.result).toEqual({ cant: 'files left out of the checkout' });
  });

  it('says so for what is no index', async () => {
    expect(await adoptIndex(Buffer.from('not an index at all, not at all'), { hashLen: 20, writtenNs: 0n, stat: () => undefined })).toEqual({ cant: 'not a git index' });
    const { root } = repo();
    const index = readFileSync(path.join(root, '.git', 'index'));
    const broken = Buffer.from(index);
    broken[20] = (broken[20] ?? 0) ^ 0xff;
    expect(await adoptIndex(broken, { hashLen: 20, writtenNs: 0n, stat: () => undefined })).toEqual({ cant: 'an index whose checksum is off' });
    expect(await adoptIndex(index.subarray(0, 60), { hashLen: 20, writtenNs: 0n, stat: () => undefined })).toMatchObject({ cant: expect.any(String) });
  });
});

describe('indexTotals', () => {
  it('counts the files git tracks and their size as checked out', () => {
    const { root } = repo();
    const totals = indexTotals(readFileSync(path.join(root, '.git', 'index')), 20);
    const bytes = 40 * 'texture 10\n'.repeat(50).length;
    expect(totals?.files).toBe(42);
    // Within a few bytes per file (t0…t9 are one digit shorter).
    expect(Math.abs((totals?.bytes ?? 0) - bytes)).toBeLessThan(1000);
    expect(indexTotals(Buffer.from('nope'), 20)).toBeUndefined();
  });
});
