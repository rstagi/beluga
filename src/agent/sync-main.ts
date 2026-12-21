import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gitEnv } from '../workspaces/git.js';
import { mergeComment } from '../workspaces/plastic-tasks.js';
import { HARMLESS_REDIRECT, isReadOnlyCommand, segments, words } from './read-only.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * "Let Claude handle it" for updating a project's main folder: one run that may, beyond reading,
 * only sync git (fetch, pull, merge, rebase --continue/--abort, stash, resolving conflicted files,
 * and committing the resolution). Never push, never discard: everything else in the main folder
 * stays blocked, as in any questions-only run (see policy.ts).
 */

export interface SyncScope {
  /** What this run brings up to date: the default branch, its upstream ("origin/main") and remote. */
  readonly branch?: string;
  readonly upstream?: string;
  /** A merge or rebase is stopped halfway in the main folder (only then may Claude commit). */
  readonly midOperation?: () => boolean;
  /** This file (absolute path) has unresolved conflicts: Claude may edit it. */
  readonly conflicted?: (absPath: string) => boolean;
  /** The main folder is a Plastic workspace: Plastic's sync commands too, and committing what came in. */
  readonly plastic?: boolean;
  /** With plastic: the main folder is only a Plastic workspace (no git). Update and undo set-aside files; never check in or merge. */
  readonly native?: boolean;
  /** Native Plastic: Claude may write this file (absolute path): one under .beluga/scratch, or one it set aside there first. */
  readonly writable?: (absPath: string) => boolean;
  /** Native Plastic: this path (as cm is given it) has a copy in .beluga/scratch, so `cm undo` on it loses nothing. */
  readonly setAside?: (file: string) => boolean;
  /** The project's git is kept outside its folder: git commands name it with exactly these two options. */
  readonly sideGit?: { readonly gitDir: string; readonly workTree: string };
  /** Whether a path names a folder of the main folder (a Plastic sync run names files only). */
  readonly folder?: (p: string) => boolean;
}

/** Environment settings that only keep git from opening an editor or prompting. */
const ENV_OK = /^(GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR)=(true|:)$|^GIT_MERGE_AUTOEDIT=no$|^GIT_TERMINAL_PROMPT=0$/;

/**
 * Shell syntax a sync command never needs, refused outright (escapes, expansions, globs, braces,
 * history, redirection is checked separately): what the checker can't see, the shell can't do.
 */
const UNSAFE_SYNTAX = /[\\$`{}()*?[\]~!<>]/;

const QUIET = ['-q', '--quiet', '-v', '--verbose', '--progress', '--no-progress'];
// No --prune: with a refspec it deletes local branches and tags.
const FETCH_FLAGS = new Set([...QUIET, '--no-recurse-submodules', '--dry-run', '--no-tags']);
const PULL_FLAGS = new Set([...QUIET, '--ff-only', '--ff', '--no-ff', '--rebase', '-r', '--no-rebase', '--rebase=true', '--rebase=false', '--rebase=merges', '--autostash', '--no-autostash', '--no-edit', '--stat', '--no-stat', '-n', '--no-tags', '--no-recurse-submodules']);
const MERGE_FLAGS = new Set([...QUIET, '--ff-only', '--ff', '--no-ff', '--no-edit', '--continue', '--abort', '--stat', '--no-stat', '--log', '--no-log', '--no-commit', '--autostash']);
const STASH_PUSH_FLAGS = new Set(['-u', '--include-untracked', '-q', '--quiet', '--keep-index', '-k']);
const ADD_FLAGS = new Set(['-A', '--all', '-u', '--update', '-v', '--verbose', '--']);
const COMMIT_FLAGS = new Set(['--no-edit', '-q', '--quiet']);

/** A branch name ("main", "feature/x"): no paths, URLs, refspecs or ranges. */
const BRANCH = /^[\w-]+(\.[\w-]+)*(\/[\w-]+(\.[\w-]+)*)*$/;
const STASH_SHA = /^[0-9a-f]{7,40}$/i;

/** Flags from an allowed set, plus `-m <message>` / `--message=…` where messages are allowed. */
function flagsOk(args: readonly string[], allowed: ReadonlySet<string>, opts: { message?: boolean } = {}): { ok: boolean; positional: string[] } {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (opts.message && (a === '-m' || a === '--message')) {
      i++;
      continue;
    }
    if (opts.message && a.startsWith('--message=')) continue;
    if (a.startsWith('-')) {
      if (!allowed.has(a)) return { ok: false, positional };
      continue;
    }
    positional.push(a);
  }
  return { ok: true, positional };
}

/** The remote this run syncs with ("origin" from "origin/main"). */
const remoteOf = (scope: SyncScope): string => scope.upstream?.split('/')[0] || 'origin';

/** `fetch`/`pull` positionals: the run's remote, then branch names. */
const remoteAndBranches = (positional: readonly string[], scope: SyncScope): boolean => (positional.length === 0 || positional[0] === remoteOf(scope)) && positional.slice(1).every((b) => BRANCH.test(b));

/** What a merge may bring in: the upstream (or FETCH_HEAD after a fetch), or the branch on the remote. */
const mergeable = (ref: string, scope: SyncScope): boolean => ref === 'FETCH_HEAD' || ref === scope.upstream || (BRANCH.test(ref) && ref.startsWith(`${remoteOf(scope)}/`));

/** Paths after a literal `--`, every one of them a file with conflicts right now. */
function conflictedPaths(rest: readonly string[], scope: SyncScope): boolean {
  const at = rest.indexOf('--');
  if (at < 0) return false;
  const paths = rest.slice(at + 1);
  return paths.length > 0 && paths.every((p) => !p.startsWith('-') && Boolean(scope.conflicted?.(p)));
}

function syncGit(args: readonly string[], scope: SyncScope): boolean {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) {
    if (['--no-pager', '-P', '--no-optional-locks'].includes(args[i]!)) i++;
    // -C (another folder) and -c (settings that run programs) are never part of syncing main.
    else return false;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  switch (sub) {
    case 'fetch': {
      const f = flagsOk(rest, FETCH_FLAGS);
      return f.ok && f.positional.length <= 2 && remoteAndBranches(f.positional, scope);
    }
    case 'pull': {
      const f = flagsOk(rest, PULL_FLAGS);
      return f.ok && f.positional.length <= 2 && remoteAndBranches(f.positional, scope);
    }
    case 'merge': {
      const f = flagsOk(rest, MERGE_FLAGS, { message: true });
      const goingOn = rest.includes('--continue') || rest.includes('--abort');
      return f.ok && (goingOn ? f.positional.length === 0 : f.positional.length === 1 && mergeable(f.positional[0]!, scope));
    }
    case 'rebase':
      // Going on or backing out of a rebase that's stopped; never --skip (it drops a commit).
      return rest.length === 1 && (rest[0] === '--continue' || rest[0] === '--abort');
    case 'stash': {
      const [what = 'push', ...more] = rest;
      // Back by its own hash only: the stash list is shared with other worktrees and sessions.
      if (what === 'pop' || what === 'apply') return more.length === 1 && STASH_SHA.test(more[0]!);
      if (what === 'push' || what === 'save' || what.startsWith('-')) {
        const f = flagsOk(what.startsWith('-') ? rest : more, STASH_PUSH_FLAGS, { message: true });
        return f.ok && (what === 'save' ? f.positional.length <= 1 : f.positional.length === 0);
      }
      // list and show are reads (read-only.ts checks their flags); drop, clear, branch… are not allowed.
      return false;
    }
    case 'checkout':
    case 'restore': {
      // Only taking one side of a conflict (or re-creating its markers), for conflicted files after `--`.
      const at = rest.indexOf('--');
      const flags = at < 0 ? rest : rest.slice(0, at);
      if (flags.some((a) => !a.startsWith('-'))) return false;
      const side = flags.some((a) => ['--ours', '--theirs', '-m', '--merge'].includes(a));
      const staged = sub === 'restore' && flags.length === 1 && (flags[0] === '--staged' || flags[0] === '-S');
      const known = flags.every((a) => ['--ours', '--theirs', '-m', '--merge', '-q', '--quiet', ...(sub === 'restore' ? ['--staged', '-S'] : [])].includes(a));
      return known && (side || staged) && conflictedPaths(rest, scope);
    }
    case 'add': {
      const f = flagsOk(rest, ADD_FLAGS);
      // A Plastic workspace's main folder holds your own edits too: only the files named, never all of them.
      if (scope.plastic) return f.ok && f.positional.length > 0 && f.positional.every(namedPath(scope)) && !rest.some((a) => ['-A', '--all', '-u', '--update'].includes(a));
      return f.ok && (f.positional.length > 0 || rest.some((a) => a === '-A' || a === '--all' || a === '-u' || a === '--update'));
    }
    case 'commit': {
      // Only to conclude a merge or rebase (never to commit your own changes for you).
      if (scope.midOperation?.()) {
        const f = flagsOk(rest, COMMIT_FLAGS, { message: true });
        return f.ok && f.positional.length === 0;
      }
      // In a Plastic workspace, also to commit what Plastic brought in: named paths only, so the user's other edits stay out.
      if (!scope.plastic) return false;
      const f = flagsOk(rest, new Set([...COMMIT_FLAGS, '--']), { message: true });
      return f.ok && f.positional.length > 0 && f.positional.every(namedPath(scope));
    }
    default:
      return false;
  }
}

function syncSegment(segment: string, scope: SyncScope): boolean {
  const all = words(segment);
  const start = all.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  if (start < 0) return false;
  if (!all.slice(0, start).every((w) => ENV_OK.test(w))) return false;
  const [program, ...args] = all.slice(start);
  if (program === 'cm') return scope.plastic === true && syncCm(args, scope);
  // A native Plastic main folder has no git.
  return program === 'git' && !scope.native && syncGit(withoutSideGit(args, scope), scope);
}

/** Paths a check-in names: never none, and never the whole workspace. */
function checkinPaths(args: readonly string[], scope: SyncScope): boolean {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-c' || a === '--comment') i++;
    else if (a.startsWith('-c=') || a.startsWith('--comment=')) continue;
    else if (a.startsWith('-')) {
      if (!CHECKIN_FLAGS.has(a)) return false;
    } else paths.push(a);
  }
  return paths.length > 0 && paths.every(namedPath(scope));
}

function syncCm(args: readonly string[], scope: SyncScope): boolean {
  const [sub = '', ...rest] = args;
  if (scope.native) {
    // One file at a time, and only one whose own version was copied to .beluga/scratch first.
    if (sub === 'undo') return rest.length === 1 && !rest[0]!.startsWith('-') && Boolean(scope.setAside?.(rest[0]!));
    return PLASTIC_SYNC.has(sub);
  }
  if (sub === 'checkin' || sub === 'ci') return checkinPaths(rest, scope);
  return PLASTIC_SYNC.has(sub);
}

/** A path with forward slashes: git takes them on Windows too, and a sync command may have no backslash. */
const slashed = (p: string): string => p.replace(/\\/g, '/');

/** git's arguments without the leading --git-dir/--work-tree that name this project's own side git (any other stays, and is refused). */
function withoutSideGit(args: readonly string[], scope: SyncScope): readonly string[] {
  const side = scope.sideGit;
  if (!side) return args;
  const own = new Set([`--git-dir=${path.resolve(side.gitDir)}`, `--work-tree=${path.resolve(side.workTree)}`]);
  let i = 0;
  while (i < args.length && /^--(git-dir|work-tree)=/.test(args[i]!) && own.has(args[i]!.replace(/=(.*)$/, (_m, p: string) => `=${path.resolve(p)}`))) i++;
  return args.slice(i);
}

/**
 * Plastic's commands a sync run in a Plastic workspace may use: looking and updating (never merge,
 * undo, remove or delete). Check-ins name their paths (checkinPaths); a native main folder never
 * checks in, and its `undo` of a set-aside file is checked on its own.
 */
const PLASTIC_SYNC = new Set(['status', 'update', 'diff', 'log', 'find', 'wi', 'workspaceinfo', 'history', 'getstatus', 'cat']);
const CHECKIN_FLAGS = new Set(['--all', '-a', '--private', '--machinereadable']);

/** A file named on its own: not a folder (the whole one or one in it), not a path out of it or from a root, not a pattern or pathspec trick. */
const namedPath = (scope: SyncScope) => (p: string): boolean =>
  !/^\.?[\\/]?$/.test(p) && !p.startsWith(':') && !/[*?[]/.test(p) && !p.split(/[\\/]/).includes('..') && !path.isAbsolute(p) && !/^[A-Za-z]:/.test(p) && !/[\\/]$/.test(p) && !scope.folder?.(p);

/**
 * The task your agent gets when Plastic and main both moved on: in the main folder, which is
 * the Plastic workspace, it brings Plastic's new changesets in and checks main's own commits in.
 */
export function plasticSyncPrompt(ctx: { branch: string; plastic: string; situation: string; dirty?: readonly string[]; sideGit?: { readonly gitDir: string; readonly workTree: string } }): string {
  const dirty = ctx.dirty?.length ? `\nUncommitted changes in the main folder (keep them): ${ctx.dirty.slice(0, 30).join(', ')}${ctx.dirty.length > 30 ? ` and ${ctx.dirty.length - 30} more` : ''}.` : '';
  return [
    `Bring ${ctx.branch} and ${ctx.plastic} together. The main folder is a Plastic SCM workspace and a local git repository at once: Beluga keeps worktrees in git, and Plastic is where the work is shared. ${ctx.branch}'s commits since Plastic last matched are \`git log refs/beluga/plastic..${ctx.branch}\`.`,
    `What Beluga found: ${ctx.situation}${dirty}`,
    ...(ctx.sideGit ? [`Beluga keeps this project's git outside its folder, so plain git here finds no repository. Write every git command as git --git-dir=${slashed(ctx.sideGit.gitDir)} --work-tree=${slashed(ctx.sideGit.workTree)} <command>.`] : []),
    '',
    '1. Look first: git status, git log --oneline -10, cm status.',
    `2. Bring Plastic's new changesets into the workspace (cm update; resolve conflicts keeping both sides' intent, and ask me with a question if one needs a decision only I can make), then commit the result on ${ctx.branch}: git add <those files>, then git commit -m "<message>" -- <those files>. Beluga refuses a commit that names no files unless a merge is in progress.`,
    `3. Check in to Plastic the files ${ctx.branch}'s own commits changed (cm checkin <paths> --all --private -c "<their subjects>"), and nothing else I'm editing.`,
    '4. Never discard anything (no cm undo, git reset --hard, clean, checkout -- <file>, stash drop), and never delete branches or changesets.',
    `5. Finish with a short explanation: what you did, what conflicted and how you resolved it, and where ${ctx.branch} and Plastic stand now (git status, cm status).`,
  ].join('\n');
}

/** A conflict whose other side is another task's work: that task's agent knows what it meant. */
const ASK_ITS_AGENT = "When you can't tell what the other side of a conflict meant and it came from another task here, ask that task's agent (list_chats finds its chat, send_to_chat asks it, wait_for_chat waits for its answer), when you have those tools.";

/**
 * "Solve merge conflict": the worktree's agent merges its branch into the main folder. Where git is
 * outside that folder plain git finds nothing there, and a Plastic workspace is checked in by the owner.
 */
export function mergeIntoMainPrompt(ctx: { branch: string; mainFolder: string; conflicts: readonly string[]; dirty?: readonly string[]; plastic?: boolean; sideGit?: { readonly gitDir: string; readonly workTree: string } }): string {
  const list = ctx.conflicts.length ? ` Conflicting files: ${ctx.conflicts.join(', ')}.` : '';
  return [
    `Merge branch ${ctx.branch} into the main checkout at ${ctx.mainFolder}. Resolve any conflicts carefully, keeping both sides' intent, then run the tests and commit the merge.${list}`,
    "If git refuses because untracked files in the main checkout would be overwritten: compare each with the branch's version; one that is the same or a generated file (a lockfile an install made) can go; ask the user before you delete anything else.",
    // force (B2-71): the main folder has the owner's own uncommitted changes; the merge goes in anyway, and they stay.
    ...(ctx.dirty?.length
      ? [
          `The main checkout has uncommitted changes that are mine: ${ctx.dirty.slice(0, 30).join(', ')}${ctx.dirty.length > 30 ? ` and ${ctx.dirty.length - 30} more` : ''}. Keep them: git stash push -m "before merging ${ctx.branch}", merge and commit, then git stash apply (not pop) and resolve what conflicts there, keeping both sides' intent. Leave my changes uncommitted. Drop that stash entry only once git stash apply went in with nothing lost.`,
          'Never discard anything (no git reset --hard, clean, checkout -- <file>, restore), and end with the merge committed in the main checkout.',
        ]
      : []),
    ASK_ITS_AGENT,
    ...(ctx.sideGit ? [`Beluga keeps this project's git outside that folder, so plain git there finds no repository. Write every git command for it as git --git-dir=${slashed(ctx.sideGit.gitDir)} --work-tree=${slashed(ctx.sideGit.workTree)} <command>.`] : []),
    ...(ctx.plastic ? ['The main checkout is also a Plastic SCM workspace: never run cm there and never check in; the owner checks main in to Plastic from Beluga.'] : []),
  ].join('\n');
}

/**
 * "Solve merge conflict" for a Plastic task: Beluga already brought `into` into the task's folder
 * (Plastic recorded the merge) and wrote conflict markers in `conflicts`. The agent resolves them
 * and checks in on the task's branch; Merge then has nothing left to conflict on.
 */
export function plasticSolvePrompt(ctx: { branch: string; into: string; conflicts: readonly string[]; pending?: boolean; straight?: boolean; kept?: Readonly<Record<string, 'task' | 'branch'>>; aside?: boolean }): string {
  // Files that aren't text: the owner picked a side of each, and Beluga laid it in place (B2-108). The agent must not undo that pick.
  const picked = Object.entries(ctx.kept ?? {});
  const kept = picked.length
    ? [`The owner picked which version to keep of ${picked.length === 1 ? 'a file' : 'files'} that can’t be merged: ${picked.map(([file, side]) => `${file} (${side === 'task' ? 'this task’s version' : `${ctx.into}’s version`})`).join(', ')}. Beluga already put ${picked.length === 1 ? 'that version' : 'those versions'} in place: leave ${picked.length === 1 ? 'it' : 'them'} exactly as ${picked.length === 1 ? 'it is' : 'they are'}, also when it replaces this task’s own change.`]
    : [];
  // Straight to its branch with no branch of its own (B2-171): the files stay pending, and Beluga checks them in on that branch.
  if (ctx.pending && ctx.straight)
    return [
      `Beluga updated this task's folder to the newest ${ctx.into} and kept your pending changes.`,
      ...kept,
      `Your changes and ${ctx.into} changed the same lines in: ${ctx.conflicts.join(', ')}. Each place is marked with <<<<<<< (this task), =======, >>>>>>> ${ctx.into}. Resolve each one keeping both sides' intent, remove every marker, and ask me with a question if one needs a decision only I can make. ${ASK_ITS_AGENT}`,
      'Then run the tests. Check nothing in, and never run cm undo, cm switch or cm update, and never git.',
      `Then end your turn: Beluga checks the work in on ${ctx.into} when it ends. If something is left unresolved, say what is left.`,
    ].join('\n');
  // Pending changes mode: no branch and no check-in. The files stay pending, and Beluga puts them in the main folder.
  if (ctx.pending)
    return [
      `Beluga updated this task's folder to the newest ${ctx.into}, merged in the owner's own pending edits from the main folder in files you changed, and kept your pending changes.`,
      ...kept,
      `Your changes and ${ctx.into} or the main folder changed the same lines in: ${ctx.conflicts.join(', ')}. Each place is marked with <<<<<<< (this task), =======, >>>>>>> ${ctx.into} (or >>>>>>> main folder: the owner's edits there, keep them). Resolve each one keeping both sides' intent, remove every marker, and ask me with a question if one needs a decision only I can make. ${ASK_ITS_AGENT}`,
      'Then run the tests. Check nothing in, and never run cm undo, cm switch or cm update, and never git.',
      `Then end your turn: Beluga puts the work in the main folder as pending changes when it ends. If something is left unresolved, say what is left.`,
    ].join('\n');
  return [
    `Beluga brought ${ctx.into} into this task's Plastic workspace (on ${ctx.branch}), so it can merge back cleanly.`,
    ctx.conflicts.length
      ? `Both branches changed the same lines in: ${ctx.conflicts.join(', ')}. Each place is marked with <<<<<<< ${ctx.branch}, =======, >>>>>>> ${ctx.into}. Resolve each one keeping both sides' intent, remove every marker, and ask me with a question if one needs a decision only I can make. ${ASK_ITS_AGENT}`
      : 'Nothing conflicted: check that it still builds and its tests pass.',
    ...kept,
    // B2-147: the carried files are out of the folder now, so "everything" is only the task's.
    ...(ctx.aside ? ['The local changes that came along with this folder are set aside until this merge is checked in, and Beluga puts them back after: everything pending here now is this task’s.'] : []),
    `Then run the tests, and check in everything (the merge included): cm checkin --all --private -c="${mergeComment(ctx.into, ctx.branch)}". Never run cm undo, cm switch or cm update, and never git.`,
    `Then end your turn: Beluga merges ${ctx.branch} into ${ctx.into} when it ends. If something is left unresolved, don't check in, and say what is left.`,
  ].join('\n');
}

/**
 * A Plastic project's main folder, when Update can't go by itself (your own changes there): a run
 * there that may look and update with cm, and never checks in or undoes anything.
 */
export function plasticMainPrompt(ctx: { branch: string; situation: string }): string {
  return [
    `Bring the main folder up to date with Plastic ${ctx.branch}. The main folder is my Plastic SCM workspace; there is no git.`,
    `What Beluga found: ${ctx.situation}`,
    '',
    '1. Look first: cm status, cm status --header.',
    `2. cm update waits for good on a file I changed that also changed on the server, so first list what's new: cm diff cs:<the changeset in the header> cs:<the head in the header> --format="{status} {path}" (two changesets: a branch as the second one is read as a path).`,
    '   Never give cm diff a file path: it opens a window nobody can close. To compare one file, save the other version with cm cat <file>#cs:<n> --file=.beluga/scratch/<file>.theirs, then git diff --no-index .beluga/scratch/<file>.theirs <file>.',
    '   For each file both in that list and changed by me: copy my version to the same path under .beluga/scratch (src/a.cs goes to .beluga/scratch/src/a.cs), then cm undo only that file (cm undo src/a.cs). Beluga refuses cm undo on a file with no copy there.',
    `3. Run cm update. Then put my changes back into each file you set aside, on top of the new version, keeping both sides' intent; ask me with a question if one needs a decision only I can make. My changes stay pending (not checked in).`,
    '4. Never check in, never undo any other file, never switch branches, and never delete anything: what is checked in is mine to decide.',
    '5. Finish with a short explanation: what you did, what conflicted and how you resolved it, and where the workspace stands now (cm status --header).',
  ].join('\n');
}

/** Commit messages may say anything: their text is set aside before the syntax check. */
const withoutMessages = (command: string): string => command.replace(/(\s(?:-m|-c|--message|--format)(?:=|\s+))("[^"\\$`]*"|'[^']*')/g, '$1MSG');

/**
 * True when `command` only syncs git in the main folder (or reads): fetch, pull, merge, rebase
 * --continue/--abort, stash, taking a side of a conflict, add, and a commit concluding a merge.
 */
export function isSyncMainCommand(command: string, scope: SyncScope = {}): boolean {
  const text = withoutMessages(command.trim());
  if (!text) return false;
  if (UNSAFE_SYNTAX.test(text.replace(HARMLESS_REDIRECT, ''))) return false;
  const cleaned = text.replace(HARMLESS_REDIRECT, '');
  const parts = segments(cleaned);
  if (!parts?.length) return false;
  const writes = parts.filter((p) => !isReadOnlyCommand(p));
  // Changing folders before a git command could sync some other repository.
  if (writes.length && parts.some((p) => /^\s*(cd|pushd)\b/.test(p))) return false;
  return writes.every((p) => syncSegment(p, scope));
}

/** Where Claude may write in a sync run: files that have conflict markers right now (for ctx.syncMain). */
export function syncProbes(cwd: string, target: { branch: string; upstream: string; plastic?: boolean; native?: boolean }): SyncScope {
  const side = gitEnv(cwd);
  const gitDir = side.GIT_DIR ?? path.join(cwd, '.git');
  const root = path.resolve(cwd);
  const scratch = path.join(root, '.beluga', 'scratch');
  const under = (dir: string, p: string): boolean => {
    const rel = path.relative(dir, p);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  // The copy of a main-folder file at the same path under .beluga/scratch.
  const copied = (p: string): boolean => {
    const abs = path.resolve(root, p);
    return under(root, abs) && !under(scratch, abs) && statSync(path.join(scratch, path.relative(root, abs)), { throwIfNoEntry: false })?.isFile() === true;
  };
  return {
    branch: target.branch,
    upstream: target.upstream,
    ...(target.plastic ? { plastic: true, folder: (p: string) => statSync(path.resolve(root, p), { throwIfNoEntry: false })?.isDirectory() === true } : {}),
    ...(target.plastic && target.native ? { native: true, writable: (abs: string) => under(scratch, path.resolve(abs)) || copied(abs), setAside: copied } : {}),
    ...(side.GIT_DIR && side.GIT_WORK_TREE ? { sideGit: { gitDir: side.GIT_DIR, workTree: side.GIT_WORK_TREE } } : {}),
    midOperation: () => ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => existsSync(path.join(gitDir, f))),
    conflicted: (absPath) => {
      // Plastic's conflicts aren't git's: a file of the main folder with conflict markers in it.
      if (target.plastic && path.resolve(absPath).startsWith(path.resolve(cwd) + path.sep) && hasMarkers(absPath)) return true;
      try {
        // -z: a name git would quote (non-ASCII, core.quotepath) comes as it is.
        const out = execFileSync('git', ['--no-optional-locks', 'diff', '--name-only', '-z', '--diff-filter=U'], { windowsHide: true, cwd, env: { ...process.env, ...gitEnv(cwd) }, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
        return out
          .split('\0')
          .filter(Boolean)
          .some((f) => path.resolve(cwd, f) === path.resolve(cwd, absPath));
      } catch {
        return false;
      }
    },
  };
}

const hasMarkers = (file: string): boolean => {
  try {
    const text = readFileSync(file, 'utf8');
    return /^<{7} /m.test(text) && /^>{7} /m.test(text);
  } catch {
    return false;
  }
};

/** Why an Update-from-Plastic run (a main folder with no git) can't do it. */
export const PLASTIC_MAIN_REASON =
  'Beluga blocked this: this run may only bring the Plastic workspace up to date (cm status, diff, find, update; writing under .beluga/scratch; ' +
  'cm undo of one file you copied to the same path under .beluga/scratch first, and editing it again). Never check in, merge, switch or delete. ' +
  "If that's what it would take, stop and explain the situation so the user can decide.";

/** Why a sync run can't do it, and what to do instead. */
export const SYNC_MAIN_REASON =
  'Beluga blocked this: this run may only bring main up to date (git fetch, pull, merge, rebase --continue/--abort, stash, ' +
  'checkout --ours/--theirs or restore for conflicted files, editing files with conflict markers, add, and a commit that concludes a merge). ' +
  'Never push, and never discard anything (no reset --hard, checkout -- <file>, clean, stash drop/clear, rebase --skip). ' +
  "If that's what it would take, stop and explain the situation so the user can decide.";

/** The task Claude gets when you click "Let Claude Handle It". */
export function syncMainPrompt(ctx: { branch: string; upstream: string; situation: string; dirty?: readonly string[] }): string {
  const dirty = ctx.dirty?.length ? `\nUncommitted changes in the main folder (keep them): ${ctx.dirty.slice(0, 30).join(', ')}${ctx.dirty.length > 30 ? ` and ${ctx.dirty.length - 30} more` : ''}.` : '';
  return [
    `Bring main up to date with ${ctx.upstream}: the main folder should end up on ${ctx.branch} with everything from ${ctx.upstream}.`,
    `What Beluga found: ${ctx.situation}${dirty}`,
    '',
    '1. Look first: git status, git log --oneline --graph -15 ' + `${ctx.branch} ${ctx.upstream}` + ', git stash list.',
    `2. Keep my local work: uncommitted changes (stash them if they're in the way and put them back after, by the stash's hash) and any local commits on ${ctx.branch} (merge or rebase them onto ${ctx.upstream}; prefer a merge if they may have been shared).`,
    '3. Resolve conflicts carefully, keeping both sides’ intent; ask me with a question if a conflict needs a decision only I can make.',
    '4. Never push. Never discard anything (no reset --hard, clean, checkout -- <file>, stash drop).',
    '5. Finish with a short explanation: what you did, what (if anything) conflicted and how you resolved it, and where main stands now (git status, git log --oneline -5).',
  ].join('\n');
}

/**
 * The task Claude gets when "Let Claude Handle It" opens a worktree: main's trouble that doesn't
 * live in the main folder's own files (a fetch that fails, diverged or rewritten history). There it
 * may do what it takes, as in any worktree, but the main folder stays yours.
 */
export function syncWorktreePrompt(ctx: { branch: string; upstream: string; situation: string; mainFolder: string; onDefault: boolean; fromLocal: boolean; dirty?: readonly string[] }): string {
  const remote = ctx.upstream.split('/')[0] || 'origin';
  const dirty = ctx.dirty?.length ? `\nUncommitted changes in the main folder (they're mine; leave them be): ${ctx.dirty.slice(0, 30).join(', ')}${ctx.dirty.length > 30 ? ` and ${ctx.dirty.length - 30} more` : ''}.` : '';
  const finish = ctx.onDefault
    ? `${ctx.branch} is checked out in the main folder, so don't move it yourself: get this worktree's branch to hold ${ctx.branch} with everything from ${ctx.upstream}, and I'll take it from there (Update ${ctx.branch} if ${ctx.branch} only needs to fast-forward, or Merge into ${ctx.branch} in Beluga).`
    : `${ctx.branch} isn't checked out in the main folder, so once it's right you may move it (git branch -f ${ctx.branch} <commit>), after keeping its old tip on a branch of its own.`;
  return [
    `Bring ${ctx.branch} up to date with ${ctx.upstream}. Updating it from Beluga didn't work, so you're in a worktree of your own for this (branch from ${ctx.fromLocal ? `my local ${ctx.branch}, with its own commits` : ctx.upstream}). The main folder is ${ctx.mainFolder}.`,
    `What Beluga found: ${ctx.situation}${dirty}`,
    '',
    `1. Look first: git status, git fetch ${remote}, git log --oneline --graph -15 ${ctx.branch} ${ctx.upstream}, git stash list.`,
    `2. If fetching fails, find out why (git remote -v, ssh -T, gh auth status, the credential helper, the network) and fix what you can on ${THIS_COMPUTER}. Never ask for, type or store a password or token: if it needs me to sign in, tell me exactly what to run.`,
    `3. Keep my work: any commits on ${ctx.branch} that aren't on ${ctx.upstream} (merge ${ctx.upstream} into this branch, resolving conflicts carefully and keeping both sides' intent; prefer a merge if they may have been shared). If the histories don't share a base (a rewritten ${ctx.upstream}), check whether ${ctx.branch} has work of its own before choosing, and keep its old history on a branch.`,
    `4. ${finish}`,
    `5. Never push. Never discard anything (no reset --hard, clean, branch -D, stash drop), and don't change files or git state in the main folder. Ask me with a question if a decision is mine to make.`,
    `6. Finish with a short explanation: what was wrong, what you did, where ${ctx.branch} stands now, and the one step left for me, if any.`,
  ].join('\n');
}

/**
 * The task Claude gets when Sync fork stopped on conflicts (BLG-726): in a worktree from the fork's
 * default branch, merge the original's in, resolve, and open a pull request into the fork, so the
 * fork's branch only moves when that PR merges.
 */
export function syncForkPrompt(ctx: { original: string; originalUrl: string; originalBranch: string; forkBranch: string; situation?: string }): string {
  return [
    `Bring ${ctx.original}'s ${ctx.originalBranch} into my fork's ${ctx.forkBranch}. GitHub's Sync fork stopped because they conflict, so you're in a worktree of your own for this (branched from origin/${ctx.forkBranch}).`,
    ...(ctx.situation?.trim() ? [`What GitHub said: ${ctx.situation.trim()}`] : []),
    '',
    `1. Fetch the original without adding a remote: git fetch ${ctx.originalUrl}.git ${ctx.originalBranch} (it lands in FETCH_HEAD).`,
    "2. git merge FETCH_HEAD (a merge, never a rebase). For each conflicted file, read both sides and the commits behind them and keep both intents: my fork's own changes and the original's. Remove every conflict marker.",
    '3. Run the typecheck and the tests that cover what conflicted, fix what the merge broke, and commit the merge.',
    `4. Push this branch to origin and open a pull request into ${ctx.forkBranch} on my fork (gh pr create --base ${ctx.forkBranch}, titled "Sync with ${ctx.original}"). Never push to ${ctx.forkBranch} itself, and never to ${ctx.original}.`,
    '5. Say in a few lines which files conflicted and how you resolved each, and give the pull request URL.',
  ].join('\n');
}

/** Told to Claude at the start of a sync run (instead of the questions-only note). */
export function buildSyncMainAppend(project: string, branch: string, upstream: string, native?: boolean): string {
  if (native) {
    return [
      '',
      `IMPORTANT: You're in the main folder of ${project}, a Plastic SCM workspace with no git, and this run's job is to bring it up to date with ${upstream}.`,
      'Beyond reading, you may ONLY do this here (Beluga blocks everything else):',
      '- cm status, cm diff, cm find, cm update',
      '- write files under .beluga/scratch; copy a file of yours to the same path there before cm undo <that one file>, and edit it again after',
      '- edit files that have conflict markers',
      'Never check in, merge, switch branches or delete anything.',
    ].join('\n');
  }
  const remote = upstream.split('/')[0] || 'origin';
  return [
    '',
    `IMPORTANT: You're in the main folder of ${project}, and this run's job is to bring ${branch} up to date with ${upstream}.`,
    'Beyond reading, you may ONLY sync git here, in these forms (Beluga blocks everything else, and any shell syntax like $VAR, \\, ~, *, {}, ()):',
    `- git fetch ${remote} [branch]; git pull [--ff-only | --rebase | --no-rebase] [${remote} ${branch}]`,
    `- git merge [--no-edit | -m "message"] ${upstream} (or FETCH_HEAD); git merge --continue / --abort; git rebase --continue / --abort`,
    '- git stash push -u -m "message"; then find its hash with git stash list --format="%H %gs" and put it back with git stash apply <hash> (or pop <hash>)',
    '- git checkout --ours|--theirs -- <conflicted files>, git restore --staged -- <conflicted files>; edit files that have conflict markers',
    '- git add <files>; git commit --no-edit (or -m "message") only to conclude a merge or rebase. Set GIT_EDITOR=true for --continue.',
    'Never push. Never discard anything (reset --hard, clean, checkout -- <file>, stash drop/clear, rebase --skip): if that seems needed, stop and explain.',
    "Keep the user's uncommitted changes and local commits.",
  ].join('\n');
}
