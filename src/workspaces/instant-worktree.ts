import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { cloneEntries, leaveOut } from './clone-tree.js';
import { fromGit, git, tryGit } from './git.js';
import { adoptIndex, statUnder } from './index-stat.js';
import { PROJECT_DIR } from '../shared/scratch-dir.js';

/**
 * A worktree made as an instant copy (BLG-1051): git sets up the worktree without writing a file,
 * the folder it copies (the main folder, or the worktree being forked) is cloned into it
 * copy-on-write, and that folder's index is taken over with each file's stat made the copy's own
 * (index-stat.ts), so git trusts every unchanged file instead of reading it again. Then it is
 * brought to its base: only files that differ there are written, and what was uncommitted in the
 * main folder is dropped. A `clean` copy (BLG-1066) then drops what git ignores too, so it starts
 * exactly as a full checkout would (folders that are all ignored aren't even copied); otherwise the
 * caches stay. A fork (`exact`) keeps it all.
 *
 * Never half made: anything that goes wrong before the worktree is whole takes it away again and
 * says why, so the caller makes a full copy instead.
 */

const LONG = 30 * 60_000;
/** Caches inside node_modules that name the folder they were made in (as setup-clone.ts drops). */
const NODE_CACHES = ['.cache', '.vite', '.vitest'];

export interface InstantOptions {
  /** The repository (its main folder). */
  readonly repo: string;
  /** The new worktree's folder. */
  readonly dir: string;
  /** What follows `git worktree add --no-checkout` (["-b", branch, dir, base], or [dir, branch]). */
  readonly add: readonly string[];
  /** The branch `add` makes, to delete again if the copy is given up. */
  readonly newBranch?: string;
  /** The folder copied. */
  readonly source: string;
  /** Keep the source as it is (a fork): its index, its uncommitted and untracked files. */
  readonly exact: boolean;
  /** Start as clean as a full checkout: nothing git ignores (not with `exact`). */
  readonly clean?: boolean;
}

export type InstantResult = { readonly made: true; readonly files: number; readonly adopted: number } | { readonly made: false; readonly why: string };

const abs = (cwd: string, p: string): string => path.resolve(cwd, fromGit(p.trim()));

/**
 * What of the source is copied: everything but git's own folder, Beluga's, and Plastic's: a
 * copy of `.plastic` would be the main folder's Plastic workspace again, and `cm` run in the copy
 * would change that workspace. A worktree's changes reach Plastic through main (`cm checkin`).
 */
const NOT_COPIED = new Set(['.git', PROJECT_DIR, '.plastic']);
const entriesOf = (source: string): string[] => readdirSync(source).filter((n) => !NOT_COPIED.has(n));

const isFolder = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Of these paths (folders end in "/", so patterns like Library/ match them), the ones git ignores,
 * without their slash. On the command line, a line each (-z only works with --stdin): a name git
 * has to quote never matches, so it's taken as not ignored. None ignored is exit code 1 (undefined).
 */
async function checkIgnored(source: string, asked: readonly string[]): Promise<string[]> {
  if (!asked.length) return [];
  const listed = (await tryGit(source, ['check-ignore', '--', ...asked])) ?? '';
  return listed
    .split('\n')
    .filter(Boolean)
    .map((e) => e.replace(/\/$/, ''));
}

/** Of `entries`, the ones git ignores whole with nothing tracked in them: a clean copy doesn't take them at all. */
async function ignoredWhole(source: string, entries: readonly string[]): Promise<Set<string>> {
  const ignored = await checkIgnored(
    source,
    entries.map((e) => (isFolder(path.join(source, e)) ? `${e}/` : e)),
  );
  const out = new Set<string>();
  for (const name of ignored) {
    // Something tracked inside (added with --force): copied, and its ignored files dropped after.
    const tracked = await tryGit(source, ['ls-files', '-z', '--', name]);
    if (tracked === '') out.add(name);
  }
  return out;
}

/** node_modules folders at the top and one level down (a workspace's packages). */
function nodeModules(dir: string): string[] {
  const out: string[] = [];
  const list = (d: string): string[] => {
    try {
      return readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules')
        .map((e) => e.name);
    } catch {
      return [];
    }
  };
  // Only a real folder: through a symlinked node_modules its caches would be another folder's (a shared store's, another checkout's).
  const at = (d: string): void => {
    if (isRealFolder(path.join(d, 'node_modules'))) out.push(path.join(d, 'node_modules'));
  };
  at(dir);
  for (const a of list(dir)) {
    at(path.join(dir, a));
    for (const b of list(path.join(dir, a))) at(path.join(dir, a, b));
  }
  return out;
}

const isRealFolder = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

const untracked = async (source: string, rel: string): Promise<boolean> => (await tryGit(source, ['ls-files', '-z', '--', `:(literal)${rel}/`])) === '';

/**
 * Of these checkouts nested in the source (relative folders), the ones git ignores with nothing
 * tracked in them: where tools keep checkouts of their own (Claude Code's `.claude/worktrees`, a
 * `.worktrees` folder…). Another task's files, never this one's: cloned along, each stays shared
 * with its original only until that one is deleted, then holds its own gigabytes (node_modules,
 * builds). Found by shape, so a tool with a new folder name needs nothing here. One that's only
 * untracked stays (a fork carries untracked files; a new task's `git clean` takes it).
 */
async function otherCheckouts(source: string, rels: readonly string[]): Promise<Set<string>> {
  const ignored = await checkIgnored(
    source,
    rels.map((r) => `${r}/`),
  );
  const out = new Set<string>();
  for (const rel of ignored) if (await untracked(source, rel)) out.add(rel);
  return out;
}

/**
 * Drop from the copy what mustn't come along (clone-tree.ts leaveOut: never a folder with tracked
 * files in it, which a fork would then lose), caches in node_modules that name the main folder,
 * other tools' checkouts (otherCheckouts), and the `.git` files of other worktrees nested in it
 * that point outside the copy (git run in one would change the other checkout's index and HEAD).
 */
async function tidy(source: string, dir: string): Promise<void> {
  const left: string[] = [];
  for (const rel of leaveOut(source)) if (await untracked(source, rel)) left.push(rel);
  const links = nestedLinks(dir);
  const checkouts = links.map((link) => path.relative(dir, path.dirname(link)).split(path.sep).join('/'));
  const others = await otherCheckouts(source, checkouts);
  const unhooked = links.filter((_, i) => !others.has(checkouts[i]!));
  const gone = [...[...left, ...others].map((rel) => path.join(dir, ...rel.split('/'))), ...nodeModules(dir).flatMap((nm) => NODE_CACHES.map((c) => path.join(nm, c))), ...unhooked];
  await Promise.all(gone.map((p) => rm(p, { recursive: true, force: true }).catch(() => undefined)));
}

/** `.git` files (not folders) below the copy's top, down to 4 folders, whose gitdir is outside it. */
function nestedLinks(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, depth: number): void => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(at, e.name);
      if (e.name === '.git' && e.isFile() && at !== dir) {
        const gitdir = /^gitdir:\s*(.+)$/m.exec(readText(p))?.[1]?.trim();
        if (gitdir && !path.resolve(at, gitdir).startsWith(dir + path.sep)) out.push(p);
      } else if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  return out;
}

const readText = (p: string): string => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

/** Take the source's index over for the copy; false when it had to be built again from HEAD. */
/** Thrown when an exact copy can't have its source's index (it would lose what's staged or skipped): the copy is given up. */
class NotExact extends Error {}

async function takeIndex(dir: string, index: Buffer, writtenNs: bigint, hashLen: 20 | 32, exact: boolean): Promise<{ adopted: number; files: number } | undefined> {
  const target = abs(dir, await git(dir, ['rev-parse', '--git-path', 'index']));
  // A new task starts as a checkout would: no assume-unchanged marks of the main folder's.
  const result = await adoptIndex(index, { hashLen, writtenNs, stat: statUnder(dir), clearAssumed: !exact, pause: () => new Promise((r) => setImmediate(r)) });
  if ('cant' in result) {
    if (exact) throw new NotExact(`its index can’t be copied as it is (${result.cant})`);
    await git(dir, ['read-tree', 'HEAD'], LONG);
    return undefined;
  }
  const tmp = `${target}.beluga-${process.pid}`;
  writeFileSync(tmp, result.index);
  renameSync(tmp, target);
  return { adopted: result.adopted, files: result.entries };
}

/** Make the worktree as an instant copy, or say why not (nothing left behind then). */
export async function addInstantWorktree(o: InstantOptions): Promise<InstantResult> {
  let index: Buffer;
  let writtenNs: bigint;
  let hashLen: 20 | 32;
  let entries: string[];
  try {
    const sourceIndex = abs(o.source, await git(o.source, ['rev-parse', '--git-path', 'index']));
    if (!existsSync(sourceIndex)) return { made: false, why: 'the folder it copies has no index' };
    hashLen = (await tryGit(o.source, ['rev-parse', '--show-object-format']))?.trim() === 'sha256' ? 32 : 20;
    // Read before the copy: a file changed after this is one git will look at again, as it should.
    writtenNs = statSync(sourceIndex, { bigint: true }).mtimeNs;
    index = readFileSync(sourceIndex);
    const all = entriesOf(o.source);
    const skipped = o.clean && !o.exact ? await ignoredWhole(o.source, all) : new Set<string>();
    entries = all.filter((e) => !skipped.has(e));
  } catch (err) {
    return { made: false, why: err instanceof Error ? err.message : String(err) };
  }

  await git(o.repo, ['worktree', 'add', '--no-checkout', ...o.add]);
  const giveUp = async (why: string): Promise<InstantResult> => {
    await git(o.repo, ['worktree', 'remove', '--force', o.dir]).catch(() => undefined);
    await rm(o.dir, { recursive: true, force: true }).catch(() => undefined);
    await git(o.repo, ['worktree', 'prune']).catch(() => undefined);
    if (o.newBranch) await git(o.repo, ['branch', '-D', o.newBranch]).catch(() => undefined);
    return { made: false, why };
  };
  try {
    const cloned = await cloneEntries(o.source, o.dir, entries);
    if (!cloned.ok) return await giveUp(cloned.error ?? 'the copy failed');
    await tidy(o.source, o.dir);
    const taken = await takeIndex(o.dir, index, writtenNs, hashLen, o.exact);
    if (!o.exact) {
      // To its base: only what differs is written; the main folder's uncommitted and untracked work goes.
      await git(o.dir, ['reset', '--hard', '--quiet'], LONG);
      // Clean: what git ignores goes too (-x), nested repositories as well (-ff), as a checkout has none.
      await git(o.dir, o.clean ? ['clean', '-ffdx', '--quiet'] : ['clean', '-fd', '--quiet'], LONG);
    }
    return { made: true, files: taken?.files ?? 0, adopted: taken?.adopted ?? 0 };
  } catch (err) {
    return giveUp(err instanceof Error ? err.message : String(err));
  }
}
