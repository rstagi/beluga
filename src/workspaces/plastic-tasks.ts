import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mergeThree, unifiedDiff } from '../shared/text-merge.js';
import { type ChangedFile, type CombineResult, MARKER, type MergeResult, type Review, type Status } from './git.js';
import { type CloneResult, leaveOut } from './clone-tree.js';
import { isPlasticProject } from './discovery.js';
import { type CarriedFile, fingerprint } from './carried.js';
import type { MergeCommit, MergePreview } from './merge-preview.js';
import { shortBranch } from '../shared/branch-label.js';
import type { UpdateOutcome } from './sync.js';
import { ALREADY_EXISTS, CM_TOO_MUCH, type CmRunner, checkedInAs, cmPaths, parseStatusHeader, repSpecOf, reviewBranchName, reviewIdOf, within } from './plastic.js';

/** `fn` over `items`, at most `n` at once, the results in `items`' order. */
export async function mapLimit<T, R>(items: readonly T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/**
 * Tasks of a Plastic project, with no git anywhere (docs/plastic.md): each task is a Plastic
 * workspace of its own on a child branch of the branch the main folder is on, the agent checks in
 * there, and Merge is Plastic's server-side merge-to. Every function takes the cm runner, so tests
 * hand in a fake one. Checked against cm 11.0.16.10371 on Unity Cloud.
 */

/** The main folder's workspace: its branch (none: it's on a changeset), changeset, whether at head, and repository. */
export interface PlasticHead {
  readonly branch?: string;
  readonly changeset?: number;
  readonly atHead?: boolean;
  readonly rep?: string;
}

export const ON_CHANGESET = 'Switch the main folder to a branch in Plastic first.';
/** ON_CHANGESET, naming the branch to switch to when it is known. */
export const onChangeset = (head: PlasticHead, branch?: string): string => (branch ? `The main folder is on cs:${head.changeset}, not on a branch: switch it to ${branch} in Plastic first.` : ON_CHANGESET);

/** The branch changeset `cs` was checked in on (cm find changeset); undefined when cm can't say. */
export async function changesetBranch(cm: CmRunner, dir: string, cs: number): Promise<string | undefined> {
  const out = await cm(dir, ['find', 'changeset', `where changesetid=${cs}`, '--format={branch}', '--nototal']).catch(() => '');
  return out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('/'));
}

/** The branch tasks start from for this head: its own, or for a folder pinned to a changeset, that changeset's branch (B2-150). */
export async function startBranch(cm: CmRunner, dir: string, head: PlasticHead): Promise<string | undefined> {
  return head.branch ?? (head.changeset !== undefined ? await changesetBranch(cm, dir, head.changeset) : undefined);
}

export async function headOf(cm: CmRunner, dir: string): Promise<PlasticHead> {
  const out = await cm(dir, ['status', '--header']);
  const rep = repSpecOf(out);
  return { ...parseStatusHeader(out), ...(rep ? { rep } : {}) };
}

/**
 * A Plastic project's identity, where a git project's origin URL stands: "plastic:<repository
 * spec>" ("plastic:Cloud Repositories/game@team@unity"). Another computer, or a friend's, finds the
 * same project by it.
 */
const IDENTITY = 'plastic:';
export const plasticIdentity = (rep: string): string => `${IDENTITY}${rep}`;
/** A Plastic-mode folder's identity (cm status --header); undefined for any other folder, so callers fall back to git. */
export async function identityAt(cm: CmRunner, root: string): Promise<string | undefined> {
  if (!isPlasticProject(root)) return undefined;
  const rep = (await headOf(cm, root).catch(() => ({}) as PlasticHead)).rep;
  return rep ? plasticIdentity(rep) : undefined;
}

/**
 * The repository's GUID on its server (`cm repo list`): the same for every seat and server alias,
 * so friends match on it whatever their client calls the server. Undefined when cm can't say.
 */
export async function repoGuid(cm: CmRunner, dir: string, rep: string): Promise<string | undefined> {
  const at = rep.indexOf('@');
  if (at < 0) return undefined;
  const name = rep.slice(0, at).toLowerCase();
  const out = await cm(dir, ['repo', 'list', rep.slice(at + 1), '--format={1}|{4}']).catch(() => '');
  for (const line of out.split(/\r?\n/)) {
    const [n, guid] = line.trim().split('|');
    if (n?.toLowerCase() === name && guid && /^[0-9a-f-]{36}$/i.test(guid)) return guid.toLowerCase();
  }
  return undefined;
}

/** The repository spec in an identity; undefined for a git URL. */
export const repOfIdentity = (remote: string | undefined): string | undefined => (remote?.startsWith(IDENTITY) ? remote.slice(IDENTITY.length) || undefined : undefined);

/**
 * A Plastic branch name Beluga can use and send to another computer: "/main/beluga-x", "/main/art
 * pass", "/main/sanat işi". Letters of any language, digits, `_`, `.`, `-`, and single spaces inside
 * a part. A quote, `@`, `#` or `:` is refused: the name goes into cm's queries and specs
 * (`where branch='…'`, `br:…@rep`), where those end it.
 */
const BRANCH_PART = String.raw`[\p{L}\p{N}_.-]+(?: [\p{L}\p{N}_.-]+)*`;
const BRANCH_NAME = new RegExp(String.raw`^\/${BRANCH_PART}(?:\/${BRANCH_PART})*$`, 'u');
export const shareableBranch = (name: string): boolean => BRANCH_NAME.test(name) && !name.includes('..') && name.length <= 250;
export const branchWithSpace = (name: string): string => `Beluga can’t use Plastic branch ${name}: its name has a quote, @, # or :. Rename it in Plastic first`;

/** The branch a Plastic branch was made under ("/main/beluga-x" → "/main"); undefined for a top-level one. */
export const parentBranch = (branch: string): string | undefined => {
  const at = branch.lastIndexOf('/');
  return at > 0 ? branch.slice(0, at) : undefined;
};

/** Whether the Plastic server has `branch` (cm find branch under its parent; its name is said full or as its last level). */
export async function branchOnServer(cm: CmRunner, dir: string, branch: string): Promise<boolean> {
  const parent = parentBranch(branch);
  if (!parent) return true;
  const out = await cm(dir, ['find', 'branch', `where parent='br:${parent}'`, '--format={name}', '--nototal']);
  const last = branch.slice(parent.length + 1);
  return out.split(/\r?\n/).some((l) => l.trim() === branch || l.trim() === last);
}

/** The newest changeset on `branch`, in one query; undefined when nothing was checked in on it. */
export async function branchHead(cm: CmRunner, dir: string, branch: string): Promise<number | undefined> {
  const out = await cm(dir, ['find', 'changeset', `where branch='${branch}' order by changesetid desc limit 1`, '--format={changesetid}', '--nototal']);
  return out.split(/\r?\n/).reduce<number | undefined>((top, l) => (/^\s*\d+\s*$/.test(l) && (top === undefined || Number(l) > top) ? Number(l) : top), undefined);
}

/** Whether a code review targets `branch`, asked now (a teammate may have opened one in Plastic). */
export async function branchHasReview(cm: CmRunner, dir: string, branch: string): Promise<boolean> {
  return /\d/.test(await cm(dir, ['find', 'review', `where target='br:${branch}'`, '--format={id}', '--nototal']));
}

/**
 * Give a branch a new last level (`cm branch rename`; the workspace it runs in, `dir`, follows the
 * new name when it is on that branch, no other does; a later review follows too). "-2", "-3" when
 * the name is taken. → its full name now.
 */
export async function renameTaskBranch(cm: CmRunner, dir: string, branch: string, last: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? last : `${last}-${n}`;
    const done = await cm(dir, ['branch', 'rename', `br:${branch}`, name]).then(
      () => true,
      (err: unknown) => {
        if (n < 20 && ALREADY_EXISTS.test(errText(err))) return false;
        throw err;
      },
    );
    if (done) return `${parentBranch(branch) ?? ''}/${name}`;
  }
}

/** The server's branches by full name ("/main/dev"), newest first, at most `limit`: one query. */
export async function serverBranches(cm: CmRunner, dir: string, limit = 200): Promise<string[]> {
  const out = await cm(dir, ['find', 'branch', `order by date desc limit ${limit}`, '--format={name}', '--nototal']);
  return [...new Set(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('/')))];
}

/** Art left out of a code-only task folder, by type, so code anywhere stays (an asset's .meta file too). */
export const ART_TYPES = ['*.png', '*.tif', '*.tiff', '*.tga', '*.psd', '*.jpg', '*.jpeg', '*.exr', '*.hdr', '*.dds', '*.fbx', '*.obj', '*.blend', '*.wav', '*.mp3', '*.ogg', '*.mp4', '*.mov', '*.pdf'] as const;
const ART = new Set(ART_TYPES.map((t) => t.slice(1)));
/** Folders Plastic never has (Unity's caches, builds) or that aren't the project's. */
const NOT_SHARED = new Set(['.plastic', '.git', '.beluga', 'Library', 'Temp', 'Logs', 'obj', 'UserSettings', 'Build', 'Builds', 'node_modules']);

export interface ArtWeight {
  readonly bytes: number;
  readonly art: number;
  readonly files: number;
}

/** What a Plastic workspace's files weigh, and how much of it is art. Off the main thread's back: every read is awaited, a folder's files 32 at a time. */
export async function weighArt(root: string, maxFiles = 300_000): Promise<ArtWeight> {
  let bytes = 0;
  let art = 0;
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const here = entries.filter((e) => e.isFile()).slice(0, Math.max(0, maxFiles - files));
    files += here.length;
    await mapLimit(here, 32, async (e) => {
      const size = (await stat(path.join(dir, e.name)).catch(() => undefined))?.size ?? 0;
      bytes += size;
      if (ART.has(path.extname(e.name).toLowerCase())) art += size;
    });
    for (const e of entries) {
      if (files >= maxFiles) return;
      if (e.isDirectory() && !NOT_SHARED.has(e.name)) await walk(path.join(dir, e.name));
    }
  };
  await walk(root);
  return { bytes, art, files };
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const lastLine = (s: string): string => s.trim().split('\n').filter(Boolean).at(-1) ?? s;

/** Plastic's cloak file in a workspace's top folder: what it lists never downloads. */
export const CLOAK = 'cloaked.conf';
/** Write a code-only task folder's cloak file (again): art types never download on its next switch or update. */
export const cloakArt = (dir: string): void => writeFileSync(path.join(dir, CLOAK), `${ART_TYPES.join('\n')}\n`);
/** A cloak file shared on the server leaves art out of every teammate's folder on their next update. */
export const cloakCarried = (branch: string): string => `${branch} has a ${CLOAK} checked in: merging it would leave the art out of teammates’ folders. Delete it on ${branch} in Plastic, then merge`;
const CLOAK_CHANGED = `This task changed ${CLOAK}, which Plastic shares: checking it in would leave the art out of teammates’ folders. Undo that change, then check in`;

/**
 * Make a workspace at `dir` on `branch`. Code only: art types are cloaked before the first switch,
 * so they never download, and the cloak file stays for every later update (checkinTask leaves it out).
 */
async function openWorkspace(cm: CmRunner, o: { readonly dir: string; readonly name: string; readonly rep: string; readonly branch: string; readonly codeOnly: boolean; readonly timeoutMs?: number }): Promise<void> {
  mkdirSync(path.dirname(o.dir), { recursive: true });
  await cm(path.dirname(o.dir), ['workspace', 'create', o.name, o.dir, `rep:${o.rep}`]);
  if (o.codeOnly) cloakArt(o.dir);
  await cm(o.dir, ['switch', `br:${o.branch}`], undefined, o.timeoutMs ? { timeoutMs: o.timeoutMs } : undefined);
}

/** Copies top-level `entries` of one folder into another, modification times kept (clone-tree.ts cloneEntries). */
export type FolderCloner = (from: string, to: string, entries: readonly string[]) => Promise<CloneResult>;

/**
 * A workspace at `dir` on `branch`, made from a copy-on-write copy of the main folder (checked
 * with cm 11): everything but `.plastic` and `.beluga` is copied, a new workspace is made in place
 * (its own name and ID), and the switch keeps each file that is what the branch has, downloads the
 * rest and renames what was there to "<name>.private.N". Those, and the main folder's own new files,
 * are then deleted; what Plastic ignores (Unity's Library) stays. Never half made: a step that fails,
 * or a folder Plastic still sees changes in, is taken away whole. → why it wasn't made.
 */
async function cloneWorkspace(cm: CmRunner, o: { readonly source: string; readonly dir: string; readonly name: string; readonly rep: string; readonly branch: string; readonly clone: FolderCloner }): Promise<string | undefined> {
  try {
    // What only means something while an editor has the main folder open (Unity's Temp and its lock).
    const skip = leaveOut(o.source);
    mkdirSync(o.dir, { recursive: true });
    const cloned = await o.clone(o.source, o.dir, readdirSync(o.source).filter((e) => e !== '.plastic' && e !== '.beluga' && !skip.includes(e)));
    if (!cloned.ok) throw new Error(cloned.error ?? 'the copy failed');
    for (const rel of skip) rmSync(path.join(o.dir, ...rel.split('/')), { recursive: true, force: true });
    await cm(path.dirname(o.dir), ['workspace', 'create', o.name, o.dir, `rep:${o.rep}`]);
    await cm(o.dir, ['switch', `br:${o.branch}`]);
    for (const f of await statusFiles(cm, o.dir)) {
      const at = f.state === 'untracked' ? inside(o.dir, f.path) : undefined;
      if (at) rmSync(at, { recursive: true, force: true });
    }
    const left = await statusFiles(cm, o.dir);
    if (left.length) throw new Error(`Plastic still sees ${left.length} change${left.length === 1 ? '' : 's'} in the copy (${left[0]!.path})`);
    return undefined;
  } catch (err) {
    await closeWorkspace(cm, o.dir);
    return lastLine(errText(err));
  }
}

/** Take a task's workspace away: unregistered in Plastic, its folder deleted. */
export async function closeWorkspace(cm: CmRunner, dir: string): Promise<void> {
  if (existsSync(path.join(dir, '.plastic'))) await cm(path.dirname(dir), ['workspace', 'delete', dir]).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}

export interface MadeTask {
  /** The task's branch ("/main/beluga-jump"). */
  readonly branch: string;
  /** The branch it started from: the main folder's then. */
  readonly base: string;
  /** The changeset it started at. */
  readonly baseCs: number;
  readonly rep: string;
  /** Its folder is an instant copy of the main folder. */
  readonly instant?: true;
  /** An instant copy was asked for and couldn't be made: why (it is a normal workspace). */
  readonly notInstant?: string;
}

/** Where a fork starts: a changeset of a task (on its branch), and the branch that task began from. */
export interface ForkPoint {
  readonly base: string;
  readonly baseCs: number;
  readonly rep: string;
  /** The changeset the new branch starts at (cm 11 lets a child of `base` start on another child's changeset). */
  readonly cs: number;
}

/**
 * A new task: a branch under the main folder's (`name`: its last level; "-2", "-3" when taken), and
 * a workspace for it at `dir`. `from`: a fork, under that task's base at one of its changesets.
 * `on`: under that branch instead, at its head (the project's worked-on branch, a picked one, or a plan's). A step that
 * fails takes back the ones before it. `instant`: its folder is a copy-on-write copy of the main
 * folder (cloneWorkspace); when that can't be made it is a normal workspace, `codeOnly` or not.
 * `noBranch`: no branch is made (plastic-pending.ts): the workspace is on that branch itself, and
 * nothing of the task ever reaches the server. `head`: the main folder's, when already read.
 */
export async function createTask(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly name: string; readonly title: string; readonly workspace: string; readonly codeOnly: boolean; readonly from?: ForkPoint; readonly on?: string; readonly instant?: FolderCloner; readonly timeoutMs?: number; readonly noBranch?: boolean; readonly head?: Promise<PlasticHead> }): Promise<MadeTask> {
  const read: PlasticHead = o.from ? { branch: o.from.base, changeset: o.from.baseCs, rep: o.from.rep } : o.on ? { ...(await (o.head ?? headOf(cm, o.root))), branch: o.on } : await (o.head ?? headOf(cm, o.root));
  // A main folder pinned to a changeset: the task starts at the head of that changeset's branch.
  const startOn = await startBranch(cm, o.root, read);
  if (!startOn) throw new Error(ON_CHANGESET);
  const head = { ...read, branch: startOn };
  if (!head.rep) throw new Error('Couldn’t read the Plastic repository from cm status');
  const want = reviewBranchName(head.branch, o.name);
  let branch: string | undefined = o.noBranch ? head.branch : undefined;
  try {
    for (let n = 1; !branch; n++) {
      const name = n === 1 ? want : `${want}-${n}`;
      const made = await cm(o.root, ['branch', 'create', `br:${name}`, ...(o.from ? [`--changeset=cs:${o.from.cs}`] : []), `-c=${o.title}`]).then(
        () => true,
        (err: unknown) => {
          if (n < 20 && ALREADY_EXISTS.test(errText(err))) return false;
          throw err;
        },
      );
      if (made) branch = name;
    }
    const notInstant = o.instant ? await cloneWorkspace(cm, { source: o.root, dir: o.dir, name: o.workspace, rep: head.rep, branch, clone: o.instant }) : undefined;
    if (!o.instant || notInstant !== undefined) await openWorkspace(cm, { dir: o.dir, name: o.workspace, rep: head.rep, branch, codeOnly: o.codeOnly, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
    const at = o.from ? undefined : parseStatusHeader(await cm(o.dir, ['status', '--header'])).changeset;
    return { branch, base: head.branch, baseCs: at ?? head.changeset ?? 0, rep: head.rep, ...(o.instant ? (notInstant === undefined ? { instant: true as const } : { notInstant }) : {}) };
  } catch (err) {
    await closeWorkspace(cm, o.dir);
    // A branch with no changeset yet: nothing on it is lost.
    if (branch && !o.noBranch) await cm(o.root, ['branch', 'delete', `br:${branch}`]).catch(() => undefined);
    throw err;
  }
}

/** A task's folder again, on its branch (Restore). A failed step takes the workspace and its folder back, so Restore can be tried again. */
export async function reopenTask(cm: CmRunner, o: { readonly dir: string; readonly workspace: string; readonly rep: string; readonly branch: string; readonly codeOnly: boolean; readonly timeoutMs?: number }): Promise<void> {
  try {
    await openWorkspace(cm, { ...o, name: o.workspace });
  } catch (err) {
    await closeWorkspace(cm, o.dir);
    throw err;
  }
}

/**
 * A folder on a branch the server has already, made by someone else or on another computer (a
 * hand-off, Continue On, a friend's project): no new branch. A failed step takes the workspace and
 * its folder back. → the changeset it's on.
 */
export async function openOnBranch(cm: CmRunner, o: { readonly dir: string; readonly workspace: string; readonly rep: string; readonly branch: string; readonly codeOnly: boolean; readonly timeoutMs?: number }): Promise<number | undefined> {
  try {
    await openWorkspace(cm, { dir: o.dir, name: o.workspace, rep: o.rep, branch: o.branch, codeOnly: o.codeOnly, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
    return parseStatusHeader(await cm(o.dir, ['status', '--header'])).changeset;
  } catch (err) {
    await closeWorkspace(cm, o.dir);
    throw err;
  }
}

/** cm's answer for a repository this sign-in can't read. */
export const NO_ACCESS = /repository couldn['’]t be found|handle is invalid/i;

/** Archive: the folder goes, the branch and its changesets stay in Plastic. Refused while something isn't checked in. */
/** `leave`: pending files that are not the task's work (they came along, carried.ts): they never refuse it. */
export async function putAwayTask(cm: CmRunner, dir: string, leave: readonly string[] = []): Promise<void> {
  if (existsSync(dir)) {
    const pending = (await pendingFiles(cm, dir)).filter((f) => !leave.includes(f.path));
    if (pending.length) throw new Error(`${pending.length} change${pending.length === 1 ? ' isn’t' : 's aren’t'} checked in yet (${pending.slice(0, 3).map((f) => f.path).join(', ')}): check ${pending.length === 1 ? 'it' : 'them'} in first`);
  }
  await closeWorkspace(cm, dir);
}

/**
 * Archive's other half: the task's branch goes when nothing is on it, asked of the server now: no
 * changeset, no code review, no branch under it. → whether it went. Throws when the server can't say.
 */
export async function dropEmptyBranch(cm: CmRunner, root: string, branch: string): Promise<boolean> {
  if ((await branchHead(cm, root, branch)) !== undefined || (await branchHasReview(cm, root, branch))) return false;
  if ((await cm(root, ['find', 'branch', `where parent='br:${branch}'`, '--format={name}', '--nototal'])).trim()) return false;
  // Plastic itself refuses a branch with changesets.
  await cm(root, ['branch', 'delete', `br:${branch}`]);
  return true;
}

/** The changeset a removed branch started at isn't on the server any more. */
export class StartGone extends Error {}

/**
 * Restore's: a branch removed by Archive, made again under its name ("-2", "-3" when taken) at
 * changeset `cs` (none: its parent's newest). → its name. StartGone when the server has no `cs`.
 */
export async function remakeBranch(cm: CmRunner, o: { readonly root: string; readonly branch: string; readonly title: string; readonly cs?: number }): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? o.branch : `${o.branch}-${n}`;
    try {
      await cm(o.root, ['branch', 'create', `br:${name}`, ...(o.cs !== undefined ? [`--changeset=cs:${o.cs}`] : []), `-c=${o.title}`]);
      return name;
    } catch (err) {
      if (n < 20 && ALREADY_EXISTS.test(errText(err))) continue;
      // The server answers and has no such changeset: gone. It doesn't answer: cm's own error.
      const gone = o.cs !== undefined && (await cm(o.root, ['find', 'changeset', `where changesetid=${o.cs}`, '--format={changesetid}', '--nototal']).then((out) => !/\d/.test(out), () => false));
      throw gone ? new StartGone() : err;
    }
  }
}

/** Delete: the folder goes, and the branch too when nothing was checked in on it (Plastic keeps a branch with changesets). → whether the branch stays. */
export async function removeTask(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly branch: string }): Promise<{ readonly branchKept: boolean }> {
  await closeWorkspace(cm, o.dir);
  const gone = await cm(o.root, ['branch', 'delete', `br:${o.branch}`]).then(
    () => true,
    () => false,
  );
  return { branchKept: !gone };
}

/** `cm status --machinereadable` states, as the Changes tab names them. */
const STATE: Readonly<Record<string, ChangedFile['state']>> = { CH: 'modified', CO: 'modified', RP: 'modified', AD: 'added', PR: 'untracked', LD: 'deleted', DE: 'deleted', MV: 'renamed', LM: 'renamed' };
const slash = (p: string): string => p.split(path.sep).join('/');

/** A pending file; a move says where it came from. */
export type PendingFile = ChangedFile & { readonly from?: string };

/**
 * What's not checked in, in a workspace. Lines are "CH <path> False NO_MERGES" (a move: "MV 100%
 * <from> <to> …", and "CH+MV 100% …" when it also changed), paths absolute and with spaces: split on
 * the known tail, never on spaces.
 */
export async function pendingFiles(cm: CmRunner, dir: string): Promise<PendingFile[]> {
  // A code-only task's own cloak file is Beluga's, never the task's work.
  return (await statusFiles(cm, dir)).filter((f) => !(f.path === CLOAK && f.state === 'untracked'));
}

/** Every file `cm status` lists as not checked in (the cloak file too). */
async function statusFiles(cm: CmRunner, dir: string): Promise<PendingFile[]> {
  const out = await cm(dir, ['status', '--machinereadable', '--all']);
  const files: PendingFile[] = [];
  const from = within(dir);
  let realDir = dir;
  try {
    realDir = realpathSync.native(dir);
  } catch {
    // Not there: its own path is all there is.
  }
  const inside = (abs: string): string | undefined => {
    const rel = from(abs);
    return rel ? slash(rel) : undefined;
  };
  for (const line of out.split(/\r?\n/)) {
    // A file can be two things at once ("CH+MV": changed and moved): a move wins, it says where the file came from.
    const m = /^([A-Z]{2}(?:\+[A-Z]{2})*) (.+) (?:True|False) .+$/.exec(line);
    const states = m ? m[1]!.split('+').map((code) => STATE[code]).filter((s) => s !== undefined) : [];
    const state = states.includes('renamed') ? 'renamed' : states[0];
    if (!m || !state) continue;
    let abs = m[2]!;
    let from: string | undefined;
    if (state === 'renamed') {
      // "100% <from> <to>": the new path starts where the workspace's own path starts again.
      const rest = abs.replace(/^\d+% /, '');
      // cm may name the folder by its real path (a link to a Dev Drive), shorter than `dir`: the one the line starts with.
      const lower = rest.toLowerCase();
      const base = [dir, realDir].find((b) => lower.startsWith(b.toLowerCase())) ?? rest.slice(0, Math.min(dir.length, rest.length));
      const at = lower.indexOf(` ${base.toLowerCase()}`, 1);
      abs = at > 0 ? rest.slice(at + 1) : rest;
      from = at > 0 ? inside(rest.slice(0, at)) : undefined;
    }
    const rel = inside(abs);
    if (rel) files.push({ path: rel, added: 0, removed: 0, state, ...(from ? { from } : {}) });
  }
  return files;
}

/** Changesets on `branch` (after changeset `after`). */
async function changesetsOn(cm: CmRunner, dir: string, branch: string, after?: number): Promise<number[]> {
  const out = await cm(dir, ['find', 'changeset', `where branch='${branch}'${after !== undefined ? ` and changesetid > ${after}` : ''}`, '--format={changesetid}', '--nototal']);
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l))
    .map(Number);
}

/** What a task record keeps of its Plastic side. */
export interface TaskRef {
  readonly dir: string;
  /** Its branch. */
  readonly branch: string;
  /** The branch it merges into. */
  readonly base: string;
  readonly baseCs: number;
  readonly rep: string;
}

/** One round of status reads over a project's tasks: what the branch they merge into has, asked once (B2-99). */
export type BaseReads = Map<string, { readonly after: number; readonly ids: Promise<number[]> }>;

/** Changesets on the task's base since it started. Tasks of one round share the read: the answer is the server's, the same for each. */
function behindOf(cm: CmRunner, t: Omit<TaskRef, 'rep'>, round?: BaseReads): Promise<number[]> {
  const had = round?.get(t.base);
  if (had && had.after <= t.baseCs) return had.ids.then((ids) => ids.filter((id) => id > t.baseCs));
  const ids = changesetsOn(cm, t.dir, t.base, t.baseCs);
  round?.set(t.base, { after: t.baseCs, ids });
  return ids;
}

/**
 * A task's numbers: changed (not checked in), ahead (changesets on its branch), behind (on the
 * branch it merges into, since it started), landed (it has changesets and nothing of them is left
 * to merge). Nothing is ever only local, so unpushed is always 0.
 */
export async function taskStatus(cm: CmRunner, t: Omit<TaskRef, 'rep'>, round?: BaseReads): Promise<Status> {
  const [pending, mine, theirs] = await Promise.all([pendingFiles(cm, t.dir), changesetsOn(cm, t.dir, t.branch), behindOf(cm, t, round)]);
  const landed = mine.length > 0 && (await mergedUp(cm, t.dir, t.branch));
  return { branch: t.branch, changed: pending.length, ahead: mine.length, behind: theirs.length, ...(landed ? { landed: true as const } : {}) };
}

/** Whether nothing on `branch` is left to merge into the branch it was made under (cm's integration diff is empty). */
const mergedUp = async (cm: CmRunner, dir: string, branch: string): Promise<boolean> => !(await cm(dir, ['diff', `br:${branch}`, '--integration', '--format={path}'])).trim();

/** A changeset of a task's branch that is not merged yet: its number and its comment's first line. */
export interface Unlanded {
  readonly id: number;
  readonly comment: string;
}

const CS_END = '~~cs-end~~';

/**
 * A task branch's changesets that aren't merged into the branch it was made under, newest first (B2-85): after `merged` (the
 * last one Beluga merged), and none when cm's integration diff is empty (someone merged it in Plastic). Two cm calls, the second
 * only when the branch has changesets. `dir`: any workspace of the repository (the main folder once the task's is gone).
 */
export async function unlandedChangesets(cm: CmRunner, dir: string, branch: string, merged?: number): Promise<Unlanded[]> {
  if (!shareableBranch(branch)) return [];
  const out = await cm(dir, ['find', 'changeset', `where branch='${branch}'${merged !== undefined ? ` and changesetid > ${merged}` : ''} order by changesetid desc`, `--format={changesetid}#{comment}${CS_END}`, '--nototal']);
  const list = out
    .split(CS_END)
    .map((record) => /^(\d+)#([\s\S]*)$/.exec(record.replace(/^[\r\n]+/, '')))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ id: Number(m[1]), comment: m[2]!.trim().split(/\r?\n/)[0] ?? '' }));
  return list.length && !(await mergedUp(cm, dir, branch)) ? list : [];
}

/** Whether `branch` has changesets and all of them are in the branch it was made under. */
export const landedUp = async (cm: CmRunner, dir: string, branch: string): Promise<boolean> => (await changesetsOn(cm, dir, branch)).length > 0 && (await mergedUp(cm, dir, branch));

/** Whether anyone merged a changeset of `branch` newer than `cs` anywhere (cm find merge prints "8#br:/main/t1"). */
async function mergedSince(cm: CmRunner, dir: string, branch: string, cs: number): Promise<boolean> {
  const out = await cm(dir, ['find', 'merge', `where srcchangeset > ${cs}`, '--format={srcchangeset}#{srcbranch}', '--nototal']);
  return out.split(/\r?\n/).some((l) => /^\d+#/.test(l.trim()) && l.trim().replace(/^\d+#/, '') === `br:${branch}`);
}

/** Whether `branch` changes the top folder's cloak file (cm diff of the branch lists "/cloaked.conf"). */
async function carriesCloak(cm: CmRunner, dir: string, branch: string): Promise<boolean> {
  const out = await cm(dir, ['diff', `br:${branch}`, '--format={path}']);
  return out.split(/\r?\n/).some((l) => l.trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\//, '') === CLOAK);
}

/**
 * The file a `cm patch` part is about, from its "diff -rauN --binary a/x b/x" line. A path with a
 * letter outside ASCII comes quoted, its bytes as octal ("a/yeni \305\237ey.gd"): read back as UTF-8.
 */
export function patchFileOf(line: string): string | undefined {
  const head = /^diff -\S* (?:--binary )?(?:"a\/(?:[^"\\]|\\.)+"|a\/.+?) (?:"b\/((?:[^"\\]|\\.)+)"|b\/(.+))$/.exec(line);
  if (!head) return undefined;
  if (head[1] === undefined) return head[2];
  const bytes: number[] = [];
  for (let i = 0; i < head[1].length; i++) {
    const octal = /^\\([0-7]{3})/.exec(head[1].slice(i));
    if (octal) {
      bytes.push(Number.parseInt(octal[1]!, 8));
      i += 3;
    } else if (head[1][i] === '\\' && i + 1 < head[1].length) bytes.push(...Buffer.from(head[1][++i] === 't' ? '\t' : head[1][i]!, 'utf8'));
    else bytes.push(...Buffer.from(head[1][i]!, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Per file of `cm patch`'s git-style diff: lines added and removed. */
export function patchCounts(patch: string): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  let at: { added: number; removed: number } | undefined;
  for (const line of patch.split(/\r?\n/)) {
    const file = patchFileOf(line);
    if (file !== undefined) {
      at = { added: 0, removed: 0 };
      counts.set(file, at);
    } else if (at && line.startsWith('+') && !line.startsWith('+++ ')) at.added++;
    else if (at && line.startsWith('-') && !line.startsWith('--- ')) at.removed++;
  }
  return counts;
}

export const DIFF_STATE: Readonly<Record<string, ChangedFile['state']>> = { A: 'added', C: 'modified', D: 'deleted', M: 'renamed' };

/** The task's changesets, newest first, with their comments' first line. */
async function commitsOf(cm: CmRunner, dir: string, branch: string): Promise<MergeCommit[]> {
  const out = await cm(dir, ['find', 'changeset', `where branch='${branch}'`, '--format=cs:{changesetid} {date} {owner} {comment}', "--dateformat=yyyy-MM-dd'T'HH:mm:ss", '--nototal']);
  const commits: MergeCommit[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^cs:(\d+) (\S+) (\S+) ?(.*)$/.exec(line);
    if (m) commits.push({ hash: `cs:${m[1]}`, subject: m[4]!.trim(), author: m[3]!, when: Math.round((Date.parse(m[2]!) || 0) / 1000) });
  }
  return commits.reverse();
}

/** The Changes tab: the task's changesets, what they changed (counts from `cm patch`), and what isn't checked in yet. */
export async function taskReview(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'branch' | 'base'>): Promise<Review> {
  const [commits, listed, patch, pending] = await Promise.all([
    commitsOf(cm, t.dir, t.branch),
    cm(t.dir, ['diff', `br:${t.branch}`, '--format={status}|{path}']).catch(() => ''),
    cm(t.dir, ['patch', `br:${t.branch}`]).catch(() => ''),
    pendingFiles(cm, t.dir),
  ]);
  // A binary's raw bytes are no lines: it counts as 0 (B2-83).
  const counts = patchCounts(withoutBinaries(patch));
  const files = new Map<string, ChangedFile>();
  for (const line of listed.split(/\r?\n/)) {
    const m = /^([ACDM])\|"?(.+?)"?$/.exec(line.trim());
    if (!m) continue;
    const file = m[2]!.replace(/\\/g, '/').replace(/^\//, '');
    files.set(file, { path: file, ...(counts.get(file) ?? { added: 0, removed: 0 }), state: DIFF_STATE[m[1]!]! });
  }
  for (const f of pending) if (!files.has(f.path) || f.state === 'deleted') files.set(f.path, f);
  return { base: t.base, commits: commits.map((c) => ({ hash: c.hash, subject: c.subject })), files: [...files.values()] };
}

/** One file's diff against the task's base, as git prints it: the base from Plastic, the file as it is in the task's folder now. */
export async function taskFileDiff(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'baseCs' | 'rep'>, file: string): Promise<string> {
  const rel = file.replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = inside(t.dir, rel);
  if (!abs) throw new Error('That file isn’t in this task');
  const before = await cm(t.dir, ['cat', `serverpath:/${rel}#cs:${t.baseCs}@${t.rep}`]).catch(() => undefined);
  const after = existsSync(abs) ? readFileSync(abs, 'utf8') : undefined;
  return unifiedDiff(rel, before, after);
}

/** `rel` under `root` as an absolute path; undefined when it leads out (`..`, another drive's "D:/x"). */
export const inside = (root: string, rel: string): string | undefined => {
  if (/^[A-Za-z]:/.test(rel)) return undefined;
  const target = path.resolve(root, rel);
  return target.startsWith(path.resolve(root) + path.sep) ? target : undefined;
};

/**
 * Check in everything in the task's folder (new files too). A code-only task's cloak file steps out
 * of the folder for it (`--all --private` would take it), so it never reaches the server; a change
 * to a cloak file Plastic shares is refused. → false: nothing to check in.
 * `leave`: pending paths left out, pending as they are (local changes that came along, carried.ts):
 * with any of them pending, only the other paths are checked in, by name.
 */
export async function checkinTask(cm: CmRunner, dir: string, message: string, leave: readonly string[] = []): Promise<boolean> {
  const all = await statusFiles(cm, dir);
  if (all.some((f) => f.path === CLOAK && f.state !== 'untracked')) throw new Error(CLOAK_CHANGED);
  const left = (f: PendingFile): boolean => leave.includes(f.path) || (f.from !== undefined && leave.includes(f.from));
  if (all.some(left)) {
    const own = all.filter((f) => f.path !== CLOAK && !left(f)).map((f) => f.path);
    if (!own.length) return false;
    const list = cmPaths(own.map((f) => path.join(dir, f)));
    // --dependencies: a new file's new folder goes in with it (cm refuses the file alone).
    await cm(dir, ['checkin', ...list.args, '--all', '--private', '--dependencies', `-c=${message}`], list.input);
    return true;
  }
  if (!all.some((f) => f.path !== CLOAK)) return false;
  const cloak = path.join(dir, CLOAK);
  const kept = all.some((f) => f.path === CLOAK) && existsSync(cloak) ? readFileSync(cloak) : undefined;
  if (kept) rmSync(cloak, { force: true });
  try {
    await cm(dir, ['checkin', '--all', '--private', `-c=${message}`]);
  } finally {
    if (kept) writeFileSync(cloak, kept);
  }
  return true;
}

/** The most paths an agent names to check in at once in the main folder. */
export const MAIN_CHECKIN_MAX = 50;

/** cm 11's check-in from a folder that is behind its branch, when it won't bring the newer changesets by itself. */
export const MERGE_NEEDED = /A merge is needed from changeset/i;

/**
 * Check in only the named paths (relative to the main folder; a folder takes what is pending under
 * it) on the main folder's branch: files a board wrote there, so a task made next starts from them
 * and the update after its merge has nothing of them changed on both sides. Everything else pending
 * stays as it was. → the paths checked in (none pending: nothing checked in) and the changeset.
 */
export async function checkinMainPaths(cm: CmRunner, root: string, paths: readonly string[], comment: string, max = MAIN_CHECKIN_MAX): Promise<{ readonly checkedIn: readonly string[]; readonly changeset?: number }> {
  if (paths.length > max) throw new Error(`Name at most ${MAIN_CHECKIN_MAX} paths to check in at once`);
  const named = paths.map((p) => {
    const rel = slash(p.trim()).replace(/^\.\/+/, '').replace(/\/+$/, '');
    // Inside the main folder only, and never Plastic's or Beluga's own folders.
    if (!rel || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => ['..', '.plastic', '.beluga'].includes(s.toLowerCase()))) throw new Error(`Not a path inside the main folder: ${p}`);
    if (rel.toLowerCase() === CLOAK) throw new Error(`${CLOAK} is Beluga’s, never checked in from here`);
    return rel;
  });
  // Lowercase everywhere: it only picks from cm's own list, and Windows and macOS folders ignore case.
  const under = (file: string, rel: string): boolean => file.toLowerCase() === rel.toLowerCase() || file.toLowerCase().startsWith(`${rel.toLowerCase()}/`);
  // A move matches by its old path too; its new path is what cm checks in.
  const pending = (await pendingFiles(cm, root)).filter((f) => f.path !== CLOAK && named.some((rel) => under(f.path, rel) || (f.from !== undefined && under(f.from, rel)))).map((f) => f.path);
  if (!pending.length) return { checkedIn: [] };
  const list = cmPaths(pending.map((f) => path.join(root, f)));
  // --dependencies: a new file's new folder goes in with it (cm refuses the file alone).
  const checkin = (): Promise<string> => cm(root, ['checkin', ...list.args, '--all', '--private', '--dependencies', `-c=${comment}`], list.input);
  // The main folder is behind its branch and cm wants the newer changesets first: bring them, then check in. Never past a file changed on both sides.
  const out = await checkin().catch(async (err: unknown) => {
    if (!MERGE_NEEDED.test(errText(err))) throw err;
    const up = await followBranch(cm, root);
    if (up.kind !== 'updated') throw new Error(`The main folder needs the newer changesets of ${up.branch ?? 'its branch'} before this check-in. ${up.message}`);
    return checkin();
  });
  const at = checkedInAs(out);
  return { checkedIn: pending, ...(at !== undefined ? { changeset: at } : {}) };
}

/**
 * A message's restore point in a task: the changeset its folder is on as the message goes. Its agent
 * checks in every turn, so this is the last turn's. Nothing is checked in here (a turn may be
 * starting in the folder): what you changed by hand since goes in with this message's turn.
 */
export async function taskPoint(cm: CmRunner, dir: string): Promise<number | undefined> {
  return parseStatusHeader(await cm(dir, ['status', '--header'])).changeset;
}

/**
 * Rewind a task to changeset `to` on its branch: what came after (and anything pending, checked in
 * first) moves to a branch of its own, `<branch>-undone-N` (cm changeset move; it stays on the
 * server), and the folder updates to `to` (a code-only one with its cloak file, so no art comes).
 * Refused when the task has landed, or work after `to` was merged by anyone (`merged`: the
 * branch's changeset Beluga last merged; else a merge Plastic has from a later changeset of it):
 * a rewind can't take a merge back. → the undone branch, or undefined when nothing came after.
 */
export async function rewindTask(cm: CmRunner, t: { readonly dir: string; readonly branch: string; readonly to: number; readonly merged?: number; readonly codeOnly?: boolean; /** Pending paths its check-in leaves out (carried.ts). */ readonly leave?: readonly string[] }): Promise<string | undefined> {
  const merged = (t.merged !== undefined && t.merged > t.to) || (await landedUp(cm, t.dir, t.branch)) || (await mergedSince(cm, t.dir, t.branch, t.to));
  if (merged) throw new Error('Work after that message is merged already, and a rewind can’t take a merge back: fork from that message instead');
  await checkinTask(cm, t.dir, 'Work after a message, undone', t.leave);
  const after = await changesetsOn(cm, t.dir, t.branch, t.to);
  if (!after.length) return undefined;
  const first = Math.min(...after);
  for (let n = 1; ; n++) {
    const undone = `${t.branch}-undone-${n}`;
    // A taken name answers "The destination branch is not empty".
    const moved = await cm(t.dir, ['changeset', 'move', `cs:${first}`, `br:${undone}`]).then(
      () => true,
      (err: unknown) => {
        if (n < 20 && (/not empty/i.test(errText(err)) || ALREADY_EXISTS.test(errText(err)))) return false;
        throw err;
      },
    );
    if (moved) {
      // A task made before the cloak file stayed has none: it's written before the update.
      if (t.codeOnly) cloakArt(t.dir);
      await cm(t.dir, ['update'], undefined, { timeoutMs: MERGE_MS });
      return undone;
    }
  }
}

/**
 * Copy what's pending in a task's folder into another folder made at the same changeset (a fork):
 * changed and new files copied, deleted ones deleted, a move as "delete the old path, copy the new
 * one" (Plastic finds the move again at check-in). `.beluga` stays out, and nothing lands outside `to`.
 */
export function layPending(files: readonly PendingFile[], from: string, to: string): void {
  const within = (rel: string): string | undefined => (rel.split('/')[0] !== '.beluga' ? inside(to, rel) : undefined);
  for (const f of files) {
    const target = within(f.path);
    if (!target) continue;
    const old = f.from ? within(f.from) : undefined;
    // A moved or deleted folder is one line of cm status: it goes, and comes, whole.
    if (old) rmSync(old, { recursive: true, force: true });
    if (f.state === 'deleted') rmSync(target, { recursive: true, force: true });
    else if (existsSync(path.join(from, f.path))) {
      mkdirSync(path.dirname(target), { recursive: true });
      cpSync(path.join(from, f.path), target, { recursive: true });
    }
  }
}

/**
 * Local changes that came along, out of a task's folder while a merge is brought in and checked in
 * there (B2-147): copied to `pack`, then undone, so the merge's check-in (all of it, as cm wants)
 * never takes them. layAsideBack puts them back. → each file's hash in the folder now ('' : none there).
 */
export async function setAside(cm: CmRunner, dir: string, paths: readonly string[], pack: string): Promise<Record<string, string>> {
  mkdirSync(pack, { recursive: true });
  layPending(paths.filter((p) => existsSync(path.join(dir, p))).map((p) => ({ path: p, added: 0, removed: 0, state: 'modified' as const })), dir, pack);
  const pending = (await pendingFiles(cm, dir)).filter((f) => paths.includes(f.path));
  const undo = pending.filter((f) => f.state !== 'untracked').map((f) => path.join(dir, ...f.path.split('/')));
  if (undo.length) {
    const list = cmPaths(undo);
    await cm(dir, ['undo', ...list.args], list.input);
  }
  for (const f of pending.filter((f) => f.state === 'untracked' || f.state === 'added')) {
    const at = inside(dir, f.path);
    if (at) rmSync(at, { force: true });
  }
  return Object.fromEntries(paths.map((p) => [p, fingerprint(dir, p)]));
}

/**
 * setAside's files back in the task's folder as they came: `deleted` ones (they came as a delete)
 * deleted again. Each is written so cm sees it as changed. A file that changed in the folder since it
 * was set aside (`aside`: its hash then) is the merge's or the task's now: it stays, and the carried
 * copy is dropped (the main folder still has it). → the files dropped.
 */
export function layAsideBack(dir: string, pack: string, aside: Readonly<Record<string, string>>, deleted: ReadonlySet<string>): string[] {
  const dropped: string[] = [];
  for (const [p, then] of Object.entries(aside)) {
    const target = inside(dir, p);
    if (!target) continue;
    if (fingerprint(dir, p) !== then) {
      dropped.push(p);
      continue;
    }
    if (deleted.has(p)) rmSync(target, { force: true });
    else if (existsSync(path.join(pack, p))) (mkdirSync(path.dirname(target), { recursive: true }), writeSeen(target, readFileSync(path.join(pack, p))));
  }
  return dropped;
}

/** A merge's changeset comment: branches by their own names ("/task-1", not "/main/task-1"), as every label writes them (shortBranch). */
export const mergeComment = (from: string, into: string): string => `Merge ${shortBranch(from)} into ${shortBranch(into)}`;

/** cm's line when merge-to stops on a conflict: it never exits after it. */
export const PENDING_CONFLICTS = /There are pending file conflicts/i;
/** "The file /m.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors." */
const BOTH_CHANGED = /^The file (.+?) needs to be merged from cs:(\d+) to cs:(\d+) base cs:(\d+)/gm;
/** A merge-to never takes longer than this: past it, cm is stopped. */
export const MERGE_MS = 10 * 60_000;
/** How long downloading `bytes` into a workspace may take: MERGE_MS, or longer for a heavy one (1 MB a second), so a slow link still finishes. */
export const downloadMs = (bytes: number): number => Math.max(MERGE_MS, Math.ceil(bytes / 1000));

interface BothChanged {
  readonly file: string;
  readonly src: number;
  readonly dst: number;
  readonly base: number;
}
/**
 * A change only the source made, as cm 11 says it: "The file /a.cs#cs:8 was modified on source and will
 * replace the destination version", "The item /b.txt#cs:1 has been deleted on source and will be deleted as result of the merge".
 */
const ONE_SIDED = / on source and will (?:be |replace )/;
const BOTH_CHANGED_LINE = new RegExp(BOTH_CHANGED.source, 'm');
/**
 * What a merge names that is neither one side's change nor a file both changed (a change against a
 * delete, a move against a delete, two new files at one path, a directory conflict): what each side
 * wants isn't known here, so Beluga never settles it. → the path, or the line when it names none.
 */
const unsettled = (out: string): string[] => {
  const lines = out.split(/\r?\n/);
  return lines
    .map((l, i) => ({ l, next: lines[i + 1] ?? '' }))
    .filter(({ l }) => (/^The (file|item|directory) /.test(l) || /conflict|evil twin/i.test(l)) && !ONE_SIDED.test(l) && !BOTH_CHANGED_LINE.test(l) && !PENDING_CONFLICTS.test(l) && !AGAINST_DELETE.test(l))
    .map(({ l, next }) => (/^The (?:file|item|directory) (\S+?)(?:#cs:\d+)?\s/.exec(l)?.[1] ?? CONFLICT_SOURCE.exec(next)?.[1])?.replace(/^\//, '') ?? l.trim());
};
/** The line under cm 11's "Delete/Change conflict:" and the like: "	Source: Deleted /a.txt", "	Source: Moved from /a to /b". */
const CONFLICT_SOURCE = /^\s*Source: \w+(?: from)? (\/.+?)(?: to \/.*)?\s*$/;
/** cm 11's change or move against a delete, either way round ("Delete/Change conflict:", "Move/Delete conflict:"). */
const AGAINST_DELETE = /^\s*(?:Delete\s*\/\s*(?:Change|Move)|(?:Change|Move)\s*\/\s*Delete)\s+conflict/i;
/** The side of such a conflict that keeps the item: "	Destination: Modified /a.cs" → /a.cs, "	Source: Moved from /a to /b" → /b. */
const KEEPING_SIDE = /^\s*(?:Source|Destination): (?!Deleted\b)(?:Moved from \/.+? to (\/.+?)|\w+ (\/.+?))\s*$/;
/** cm's conflict types for a change or move against a delete, each settled by keeping the side that keeps the item: nothing anyone changed is lost (BF-4). */
export const KEEP_OVER_DELETE = 'changedelete-src;deletechange-dst;movedelete-src;deletemove-dst';
/** The paths a change or move against a delete keeps when settled with KEEP_OVER_DELETE (where the item is after a move). */
const keptOverDelete = (out: string): string[] => {
  const lines = out.split(/\r?\n/);
  return lines.flatMap((l, i) => {
    if (!AGAINST_DELETE.test(l)) return [];
    const m = lines.slice(i + 1, i + 3).map((s) => KEEPING_SIDE.exec(s)).find(Boolean);
    return m ? [(m[1] ?? m[2])!.replace(/^\//, '')] : [l.trim()];
  });
};
const bothChanged = (out: string): BothChanged[] => [...out.matchAll(BOTH_CHANGED)].map((m) => ({ file: m[1]!.replace(/^\//, ''), src: Number(m[2]), dst: Number(m[3]), base: Number(m[4]) }));
export const isBinary = (text: string | undefined): boolean => text?.includes('\0') ?? false;
// shortcut: cm's output comes back as UTF-8 text, so a server-side file that isn't UTF-8 shows only as U+FFFD; read cm cat as bytes if that misses real files.
export const catAt = (cm: CmRunner, dir: string, rep: string, file: string, cs: number): Promise<string | undefined> => cm(dir, ['cat', `serverpath:/${file}#cs:${cs}@${rep}`]).catch(() => undefined);

/** Files a merge preview reads at most, and how many at once (one cm cat each at a time). */
export const PREVIEW_FILES = 50;
const AT_ONCE = 3;

/**
 * Files changed on both sides that can't merge by themselves: the same lines changed, or not text.
 * Only the first PREVIEW_FILES are read; past them, the merge itself still stops on a real conflict.
 */
async function realConflicts(cm: CmRunner, dir: string, rep: string, both: readonly BothChanged[]): Promise<string[]> {
  const found = await mapLimit(both.slice(0, PREVIEW_FILES), AT_ONCE, async (b) => {
    const base = await catAt(cm, dir, rep, b.file, b.base);
    const src = base === undefined ? undefined : await catAt(cm, dir, rep, b.file, b.src);
    const dst = src === undefined ? undefined : await catAt(cm, dir, rep, b.file, b.dst);
    return base === undefined || src === undefined || dst === undefined || isBinary(src) || isBinary(dst) || mergeThree(base, dst, src, { ours: '', theirs: '' }).conflicts ? b.file : undefined;
  });
  return found.filter((f): f is string => f !== undefined);
}

/**
 * What merging the task's branch into `into` would do, read from cm's merge-to without `--merge`
 * (nothing changes). `mainOn`: the main folder's branch now, said when it isn't `into`.
 */
export async function taskMergePreview(cm: CmRunner, t: TaskRef & { readonly into: string; readonly root: string; readonly mainOn?: string; readonly workedOn?: string; readonly uncommitted: number }): Promise<MergePreview> {
  const [out, commits, patch, behind] = await Promise.all([
    cm(t.dir, ['merge', `br:${t.branch}`, `--to=br:${t.into}`], undefined, { timeoutMs: MERGE_MS }),
    commitsOf(cm, t.dir, t.branch),
    cm(t.dir, ['patch', `br:${t.branch}`]).catch(() => ''),
    changesetsOn(cm, t.dir, t.into, t.baseCs).catch(() => []),
  ]);
  const items = out.split(/\r?\n/).filter((l) => /^The (file|item|directory) /.test(l)).length;
  const counts = [...patchCounts(withoutBinaries(patch)).values()];
  return {
    from: t.branch,
    into: t.into,
    folder: t.root,
    folderChanges: [],
    uncommitted: t.uncommitted,
    commits: commits.slice(0, 20),
    // Merged before (or nothing new): nothing left to bring.
    commitCount: items ? commits.length : 0,
    files: items,
    insertions: counts.reduce((n, c) => n + c.added, 0),
    deletions: counts.reduce((n, c) => n + c.removed, 0),
    newOnTarget: behind.length,
    conflicts: await realConflicts(cm, t.dir, t.rep, bothChanged(out)),
    plastic: { ...(t.mainOn !== undefined ? { mainOn: t.mainOn } : {}), ...(t.workedOn ? { workedOn: t.workedOn } : {}) },
  };
}

/** Where the agent's review reads a task's change, in its folder (`.beluga` is never checked in). */
export const REVIEW_PATCH = path.join('.beluga', 'review', 'change.patch');
/** The most of a change the agent reviews (binaries left out); over it, the review is a hold. */
export const PATCH_CAP = 1_500_000;

/** A patch with each binary file's part cut to its header (cm writes their bytes raw). */
export function withoutBinaries(patch: string): string {
  return patch
    .split(/^(?=diff -)/m)
    .map((part) => {
      if (!part.startsWith('diff -')) return part;
      const head = part.slice(0, part.indexOf('\n') + 1 || part.length);
      // cm heads every file "diff -rauN --binary" (text too); a binary shows as raw bytes. A NUL tells it, as git tells one;
      // a U+FFFD doesn't: a text file can hold one.
      return part.includes('\0') || /^GIT binary patch$/m.test(part) ? `${head.trimEnd()}\n(a binary file: not shown)\n` : part;
    })
    .join('');
}

/** `cm patch` with no diff.exe on PATH (a Windows computer without Git for Windows). */
export const NO_DIFF_TOOL = 'Plastic found no diff tool to write a task’s changes as a patch. Install Git for Windows (it brings diff.exe), or put a diff.exe on PATH, then ask again.';

/**
 * The task branch's own change (`cm patch --integration`: what merging it brings, like a pull
 * request's diff) written to REVIEW_PATCH in its folder, binaries left out. → the file, or
 * `tooBig` over PATCH_CAP (the file is then removed).
 */
export async function writeTaskPatch(cm: CmRunner, dir: string, branch: string): Promise<{ readonly file: string } | { readonly tooBig: true }> {
  const file = path.join(dir, REVIEW_PATCH);
  // Read from cm's output, never its --output file: cm writes binaries raw, and past CM_OUTPUT_CAP it is stopped.
  // shortcut: binaries count toward that cap, so a task with more art than it is too big even if its code is small; patch only its text files if that bites.
  const raw = await cm(dir, ['patch', `br:${branch}`, '--integration']).catch((err: unknown) => {
    if (err instanceof Error && err.message === CM_TOO_MUCH) return undefined;
    throw err;
  });
  // cm has no diff of its own: with none on PATH it prints where to get one and exits 0. That is no patch to review (B2-98).
  if (raw !== undefined && /^\s*Diff not found/i.test(raw)) throw new Error(NO_DIFF_TOOL);
  const text = raw === undefined ? undefined : withoutBinaries(raw);
  if (text === undefined || Buffer.byteLength(text) > PATCH_CAP) return (rmSync(file, { force: true }), { tooBig: true });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { file };
}

/**
 * Merge the task's branch into `into` on the Plastic server (merge-to): no folder changes. A
 * conflict leaves `into` as it was: cm says so in a line and then waits forever, so it's stopped there.
 */
export async function mergeTask(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'branch'> & { readonly into: string; readonly comment: string }): Promise<MergeResult & { readonly changeset?: number }> {
  if (await carriesCloak(cm, t.dir, t.branch)) throw new Error(cloakCarried(t.branch));
  // Looked for first (B2-78): on a real conflict cm 11 on Windows opens its merge tool, hidden, and waits on it, whatever
  // --nointeractiveresolution says. shortcut: only the first PREVIEW_FILES are read; a conflict past them waits MERGE_MS, then fails.
  const both = bothChanged(await cm(t.dir, ['merge', `br:${t.branch}`, `--to=br:${t.into}`], undefined, { timeoutMs: MERGE_MS }));
  const rep = both.length ? (await headOf(cm, t.dir).catch(() => undefined))?.rep : undefined;
  const real = rep ? await realConflicts(cm, t.dir, rep, both) : [];
  if (real.length) return { ok: false, reason: 'conflict', files: real };
  const out = await cm(t.dir, ['merge', `br:${t.branch}`, `--to=br:${t.into}`, '--merge', '--nointeractiveresolution', `-c=${t.comment}`], undefined, { stopOn: PENDING_CONFLICTS, timeoutMs: MERGE_MS });
  if (PENDING_CONFLICTS.test(out)) return { ok: false, reason: 'conflict', files: bothChanged(out).map((b) => b.file) };
  const changeset = checkedInAs(out.split(/\r?\n/).find((l) => /^Created changeset/.test(l)) ?? '');
  return { ok: true, ...(changeset !== undefined ? { changeset } : {}) };
}

/** Which side of a file both changed is kept when it can't be merged as text (B2-108). */
export type KeepSide = 'task' | 'branch';
export type KeepSides = Readonly<Record<string, KeepSide>>;

/** A file that isn't text, changed in the task and on the branch it merges into: what each side has, to pick one. */
export interface BinarySides {
  readonly file: string;
  readonly task: { readonly size?: number; readonly at?: number };
  readonly branch: { readonly size?: number; readonly at?: number };
}

/** A file's size at a changeset, and when that revision was checked in. */
async function revisionAt(cm: CmRunner, dir: string, rep: string, file: string, cs: number): Promise<{ readonly size?: number; readonly at?: number }> {
  const line = (await cm(dir, ['ls', file, `--tree=cs:${cs}@${rep}`, '--format={size}|{changeset}']).catch(() => '')).split(/\r?\n/)[0] ?? '';
  const [size, made] = line.split('|').map((n) => Number.parseInt(n, 10));
  const date = Number.isFinite(made) ? (await cm(dir, ['find', 'changeset', `where changesetid=${made}`, '--format={date}', "--dateformat=yyyy-MM-dd'T'HH:mm:ss", '--nototal']).catch(() => '')).trim() : '';
  const at = Date.parse(date);
  return { ...(Number.isFinite(size) ? { size } : {}), ...(Number.isFinite(at) ? { at } : {}) };
}

/** The file as it is in the task's folder now. */
function fileNow(file: string): { readonly size?: number; readonly at?: number } {
  try {
    const st = statSync(file);
    return { size: st.size, at: Math.round(st.mtimeMs) };
  } catch {
    return {};
  }
}

/** Of the files both sides changed, those that aren't text on either side. */
async function binaryOf(cm: CmRunner, t: { readonly dir: string; readonly rep: string }, both: readonly { readonly file: string; readonly src: number }[]): Promise<Array<{ readonly file: string; readonly src: number }>> {
  const found = await mapLimit(both, AT_ONCE, async (b) => {
    const mine = existsSync(path.join(t.dir, b.file)) ? readFileSync(path.join(t.dir, b.file), 'utf8') : undefined;
    return isBinary(mine) || isBinary(await catAt(cm, t.dir, t.rep, b.file, b.src)) ? b : undefined;
  });
  return found.filter((b): b is { readonly file: string; readonly src: number } => b !== undefined);
}

/** The binary files a task and the branch it merges into both changed, with both sides, for the owner to pick one each (B2-108). Changes nothing. */
export async function taskBinarySides(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'rep'> & { readonly from: string }): Promise<BinarySides[]> {
  const preview = await cm(t.dir, ['merge', `br:${t.from}`], undefined, { timeoutMs: MERGE_MS });
  const binary = await binaryOf(cm, t, bothChanged(preview));
  return mapLimit(binary, AT_ONCE, async (b) => ({ file: b.file, task: fileNow(path.join(t.dir, b.file)), branch: await revisionAt(cm, t.dir, t.rep, b.file, b.src) }));
}

/**
 * Bring `from` (the branch a task merges into) into the task's folder, ready to check in on its
 * branch: Plastic records the merge (so merging back has nothing left to conflict on), keeping the
 * task's side where both changed a file, and Beluga writes the three-way result into each text file
 * itself, with conflict markers where both changed the same lines. A file that isn't text and
 * changed on both sides stops it first: the Plastic client merges those. Whatever wasn't checked in
 * is checked in before. → the files with markers, and the changeset of `from` it now has.
 */
export async function bringIntoTask(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'branch' | 'rep'> & { readonly from: string }, keep: KeepSides = {}): Promise<{ readonly conflicts: readonly string[]; readonly baseCs?: number }> {
  const preview = await cm(t.dir, ['merge', `br:${t.from}`], undefined, { timeoutMs: MERGE_MS });
  const names = (files: readonly string[]): string => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  const cantSettle = (odd: readonly string[]): Error => new Error(`${names(odd)}: ${t.branch} and ${t.from} changed ${odd.length === 1 ? 'it' : 'them'} in ways Beluga can’t settle (added at one path on both, or moved to different places): merge ${t.from} into ${t.branch} in the Plastic client`);
  if (unsettled(preview).length) throw cantSettle(unsettled(preview));
  // A code-only folder takes part too: cm loads the cloaked art it merges, and the check-in carries it (checked with cm 11).
  const both = bothChanged(preview);
  const binary = await binaryOf(cm, t, both);
  // A file that isn't text is never merged: the owner picks a side for each (Resolve Conflicts…), and it is kept whole.
  const unpicked = binary.filter((b) => !keep[b.file]).map((b) => b.file);
  if (unpicked.length) throw new Error(`${unpicked.slice(0, 3).join(', ')}${unpicked.length > 3 ? ` and ${unpicked.length - 3} more` : ''} changed on both ${t.branch} and ${t.from} and can’t be merged as text: pick which side to keep for each (Resolve Conflicts…), or merge ${t.from} into ${t.branch} in the Plastic client`);
  const whole = new Set(binary.map((b) => b.file));
  await checkinTask(cm, t.dir, `Before merging ${t.from}`);
  const out = await cm(t.dir, ['merge', `br:${t.from}`, '--merge', '--keepdestination', `--automaticresolution=${KEEP_OVER_DELETE}`, '--nointeractiveresolution'], undefined, { stopOn: PENDING_CONFLICTS, timeoutMs: MERGE_MS });
  if (PENDING_CONFLICTS.test(out)) {
    await cm(t.dir, ['undo', '.', '-r']).catch(() => undefined);
    throw new Error(`Plastic couldn’t merge ${t.from} into ${t.branch} by itself (${lastLine(out)}): merge it in the Plastic client`);
  }
  // Anything else odd cm would settle with the task's side, so it's never kept that way.
  if (unsettled(out).length) {
    await cm(t.dir, ['undo', '.', '-r']).catch(() => undefined);
    throw cantSettle(unsettled(out));
  }
  // A change or move against a delete keeps the item (KEEP_OVER_DELETE): one cm didn't bring back is never left deleted without a word.
  const lost = [...new Set([...keptOverDelete(preview), ...keptOverDelete(out)])].filter((p) => !existsSync(path.join(t.dir, p)));
  if (lost.length) {
    await cm(t.dir, ['undo', '.', '-r']).catch(() => undefined);
    throw new Error(`Plastic didn’t keep ${names(lost)} (changed or moved on one of ${t.branch} and ${t.from}, deleted on the other): merge ${t.from} into ${t.branch} in the Plastic client`);
  }
  // Every side read first: a file Beluga can't merge as text (deleted here, unreadable, not text) is never kept as one side only.
  const sides: Array<{ readonly rel: string; readonly file: string; readonly base: string; readonly ours: string; readonly theirs: string }> = [];
  const cant: string[] = [];
  const read = await mapLimit(bothChanged(out).filter((b) => !whole.has(b.file)), AT_ONCE, async (b) => ({ b, base: await catAt(cm, t.dir, t.rep, b.file, b.base), theirs: await catAt(cm, t.dir, t.rep, b.file, b.src) }));
  for (const { b, base, theirs } of read) {
    const file = path.join(t.dir, b.file);
    const bytes = existsSync(file) ? readFileSync(file) : undefined;
    const ours = bytes?.toString('utf8');
    if (base === undefined || theirs === undefined || ours === undefined || !Buffer.from(ours, 'utf8').equals(bytes!) || [base, ours, theirs].some((s) => isBinary(s) || s.includes('�'))) cant.push(b.file);
    else sides.push({ rel: b.file, file, base, ours, theirs });
  }
  if (cant.length) {
    await cm(t.dir, ['undo', '.', '-r']).catch(() => undefined);
    throw new Error(`${cant.slice(0, 3).join(', ')}${cant.length > 3 ? ` and ${cant.length - 3} more` : ''} changed on both ${t.branch} and ${t.from} and can’t be merged as text here: merge ${t.from} into ${t.branch} in the Plastic client`);
  }
  // The merge kept the task's side of each (--keepdestination). The branch's side, where picked, is laid over it whole; the check-in records the merge either way.
  for (const b of binary) if (keep[b.file] === 'branch') await cm(t.dir, ['cat', `serverpath:/${b.file}#cs:${b.src}@${t.rep}`, `--file=${path.join(t.dir, b.file)}`]);
  const conflicts: string[] = [];
  for (const s of sides) {
    const merged = mergeThree(s.base, s.ours, s.theirs, { ours: t.branch, theirs: t.from });
    writeFileSync(s.file, merged.text);
    if (merged.conflicts) conflicts.push(s.rel);
  }
  const head = await branchHead(cm, t.dir, t.from).catch(() => undefined);
  const baseCs = bothChanged(out).reduce((top, b) => Math.max(top, b.src), head ?? -1);
  return { conflicts, ...(baseCs >= 0 ? { baseCs } : {}) };
}

/** The paths `cm diff cs:a cs:b --format={path}` lists, as the workspace names them ("assets/a b.png"). */
export const diffPaths = (out: string): string[] => out.split(/\r?\n/).map((l) => l.trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\//, '')).filter(Boolean);

/**
 * Write a file cm just wrote (an undo, an update) so that cm sees it as changed: cm compares the
 * time and the size first, and a write in the same second with the same size (a binary kept whole)
 * would look unchanged and never reach the main folder (B2-108).
 */
export function writeSeen(file: string, bytes: string | Buffer): void {
  writeFileSync(file, bytes);
  const later = new Date(Date.now() + 2000);
  utimesSync(file, later, later);
}

/**
 * A pending changes task's folder up to its branch's newest changeset, its pending work kept: a
 * file changed here and on the branch is merged as text, with Beluga's markers where both changed
 * the same lines (the task's side first). Nothing is checked in. A file that isn't text, or that
 * was moved or deleted here, is refused before anything changes. → the files with markers, and
 * the changeset the folder is on now.
 */
export async function bringIntoPendingTask(cm: CmRunner, t: { readonly dir: string; readonly rep: string; readonly name: string }, keep: KeepSides = {}): Promise<{ readonly conflicts: readonly string[]; readonly baseCs?: number }> {
  const head = await headOf(cm, t.dir);
  if (!head.branch || head.changeset === undefined) throw new Error(`${t.name}’s folder is on a changeset, not a branch: switch it to its branch in the Plastic client`);
  const newest = await branchHead(cm, t.dir, head.branch);
  if (newest === undefined || newest <= head.changeset) return { conflicts: [], baseCs: head.changeset };
  const mine = (await pendingFiles(cm, t.dir)).filter((f) => f.state !== 'untracked');
  const incoming = new Set(diffPaths(await cm(t.dir, ['diff', `cs:${head.changeset}`, `cs:${newest}`, '--format={path}'])));
  const both = mine.filter((f) => incoming.has(f.path) || (f.from !== undefined && incoming.has(f.from)));
  const names = (files: readonly string[]): string => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  const odd = both.filter((f) => f.state !== 'modified').map((f) => f.path);
  if (odd.length) throw new Error(`${names(odd)} changed on ${head.branch} and ${odd.length === 1 ? 'was' : 'were'} moved, added or deleted in ${t.name}: update its folder in the Plastic client`);
  const sides = await mapLimit(both, AT_ONCE, async (f) => {
    const file = path.join(t.dir, f.path);
    const bytes = readFileSync(file);
    const ours = bytes.toString('utf8');
    const [base, theirs] = await Promise.all([catAt(cm, t.dir, t.rep, f.path, head.changeset!), catAt(cm, t.dir, t.rep, f.path, newest)]);
    const text = base !== undefined && theirs !== undefined && Buffer.from(ours, 'utf8').equals(bytes) && ![base, ours, theirs].some((s) => isBinary(s) || s.includes('\uFFFD'));
    return { rel: f.path, file, bytes, ours, base, theirs, text };
  });
  const cant = sides.filter((s) => !s.text && !keep[s.rel]).map((s) => s.rel);
  if (cant.length) throw new Error(`${names(cant)} changed in ${t.name} and on ${head.branch} and can’t be merged as text: click Resolve Conflicts… to pick which side to keep`);
  // The task's side steps out for the update (cm stops at a file changed on both sides), then comes back merged.
  if (sides.length) {
    const list = cmPaths(sides.map((s) => s.file));
    await cm(t.dir, ['undo', ...list.args], list.input);
  }
  const back = (): void => sides.forEach((s) => writeSeen(s.file, s.bytes));
  const out = await cm(t.dir, ['update'], undefined, { stopOn: NOT_MERGED, timeoutMs: MERGE_MS }).catch((err: unknown) => {
    back();
    throw err;
  });
  if (NOT_MERGED.test(out)) {
    back();
    throw new Error(`Plastic stopped at a file changed in ${t.name} and on ${head.branch}: update its folder in the Plastic client`);
  }
  const conflicts: string[] = [];
  for (const s of sides) {
    // Not text: one side whole. The update left the branch's; the task's is put back when that was picked.
    if (!s.text) {
      if (keep[s.rel] === 'task') writeSeen(s.file, s.bytes);
      continue;
    }
    const merged = mergeThree(s.base!, s.ours, s.theirs!, { ours: t.name, theirs: head.branch });
    writeSeen(s.file, merged.text);
    if (merged.conflicts) conflicts.push(s.rel);
  }
  return { conflicts, baseCs: newest };
}

/** The same for a pending changes task: the files that aren't text, pending here and changed on its branch since (B2-108). Changes nothing. */
export async function pendingBinarySides(cm: CmRunner, t: { readonly dir: string; readonly rep: string }): Promise<BinarySides[]> {
  const head = await headOf(cm, t.dir);
  if (!head.branch || head.changeset === undefined) return [];
  const newest = await branchHead(cm, t.dir, head.branch);
  if (newest === undefined || newest <= head.changeset) return [];
  const incoming = new Set(diffPaths(await cm(t.dir, ['diff', `cs:${head.changeset}`, `cs:${newest}`, '--format={path}'])));
  const both = (await pendingFiles(cm, t.dir)).filter((f) => f.state === 'modified' && incoming.has(f.path)).map((f) => ({ file: f.path, src: newest }));
  const binary = await binaryOf(cm, t, both);
  return mapLimit(binary, AT_ONCE, async (b) => ({ file: b.file, task: fileNow(path.join(t.dir, b.file)), branch: await revisionAt(cm, t.dir, t.rep, b.file, b.src) }));
}

/**
 * Merge `branches` into `branch` on the server, one merge-to each (one that's in already brings
 * nothing). A conflict is brought into a full workspace on `branch` at `dir` (a cloaked one may not
 * carry the merged branch's art into the merge), with Beluga's own
 * markers (bringIntoTask), and left there to fix. Safe to run again: once no markers are left, it's
 * checked in (Plastic records the merge) and the rest go on. Both sides changing a file that isn't
 * text throws: the Plastic client merges those. The workspace goes once they're all in.
 */
export async function combineOnPlastic(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly workspace: string; readonly branch: string; readonly branches: readonly string[] }): Promise<CombineResult> {
  const note = `${o.dir}.merging`;
  const open = (): boolean => existsSync(path.join(o.dir, '.plastic'));
  if (open()) {
    const merging = existsSync(note) ? readFileSync(note, 'utf8').trim() : 'a branch';
    const pending = await pendingFiles(cm, o.dir);
    const marked = pending.filter((f) => f.state !== 'deleted' && MARKER.test(existsSync(path.join(o.dir, f.path)) ? readFileSync(path.join(o.dir, f.path), 'utf8') : '')).map((f) => f.path);
    if (marked.length) return { ok: false, branch: o.branch, dir: o.dir, merging, files: marked, plastic: true };
    if (pending.length) await checkinTask(cm, o.dir, mergeComment(merging, o.branch));
  }
  let rep: string | undefined;
  for (const b of o.branches) {
    if ((await mergeTask(cm, { dir: o.root, branch: b, into: o.branch, comment: mergeComment(b, o.branch) })).ok) continue;
    rep ??= (await headOf(cm, o.root)).rep;
    if (!rep) throw new Error('Couldn’t read the Plastic repository from cm status');
    if (open()) await cm(o.dir, ['update']);
    else await openWorkspace(cm, { dir: o.dir, name: o.workspace, rep, branch: o.branch, codeOnly: false });
    const out = await bringIntoTask(cm, { dir: o.dir, branch: o.branch, rep, from: b });
    if (out.conflicts.length) {
      writeFileSync(note, b);
      return { ok: false, branch: o.branch, dir: o.dir, merging: b, files: out.conflicts, plastic: true };
    }
    await checkinTask(cm, o.dir, mergeComment(b, o.branch));
  }
  if (open()) await closeWorkspace(cm, o.dir);
  rmSync(note, { force: true });
  return { ok: true, branch: o.branch };
}

/** cm 11's `cm update` reaching a file you changed that also changed on the server: it waits there for good. */
export const NOT_MERGED = /^Not merged file/m;

/**
 * Update main for a Plastic project: `cm update` in the main folder, your changes left in place.
 * Refused while it's on a changeset, or when a file you changed also changed on the server (cm
 * would stop and wait on it): those go through the Plastic client or your agent.
 */
export async function updateMainFolder(cm: CmRunner, root: string): Promise<UpdateOutcome> {
  const out = await followBranch(cm, root);
  const upstream = `Plastic ${out.branch ?? ''}`;
  if (out.kind === 'updated') return { kind: 'updated', branch: out.branch!, upstream, commits: 0 };
  if (out.kind === 'up_to_date') return { kind: 'up_to_date', branch: out.branch!, upstream, ahead: 0 };
  return { kind: 'failed', message: out.message };
}

/** What happened to the main folder after a merge on Plastic. */
export interface MainFolderUpdate {
  readonly kind: 'updated' | 'up_to_date' | 'skipped' | 'failed';
  readonly message: string;
  /** It stopped at files you changed that also changed on the server: an agent's update gets past them (MainSync.askClaude). */
  readonly clash?: true;
}

/**
 * `cm update` in the main folder, your changes left in place; `into`: only while it's on that branch.
 * Skipped while it's on a changeset or another branch, or when a file you changed also changed on
 * the server (cm would stop and wait on it).
 */
export async function followBranch(cm: CmRunner, root: string, into?: string, came: readonly CarriedFile[] = []): Promise<MainFolderUpdate & { readonly branch?: string }> {
  // Private files the merge's own version replaces (see privateInTheWay): out of the folder for the update, back if it doesn't go through.
  let aside: readonly { readonly file: string; readonly bytes: Buffer }[] = [];
  const putBack = (): void => aside.forEach((a) => writeFileSync(a.file, a.bytes));
  try {
    const head = await headOf(cm, root);
    if (!head.branch) return { kind: 'skipped', message: ON_CHANGESET };
    if (into !== undefined && head.branch !== into) return { kind: 'skipped', message: `The main folder is on ${head.branch}, not ${into}, so it stays as it is` };
    if (head.atHead) return { kind: 'up_to_date', branch: head.branch, message: `The main folder already has the latest ${head.branch}` };
    const pending = await pendingFiles(cm, root);
    const mine = pending.filter((f) => f.state !== 'untracked');
    const own = pending.filter((f) => f.state === 'untracked').map((f) => f.path);
    let around: readonly MergedHere[] = [];
    if (pending.length) {
      // cm diff takes two changesets: a branch as the second one is read as a path ("was not found in the set of diffs").
      const newest = await branchHead(cm, root, head.branch);
      if (newest === undefined) return { kind: 'failed', branch: head.branch, message: `Couldn’t update from Plastic: it didn’t say what is new on ${head.branch}. Check that Plastic can be reached, then update again` };
      const incoming = new Set(
        (await cm(root, ['diff', `cs:${head.changeset ?? 0}`, `cs:${newest}`, '--format={path}'])).split(/\r?\n/).map((l) => l.trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\//, '')).filter(Boolean),
      );
      // A private file (or one in a private folder) where the update adds a file: cm update keeps it, with no conflict and no word.
      const priv = [...incoming].filter((p) => own.some((q) => p === q || p.startsWith(`${q}/`)));
      if (priv.length) {
        const way = await privateInTheWay(cm, root, { rep: head.rep, to: newest }, priv, came);
        if (way.clash.length) {
          const n = way.clash.length;
          return { kind: 'skipped', clash: true, branch: head.branch, message: `Plastic now has ${n === 1 ? 'a file' : `${n} files`} that ${n === 1 ? 'is' : 'are'} only local here, with other content (${way.clash.slice(0, 3).join(', ')}${n > 3 ? '…' : ''}). An update would keep yours over Plastic’s. Move, delete or check in ${n === 1 ? 'yours' : 'them'}, or let your agent handle it` };
        }
        aside = way.replace.map((rel) => ({ file: path.join(root, rel), bytes: readFileSync(path.join(root, rel)) }));
      }
      const both = mine.filter((f) => incoming.has(f.path));
      if (both.length) {
        // B2-146: overlaps that merge as text with no shared lines go through by themselves.
        const merged = await mergeLocal(cm, root, { rep: head.rep, from: head.changeset, to: newest }, both);
        if (!merged.ok) return { kind: 'skipped', clash: true, branch: head.branch, message: `Plastic has newer versions of ${merged.files.length === 1 ? 'a file' : `${merged.files.length} files`} you changed here (${merged.files.slice(0, 3).join(', ')}${merged.files.length > 3 ? '…' : ''}), and ${merged.files.length === 1 ? 'it doesn’t' : 'they don’t'} merge by themselves. Check in or undo ${merged.files.length === 1 ? 'it' : 'them'} in Plastic, or let your agent handle it` };
        around = merged.files;
      }
    }
    for (const a of aside) rmSync(a.file, { force: true });
    if (around.length) {
      const done = await updateAround(cm, root, head.branch, around);
      if (done.kind !== 'updated') putBack();
      return done;
    }
    const out = await cm(root, ['update'], undefined, { stopOn: NOT_MERGED, timeoutMs: MERGE_MS });
    if (NOT_MERGED.test(out)) {
      putBack();
      const file = /^Not merged file[^:]*:\s*(.+)$/m.exec(out)?.[1]?.trim();
      return { kind: 'failed', clash: true, branch: head.branch, message: `Plastic stopped at ${file ? path.basename(file) : 'a file'}, changed here and on the server: finish the update in the Plastic client` };
    }
    return { kind: 'updated', branch: head.branch, message: `The main folder now has the latest ${head.branch}` };
  } catch (err) {
    putBack();
    return { kind: 'failed', message: `Couldn’t update from Plastic: ${lastLine(errText(err))}` };
  }
}

/**
 * Private files where an update adds a file. One with the same content is fine as it is. One that
 * came along into the merged task and is still as it came gives way (`replace`): the task took it,
 * so the merge's version holds that change (as takenInMain for git). Any other is a `clash`.
 */
async function privateInTheWay(cm: CmRunner, root: string, at: { readonly rep?: string; readonly to: number }, paths: readonly string[], came: readonly CarriedFile[]): Promise<{ readonly replace: readonly string[]; readonly clash: readonly string[] }> {
  const replace: string[] = [];
  const clash: string[] = [];
  const read = await mapLimit(paths, AT_ONCE, async (rel) => ({ rel, theirs: at.rep ? await catAt(cm, root, at.rep, rel, at.to) : undefined }));
  for (const { rel, theirs } of read) {
    const file = path.join(root, rel);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const bytes = readFileSync(file);
    if (theirs !== undefined && bytes.equals(Buffer.from(theirs, 'utf8'))) continue;
    if (came.some((c) => c.path === rel && c.hash && c.hash === fingerprint(root, rel))) replace.push(rel);
    else clash.push(rel);
  }
  return { replace, clash };
}

interface MergedHere {
  readonly rel: string;
  readonly file: string;
  /** The file as you left it, byte for byte. */
  readonly ours: Buffer;
  readonly text: string;
}

/**
 * Your changed files that the server changed too, merged in memory against the changeset the main
 * folder is on: each must be a modified text file whose changes and the server's touch different
 * lines. Nothing on disk changes here. → the merged texts, or the files that don't merge that way.
 */
async function mergeLocal(cm: CmRunner, root: string, at: { readonly rep?: string; readonly from?: number; readonly to: number }, files: readonly PendingFile[]): Promise<{ readonly ok: true; readonly files: readonly MergedHere[] } | { readonly ok: false; readonly files: readonly string[] }> {
  const { rep, from } = at;
  if (!rep || from === undefined) return { ok: false, files: files.map((f) => f.path) };
  const cant: string[] = [];
  const done: MergedHere[] = [];
  const read = await mapLimit(files, AT_ONCE, async (f) => (f.state === 'modified' ? { f, base: await catAt(cm, root, rep, f.path, from), theirs: await catAt(cm, root, rep, f.path, at.to) } : { f }));
  for (const { f, base, theirs } of read) {
    const file = path.join(root, f.path);
    const bytes = existsSync(file) ? readFileSync(file) : undefined;
    const ours = bytes?.toString('utf8');
    if (base === undefined || theirs === undefined || ours === undefined || !Buffer.from(ours, 'utf8').equals(bytes!) || [base, ours, theirs].some((s) => isBinary(s) || s.includes('�'))) {
      cant.push(f.path);
      continue;
    }
    const merged = mergeThree(base, ours, theirs, { ours: 'yours', theirs: 'Plastic' });
    if (merged.conflicts) cant.push(f.path);
    else done.push({ rel: f.path, file, ours: bytes!, text: merged.text });
  }
  return cant.length ? { ok: false, files: cant } : { ok: true, files: done };
}

/**
 * `cm update` past your own changes to files the server changed too: a copy of each set aside, the
 * file undone, the update, then the merged text written in its place. If anything fails on the way,
 * each file gets your version back (the copy stays, and the message names it).
 */
async function updateAround(cm: CmRunner, root: string, branch: string, merged: readonly MergedHere[]): Promise<MainFolderUpdate & { readonly branch?: string }> {
  const keep = path.join(os.tmpdir(), `beluga-main-update-${process.pid}-${Date.now()}`);
  for (const m of merged) {
    mkdirSync(path.dirname(path.join(keep, m.rel)), { recursive: true });
    writeFileSync(path.join(keep, m.rel), m.ours);
  }
  const names = `${merged.slice(0, 3).map((m) => m.rel).join(', ')}${merged.length > 3 ? '…' : ''}`;
  try {
    const list = cmPaths(merged.map((m) => m.file));
    await cm(root, ['undo', ...list.args], list.input);
    const out = await cm(root, ['update'], undefined, { stopOn: NOT_MERGED, timeoutMs: MERGE_MS });
    if (NOT_MERGED.test(out)) throw new Error(lastLine(out));
  } catch (err) {
    for (const m of merged) writeFileSync(m.file, m.ours);
    return { kind: 'failed', branch, message: `Couldn’t update from Plastic around your changes to ${names}: ${lastLine(errText(err))}. Your changes are back as they were (a copy is in ${keep})` };
  }
  for (const m of merged) writeFileSync(m.file, m.text);
  rmSync(keep, { recursive: true, force: true });
  return { kind: 'updated', branch, message: `The main folder now has the latest ${branch}, with your changes to ${names} merged in` };
}

/** A code review on the task's branch: every later check-in on it is in the review by itself. → its number. */
export async function reviewTask(cm: CmRunner, t: Pick<TaskRef, 'dir' | 'branch'>, title: string): Promise<number> {
  const id = reviewIdOf(await cm(t.dir, ['codereview', `br:${t.branch}`, title]));
  if (!id) throw new Error(`Plastic didn’t say the review’s number for ${t.branch}`);
  return id;
}

/** Plastic's ignore.conf for this user, read in every workspace (cm 11: %LOCALAPPDATA%\plastic4, else ~/.plastic4). */
export const userIgnoreConf = (): string =>
  process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'plastic4', 'ignore.conf') : path.join(os.homedir(), '.plastic4', 'ignore.conf');

/**
 * Beluga's scratch folders, and a code-only task's own cloak file while Plastic doesn't have it, stay
 * out of every check-in (the agent's `--all --private` too): lines in the user's ignore.conf, nothing in the workspace.
 */
export function ignoreScratch(file: string): void {
  const had = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(had.split(/\r?\n/).map((l) => l.trim()));
  const missing = ['.beluga', `/${CLOAK}`].filter((l) => !have.has(l));
  if (!missing.length) return;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}
