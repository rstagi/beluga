import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitInput, tryGit } from './git.js';
import { findTool } from './pr.js';
import type { PushMainOutcome } from './push-main.js';
import type { PlasticLine, PlasticReview } from './types.js';
import { type UpdateOutcome, defaultBranch, dirtyFiles } from './sync.js';

export type { PlasticLine, PlasticReview };

/**
 * Plastic SCM (Unity Version Control) as a project's host, in GitHub's place. The project's
 * main folder is a Plastic workspace and a local git repository at once: Beluga's worktrees, merges
 * and history stay git (on this computer only), and Plastic is where work is shared. So:
 * - "Push main" checks in the commits main has that Plastic doesn't (only the files they changed);
 * - "Update main" runs `cm update` and commits what came in on main;
 * - the commit Plastic last matched is the ref PLASTIC_MARK.
 * Nothing here asks for a sign-in: cm uses the login the Plastic client already has.
 */

/** The last main commit that is in Plastic (checked in, or brought in by an update). */
export const PLASTIC_MARK = 'refs/beluga/plastic';

/** A folder is a Plastic workspace when it has Plastic's `.plastic` folder. */
export const isPlasticWorkspace = (dir: string): boolean => existsSync(path.join(dir, '.plastic'));

/**
 * Runs cm. `stopOn`: output that means cm now waits for an answer it will never get (merge-to with
 * a conflict prints a line and never exits): it is stopped there, and what it printed comes back.
 */
export type CmRunner = (cwd: string, args: readonly string[], input?: string, opts?: { readonly stopOn?: RegExp; readonly timeoutMs?: number }) => Promise<string>;

/** Where cm is: on PATH, or the Windows installer's folder. */
function cmPath(): string {
  const found = findTool('cm');
  if (found) return found;
  const win = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PlasticSCM5', 'client', 'cm.exe');
  return process.platform === 'win32' && existsSync(win) ? win : 'cm';
}

/**
 * The diff `cm patch` runs: on PATH, else the one Git for Windows ships (cm refuses with "Diff not
 * found" otherwise). Undefined: leave it to cm.
 */
export function patchDiffTool(): string | undefined {
  if (process.platform !== 'win32' || findTool('diff')) return undefined;
  const gitExe = findTool('git');
  const candidates = [...(gitExe ? [path.join(path.dirname(gitExe), '..', 'usr', 'bin', 'diff.exe')] : []), path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'diff.exe')];
  return candidates.find((p) => existsSync(p));
}

/** cm's arguments with the diff tool added to a `cm patch` that makes a patch and names none. */
export const withPatchTool = (args: readonly string[], tool: string | undefined): readonly string[] =>
  tool && args[0] === 'patch' && !args.includes('--apply') && !args.some((a) => a.startsWith('--tool')) ? [...args, `--tool=${tool}`] : args;

/**
 * cm in a folder reached through a junction or a symlink (a project moved to a Dev Drive leaves one) reads
 * the workspace, but can't resolve an object named without its repository (`br:/main/x`): "Can't find
 * repository for object … or be run inside a workspace" (B2-102). That call runs again from the real folder.
 */
export const inRealFolder =
  (cm: CmRunner, realOf: (dir: string) => string = realpathSync.native): CmRunner =>
  (cwd, args, input, opts) =>
    cm(cwd, args, input, opts).catch((err: unknown) => {
      let real = cwd;
      try {
        real = realOf(cwd);
      } catch {
        // gone: the first error stands
      }
      if (real === cwd || !/be run inside a workspace/i.test(err instanceof Error ? err.message : String(err))) throw err;
      return cm(real, args, input, opts);
    });

/**
 * A comment with line breaks (one commit subject a line) can't go through cmd, so cm would start without
 * the UTF-8 console and drop stdin paths with letters outside ASCII. It goes in a file instead (UTF-8
 * with a BOM, so cm reads it as such), removed once cm is done.
 */
export const commentInFile =
  (cm: CmRunner): CmRunner =>
  async (cwd, args, input, opts) => {
    const at = args.findIndex((a) => a.startsWith('-c=') && /[\r\n]/.test(a));
    if (at < 0) return cm(cwd, args, input, opts);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-cm-'));
    const file = path.join(dir, 'comment.txt');
    writeFileSync(file, `﻿${args[at]!.slice(3)}`, 'utf8');
    try {
      return await cm(cwd, args.map((a, i) => (i === at ? `-commentsfile=${file}` : a)), input, opts);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

export const runCm: CmRunner = commentInFile(inRealFolder((cwd, args, input, opts) => cmRunner(cmPath(), [], process.platform === 'win32' && hasCm())(cwd, withPatchTool(args, args[0] === 'patch' ? patchDiffTool() : undefined), input, opts)));

/**
 * Windows: cm writes and reads in the console's code page (857 on a Turkish system, 437, 932…), so a
 * path with letters outside ASCII came back broken and a path sent on stdin was not found. Run
 * through cmd with the console on UTF-8 (`chcp 65001`), cm's output and input are UTF-8 as Node
 * reads and writes them. Each argument is quoted for the C runtime, then every cmd metacharacter
 * gets a caret (as cross-spawn does), so `%`, `&`, `"` and spaces in a file name stay as they are.
 * → undefined when an argument has a line break (cmd can't carry one): cm is then started directly.
 */
export function utf8ConsoleLine(bin: string, args: readonly string[]): string | undefined {
  if (args.some((a) => /[\r\n]/.test(a))) return undefined;
  const quoted = (a: string): string => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  const careted = (s: string): string => s.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');
  return `"chcp 65001>nul&${[bin, ...args].map((a) => careted(quoted(a))).join(' ')}"`;
}
/** Whether cm is installed here (not whether it's signed in). */
export const hasCm = (): boolean => cmPath() !== 'cm';

/** A cm runner for the program `bin`, `pre` before cm's own arguments (tests: node and a script standing in for cm). */
export const cmRunner =
  (bin: string, pre: readonly string[] = [], utf8Console = false): CmRunner =>
  (cwd, args, input, opts = {}) =>
  new Promise((resolve, reject) => {
    let said = '';
    let stopped = false;
    const line = utf8Console ? utf8ConsoleLine(bin, [...pre, ...args]) : undefined;
    const [program, programArgs] = line ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line]] : [bin, [...pre, ...args]];
    const child = execFile(program, programArgs, { cwd, maxBuffer: CM_OUTPUT_CAP, windowsHide: true, ...(line ? { windowsVerbatimArguments: true } : {}) }, (err, stdout, stderr) => {
      clearTimeout(late);
      if (stopped) return;
      if (!err) return resolve(stdout);
      const code = (err as NodeJS.ErrnoException).code;
      // Past the buffer cm is stopped, and what it printed is dropped (it can be a patch's raw binaries).
      reject(new Error(code === 'ENOENT' ? CM_MISSING : code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? CM_TOO_MUCH : (stderr || stdout || err.message).trim()));
    });
    // On Windows cm can start its merge tool (plastic.exe xmerge, hidden) and wait on it: stopping cm alone leaves the tool holding
    // cm's output open, so the call never ends (B2-78). Its whole tree is stopped.
    const stop = (): void => {
      if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
      else child.kill();
    };
    const late = setTimeout(stop, opts.timeoutMs ?? (CM_READS.has(args[0] ?? '') ? READ_MS : 10 * 60_000));
    if (opts.stopOn) {
      const stopOn = opts.stopOn;
      const hear = (chunk: Buffer | string): void => {
        said += String(chunk);
        if (stopped || !stopOn.test(said)) return;
        stopped = true;
        clearTimeout(late);
        stop();
        resolve(said);
      };
      child.stdout?.on('data', hear);
      // cm 11.0.16 says "There are pending file conflicts" on stderr, then waits (B2-78).
      child.stderr?.on('data', hear);
    }
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input ?? '');
  });

/** A cm read (where a workspace stands, a query) gets this long: past it the server isn't answering. Anything else gets 10 minutes unless told. */
export const READ_MS = 60_000;
const CM_READS = new Set(['status', 'find', 'wi', 'workspaceinfo', 'getstatus']);

/** The most of cm's output Beluga reads; past it cm is stopped and the call fails with CM_TOO_MUCH. */
export const CM_OUTPUT_CAP = 32 * 1024 * 1024;
export const CM_TOO_MUCH = 'Plastic’s answer is over 32 MB, more than Beluga reads';

export const CM_MISSING = 'Plastic’s cm command isn’t on this computer: install the Plastic SCM (Unity Version Control) client, then try again';

/**
 * The status line of `cm status --header`: "/main@repo@server (cs:57 - head)", or for a workspace
 * on a changeset "cs:50@repo@server (head:51)". Its exact layout varies between Plastic versions,
 * so only the branch, the changeset and "at head" are read.
 */
export function parseStatusHeader(out: string): Pick<PlasticLine, 'branch' | 'changeset' | 'atHead'> {
  const line = out.split('\n').map((l) => l.trim()).find((l) => /cs:\d+/.test(l)) ?? '';
  // A branch path can have spaces ("/main/Map and Party Updates") but never "@".
  const branch = /^(\/[^@]*)@/.exec(line)?.[1];
  const changeset = Number(/cs:(\d+)/.exec(line)?.[1]);
  const head = /head:(\d+)/.exec(line)?.[1];
  // "(cs:7 - head)" is at head; "(cs:3 - head:4)" is behind it (cm 11).
  const atHead = /-\s*head(?![:\w])/.test(line) ? true : head !== undefined ? Number(head) === changeset : /\(cs:\d+\)/.test(line) ? false : undefined;
  return { ...(branch ? { branch } : {}), ...(Number.isFinite(changeset) ? { changeset } : {}), ...(atHead !== undefined ? { atHead } : {}) };
}

/** The new changeset in `cm checkin`'s output ("Created changeset cs:58@…"). */
export const checkedInAs = (out: string): number | undefined => {
  const n = /cs:(\d+)/.exec(out)?.[1];
  return n ? Number(n) : undefined;
};

/** Commits on `branch` since Plastic last matched it. No mark yet: main is taken as matching Plastic now. */
export async function toCheckIn(root: string, branch: string): Promise<number> {
  // One git call: the count fails only when there's no mark yet (or no branch, where update-ref fails too).
  const count = await tryGit(root, ['rev-list', '--count', `${PLASTIC_MARK}..refs/heads/${branch}`]);
  if (count === undefined) {
    // shortcut: the first time, main is assumed to be what Plastic has; a project whose git history ran ahead of Plastic before Beluga saw it checks those commits in by hand once.
    await tryGit(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
    return 0;
  }
  return Number(count.trim()) || 0;
}

/** Where the Plastic branch the project shares main on is kept: the first one Beluga saw the main folder on. */
const BRANCH_KEY = 'beluga.plasticBranch';

/** The project's Plastic branch; `seen` becomes it when none is kept yet. */
export async function plasticBranchOf(root: string, seen?: string): Promise<string | undefined> {
  const kept = (await tryGit(root, ['config', '--get', BRANCH_KEY]))?.trim();
  if (kept || !seen) return kept || undefined;
  await tryGit(root, ['config', BRANCH_KEY, seen]);
  return seen;
}

/** Why main can't be exchanged with Plastic from this `cm status`: the main folder's workspace isn't on the project's branch. */
async function offBranch(root: string, status: string, then: string): Promise<string | undefined> {
  const on = parseStatusHeader(status).branch;
  const expected = await plasticBranchOf(root, on);
  if (!on) return `The main folder’s Plastic workspace isn’t on a branch (it’s on a changeset): switch it to ${expected ?? 'its branch'} in Plastic, then ${then}`;
  if (on !== expected) return `The main folder’s Plastic workspace is on ${on}, not ${expected}: switch it back in Plastic, then ${then}`;
  return undefined;
}

/**
 * Ask Plastic where the main folder stands (a "fetch": no files change). When the workspace is at
 * head on the project's branch, git has nothing pending and `cm status --short` lists nothing, main
 * is exactly what Plastic has: the mark moves there (main and Plastic brought together by hand, or
 * by your agent, count as matching). Anything not read for sure leaves the mark where it was.
 */
export async function plasticStatus(root: string, branch: string, cm: CmRunner = runCm): Promise<PlasticLine> {
  let out: string;
  try {
    out = await cm(root, ['status', '--header']);
  } catch (err) {
    return { toCheckIn: await toCheckIn(root, branch), checkedAt: Date.now(), error: errText(err) };
  }
  const head = parseStatusHeader(out);
  const off = await offBranch(root, out, 'check');
  if (head.atHead === true && !off && (await toCheckIn(root, branch))) {
    const line = await defaultBranch(root, branch);
    // Only paths, one a line: an empty answer is the one sure "nothing changed here".
    const changed = line.onDefault && !line.dirty && !line.operation ? await cm(root, ['status', '--short']).catch(() => undefined) : undefined;
    if (changed !== undefined && !changed.split('\n').some((l) => l.trim() && !/cs:\d+/.test(l))) await tryGit(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
  }
  return { ...head, toCheckIn: await toCheckIn(root, branch), checkedAt: Date.now(), ...(off ? { error: off } : {}) };
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const lastLine = (s: string): string => s.trim().split('\n').filter(Boolean).at(-1) ?? s;

/**
 * How paths go to cm: on stdin ("-"), so a long list never hits the command line's limit. cm reads
 * stdin in the console's code page: runCm keeps that UTF-8 on Windows (checked with cm 11.0.16 and
 * names like "görev/düzeltme şğı.txt"), and commentInFile keeps a multi-line comment from turning it off.
 */
export const cmPaths = (paths: readonly string[]): { readonly args: readonly string[]; readonly input: string } => ({ args: ['-'], input: paths.join('\n') });
const label = (plastic: string | undefined): string => `Plastic ${plastic ?? ''}`.trim();
/** cm's words when others checked in to the same files since this workspace's changeset. */
const NEEDS_UPDATE = /not.{0,20}head|update.{0,40}(first|before)|merge (is )?(needed|required)|out of date|newer (version|revision)/i;

/**
 * Update main from Plastic: `cm update` in the main folder, then what came in becomes one commit on
 * main. Only from a clean main folder on main with nothing waiting to check in: anything else comes
 * back to decide about (the same outcomes as a git update).
 */
export async function plasticUpdate(root: string, base: string, plasticBranch?: string, cm: CmRunner = runCm): Promise<UpdateOutcome> {
  const line = await defaultBranch(root, base);
  const upstream = label(plasticBranch);
  if (line.operation) return { kind: 'busy', operation: line.operation };
  if (!line.onDefault) return { kind: 'failed', message: `The main folder is on ${line.current ?? 'a detached HEAD'}: switch it to ${line.branch}, then update from Plastic` };
  const pending = await toCheckIn(root, line.branch);
  if (pending) return { kind: 'failed', message: `${line.branch} has ${pending} commit${pending === 1 ? '' : 's'} not checked in to ${upstream}: check ${pending === 1 ? 'it' : 'them'} in first, then update` };
  const dirty = await dirtyFiles(root);
  if (dirty.length) return { kind: 'failed', message: `The main folder has ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 3).join(', ')}${dirty.length > 3 ? '…' : ''}). Commit or move them, then update from Plastic` };
  let out: string;
  try {
    const off = await offBranch(root, await cm(root, ['status', '--header']), 'update');
    if (off) return { kind: 'failed', message: off };
    out = await cm(root, ['update']);
  } catch (err) {
    return { kind: 'failed', message: `Couldn’t update from Plastic: ${lastLine(errText(err))}` };
  }
  const came = await dirtyFiles(root);
  if (!came.length) {
    await git(root, ['update-ref', PLASTIC_MARK, 'HEAD']);
    return { kind: 'up_to_date', branch: line.branch, upstream, ahead: 0 };
  }
  const at = checkedInAs(out);
  await git(root, ['add', '-A']);
  await git(root, ['commit', '--no-verify', '-m', `Update from ${upstream}${at ? ` (cs:${at})` : ''}`], 120_000);
  await git(root, ['update-ref', PLASTIC_MARK, 'HEAD']);
  return { kind: 'updated', branch: line.branch, upstream, commits: 1 };
}

/**
 * Push main to Plastic: check in the files the commits since PLASTIC_MARK changed (never anything
 * else you're editing in the main folder), with their subjects as the comment.
 */
export async function plasticCheckin(root: string, base: string, plasticBranch?: string, cm: CmRunner = runCm): Promise<PushMainOutcome> {
  const line = await defaultBranch(root, base);
  const upstream = label(plasticBranch);
  const branch = line.branch;
  if (line.operation) return { kind: 'busy', operation: line.operation };
  if (!line.onDefault) return { kind: 'elsewhere', branch, current: line.current ?? 'a detached HEAD' };
  const commits = await toCheckIn(root, branch);
  if (!commits) return { kind: 'nothing', branch, upstream };
  const range = `${PLASTIC_MARK}..refs/heads/${branch}`;
  const files = (await git(root, ['diff', '--name-only', '--no-renames', '-z', range])).split('\0').filter(Boolean);
  const editing = new Set(await dirtyFiles(root));
  const overlap = files.filter((f) => editing.has(f));
  if (overlap.length) return { kind: 'dirty', branch, upstream, files: overlap };
  if (!files.length) {
    await git(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
    return { kind: 'nothing', branch, upstream };
  }
  const subjects = (await git(root, ['log', '--reverse', '--format=%s', range])).trim();
  const comment = subjects.length > 2000 ? `${subjects.slice(0, 1997)}…` : subjects;
  let out: string;
  try {
    // Never onto another branch: someone may have switched the main folder's workspace in the Plastic client.
    const off = await offBranch(root, await cm(root, ['status', '--header']), 'check in');
    if (off) return { kind: 'rejected', branch, upstream, message: off };
    // --dependencies: a new file's new folder goes in with it (cm refuses the file alone).
    const paths = cmPaths(files.map((f) => path.join(root, f)));
    out = await cm(root, ['checkin', ...paths.args, '--all', '--private', '--dependencies', `-c=${comment}`], paths.input);
  } catch (err) {
    const raw = errText(err);
    if (raw === CM_MISSING) return { kind: 'failed', message: raw };
    if (NEEDS_UPDATE.test(raw)) return { kind: 'conflict', branch, upstream, files };
    return { kind: 'rejected', branch, upstream, message: lastLine(raw) };
  }
  await git(root, ['update-ref', PLASTIC_MARK, `refs/heads/${branch}`]);
  const at = checkedInAs(out);
  return { kind: 'pushed', branch, upstream: at ? `${upstream} as cs:${at}` : upstream, commits, rebased: 0, plastic: true };
}

export type PlasticReviewOutcome =
  | { readonly kind: 'opened' | 'updated'; readonly review: PlasticReview }
  | { readonly kind: 'nothing'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * "beluga/abc-5 task" under "/main" → "/main/beluga-abc-5-task": Plastic branch names keep to one level
 * each. Whatever the worktree's name is (any language, any naming rule), the result is one valid level.
 */
export const reviewBranchName = (parent: string, gitBranch: string): string =>
  `${parent.replace(/\/+$/, '')}/${gitBranch.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '') || 'beluga-review'}`;

/** The repository spec ("game@cloud") from `cm status`'s line: "/main@game@cloud (cs:57 - head)" or "cs:50@game@cloud (…)". */
export const repSpecOf = (out: string): string | undefined => {
  const line = out.split('\n').map((l) => l.trim()).find((l) => /cs:\d+/.test(l)) ?? '';
  // Unity Cloud names have spaces ("Cloud Repositories/game@org@unity"): up to the " (cs:…" part.
  return /^(?:\/[^@]*|cs:\d+)@(.+?)\s+\(/.exec(line)?.[1] ?? /^(?:\/[^@]*|cs:\d+)@(\S+)/.exec(line)?.[1];
};

/** The review number in `cm codereview`'s answer: a line that is only the new review's id. */
export const reviewIdOf = (out: string): number | undefined => {
  const n = /^\s*(\d+)\s*$/m.exec(out)?.[1];
  return n ? Number(n) : undefined;
};

/** cm's words when a name is taken (a branch create); "does not exist" never matches. */
export const ALREADY_EXISTS = /already exists/i;
/** cm's words when a check-in finds nothing changed. */
const NOTHING_TO_CHECK_IN = /nothing to check ?in|no changes to check ?in/i;

/** Take away a project's review workspace: unregistered in Plastic, its folder deleted (Remove project). */
export async function dropReviewWorkspace(dir: string, cm: CmRunner = runCm): Promise<void> {
  if (!existsSync(dir)) return;
  if (isPlasticWorkspace(dir)) await cm(path.dirname(dir), ['workspace', 'delete', dir]).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}

/**
 * Paths split so each cm call stays under cmd's 8191-character command line (Windows runs cm through
 * cmd, utf8ConsoleLine): a path counts with its quotes and carets. One longer than `max` goes alone.
 */
export function inChunks(paths: readonly string[], max = 6000): string[][] {
  const chunks: string[][] = [];
  let size = max;
  for (const p of paths) {
    const cost = p.length + 5 + (p.match(/[()\][%!^"`<>&|;, *?]/g)?.length ?? 0);
    if (size + cost > max) {
      chunks.push([]);
      size = 0;
    }
    chunks[chunks.length - 1]!.push(p);
    size += cost;
  }
  return chunks;
}

/**
 * Check in what a worktree's commits changed to its Plastic child branch, and open its review the
 * first time (`review`: the one it has). `ws`: the worktree; `into`: what it merges into (main);
 * `dir`: the project's review workspace, made on first use.
 */
export async function requestPlasticReview(opts: { root: string; ws: string; gitBranch: string; into: string; title: string; dir: string; review?: PlasticReview }, cm: CmRunner = runCm): Promise<PlasticReviewOutcome> {
  const { root, ws, dir, review } = opts;
  const head = (await git(ws, ['rev-parse', 'HEAD'])).trim();
  if (review?.head === head) return { kind: 'nothing', message: `Plastic review #${review.id} already has every commit here` };
  // A new review: what changed since main. An update: what changed since the last check-in, on top of what the review's branch has.
  const from = review ? review.head : (await tryGit(ws, ['merge-base', 'HEAD', opts.into]))?.trim();
  if (!from) return { kind: 'failed', message: `${opts.gitBranch} shares no history with ${opts.into}` };
  if (review && (await tryGit(ws, ['cat-file', '-e', `${review.head}^{commit}`])) === undefined) return { kind: 'failed', message: `${opts.gitBranch}’s history changed since Plastic review #${review.id}: ask for a new review` };
  const files = (await git(ws, ['diff', '--name-only', '--no-renames', '-z', `${from}..${head}`])).split('\0').filter(Boolean);
  if (!files.length) return { kind: 'nothing', message: `${opts.gitBranch} changes nothing ${opts.into} doesn’t have` };
  try {
    const status = await cm(root, ['status']);
    const rep = repSpecOf(status);
    if (!rep) return { kind: 'failed', message: 'Couldn’t read the Plastic repository from cm status' };
    let branch = review?.branch ?? reviewBranchName(parseStatusHeader(status).branch ?? '/main', opts.gitBranch);
    if (!isPlasticWorkspace(dir)) {
      mkdirSync(path.dirname(dir), { recursive: true });
      await cm(path.dirname(dir), ['workspace', 'create', path.basename(dir), dir, `rep:${rep}`]);
    }
    // Beluga's own workspace: anything a failed try left there goes, then it moves to the review's branch.
    await cm(dir, ['partial', 'undo', '.', '-r']).catch(() => undefined);
    // Undo keeps files Plastic never had (a failed try's new files), and the patch would stop on them.
    for (const m of (await cm(dir, ['status', '--private', '--machinereadable'])).matchAll(/^PR (.+) (?:True|False) \S+\r?$/gm)) {
      const p = path.resolve(dir, m[1]!);
      if (within(dir)(p)) rmSync(p, { recursive: true, force: true });
    }
    // A new review gets a branch of its own: a worktree named like an existing Plastic branch (someone's,
    // or a task's) never checks in onto it; the name gets "-2", "-3"… instead.
    for (let n = 1; !review; n++) {
      const name = n === 1 ? branch : `${branch}-${n}`;
      const made = await cm(dir, ['branch', 'create', `br:${name}`, `-c=${opts.title}`]).then(
        () => true,
        (err: unknown) => {
          if (n < 20 && ALREADY_EXISTS.test(errText(err))) return false;
          throw err;
        },
      );
      if (made) {
        branch = name;
        break;
      }
    }
    // A new branch starts at Plastic's newest changeset on its parent, which may be newer than this worktree's base.
    // A partial (Gluon) workspace: "-/" unloads what earlier reviews loaded, then only the files this one
    // changes load, so the workspace never downloads the whole branch. New files aren't on Plastic yet (--ignorefailed).
    const load = files.map((f) => `+/${f}`);
    const [first = [], ...more] = inChunks(load);
    await cm(dir, ['partial', 'switch', `br:${branch}`, '--configure', '-/', ...first, '--ignorefailed']);
    for (const chunk of more) await cm(dir, ['partial', 'configure', ...chunk, '--ignorefailed']);
    // Checked out first: Plastic spots a change by size and time, so a same-size edit written a moment after the download looks unchanged.
    const loaded = files.filter((f) => existsSync(path.join(dir, f))).map((f) => path.join(dir, f));
    for (const chunk of inChunks(loaded)) await cm(dir, ['partial', 'checkout', ...chunk, '--ignorefailed']);
    // So the worktree's changes go in as a patch, never as whole files: what teammates changed since stays.
    // Lines they changed too don't apply, and nothing is checked in. The worktree and its index stay as they are.
    const patch = await git(ws, ['diff', '--binary', '--no-renames', '--full-index', `${from}..${head}`]);
    const gitDir = path.resolve(ws, (await git(ws, ['rev-parse', '--git-dir'])).trim());
    try {
      await gitInput(dir, [`--git-dir=${gitDir}`, `--work-tree=${dir}`, 'apply', '--whitespace=nowarn', '-'], patch);
    } catch (err) {
      await cm(dir, ['partial', 'undo', '.', '-r']).catch(() => undefined);
      return { kind: 'failed', message: `Plastic ${branch} changed the same lines since ${opts.gitBranch} began (${lastLine(errText(err)).replace(/^error:\s*/, '')}): update ${opts.into} from Plastic, bring it into this worktree, then try again` };
    }
    // --dependencies: a new file in a new folder needs the folder checked in with it.
    const paths = cmPaths(files.map((f) => path.join(dir, f)));
    const out = await cm(dir, ['partial', 'checkin', ...paths.args, '--all', '--private', '--dependencies', `-c=${opts.title}`], paths.input).catch((err: unknown) => {
      if (NOTHING_TO_CHECK_IN.test(errText(err))) return undefined;
      throw err;
    });
    // The branch has these files as they are already: the review is up to date, or a new one has nothing to show.
    if (out === undefined) return review ? { kind: 'updated', review: { ...review, head } } : { kind: 'nothing', message: `Plastic ${branch} already has every change here` };
    const changeset = checkedInAs(out) ?? review?.changeset;
    if (review) return { kind: 'updated', review: { ...review, head, ...(changeset ? { changeset } : {}) } };
    const id = reviewIdOf(await cm(dir, ['codereview', `br:${branch}`, opts.title]));
    if (!id) return { kind: 'failed', message: `Checked in to ${branch}, but Plastic didn’t say the review’s number` };
    return { kind: 'opened', review: { id, branch, head, ...(changeset ? { changeset } : {}), status: 'Under review', checkedAt: Date.now() } };
  } catch (err) {
    return { kind: 'failed', message: lastLine(errText(err)) };
  }
}

/** A review's state now (`cm find review`): "Under review", "Reviewed" or "Rework required". */
export async function plasticReviewStatus(dir: string, review: PlasticReview, cm: CmRunner = runCm): Promise<PlasticReview> {
  try {
    const out = (await cm(dir, ['find', 'review', `where id=${review.id}`, '--format={status}', '--nototal'])).trim();
    const { error: _e, ...rest } = review;
    // cm 11 answers "Status Under review"; older ones the bare value.
    return out ? { ...rest, status: lastLine(out).trim().replace(/^Status\s+/i, ''), checkedAt: Date.now() } : { ...review, error: `Plastic has no review #${review.id}`, checkedAt: Date.now() };
  } catch (err) {
    return { ...review, error: lastLine(errText(err)), checkedAt: Date.now() };
  }
}

/**
 * A path cm gave, from `dir`; undefined when it isn't inside. cm says where the files really are: a
 * project moved onto a Dev Drive is still known by its old path, a link to there.
 */
export function within(dir: string): (abs: string) => string | undefined {
  let real = dir;
  try {
    real = realpathSync.native(dir);
  } catch {
    // Not there (yet): its own path is all there is.
  }
  return (abs) => [dir, real].map((base) => path.relative(base, abs)).find((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}
