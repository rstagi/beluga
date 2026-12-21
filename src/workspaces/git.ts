import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dropGitLocalEnv } from '../core/git-env.js';
import { PROJECT_DIR } from '../shared/scratch-dir.js';
import { limiter } from './limit.js';
import { withSshRoutes } from './ssh-routes.js';
import { type Stashed, stashApply, stashDrop, stashPush } from './sync.js';

export class GitError extends Error {}

/**
 * Git's messages in English, whatever the computer's language: Beluga reads them (changes in the
 * way of an update, a branch not fully merged, why a clone or a push failed), and on a Mac set to
 * Chinese git answers in Chinese even with LANG unset. LANGUAGE too: it wins over LC_ALL. File
 * names are unaffected (that's core.quotePath).
 */
export const GIT_IN_ENGLISH = { LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en' } as const;

/**
 * Git must never ask for a password on Beluga's screen: fail instead, and say why. Built as this
 * module loads, before the daemon or the demo can drop git's own variables (an ESM import runs
 * first), so they're left out here too: started from a hook or `git rebase -x`, GIT_DIR sent every
 * worktree and commit into that repository (git-env.ts).
 */
const GIT_ENV: NodeJS.ProcessEnv = { ...process.env, ...GIT_IN_ENGLISH, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' };
dropGitLocalEnv(GIT_ENV);

/**
 * Projects whose git folder is kept outside their folder ("side git", side-git.ts): a Plastic
 * workspace gets no `.git` of its own. Keyed by root, and by its real path too (a project moved to
 * a Dev Drive keeps a junction at its old place). Every git run in such a root, or below it, gets
 * GIT_DIR and GIT_WORK_TREE (gitEnv); its worktrees need nothing, their `.git` file points there.
 */
const sideGits = new Map<string, { readonly root: string; readonly gitDir: string }>();
const caseless = process.platform === 'win32' || process.platform === 'darwin';
const keyOf = (p: string): string => (caseless ? path.resolve(p).toLowerCase() : path.resolve(p));
const realOf = (p: string): string | undefined => {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
};

/** The projects with git outside their folder, root → git folder (the store's config.gitDirs). */
export function setSideGits(dirs: Readonly<Record<string, string>>): void {
  sideGits.clear();
  for (const [root, gitDir] of Object.entries(dirs)) {
    const entry = { root: path.resolve(root), gitDir: path.resolve(gitDir) };
    sideGits.set(keyOf(root), entry);
    const real = realOf(root);
    if (real) sideGits.set(keyOf(real), entry);
  }
}

/** The side git `cwd` is in: its root or a folder below it (not one inside a repository of its own there). */
export function sideGitOf(cwd: string): { readonly root: string; readonly gitDir: string } | undefined {
  if (!sideGits.size) return undefined;
  for (const start of [cwd, realOf(cwd)]) {
    if (!start) continue;
    for (let dir = path.resolve(start); ; ) {
      const hit = sideGits.get(keyOf(dir));
      if (hit) return hit;
      if (existsSync(path.join(dir, '.git'))) break;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return undefined;
}

/** `dir` is the root of a project with its git outside it. */
export const isSideGitRoot = (dir: string): boolean => {
  const side = sideGitOf(dir);
  return Boolean(side && (keyOf(dir) === keyOf(side.root) || keyOf(realOf(dir) ?? dir) === keyOf(realOf(side.root) ?? side.root)));
};

/** The project whose side git is `gitDir` (its common folder), if any. */
export const sideGitRoot = (gitDir: string): string | undefined => [...sideGits.values()].find((e) => keyOf(e.gitDir) === keyOf(gitDir))?.root;

/** What a git run in `cwd` needs besides git's usual environment: GIT_DIR and GIT_WORK_TREE in a side-git project. Every spawn of git passes it (a test checks). */
export function gitEnv(cwd: string): Record<string, string> {
  const side = sideGitOf(cwd);
  return side ? { GIT_DIR: side.gitDir, GIT_WORK_TREE: side.root } : {};
}

/** git's environment for a run in `cwd`, with `env` over it. */
const envFor = (cwd: string, env?: Readonly<Record<string, string>>): NodeJS.ProcessEnv => (sideGits.size || env ? { ...GIT_ENV, ...gitEnv(cwd), ...env } : GIT_ENV);

/**
 * Run git in a directory; resolves stdout, rejects with git's own message. `env`: more of git's
 * environment (GIT_INDEX_FILE…). Commands that reach a remote go over SSH where https was found not
 * to work (ssh-routes.ts).
 */
export function git(cwd: string, args: readonly string[], timeoutMs = 60_000, env?: Readonly<Record<string, string>>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...withSshRoutes(args)], { windowsHide: true, cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: envFor(cwd, env) }, (err, stdout, stderr) => {
      if (err) reject(new GitError((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

/** git push (or any git whose remote says something): both of what it printed, as the host's own words ("remote: …") go to stderr. */
export function gitTalk(cwd: string, args: readonly string[], timeoutMs = 120_000): Promise<{ readonly out: string; readonly said: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', [...withSshRoutes(args)], { windowsHide: true, cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: GIT_ENV }, (err, stdout, stderr) => {
      if (err) reject(new GitError((stderr || err.message).trim()));
      else resolve({ out: stdout, said: stderr });
    });
  });
}

/**
 * Whether a folder is in something git keeps (a `.git` here or above). Asked before git is started
 * for a folder that may be a Plastic one: there git is never run, so a computer without git starts
 * no failing process (B2-98).
 */
export function inGit(dir: string): boolean {
  // A Plastic project whose tasks use git worktrees keeps its git folder beside it (side git).
  if (sideGitOf(dir)) return true;
  for (let at = path.resolve(dir); ; ) {
    if (existsSync(path.join(at, '.git'))) return true;
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
}

/** Whether git can be started here at all (a computer of a team that only uses Plastic may have none). */
export const gitRuns = (): Promise<boolean> => git(process.cwd(), ['--version'], 10_000).then(() => true, () => false);

export const tryGit = (cwd: string, args: readonly string[]): Promise<string | undefined> => git(cwd, args).then((s) => s, () => undefined);

/** git with `input` on its stdin (a long list of paths, for --stdin); otherwise as git(). */
export function gitInput(cwd: string, args: readonly string[], input: string, timeoutMs = 60_000, env?: Readonly<Record<string, string>>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...args], { windowsHide: true, cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: envFor(cwd, env) }, (err, stdout, stderr) => {
      if (err) reject(new GitError((stderr || err.message).trim()));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

export interface WorktreeEntry {
  readonly path: string;
  readonly head?: string;
  readonly branch?: string;
  readonly detached: boolean;
  readonly bare: boolean;
}

/**
 * A path as git prints it, the way this system writes paths: git for Windows says
 * C:/Users/you/app, which Windows (and every path Beluga keeps) writes C:\Users\you\app.
 */
export const fromGit = (p: string, platform: NodeJS.Platform = process.platform): string => (platform === 'win32' && p ? path.win32.normalize(p) : p);

export function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  return porcelain
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const fields = new Map(block.split('\n').map((l) => [l.split(' ')[0] ?? '', l.slice(l.indexOf(' ') + 1)] as const));
      const branch = fields.get('branch')?.replace(/^refs\/heads\//, '');
      return { path: fromGit(fields.get('worktree') ?? ''), head: fields.get('HEAD'), branch, detached: fields.has('detached'), bare: fields.has('bare') };
    })
    .filter((w) => w.path);
}

export async function listWorktrees(repo: string): Promise<WorktreeEntry[]> {
  // A project with its git kept outside it: git names the main checkout by that git folder (it isn't called .git).
  // Said by the project's own folder, or the git folder shows as a worktree of its own (B2-81).
  return parseWorktreeList(await git(repo, ['worktree', 'list', '--porcelain'])).map((w) => {
    const root = sideGitRoot(w.path);
    return root ? { ...w, path: root } : w;
  });
}

export async function isGitRepo(dir: string): Promise<boolean> {
  return (await tryGit(dir, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true';
}

/** The main checkout of the repo `dir` belongs to (works from inside a worktree too). */
export async function mainCheckout(dir: string): Promise<string | undefined> {
  const common = (await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
  const gitDir = common ? fromGit(common) : undefined;
  if (!gitDir) return undefined;
  return path.basename(gitDir) === '.git' ? path.dirname(gitDir) : sideGitRoot(gitDir);
}

/** origin's default branch, e.g. "origin/main"; falls back to a local main/master. */
export async function defaultBase(repo: string): Promise<string> {
  const head = (await tryGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']))?.trim();
  if (head) return head;
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    if (await tryGit(repo, ['rev-parse', '--verify', '--quiet', candidate])) return candidate;
  }
  return 'HEAD';
}

export async function hasRemote(repo: string): Promise<boolean> {
  return Boolean((await tryGit(repo, ['remote']))?.trim());
}

const MAX_BRANCHES = 200;

/**
 * Local and remote-tracking branches ("main", "origin/main", "origin/feature-x"), most recently
 * committed first, without symbolic refs like origin/HEAD. Capped at 200.
 */
export async function listBranches(repo: string): Promise<string[]> {
  const out = await git(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(symref)', 'refs/heads', 'refs/remotes']);
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter(([name, symref]) => name && !symref && !name.endsWith('/HEAD'))
    .map(([name]) => name!)
    .slice(0, MAX_BRANCHES);
}

/** Whether `ref` names a commit in `repo` (a branch, tag or hash). Never reads it as an option. */
export async function isCommit(repo: string, ref: string): Promise<boolean> {
  if (!ref || ref.startsWith('-')) return false;
  return Boolean((await tryGit(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))?.trim());
}

/** How long a checkout may take: a big project's is minutes (BLG-1051), never cut off at git's usual minute. */
export const CHECKOUT_TIMEOUT = 60 * 60_000;

/** Fetch origin first when a worktree starts from one of its branches, so it's the latest. */
export async function fetchForBase(repo: string, base: string): Promise<void> {
  if (base.startsWith('origin/') && (await hasRemote(repo))) await tryGit(repo, ['fetch', 'origin', '--prune']);
}

/** Create a worktree on a new branch from `base` (fetching origin first so it's the latest). */
export async function addWorktree(repo: string, path: string, branch: string, base: string): Promise<void> {
  await fetchForBase(repo, base);
  await git(repo, ['worktree', 'add', '-b', branch, path, base], CHECKOUT_TIMEOUT);
}

export async function removeWorktree(repo: string, path: string, force = false): Promise<void> {
  await git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), path]);
}

/**
 * Where the head of a fork's pull request a branch follows is kept (BLG-746): GitHub has those
 * commits, though no remote-tracking branch shows them. Outside refs/remotes, so `fetch --prune`
 * never drops it.
 */
export const PULL_HEADS = 'refs/beluga/pulls';
export const pullHeadRef = (n: number): string => `${PULL_HEADS}/${n}`;

/** The pull request a branch follows by GitHub's pull ref (a fork's: refs/pull/<n>/head), and from which remote. */
async function followedPull(repo: string, branch: string): Promise<{ remote: string; number: number } | undefined> {
  const merge = (await tryGit(repo, ['config', '--get', `branch.${branch}.merge`]))?.trim();
  const n = /^refs\/pull\/(\d+)\/head$/.exec(merge ?? '')?.[1];
  if (!n) return undefined;
  const remote = (await tryGit(repo, ['config', '--get', `branch.${branch}.remote`]))?.trim() || 'origin';
  return { remote, number: Number(n) };
}

/** The fetch refspec that keeps a fork pull request's head current here: `git pull` and every fetch of its remote update it. */
const pullRefspec = (n: number): string => `+refs/pull/${n}/head:${pullHeadRef(n)}`;
/** git config's value-pattern for that refspec (a regex). */
const pullRefspecPattern = (n: number): string => `^\\+refs/pull/${n}/head:`;

/**
 * Keep the head of the fork pull request `branch` follows current (BLG-948): its remote fetches
 * refs/pull/<n>/head into the kept head too, so commits `git pull` brings from the pull request
 * never read as pushed nowhere ("3 commits not on PR", a Push that can't reach a fork). A branch
 * that follows no pull request is left alone.
 */
export async function followPullHead(repo: string, branch: string): Promise<void> {
  const pull = await followedPull(repo, branch);
  if (!pull) return;
  const specs = (await tryGit(repo, ['config', '--get-all', `remote.${pull.remote}.fetch`]))?.split('\n').map((s) => s.trim()) ?? [];
  if (!specs.includes(pullRefspec(pull.number))) await git(repo, ['config', '--add', `remote.${pull.remote}.fetch`, pullRefspec(pull.number)]);
}

/** Whether `branch` follows a pull request by GitHub's pull ref (a fork's, checked out here). */
export const followsPull = async (repo: string, branch: string): Promise<boolean> => (await followedPull(repo, branch)) !== undefined;

/** Forget a fork pull request's kept head and the refspec that kept it current. */
async function dropPullHead(repo: string, pull: { readonly remote: string; readonly number: number }): Promise<void> {
  await tryGit(repo, ['update-ref', '-d', pullHeadRef(pull.number)]);
  await tryGit(repo, ['config', '--unset-all', `remote.${pull.remote}.fetch`, pullRefspecPattern(pull.number)]);
}

/**
 * Take `branch` off the fork pull request it follows (BLG-948): it tracks nothing until it's pushed
 * (a pull request of its own), and that pull request's head is no longer kept. → its number, if it followed one.
 */
export async function stopFollowingPull(repo: string, branch: string): Promise<number | undefined> {
  const pull = await followedPull(repo, branch);
  if (!pull) return undefined;
  await tryGit(repo, ['config', '--unset', `branch.${branch}.merge`]);
  await tryGit(repo, ['config', '--unset', `branch.${branch}.remote`]);
  await dropPullHead(repo, pull);
  return pull.number;
}

export async function deleteBranch(repo: string, branch: string): Promise<void> {
  const pull = await followedPull(repo, branch);
  await git(repo, ['branch', '-D', branch]);
  if (pull) await dropPullHead(repo, pull);
}

/**
 * Delete a branch only if its work is in `into` (`git branch -d`, never -D): `into` stands in as
 * its upstream for this one command, so git itself refuses a branch with commits not merged there.
 */
export async function deleteMergedBranch(repo: string, branch: string, into: string): Promise<void> {
  if (!branch || branch.startsWith('-') || !into || into.startsWith('-')) throw new Error(`Not a branch: ${branch}`);
  await git(repo, ['-c', `branch.${branch}.remote=.`, '-c', `branch.${branch}.merge=refs/heads/${into}`, 'branch', '-d', branch]);
}

export interface Status {
  readonly branch?: string;
  readonly changed: number;
  readonly ahead: number;
  readonly behind: number;
  /** Without a base (the main checkout): the branch it tracks and how it compares, as of the last fetch. */
  readonly upstream?: { readonly name: string; readonly ahead: number; readonly behind: number };
  /**
   * Its commits are already in the base (or what the base tracks, e.g. origin/main): merged
   * there by a pull request, squashed, or merged by hand outside Beluga. With nothing ahead too: work
   * made in this checkout is in the base (merged and pushed), not a branch that never had any (BLG-1428).
   */
  readonly landed?: true;
  /** Commits on neither the base nor any remote (BLG-617): deleting the branch would lose them. Absent: none. */
  readonly unpushed?: number;
  /**
   * A Plastic task in pending changes mode (plastic-pending.ts): of its `changed` files, `waiting`
   * aren't in the main folder yet, and `inMain` files it put there are still pending there.
   */
  readonly pendingMode?: { readonly waiting: number; readonly inMain: number };
  /** Local changes that came along and are still as they came (B2-57, carried.ts): not counted in `changed`. Absent: none. */
  readonly carried?: number;
}

/** Whether a branch's work is in a base, by (HEAD, base) commit: the answer never changes for the same two. */
const landedCache = new Map<string, boolean>();

/**
 * Whether HEAD's work is already in `into`: HEAD is part of it, every file the branch changed
 * reads the same there (a squash merge), or merging it in would change nothing (squashed, and a
 * later commit on `into` edited some of those files again: BLG-831). Nothing checked out or moved.
 */
async function landedIn(dir: string, head: string, into: string): Promise<boolean> {
  const key = `${head}:${into}`;
  const known = landedCache.get(key);
  if (known !== undefined) return known;
  let landed = await git(dir, ['merge-base', '--is-ancestor', head, into], 15_000).then(() => true, () => false);
  if (!landed) {
    const files = (await tryGit(dir, ['--no-optional-locks', 'diff', '-z', '--name-only', '--no-renames', `${into}...${head}`]))?.split('\0').filter(Boolean) ?? [];
    const few = files.length > 0 && files.length <= 2000;
    if (few) landed = await git(dir, ['--no-optional-locks', '--literal-pathspecs', 'diff', '--quiet', '--no-renames', into, head, '--', ...files], 15_000).then(() => true, () => false);
    // A git without merge-tree --write-tree (before 2.38), or a merge that conflicts: not landed, as before.
    if (!landed && files.length) landed = (await contentIn(dir, head, into)) === true;
    // Squashed or rebased, then main changed those lines again (BLG-1315): each file once read as the branch left it.
    if (!landed && few) landed = await filesOnceIn(dir, head, into, files);
  }
  if (landedCache.size > 2000) landedCache.clear();
  landedCache.set(key, landed);
  return landed;
}

/** A blob id of only zeros: the file is not there (deleted). */
const ABSENT = /^0+$/;

/**
 * Whether every file `head` changed since it left `into` reads, at some commit on `into` after that
 * point, exactly as `head` has it (BLG-1315): a squash or rebase merge brought each in, even when a
 * later commit on `into` edited or removed those lines again. Content only: one file `into` never got
 * as the branch has it, and it is not landed. Two git calls, whatever the history.
 */
async function filesOnceIn(dir: string, head: string, into: string, files: readonly string[]): Promise<boolean> {
  const fork = (await tryGit(dir, ['merge-base', into, head]))?.trim();
  if (!fork) return false;
  const listed = await tryGit(dir, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', head, '--', ...files]);
  if (listed === undefined) return false;
  // What each file reads on the branch: its blob, or absent (deleted there).
  const want = new Map<string, string>(files.map((f) => [f, '0']));
  for (const entry of listed.split('\0').filter(Boolean)) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (m && want.has(m[2]!)) want.set(m[2]!, m[1]!);
  }
  // Every change to those files on `into` since the fork: ":<mode> <mode> <old> <new> <status>" then the path.
  const log = await git(dir, ['--literal-pathspecs', 'log', '-z', '--raw', '--no-abbrev', '--no-renames', '--format=', `${fork}..${into}`, '--', ...files], 15_000).catch(() => undefined);
  if (log === undefined) return false;
  const seen = new Set<string>();
  const parts = log.split('\0');
  for (let i = 0; i < parts.length - 1; i++) {
    const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*$/.exec(parts[i]!.trim());
    if (!m) continue;
    const file = parts[++i]!;
    const blob = want.get(file);
    if (blob !== undefined && (blob === m[1] || (ABSENT.test(blob) && ABSENT.test(m[1]!)))) seen.add(file);
  }
  return files.every((f) => seen.has(f));
}

/**
 * Whether a branch ahead of `base` has already landed in it, in what it tracks, or (a remote base like
 * origin/main) in its own branch here: merged into main in the main folder and not pushed yet.
 * `tip`: the branch (HEAD: the checkout's).
 */
async function hasLanded(dir: string, base: string, tip = 'HEAD'): Promise<boolean> {
  const sha = (ref: string): Promise<string | undefined> => tryGit(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then((s) => s?.trim() || undefined);
  const here = base.includes('/') ? `refs/heads/${base.slice(base.indexOf('/') + 1)}` : undefined;
  const local = here && (await sha(`refs/remotes/${base}`)) ? [here] : [];
  const [head, ...intos] = await Promise.all([tip, base, `${base}@{upstream}`, ...local].map(sha));
  if (!head) return false;
  for (const into of new Set(intos)) if (into && (await landedIn(dir, head, into))) return true;
  return false;
}

/** How far back a checkout's own history (its HEAD reflog) is read for the last commit made in it. */
const MADE_HERE_LOOKBACK = 500;

/**
 * A branch with nothing ahead of `base` whose own work is in it (BLG-1428): the newest commit made in
 * this checkout (by its HEAD reflog: "commit", "commit (merge)", "commit (amend)") has landed there.
 * A branch just made from `base`, or one whose commits were thrown away, made nothing that landed.
 */
async function madeHereLanded(dir: string, base: string): Promise<boolean> {
  const made = await lastMade(dir, 'HEAD');
  return made ? hasLanded(dir, base, made) : false;
}

/** The newest commit made on `ref` (by its reflog: "commit", "commit (merge)", "commit (amend)"); undefined: none. */
async function lastMade(dir: string, ref: string): Promise<string | undefined> {
  const log = await tryGit(dir, ['--no-optional-locks', 'log', '-g', '--format=%H%x09%gs', '-n', String(MADE_HERE_LOOKBACK), ref]);
  return log
    ?.split('\n')
    .find((l) => /^[0-9a-f]{7,64}\tcommit\b/.test(l))
    ?.split('\t')[0];
}

/**
 * Whether commit `tip`'s work is on the remote branch `upstream` ("origin/main") as last fetched or
 * pushed: merged, squashed or rebased in (see landedIn). Only the remote-tracking ref counts, never
 * the local branch of that name: a merge kept on this computer is not on the remote yet (BLG-1391).
 */
export async function onRemote(dir: string, tip: string, upstream: string): Promise<boolean> {
  const sha = (ref: string): Promise<string | undefined> => tryGit(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then((s) => s?.trim() || undefined);
  const [head, into] = await Promise.all([sha(tip), sha(`refs/remotes/${upstream}`)]);
  return Boolean(head && into && (await landedIn(dir, head, into)));
}

/**
 * Whether the work made on `branch` (its newest commit, by the branch's reflog) is on the remote branch
 * `upstream` (BLG-1428): merged outside Beluga and pushed. A branch nothing was committed on: false.
 */
export async function branchOnRemote(repo: string, branch: string, upstream: string): Promise<boolean> {
  if (!branch || branch.startsWith('-')) return false;
  const made = await lastMade(repo, `refs/heads/${branch}`);
  return made ? onRemote(repo, made, upstream) : false;
}

/** What a remote already has: every remote-tracking branch, and the fork pull requests' heads kept here. */
const ON_A_REMOTE = ['--remotes', `--glob=${PULL_HEADS}/*`] as const;

/** Commits on `tip` that are on neither `base` nor any remote (nor in `also`): only this branch has them. */
async function countUnpushed(dir: string, tip: string, base: string, also: readonly string[] = []): Promise<number> {
  const out = await tryGit(dir, ['rev-list', '--count', tip, '--not', base, ...ON_A_REMOTE, ...also]);
  return Number(out?.trim() ?? 0) || 0;
}

/** The heads of this branch's merged pull requests that are commits here: GitHub keeps each (refs/pull/<n>/head), so what's in one is never lost. */
async function shippedHeads(repo: string, heads: readonly string[]): Promise<string[]> {
  const sound = [...new Set(heads)].filter((h) => /^[0-9a-f]{7,64}$/i.test(h));
  const here = await Promise.all(sound.map((h) => isCommit(repo, h)));
  return sound.filter((_, i) => here[i]);
}

/** What deleting a branch would lose: its commits on neither `base` nor a remote, newest first (subjects, at most 5). */
export interface Unpushed {
  readonly count: number;
  readonly subjects: readonly string[];
}

/**
 * The commits only `branch` has (BLG-617): not in `base` and not pushed anywhere. None when its work
 * already landed in `base` (a squash merge) or the branch is gone. `shipped`: head commits of its pull
 * requests that merged (BLG-831), so only commits made after one count. Nothing checked out or moved.
 */
export async function unpushedCommits(repo: string, branch: string, base: string, shipped: readonly string[] = []): Promise<Unpushed> {
  const tip = `refs/heads/${branch}`;
  if (!branch || branch.startsWith('-') || !(await tryGit(repo, ['rev-parse', '--verify', '--quiet', `${tip}^{commit}`]))) return { count: 0, subjects: [] };
  const heads = await shippedHeads(repo, shipped);
  // Asked for a delete: a git that cannot answer throws, as a 0 would say that nothing is lost.
  const count = Number((await git(repo, ['rev-list', '--count', tip, '--not', base, ...ON_A_REMOTE, ...heads])).trim());
  if (!count || (await hasLanded(repo, base, tip))) return { count: 0, subjects: [] };
  const log = await tryGit(repo, ['log', '--format=%s', '-n', '5', tip, '--not', base, ...ON_A_REMOTE, ...heads]);
  return { count, subjects: log?.split('\n').filter(Boolean) ?? [] };
}

/** A delete check's fetch waits at most this long: offline, it answers from what's here. */
export const CATCH_UP_MS = 8_000;

/**
 * Fetch what `unpushedCommits` compares a branch with (BLG-746): the remote branch `base` is or
 * tracks (a pull request merged on GitHub since the last fetch is in it now) and, for a branch
 * that follows a fork's pull request, that pull request's head. Best effort and bounded.
 * → false when a fetch failed (offline, the remote gone): what's here may be out of date (BLG-1315).
 */
export async function catchUpForDelete(repo: string, branch: string, base: string, timeoutMs = CATCH_UP_MS): Promise<boolean> {
  const remotes = (await tryGit(repo, ['remote']))?.split('\n').map((r) => r.trim()).filter(Boolean) ?? [];
  if (!remotes.length || base.startsWith('-')) return true;
  const tracked = (await isCommit(repo, `refs/remotes/${base}`)) ? base : (await tryGit(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${base}@{upstream}`]))?.trim();
  const baseRemote = tracked && remotes.filter((r) => tracked.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  const specs = new Map<string, string[]>();
  const add = (remote: string, spec: string): void => void specs.set(remote, [...(specs.get(remote) ?? []), spec]);
  if (tracked && baseRemote) add(baseRemote, `+refs/heads/${tracked.slice(baseRemote.length + 1)}:refs/remotes/${tracked}`);
  const pull = await followedPull(repo, branch);
  if (pull && remotes.includes(pull.remote)) add(pull.remote, `+refs/pull/${pull.number}/head:${pullHeadRef(pull.number)}`);
  const fetched = await Promise.all([...specs].map(([remote, refspecs]) => git(repo, ['fetch', '--quiet', '--no-tags', remote, ...refspecs], timeoutMs).then(() => true, () => false)));
  return fetched.every(Boolean);
}

/** Status reads run a few at a time (each is one or two git processes): a refresh of many worktrees never forks dozens at once. */
export const statusSlots = limiter(4);

/**
 * Uncommitted file count plus commits ahead/behind `base`. `shipped`: its merged pull requests' heads (see unpushedCommits).
 * `merged`: the commit Beluga merged into the base (Merge into main, a merged PR): while HEAD is still that commit, its work is landed.
 */
export function status(dir: string, base?: string, shipped: readonly string[] = [], merged?: string): Promise<Status> {
  return statusSlots(() => readStatus(dir, base, shipped, merged));
}

/**
 * A worktree's commits against its base, by what git keeps its branches in (BLG-407): HEAD, every
 * ref and the files that say how refs and history read. The same mark means the same answer.
 */
interface RefsCounts {
  readonly mark: string;
  readonly at: number;
  readonly ahead: number;
  readonly behind: number;
  readonly landed: boolean;
  readonly unpushed: number;
}
const refsCounts = new Map<string, RefsCounts>();
/** Counted again at least this often, mark or not. */
export const REFS_RECOUNT_MS = 5 * 60_000;
/** A file changed this recently may change again without its time moving (a disk that keeps whole seconds): not trusted yet. */
const RACY_MS = 2_000;
/** More refs than this: just ask git each time. */
const MAX_MARKED = 5_000;

/** The git folders of a checkout: its own (HEAD) and the shared one (refs, config). */
async function gitDirsOf(dir: string): Promise<{ own: string; common: string } | undefined> {
  const dotGit = path.join(dir, '.git');
  const st = await stat(dotGit).catch(() => undefined);
  if (!st) {
    const side = sideGitOf(dir);
    return side && isSideGitRoot(dir) ? { own: side.gitDir, common: side.gitDir } : undefined;
  }
  if (st.isDirectory()) return { own: dotGit, common: dotGit };
  const line = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8').catch(() => ''))?.[1]?.trim();
  if (!line) return undefined;
  const own = path.resolve(dir, line);
  const common = (await readFile(path.join(own, 'commondir'), 'utf8').catch(() => undefined))?.trim();
  return { own, common: common ? path.resolve(own, common) : own };
}

/**
 * The mark of everything a `base...HEAD` count reads besides the commits themselves (which never
 * change): HEAD, every loose ref and the folders they sit in, packed-refs, config, shallow and
 * grafts. Undefined when it can't be trusted (refs kept elsewhere, too many, or one just changed).
 */
export async function refsMark(dir: string): Promise<string | undefined> {
  const dirs = await gitDirsOf(dir);
  if (!dirs) return undefined;
  const { own, common } = dirs;
  if (await stat(path.join(common, 'reftable')).then(() => true, () => false)) return undefined;
  const files = [path.join(own, 'HEAD'), path.join(own, 'config.worktree'), path.join(common, 'config'), path.join(common, 'packed-refs'), path.join(common, 'shallow'), path.join(common, 'info', 'grafts')];
  // Windows has no $HOME: git reads the global config from your profile folder there.
  const home = process.env.HOME || os.homedir();
  if (home) files.push(path.join(home, '.gitconfig'), path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'git', 'config'));
  const refDirs = [...new Set([path.join(common, 'refs'), path.join(own, 'refs')])];
  const walked: string[] = [];
  const walk = async (d: string): Promise<boolean> => {
    walked.push(d);
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (walked.length + files.length > MAX_MARKED) return false;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!(await walk(p))) return false;
      } else files.push(p);
    }
    return true;
  };
  for (const d of refDirs) if (!(await walk(d))) return undefined;
  const now = Date.now();
  const parts = await Promise.all(
    [...walked, ...files].map(async (p) => {
      const s = await stat(p, { bigint: true }).catch(() => undefined);
      if (!s) return `${p}:-`;
      if (now - Number(s.mtimeMs) < RACY_MS || now - Number(s.ctimeMs) < RACY_MS) return undefined;
      return `${p}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    }),
  );
  if (parts.some((p) => p === undefined)) return undefined;
  return parts.join('\n');
}

/**
 * Commits ahead of and behind `base`, whether they landed there, and how many are pushed nowhere:
 * git asked only when its refs moved (or every few minutes), or a pull request of it merged since.
 */
async function countAgainst(dir: string, base: string, shipped: readonly string[], merged?: string): Promise<{ ahead: number; behind: number; landed: boolean; unpushed: number }> {
  const key = `${dir}\0${base}\0${shipped.join(' ')}\0${merged ?? ''}`;
  // Marked before git counts, so a ref that moves while it counts shows as a change next time.
  const mark = await refsMark(dir).catch(() => undefined);
  const known = refsCounts.get(key);
  if (mark && known && known.mark === mark && Date.now() - known.at < REFS_RECOUNT_MS) return known;
  const counts = (await tryGit(dir, ['rev-list', '--left-right', '--count', `${base}...HEAD`]))?.trim().split(/\s+/);
  const behind = Number(counts?.[0] ?? 0) || 0;
  const ahead = Number(counts?.[1] ?? 0) || 0;
  // Nothing ahead: merged and pushed by hand (or a fresh branch), told apart by the work made here (BLG-1428).
  // Beluga merged this very commit (a squash whose result main has since changed, or that took
  // conflict fixes, reads unlike the branch): it's in the base, though none of its commits are.
  const landed = ahead > 0 ? (await isMergedHead(dir, merged)) || (await hasLanded(dir, base)) : await madeHereLanded(dir, base);
  // What a merged pull request had is on GitHub for good (BLG-833): the Delete step's hint agrees with Delete's own check.
  const unpushed = ahead > 0 && !landed ? await countUnpushed(dir, 'HEAD', base, await shippedHeads(dir, shipped)) : 0;
  if (refsCounts.size > 2000) refsCounts.clear();
  if (mark) refsCounts.set(key, { mark, at: Date.now(), ahead, behind, landed, unpushed });
  else refsCounts.delete(key);
  return { ahead, behind, landed, unpushed };
}

/** Whether HEAD is `merged`, the commit Beluga merged into the base. */
async function isMergedHead(dir: string, merged: string | undefined): Promise<boolean> {
  if (!merged) return false;
  return (await tryGit(dir, ['rev-parse', 'HEAD']))?.trim() === merged;
}

async function readStatus(dir: string, base?: string, shipped: readonly string[] = [], merged?: string): Promise<Status> {
  // Never take the index lock just to look: a commit (yours or Claude's) may be running.
  // Always asked: files you edit, and new ones, change nothing git's refs or index would show.
  if (!inGit(dir)) throw new GitError('not a git repository');
  const out = await git(dir, ['--no-optional-locks', 'status', '--porcelain=v1', '-b']);
  const [head = '', ...files] = out.split('\n').filter(Boolean);
  const branch = /^## (?:No commits yet on )?([^.\s]+)/.exec(head)?.[1];
  if (base) {
    const { ahead, behind, landed, unpushed } = await countAgainst(dir, base, shipped, merged);
    return { branch, changed: files.length, ahead, behind, ...(landed ? { landed: true as const } : {}), ...(unpushed ? { unpushed } : {}) };
  }
  // "## main...origin/main [ahead 1, behind 2]": how the checkout compares to what it tracks.
  const name = /^## [^.\s]+\.\.\.(\S+)/.exec(head)?.[1];
  const upstream = name ? { name, ahead: Number(/ahead (\d+)/.exec(head)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(head)?.[1] ?? 0) } : undefined;
  return { branch, changed: files.length, ahead: 0, behind: 0, ...(upstream ? { upstream } : {}) };
}

export interface ChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly state: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed';
  /** It came along as the task started (B2-57). local: still as it came, left out of commits and check-ins. taken: the task changed or committed it, so it is the task's own, whole. */
  readonly carried?: 'local' | 'taken';
}

export interface Review {
  readonly base: string;
  readonly commits: readonly { readonly hash: string; readonly subject: string }[];
  readonly files: readonly ChangedFile[];
}

/** Everything that differs from `base`: commits plus committed, staged, unstaged and new files. */
export async function review(dir: string, base: string): Promise<Review> {
  const mergeBase = (await tryGit(dir, ['merge-base', base, 'HEAD']))?.trim() || base;
  const log = (await tryGit(dir, ['log', '--format=%h%x09%s', `${mergeBase}..HEAD`])) ?? '';
  const commits = log.split('\n').filter(Boolean).map((l) => ({ hash: l.split('\t')[0] ?? '', subject: l.split('\t').slice(1).join('\t') }));
  const numstat = (await tryGit(dir, ['--no-optional-locks', 'diff', '--numstat', mergeBase])) ?? '';
  const names = (await tryGit(dir, ['--no-optional-locks', 'diff', '--name-status', mergeBase])) ?? '';
  const states = new Map(
    names.split('\n').filter(Boolean).map((l) => {
      const [code = 'M', ...rest] = l.split('\t');
      const state: ChangedFile['state'] = code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : code.startsWith('R') ? 'renamed' : 'modified';
      return [rest.at(-1) ?? '', state] as const;
    }),
  );
  const files: ChangedFile[] = numstat
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [a = '0', r = '0', ...p] = l.split('\t');
      const path = p.join('\t').replace(/^.*\{.* => (.*)\}.*$/, '$1');
      return { path, added: Number(a) || 0, removed: Number(r) || 0, state: states.get(path) ?? 'modified' };
    });
  const untracked = ((await tryGit(dir, ['ls-files', '--others', '--exclude-standard'])) ?? '').split('\n').filter(Boolean);
  for (const path of untracked) files.push({ path, added: 0, removed: 0, state: 'untracked' });
  return { base: mergeBase, commits, files };
}

/** Unified diff for one file against the merge base (new files shown in full). */
export async function fileDiff(dir: string, base: string, path: string): Promise<string> {
  const mergeBase = (await tryGit(dir, ['merge-base', base, 'HEAD']))?.trim() || base;
  const diff = await git(dir, ['--no-optional-locks', '--literal-pathspecs', 'diff', mergeBase, '--', path]);
  if (diff.trim()) return diff;
  return (await tryGit(dir, ['--no-optional-locks', '--literal-pathspecs', 'diff', '--no-index', '--', '/dev/null', path])) ?? '';
}

/**
 * Git's words for "another process has the index": its lock file is there ("Unable to create
 * '…/index.lock': File exists"), or the index couldn't be written or renamed into place ("could not
 * write index", "Unable to write new index file"; on Windows an antivirus or an indexer holding
 * .git/index open).
 */
export const INDEX_BUSY = /index\.lock|could not write (the )?index|unable to write (the )?(new )?index( file)?/i;

export const isIndexBusy = (err: unknown): boolean => err instanceof GitError && INDEX_BUSY.test(err.message);

/**
 * Run git, retrying briefly while another git process holds the index (about 2 s over 6 tries).
 * `beforeRetry`: put back what a failed try may have left before the next one.
 */
export async function withLockRetry(cwd: string, args: readonly string[], tries = 6, beforeRetry?: () => Promise<unknown>): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await git(cwd, args);
    } catch (err) {
      if (i >= tries - 1 || !isIndexBusy(err)) throw err;
      await new Promise((r) => setTimeout(r, 120 * (i + 1)));
      await beforeRetry?.();
    }
  }
}

/** `opts.leave`: paths left out, uncommitted as they are (local changes that came along, carried.ts). */
export async function commitAll(dir: string, message: string, opts: { readonly orAsBeluga?: boolean; readonly leave?: readonly string[] } = {}): Promise<boolean> {
  await withLockRetry(dir, ['add', '-A']);
  if (opts.leave?.length) {
    // From a file: hundreds of paths never fit a Windows command line.
    const list = path.join(os.tmpdir(), `beluga-leave-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await writeFile(list, opts.leave.join('\0'));
    try {
      await withLockRetry(dir, ['--literal-pathspecs', 'reset', '-q', `--pathspec-from-file=${list}`, '--pathspec-file-nul']);
    } finally {
      await rm(list, { force: true });
    }
  }
  const staged = (await tryGit(dir, ['--no-optional-locks', 'diff', '--cached', '--name-only']))?.trim();
  if (!staged) return false;
  // A commit Beluga makes for you (moving work to another computer) on a computer with no git
  // identity yet, like a fresh server: authored as Beluga rather than failing. Yours otherwise.
  const asBeluga = opts.orAsBeluga && !(await tryGit(dir, ['config', 'user.email']))?.trim() ? ['-c', 'user.name=Beluga', '-c', 'user.email=beluga@localhost'] : [];
  await withLockRetry(dir, [...asBeluga, 'commit', '-m', message]);
  return true;
}

export interface MergeOpts {
  readonly squash?: string;
  readonly task?: string;
  /** Uncommitted files of the main folder that `branch` was built on and changed (a carried file its task took): the branch's version takes their place. */
  readonly taken?: readonly string[];
}

export type MergeResult =
  /** `mainFolder`: a Plastic merge happens on the server; this says what the main folder did after it (`clash`: your own changes there stopped it). */
  | { readonly ok: true; readonly mainFolder?: { readonly kind: 'updated' | 'up_to_date' | 'skipped' | 'failed'; readonly message: string; readonly clash?: true } }
  /** `untracked`: the files are ones git doesn't track in the main folder, which the branch adds (merge-keep.ts). */
  | { readonly ok: false; readonly reason: 'dirty' | 'conflict'; readonly files: readonly string[]; readonly untracked?: boolean }
  | { readonly ok: false; readonly reason: 'wrong_branch'; readonly files: readonly string[]; readonly current: string; readonly expected: string };

/**
 * Merge `branch` into the main checkout, which must be on `target`. Aborts cleanly on conflicts.
 * The main folder's own uncommitted changes (B2-70) are set aside, the merge happens, and they go
 * back on top; git merges them file by file, so edits to other lines of the same file are fine.
 * When they clash with the merged work, nothing is merged and they are exactly as they were
 * (`dirty`, with the files that clash).
 * `squash`: its commits become one commit with this message (as GitHub's Squash and Merge), not a merge commit.
 * `task`: without squash, the merge commit's message names the task.
 * `taken` (B2-74): those changes are in the branch already, so they never clash: they are set aside, and are back only if nothing is merged.
 */
export async function mergeInto(mainDir: string, branch: string, target?: string, opts: MergeOpts = {}): Promise<MergeResult> {
  if (target) {
    const current = (await tryGit(mainDir, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim() ?? 'HEAD';
    if (current !== target) return { ok: false, reason: 'wrong_branch', files: [], current, expected: target };
  }
  const taken = opts.taken?.length ? await stashPush(mainDir, `in ${branch} already`, { paths: opts.taken }) : undefined;
  if (!taken) return mergeAround(mainDir, branch, opts);
  let merged: MergeResult;
  try {
    merged = await mergeAround(mainDir, branch, opts);
  } catch (err) {
    // If they can't go back either, the stash keeps them: the merge's own reason is the one to say.
    await reapply(mainDir, taken).catch(() => undefined);
    throw err;
  }
  if (merged.ok) await stashDrop(mainDir, taken.sha);
  else await reapply(mainDir, taken);
  return merged;
}

/** The merge, around the main folder's own uncommitted changes. */
async function mergeAround(mainDir: string, branch: string, opts: MergeOpts): Promise<MergeResult> {
  // Untracked files alone don't need setting aside (git says so itself if the merge would overwrite one).
  const dirty = (await git(mainDir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
  if (!dirty.length) return mergeClean(mainDir, branch, opts);
  const before = (await git(mainDir, ['rev-parse', 'HEAD'])).trim();
  const kept = await stashPush(mainDir, `merging ${branch}`);
  if (!kept) return mergeClean(mainDir, branch, opts);
  let merged: MergeResult;
  try {
    merged = await mergeClean(mainDir, branch, opts);
  } catch (err) {
    await putBack(mainDir, before, kept);
    throw err;
  }
  if (!merged.ok) {
    await putBack(mainDir, before, kept);
    return merged;
  }
  const back = await stashApply(mainDir, kept.sha);
  if (back.ok) {
    await stashDrop(mainDir, kept.sha);
    return merged;
  }
  // They clash with the merged work: the merge is undone and the changes go back where they were.
  // A new file of yours that the merged work has too stops the apply with no conflict to list: those are named.
  const brought = new Set(back.conflicts.length ? [] : ((await tryGit(mainDir, ['diff', '--name-only', '-z', before, 'HEAD'])) ?? '').split('\0'));
  const clash = back.conflicts.length ? back.conflicts : (await newFilesIn(mainDir, kept)).filter((f) => brought.has(f));
  await putBack(mainDir, before, kept);
  return { ok: false, reason: 'dirty', files: clash.length ? clash : dirty.map((l) => l.slice(3)) };
}

/** The untracked files a stash holds. */
const newFilesIn = async (mainDir: string, kept: Stashed): Promise<string[]> => ((await tryGit(mainDir, ['ls-tree', '-r', '-z', '--name-only', `${kept.sha}^3`])) ?? '').split('\0').filter(Boolean);

/** The main folder back on `before` with the stashed changes `kept` on it, staged as they were. Throws (naming the stash) if they can't go back. */
async function putBack(mainDir: string, before: string, kept: Stashed): Promise<void> {
  await git(mainDir, ['reset', '--hard', '--quiet', before]);
  // A failed apply may have written the stash's new files already; the stash still has them.
  await Promise.all((await newFilesIn(mainDir, kept)).map((f) => rm(path.join(mainDir, f), { force: true })));
  await reapply(mainDir, kept);
}

/** A stash back on the folder it was taken from, staged as it was, and dropped. Throws (naming the stash) if it can't go back. */
async function reapply(mainDir: string, kept: Stashed): Promise<void> {
  const exact = await tryGit(mainDir, ['stash', 'apply', '--index', kept.sha]);
  const back = exact !== undefined ? { ok: true as const } : await stashApply(mainDir, kept.sha);
  if (!back.ok) throw new GitError(`Couldn’t put your main folder’s changes back (${back.message}). They’re safe in the stash “${kept.message}”.`);
  await stashDrop(mainDir, kept.sha);
}

async function mergeClean(mainDir: string, branch: string, opts: MergeOpts): Promise<MergeResult> {
  // Another git (Beluga's own, an agent's commit, an editor) may have the index this moment: each
  // step waits and tries again (BLG-1323), putting back what a failed try left first.
  const undo = (): Promise<void> => undoMerge(mainDir, opts.squash !== undefined);
  try {
    if (opts.squash === undefined) await withLockRetry(mainDir, ['merge', '--no-ff', ...(opts.task ? ['-m', `Merge branch '${branch}': ${opts.task}`] : ['--no-edit']), branch], undefined, () => undo().catch(() => undefined));
    else {
      await withLockRetry(mainDir, ['merge', '--squash', branch], undefined, () => undo().catch(() => undefined));
      // Already all there: --squash stages nothing, and there's nothing to commit.
      if ((await tryGit(mainDir, ['--no-optional-locks', 'diff', '--cached', '--quiet'])) === undefined) await withLockRetry(mainDir, ['commit', '-m', opts.squash]);
    }
    return { ok: true };
  } catch (err) {
    const conflicts = await conflictedFiles(mainDir);
    try {
      await undo();
    } catch (undoErr) {
      throw new GitError(undoFailed(mainDir, err, undoErr));
    }
    // Not a conflict (missing branch, no git identity, a hook said no): show git's own reason.
    if (!conflicts.length) throw err;
    return { ok: false, reason: 'conflict', files: conflicts };
  }
}

/**
 * Put the main folder back as it was before a merge that stopped (it was clean): merge --abort for
 * a merge, reset --merge for a squash (no MERGE_HEAD to abort). Throws when that fails, or when
 * tracked files are still changed after it: the folder is left half-merged.
 */
async function undoMerge(dir: string, squash: boolean): Promise<void> {
  const merging = !squash && (await tryGit(dir, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])) !== undefined;
  await withLockRetry(dir, merging ? ['merge', '--abort'] : ['reset', '--merge']);
  const left = (await git(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
  if (left.length) throw new GitError(`${left.length} file${left.length === 1 ? ' is' : 's are'} still changed: ${left.slice(0, 3).map((l) => l.slice(3)).join(', ')}${left.length > 3 ? '…' : ''}`);
}

/** The toast when the merge stopped and its undo did too: what happened, and how to clear it. */
function undoFailed(dir: string, err: unknown, undoErr: unknown): string {
  const first = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.trim();
  return (
    `${first(err)} Beluga couldn't undo the merge either (${first(undoErr)}), so the main folder ${dir} may still hold part of it. ` +
    `Close other git tools there, then run "git reset --merge" in that folder (if git says index.lock exists and no git is running, delete .git/index.lock first).`
  );
}

/**
 * The files a merge (or stash apply) left conflicted in `dir`, as paths: -z, so a name git would
 * quote (`"docs/\345\257\271.md"`, core.quotepath) comes as it is and can be read and added.
 */
export const conflictedFiles = async (dir: string): Promise<string[]> => [...new Set(((await tryGit(dir, ['--no-optional-locks', 'diff', '--name-only', '-z', '--diff-filter=U'])) ?? '').split('\0').filter(Boolean))];

export const isAncestor = async (cwd: string, a: string, b: string): Promise<boolean> => (await tryGit(cwd, ['merge-base', '--is-ancestor', a, b])) !== undefined;

/**
 * The branches still needed to have them all: a branch already in another one of them (KLD-27 in
 * KLD-31) goes, and so does one already in `main`. Order is kept; of two equal ones the first stays.
 */
export async function neededBranches(repo: string, branches: readonly string[], main?: string): Promise<string[]> {
  const unique = [...new Set(branches)];
  const out: string[] = [];
  for (const [i, b] of unique.entries()) {
    if (main && (await isAncestor(repo, b, main))) continue;
    let inside = false;
    for (const [j, other] of unique.entries()) {
      if (i === j || !(await isAncestor(repo, b, other))) continue;
      // Equal branches contain each other: the first one counts.
      if (j > i && (await isAncestor(repo, other, b))) continue;
      inside = true;
      break;
    }
    if (!inside) out.push(b);
  }
  return out;
}

export type CombineResult =
  | { readonly ok: true; readonly branch: string }
  /** `merging` conflicted: the merge is left in `dir` to fix (conflict markers in `files`). */
  | { readonly ok: false; readonly branch: string; readonly dir: string; readonly merging: string; readonly files: readonly string[]; /** In a Plastic workspace (Beluga checks the fix in), not a git worktree. */ readonly plastic?: true };

/** A conflict marker line (git's, and Beluga's own for Plastic). */
export const MARKER = /^(<{7}|>{7})( |$)|^={7}$/m;

/**
 * `branch`: the first of `branches` with the others merged in (--no-ff), made in the worktree `dir`
 * (removed again once it's made, unless `keep`: a checkout that was there before). An existing
 * `branch` gets them merged in. Safe to run again: what's already in is skipped, and a conflict
 * someone fixed since (no markers left) is committed and the rest merged.
 */
export async function combineBranches(repo: string, dir: string, branch: string, branches: readonly string[], opts: { readonly keep?: boolean } = {}): Promise<CombineResult> {
  if (!branches.length) throw new GitError('Nothing to combine');
  if (!existsSync(dir)) {
    await tryGit(repo, ['worktree', 'prune']);
    const exists = await tryGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    await git(repo, exists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, branches[0]!]);
  }
  // A merge left to fix: committed once no conflict markers are left.
  if (await tryGit(dir, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])) {
    const files = await conflictedFiles(dir);
    const marked: string[] = [];
    for (const f of files) if (MARKER.test(await readFile(path.join(dir, f), 'utf8').catch(() => ''))) marked.push(f);
    if (marked.length) {
      const msg = await readFile(path.join((await git(dir, ['rev-parse', '--path-format=absolute', '--git-dir'])).trim(), 'MERGE_MSG'), 'utf8').catch(() => '');
      return { ok: false, branch, dir, merging: /'([^']+)'/.exec(msg)?.[1] ?? 'a branch', files: marked };
    }
    try {
      if (files.length) await git(dir, ['add', '--', ...files]);
      await git(dir, ['commit', '--no-edit']);
    } catch (err) {
      // Never left half-merged: the next merge starts clean, and a conflict shows again as one.
      await tryGit(dir, ['merge', '--abort']);
      throw err;
    }
  }
  for (const b of branches) {
    if (await isAncestor(dir, b, 'HEAD')) continue;
    try {
      await git(dir, ['merge', '--no-ff', '--no-edit', b]);
    } catch (err) {
      const files = await conflictedFiles(dir);
      // Not a conflict (no git identity, a hook said no): nothing is left half-merged.
      if (!files.length) {
        await tryGit(dir, ['merge', '--abort']);
        throw err;
      }
      return { ok: false, branch, dir, merging: b, files };
    }
  }
  if (!opts.keep) await tryGit(repo, ['worktree', 'remove', '--force', dir]);
  return { ok: true, branch };
}

export async function currentBranch(dir: string): Promise<string | undefined> {
  return (await tryGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim();
}

/** Keep Beluga's per-workspace folder (.beluga/) out of git without touching the repo's .gitignore. */
export async function excludeProjectDir(dir: string): Promise<void> {
  const gitDir = (await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
  if (!gitDir) return;
  const { appendFile, readFile, mkdir } = await import('node:fs/promises');
  const file = `${gitDir}/info/exclude`;
  const current = await readFile(file, 'utf8').catch(() => '');
  if (current.split('\n').includes(`${PROJECT_DIR}/`)) return;
  await mkdir(`${gitDir}/info`, { recursive: true });
  await appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}${PROJECT_DIR}/\n`);
}

/**
 * Whether everything on `head` is already in `base`, whichever way it got there (merged, squashed
 * or rebased): merging it into `base` changes nothing. Undefined when git can't tell (older than 2.38).
 */
export async function contentIn(dir: string, head: string, base: string): Promise<boolean | undefined> {
  const merged = (await tryGit(dir, ['merge-tree', '--write-tree', base, head]))?.split('\n')[0]?.trim();
  const tree = (await tryGit(dir, ['rev-parse', `${base}^{tree}`]))?.trim();
  return merged && tree ? merged === tree : undefined;
}

/** Move this worktree's branch to `to` (a clean worktree only: its files change to match). */
export async function resetTo(dir: string, to: string): Promise<void> {
  await withLockRetry(dir, ['reset', '--hard', to]);
}
