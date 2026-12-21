import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type CmRunner, cmPaths, parseStatusHeader, within } from './plastic.js';
import { CLOAK, MERGE_MS, type PendingFile, type PlasticHead, catAt, checkinMainPaths, cloakArt, headOf, inside, isBinary, mapLimit, pendingFiles, writeSeen } from './plastic-tasks.js';
import { mergeThree } from '../shared/text-merge.js';
import { carriable, checkCarrySize } from './carried.js';

/**
 * Pending changes mode for a Plastic project's task (docs/plastic.md, Pending changes): the task's
 * folder is a workspace on the worked-on branch itself (no branch of its own), its agent never checks
 * in, and when a turn ends its pending files are copied into the main folder, where they are the
 * owner's pending changes. Nothing reaches the server until the owner checks in.
 *
 * Beluga keeps the hash of every file it put in the main folder (`Laid`). A file there with any
 * other content is the owner's (or another task's) and is never written over: the landing is
 * refused whole, with the files named.
 *
 * The task's folder starts with what is pending in the main folder (`bringPending`), so the agent
 * works on the files as the owner has them. Those stay the owner's (`came`): while one is as it
 * came, it is not the task's work, and it is never put in the main folder or checked in for the task.
 */

/** Per path (from the folder's top, "/" between): the hash of what Beluga put in the main folder; GONE: it deleted the file there. */
export type Laid = Readonly<Record<string, string>>;
const GONE = 'gone';

// shortcut: every pending file is read whole to hash it, on each landing and Check; compare size and time first if big art makes that slow.
const sig = (root: string, rel: string): string => {
  try {
    const file = path.join(root, ...rel.split('/'));
    return statSync(file).isFile() ? createHash('sha1').update(readFileSync(file)).digest('hex') : 'folder';
  } catch {
    return GONE;
  }
};

/**
 * A workspace's pending files, without the files cm lists only for their newer time: a file written
 * back to what Plastic has stays "CH" in `cm status` (cm 11 compares time and size, never content).
 * `cm ls` gives the MD5 Plastic keeps for each; one whose content has that hash is not a change.
 */
export async function changedFiles(cm: CmRunner, dir: string): Promise<PendingFile[]> {
  const files = await pendingFiles(cm, dir);
  const maybe = files.filter((f) => f.state === 'modified').map((f) => path.join(dir, ...f.path.split('/')));
  if (!maybe.length) return files;
  const list = cmPaths(maybe);
  // cm failing here leaves every file a change, as cm status said.
  const out = await cm(dir, ['ls', ...list.args, '--format={hash}|{path}'], list.input).catch(() => '');
  const rel = within(dir);
  const same = new Set<string>();
  for (const line of out.split(/\r?\n/)) {
    const at = line.indexOf('|');
    const file = at > 0 ? line.slice(at + 1).trim() : '';
    const to = file && rel(file);
    try {
      if (to && createHash('md5').update(readFileSync(file)).digest('base64') === line.slice(0, at)) same.add(to.split(path.sep).join('/').toLowerCase());
    } catch {
      // Not a file to read (a folder, or gone since): cm status has the last word.
    }
  }
  return files.filter((f) => !(f.state === 'modified' && same.has(f.path.toLowerCase())));
}

interface Work {
  readonly path: string;
  /** The task deleted it (or moved it away). */
  readonly gone: boolean;
  /** Plastic has no file at this path on the task's changeset (new, or a move's new path). */
  readonly fresh: boolean;
}

/** A task folder's pending files, one per file: a new folder (one line in cm status) as its files, a move as a delete and a new file. */
function workOf(dir: string, files: readonly PendingFile[]): Work[] {
  const out = new Map<string, Work>();
  const add = (w: Work): void => void (w.path.split('/')[0] !== '.beluga' && w.path !== CLOAK && out.set(w.path, w));
  const walk = (rel: string): void => {
    for (const e of readdirSync(path.join(dir, ...rel.split('/')), { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${rel}/${e.name}`);
      else add({ path: `${rel}/${e.name}`, gone: false, fresh: true });
    }
  };
  for (const f of files) {
    if (f.from) add({ path: f.from, gone: true, fresh: false });
    const abs = path.join(dir, ...f.path.split('/'));
    const fresh = f.state === 'untracked' || f.state === 'added' || f.state === 'renamed';
    if (f.state === 'deleted' || !existsSync(abs)) add({ path: f.path, gone: true, fresh: false });
    else if (!statSync(abs).isDirectory()) add({ path: f.path, gone: false, fresh });
    // A changed folder's files are lines of their own.
    else if (fresh) walk(f.path);
  }
  return [...out.values()];
}

export type PendingLanding =
  /** `written`: files changed in the main folder now; `total`: the task's pending files, all in the main folder. */
  | { readonly ok: true; readonly written: number; readonly total: number; readonly laid: Laid }
  /** `dirty`: the main folder has other changes in these files (the owner's, or another task's). */
  | { readonly ok: false; readonly reason: 'dirty'; readonly files: readonly string[] }
  /** These files changed on the branch between the two folders' changesets; `newer`: the folder that is ahead. */
  | { readonly ok: false; readonly reason: 'moved'; readonly files: readonly string[]; readonly newer: 'main' | 'task' }
  | { readonly ok: false; readonly reason: 'wrong_branch'; readonly files: readonly string[]; readonly current: string; readonly expected: string };

const cleanPath = (l: string): string => l.trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/^\//, '');

/** The files that changed on the branch between two changesets (none when they are the same one). */
export async function movedBetween(cm: CmRunner, root: string, a = 0, b = 0): Promise<Set<string>> {
  const [lo, hi] = [a, b].sort((x, y) => x - y);
  return new Set(lo === hi ? [] : (await cm(root, ['diff', `cs:${lo}`, `cs:${hi}`, '--format={path}'])).split(/\r?\n/).map(cleanPath).filter(Boolean));
}

/** A file as the task's folder has it now, as `Laid` and `came` keep it. */
const now = (dir: string, w: Work): string => (w.gone ? GONE : sig(dir, w.path));

/** The main folder's head and pending files, as bringPending reads them. */
export interface MainPending {
  readonly head: PlasticHead;
  readonly files: readonly PendingFile[];
}

/** Read the main folder for bringPending; `head`: its head, when already being read. Started as a task opens, it runs while the task's workspace is made. */
export async function readMainPending(cm: CmRunner, root: string, head: Promise<PlasticHead> = headOf(cm, root)): Promise<MainPending> {
  const [h, files] = await Promise.all([head, changedFiles(cm, root)]);
  return { head: h, files };
}

/**
 * A task's folder gets what is pending in the main folder (`root`), as the task starts (or starts
 * again after a check-in): changed and new files copied, deleted ones deleted. Only ever into a
 * folder with no work of its own. The main folder is not touched. → each file as it came.
 * `main`: the main folder as already read (readMainPending); `task`: the task folder's head, when known.
 *
 * Left behind: secrets and `.beluga`, art a code-only folder leaves out (`leftOut`, "*.png"), and a
 * file that changed on the branch between the two folders' changesets (it would go over a newer
 * revision). Nothing comes when the main folder is on another branch.
 * Throws when it is too much to copy (carried.ts checkCarrySize).
 */
export async function bringPending(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly leftOut?: readonly string[] | undefined; readonly main?: Promise<MainPending> | undefined; readonly task?: PlasticHead | undefined }): Promise<Laid> {
  const [{ head: main, files }, task] = await Promise.all([o.main ?? readMainPending(cm, o.root), o.task ?? headOf(cm, o.dir)]);
  if (!task.branch || main.branch !== task.branch) return {};
  const moved = await movedBetween(cm, o.root, main.changeset, task.changeset);
  const art = new Set((o.leftOut ?? []).map((t) => t.slice(1)));
  const work = workOf(o.root, files).filter((w) => carriable(w.path) && !moved.has(w.path) && !art.has(path.extname(w.path).toLowerCase()));
  checkCarrySize(o.root, work.map((w) => w.path));
  const came: Record<string, string> = {};
  for (const w of work) {
    const to = path.join(o.dir, ...w.path.split('/'));
    if (w.gone) rmSync(to, { recursive: true, force: true });
    else {
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(path.join(o.root, ...w.path.split('/')), to);
    }
    came[w.path] = now(o.dir, w);
  }
  return came;
}

/** Of a task folder's pending lines, the task's own work: not the ones still as they came from the main folder. */
export const ownChanges = (dir: string, files: readonly PendingFile[], came: Laid = {}): PendingFile[] =>
  files.filter((f) => {
    const work = workOf(dir, [f]);
    return !work.length || work.some((w) => came[w.path] !== now(dir, w));
  });

/**
 * Put a task's pending files in the main folder (`root`), as pending changes there. Checked whole
 * before a byte is written: a file the main folder has other changes in, or one that changed on the
 * branch between the two folders, refuses the landing. A file Beluga put there before and the task
 * no longer changes is put back as Plastic has it. A file still as it came from the main folder
 * (`came`) is the owner's and is left alone; one the task changed since goes over the owner's
 * version it was made from.
 */
export async function landPending(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly laid: Laid; readonly came?: Laid | undefined }): Promise<PendingLanding> {
  const [main, task] = await Promise.all([headOf(cm, o.root), headOf(cm, o.dir)]);
  if (!task.branch || main.branch !== task.branch) return { ok: false, reason: 'wrong_branch', files: [], current: main.branch ?? 'a changeset', expected: task.branch ?? '' };
  const [work, mainFiles] = await Promise.all([changedFiles(cm, o.dir).then((files) => workOf(o.dir, files)), changedFiles(cm, o.root)]);
  const mine = new Map(mainFiles.map((f) => [f.path, f]));
  const moved = await movedBetween(cm, o.root, main.changeset, task.changeset);
  const came = o.came ?? {};
  /** Still (or again) as they came: not the task's work. */
  const asCame = new Set<string>();

  const dirty: string[] = [];
  const stale: string[] = [];
  const write: Work[] = [];
  const next: Record<string, string> = {};
  for (const w of work) {
    const want = now(o.dir, w);
    const have = sig(o.root, w.path);
    if (came[w.path] === want) {
      asCame.add(w.path);
      // The agent took its change back: the main folder gets the owner's version again, never Plastic's.
      if (have !== want && o.laid[w.path] === have) write.push(w);
      continue;
    }
    next[w.path] = want;
    if (have === want) continue;
    if (o.laid[w.path] === have || came[w.path] === have) write.push(w);
    // A folder the task deleted: anything pending under it in the main folder is someone's work.
    else if (mine.has(w.path) || (have === 'folder' && mainFiles.some((f) => f.path.startsWith(`${w.path}/`)))) dirty.push(w.path);
    else if (moved.has(w.path)) stale.push(w.path);
    // A new file where the main folder has one Plastic doesn't list (ignored there).
    else if (w.fresh && have !== GONE) dirty.push(w.path);
    else write.push(w);
  }
  if (dirty.length) return { ok: false, reason: 'dirty', files: dirty };
  if (stale.length) return { ok: false, reason: 'moved', files: stale, newer: (main.changeset ?? 0) > (task.changeset ?? 0) ? 'main' : 'task' };

  // What Beluga put there and the task no longer changes: back to what Plastic has, while it is still as Beluga left it.
  const undo: string[] = [];
  let written = write.length;
  for (const [rel, was] of Object.entries(o.laid)) {
    const at = mine.get(rel);
    // One that came from the main folder: Plastic's version would lose the owner's edits, so it stays (the owner's now).
    if (rel in next || asCame.has(rel) || rel in came || !at || sig(o.root, rel) !== was) continue;
    written++;
    if (at.state === 'untracked' || at.state === 'added') {
      rmSync(path.join(o.root, ...rel.split('/')), { force: true });
      // Its new folders go with it once they are empty (cm lists a new folder as a line of its own).
      try {
        for (let up = path.posix.dirname(rel); mine.get(up)?.state === 'untracked'; up = path.posix.dirname(up)) rmdirSync(path.join(o.root, ...up.split('/')));
      } catch {
        // Not empty: something else is in it.
      }
    } else undo.push(path.join(o.root, ...rel.split('/')));
  }
  if (undo.length) {
    const list = cmPaths(undo);
    await cm(o.root, ['undo', ...list.args], list.input);
  }
  // A file Plastic has is removed through cm: a file only deleted on disk comes back with the next `cm update`
  // to a newer changeset, and the task's delete would be lost without a word.
  const remove: string[] = [];
  for (const w of write) {
    const to = path.join(o.root, ...w.path.split('/'));
    const state = mine.get(w.path)?.state;
    if (w.gone && existsSync(to) && state !== 'untracked' && state !== 'added') remove.push(to);
    else if (w.gone) rmSync(to, { recursive: true, force: true });
    else {
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(path.join(o.dir, ...w.path.split('/')), to);
    }
  }
  if (remove.length) {
    const list = cmPaths(remove);
    await cm(o.root, ['remove', ...list.args], list.input);
  }
  return { ok: true, written, total: Object.keys(next).length, laid: next };
}

/**
 * Put in the Main Folder's clash with the owner's own edits (landPending's `dirty`, B2-148): each
 * file the task changed that the main folder has other pending edits in gets those edits merged into
 * the task's file as text, with markers (the task's side first) where both changed the same lines.
 * That main folder version counts as where the task's file came from (`came`), so the landing writes
 * the merged file over it. Only text files both changed, on the same changeset; anything else is
 * refused before a file changes. → the files with markers, and `came` as it is now.
 */
export async function bringMainEditsIn(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly rep: string; readonly name: string; readonly laid: Laid; readonly came?: Laid | undefined }): Promise<{ readonly conflicts: readonly string[]; readonly came: Laid }> {
  const came: Record<string, string> = { ...o.came };
  const [main, task] = await Promise.all([headOf(cm, o.root), headOf(cm, o.dir)]);
  if (!task.branch || main.branch !== task.branch || task.changeset === undefined) return { conflicts: [], came };
  const [work, mainFiles] = await Promise.all([changedFiles(cm, o.dir).then((files) => workOf(o.dir, files)), changedFiles(cm, o.root)]);
  const mine = new Map(mainFiles.map((f) => [f.path, f]));
  const moved = await movedBetween(cm, o.root, main.changeset, task.changeset);
  // landPending's dirty files, of those on the same revision in both folders (a moved one is the folder update's).
  const clash = work.filter((w) => {
    const want = now(o.dir, w);
    const have = sig(o.root, w.path);
    return came[w.path] !== want && have !== want && o.laid[w.path] !== have && came[w.path] !== have && mine.has(w.path) && !moved.has(w.path);
  });
  if (!clash.length) return { conflicts: [], came };
  const names = (files: readonly string[]): string => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  const odd = clash.filter((w) => w.gone || w.fresh || mine.get(w.path)?.state !== 'modified').map((w) => w.path);
  if (odd.length) throw new Error(`${names(odd)} ${odd.length === 1 ? 'was' : 'were'} added, moved or deleted in the main folder or in ${o.name}, and changed in the other: check in or undo the main folder’s change in Plastic, then put it in the main folder again`);
  const sides = await Promise.all(
    clash.map(async (w) => {
      const file = path.join(o.dir, ...w.path.split('/'));
      const ours = readFileSync(file, 'utf8');
      const theirs = readFileSync(path.join(o.root, ...w.path.split('/')), 'utf8');
      const base = await catAt(cm, o.dir, o.rep, w.path, task.changeset!);
      const text = base !== undefined && ![base, ours, theirs].some((s) => isBinary(s) || s.includes('�'));
      return { rel: w.path, file, ours, theirs, base, text };
    }),
  );
  const cant = sides.filter((s) => !s.text).map((s) => s.rel);
  if (cant.length) throw new Error(`${names(cant)} changed in ${o.name} and in the main folder and can’t be merged as text: check in or undo the main folder’s change in Plastic, then put it in the main folder again`);
  const conflicts: string[] = [];
  for (const s of sides) {
    const merged = mergeThree(s.base!, s.ours, s.theirs, { ours: o.name, theirs: 'main folder' });
    writeFileSync(s.file, merged.text);
    came[s.rel] = sig(o.root, s.rel);
    if (merged.conflicts) conflicts.push(s.rel);
  }
  return { conflicts, came };
}

/** Where a task's work is: in its folder only, pending in the main folder, or checked in from there. */
export interface PendingState {
  /** The task's pending files. */
  readonly changed: number;
  /** Of those, the ones not put in the main folder yet: one put there and changed there since is the owner's now, not waiting. */
  readonly waiting: number;
  /** Files Beluga put in the main folder that are still pending there. */
  readonly inMain: number;
  /** All of the task's work was put in the main folder and none of it is pending there any more, unchanged: it is checked in. */
  readonly checkedIn: boolean;
}

/**
 * Of files a task put in the main folder that are no longer pending there, the ones checked in with
 * the task's content on the branch after the task folder's changeset (cm history's MD5 against the
 * task's file): later changesets may have changed them since. Any doubt leaves a file out.
 */
async function checkedInSince(cm: CmRunner, root: string, dir: string, files: readonly string[]): Promise<Set<string>> {
  const [main, task] = (await Promise.all([headOf(cm, root), headOf(cm, dir)]).catch(() => undefined)) ?? [];
  const [from, to, on] = [task?.changeset, main?.changeset, main?.branch];
  if (from === undefined || to === undefined || !on || on !== task?.branch || to <= from) return new Set();
  const found = await mapLimit(files, 3, async (rel) => {
    const md5 = createHash('md5').update(readFileSync(path.join(dir, ...rel.split('/')))).digest('base64');
    const out = await cm(root, ['history', path.join(root, ...rel.split('/')), '--format={changesetid}|{branch}|{hash}']).catch(() => '');
    return out.split(/\r?\n/).some((line) => {
      const [cs, branch, hash] = line.trim().split('|');
      return Number(cs) > from && Number(cs) <= to && branch === on && hash === md5;
    });
  });
  return new Set(files.filter((_, i) => found[i]));
}

export async function pendingState(cm: CmRunner, o: { readonly root: string; readonly dir: string; readonly laid: Laid; readonly came?: Laid | undefined; /** The main folder's pending files, read once for a round of tasks (mainChanged). */ readonly main?: Promise<PendingFile[]> | undefined; /** The task folder's pending files, when the caller has them. */ readonly own?: Promise<PendingFile[]> | undefined }): Promise<PendingState> {
  const [work, mainFiles] = await Promise.all([(o.own ?? changedFiles(cm, o.dir)).then((files) => workOf(o.dir, files).filter((w) => o.came?.[w.path] !== now(o.dir, w))), o.main ?? changedFiles(cm, o.root)]);
  const mine = new Set(mainFiles.map((f) => f.path));
  const laid = Object.entries(o.laid);
  const waits = work.filter((w) => {
    const want = now(o.dir, w);
    return sig(o.root, w.path) !== want && (o.laid[w.path] !== want || !mine.has(w.path));
  });
  // Put there before and no longer pending there: undone in the main folder, it waits again; checked in and changed by a later changeset, it doesn't.
  const dropped = waits.filter((w) => !w.gone && o.laid[w.path] === now(o.dir, w) && !mine.has(w.path));
  const later = dropped.length ? await checkedInSince(cm, o.root, o.dir, dropped.map((w) => w.path)) : new Set<string>();
  const waiting = waits.filter((w) => !later.has(w.path)).length;
  const inMain = laid.filter(([rel]) => mine.has(rel)).length;
  // A file checked in and changed by a later changeset counts as checked in too (B2-163): the task is done, not "pending in main folder".
  const checkedIn = work.length > 0 && waiting === 0 && work.every((w) => w.path in o.laid) && laid.every(([rel, was]) => !mine.has(rel) && (sig(o.root, rel) === was || later.has(rel)));
  return { changed: work.length, waiting, inMain, checkedIn };
}

/**
 * Check in, from the main folder, the files a task put there (those still pending), in one
 * changeset: the owner asked for it. What else is pending there stays pending.
 */
export const checkinLaid = (cm: CmRunner, root: string, laid: Laid, comment: string): Promise<{ readonly checkedIn: readonly string[]; readonly changeset?: number }> =>
  checkinMainPaths(cm, root, Object.keys(laid), comment, Number.POSITIVE_INFINITY);

/**
 * A task's folder after its work was checked in from the main folder: its own copies of that work
 * are undone (they are what the branch has now) and it updates to the branch's newest changeset.
 * Only ever with `pendingState().checkedIn`, asked just before. → the changeset it is on now.
 */
export async function startAgain(cm: CmRunner, o: { readonly dir: string; readonly codeOnly?: boolean }): Promise<number | undefined> {
  const files = await pendingFiles(cm, o.dir);
  await cm(o.dir, ['undo', '.', '-r']);
  for (const f of files) if (f.state === 'untracked' || f.state === 'added' || f.state === 'renamed') rmSync(path.join(o.dir, ...f.path.split('/')), { recursive: true, force: true });
  if (o.codeOnly) cloakArt(o.dir);
  await cm(o.dir, ['update'], undefined, { timeoutMs: MERGE_MS });
  return parseStatusHeader(await cm(o.dir, ['status', '--header'])).changeset;
}

/** One file of a task's pending work: its path, and whether the task deleted it (else its bytes go along). */
export interface PointFile {
  readonly path: string;
  readonly gone: boolean;
}

/** What was pending in a task's folder at one moment: the changeset the folder was on, and its files. */
export interface PendingPoint {
  readonly cs: number;
  readonly files: readonly PointFile[];
}

/**
 * What is pending in a task's folder now, one entry per file (a new folder as its files, a move as a
 * delete and a new file), `.beluga` left out; `came`: without the files still as they came (the owner's).
 */
export async function readPoint(cm: CmRunner, dir: string, came?: Laid): Promise<PendingPoint & { readonly branch?: string }> {
  const [head, files] = await Promise.all([headOf(cm, dir), pendingFiles(cm, dir)]);
  if (head.changeset === undefined) throw new Error('Couldn’t read which changeset the task’s folder is on');
  const work = workOf(dir, files).filter((w) => !came || came[w.path] !== now(dir, w));
  return { cs: head.changeset, ...(head.branch ? { branch: head.branch } : {}), files: work.map((w) => ({ path: w.path, gone: w.gone })) };
}

/** The bytes of a point's files that aren't deleted. */
export const pointBytes = (dir: string, files: readonly PointFile[]): number => files.reduce((n, f) => (f.gone ? n : n + statSync(path.join(dir, ...f.path.split('/'))).size), 0);

/** Pending files bigger than this in all get no copy at a message: Rewind Here then says so. */
export const POINT_MAX_BYTES = 2 * 1024 ** 3;
const POINT = 'point.json';

/**
 * Beluga's own copy of what is pending in a task's folder (Rewind Here), in `to` (Beluga's data
 * folder, never the task's): the list, each file that isn't deleted, and the changeset. Nothing
 * goes to Plastic. Over `max` bytes only the fact that it was too big is kept.
 */
export async function savePoint(cm: CmRunner, dir: string, to: string, max = POINT_MAX_BYTES): Promise<void> {
  const point = await readPoint(cm, dir);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const big = pointBytes(dir, point.files) > max;
  for (const f of big ? [] : point.files.filter((x) => !x.gone)) {
    const copy = path.join(to, 'files', ...f.path.split('/'));
    mkdirSync(path.dirname(copy), { recursive: true });
    // A disk that clones (APFS, ReFS) makes this copy at no cost.
    copyFileSync(path.join(dir, ...f.path.split('/')), copy, constants.COPYFILE_FICLONE);
  }
  // Written last: a copy cut short has none and is never used.
  writeFileSync(path.join(to, POINT), JSON.stringify({ cs: point.cs, files: big ? [] : point.files, ...(big ? { tooBig: true } : {}) }));
}

/** A copy savePoint made; undefined when there is none. */
export function loadPoint(from: string): (PendingPoint & { readonly tooBig?: true }) | undefined {
  try {
    return JSON.parse(readFileSync(path.join(from, POINT), 'utf8')) as PendingPoint & { readonly tooBig?: true };
  } catch {
    return undefined;
  }
}

/** A copy's file, as savePoint kept it. */
export const pointFile = (from: string) => (rel: string): Buffer => readFileSync(path.join(from, 'files', ...rel.split('/')));

/** Of a task's copies in `all` (one folder each, by message), `id`'s is the newest: past the newest `keep`, the oldest go. */
export function keepPoints(all: string, id: string, keep: number): void {
  const file = path.join(all, 'order.json');
  let order: string[] = [];
  try {
    const was: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(was)) order = was.filter((x): x is string => typeof x === 'string');
  } catch {
    // None yet.
  }
  order = [...order.filter((x) => x !== id), id];
  for (const old of order.slice(0, -keep)) rmSync(path.join(all, old), { recursive: true, force: true });
  writeFileSync(file, JSON.stringify(order.slice(-keep)));
}

/**
 * A point's files laid on a task's folder: deleted ones deleted, the others written so cm sees them
 * (writeSeen). Nothing lands outside `dir` or in its `.beluga`.
 */
export function layPoint(dir: string, files: readonly PointFile[], read: (rel: string) => Buffer): void {
  const at = (rel: string): string | undefined => (rel.split('/')[0] !== '.beluga' ? inside(dir, rel) : undefined);
  for (const f of files.filter((x) => x.gone)) {
    const to = at(f.path);
    if (to) rmSync(to, { recursive: true, force: true });
  }
  for (const f of files.filter((x) => !x.gone)) {
    const to = at(f.path);
    if (!to) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    writeSeen(to, read(f.path));
  }
}

/** Rewind Here on a pending changes task: `left`, files the branch changed since, which stay as they are. */
export type PendingRewind = { readonly kind: 'done'; readonly left: readonly string[]; /** The main folder still has the later files (the landing was refused). */ readonly mainKept?: true } | { readonly kind: 'none' } | { readonly kind: 'too_big' };

/**
 * A task's folder back to a copy savePoint made (`from`): what is pending now and wasn't then goes
 * back to what Plastic has (cm undo; a new file is deleted), then the copy's files are laid. When the
 * folder is on another changeset now, a file of the copy the branch changed in between stays as it
 * is (it would go over a newer revision). Nothing is checked in or shelved.
 */
export async function rewindPending(cm: CmRunner, dir: string, from: string): Promise<PendingRewind> {
  const point = loadPoint(from);
  if (!point) return { kind: 'none' };
  if (point.tooBig) return { kind: 'too_big' };
  const [head, files] = await Promise.all([headOf(cm, dir), pendingFiles(cm, dir)]);
  const moved = await movedBetween(cm, dir, point.cs, head.changeset ?? point.cs);
  const left = new Set(point.files.filter((f) => moved.has(f.path)).map((f) => f.path));
  const back = files.filter((f) => f.path.split('/')[0] !== '.beluga' && !left.has(f.path) && !(f.from && left.has(f.from)));
  const fresh = (f: PendingFile): boolean => f.state === 'untracked' || f.state === 'added';
  const undo = back.filter((f) => f.state !== 'untracked').map((f) => path.join(dir, ...f.path.split('/')));
  if (undo.length) {
    const list = cmPaths(undo);
    await cm(dir, ['undo', ...list.args], list.input);
  }
  for (const f of back.filter(fresh)) {
    const at = inside(dir, f.path);
    if (at) rmSync(at, { recursive: true, force: true });
  }
  layPoint(dir, point.files.filter((f) => !left.has(f.path)), pointFile(from));
  return { kind: 'done', left: [...left] };
}

/** Why a task in this mode has no changeset to go back to, nothing to check in and no merge, said where each is asked for. */
export const NO_CHANGESETS = 'This task keeps its work as pending changes and checks nothing in';
