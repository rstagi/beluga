/**
 * What one sync run does (BLG-1313): a three-way comparison of the folder on this Mac, the friend's
 * folder, and how both were when they last matched (the base). The base tells a file deleted on one
 * side from a file new on the other. Pure: no files are touched here.
 */

import { THIS_COMPUTER, upFirst } from '../../shared/assistant.js';

/** A file or folder as one side has it. */
export interface Stat {
  readonly dir: boolean;
  readonly size: number;
  readonly mtime: number;
  /** Its content id (BLG-1373), when it's known: files with the same one are the same file. */
  readonly hash?: string;
}

/** A path as it was when both sides last matched: its size, and its time on each side. */
export interface BaseEntry {
  readonly dir: boolean;
  readonly size: number;
  /** Its time on this Mac then. */
  readonly local: number;
  /** Its time on the friend's Mac then. */
  readonly remote: number;
  /** Its content id then, when it was known (BLG-1373). */
  readonly hash?: string;
}

export type Tree = ReadonlyMap<string, Stat>;
export type Base = ReadonlyMap<string, BaseEntry>;

export type StepKind =
  /** Both sides have it the same: keep it in the base. */
  | 'same'
  /** Only in the base: forget it. */
  | 'forget'
  | 'mkdir_local'
  | 'mkdir_remote'
  | 'pull'
  | 'push'
  /** Changed on both sides: keep both (this Mac's copy goes up under a new name, theirs comes down). */
  | 'conflict'
  | 'delete_local'
  | 'delete_remote'
  /** Both have it and a content id is missing on one side: nothing is done until both are known (your own computers, BLG-1485). */
  | 'wait';

export interface Step {
  readonly kind: StepKind;
  readonly path: string;
}

/** Steps that move or remove something (what a run counts as pending). */
export const MOVING: ReadonlySet<StepKind> = new Set(['mkdir_local', 'mkdir_remote', 'pull', 'push', 'conflict', 'delete_local', 'delete_remote']);

/** Changed since the base: by content id when both are known (a file only touched isn't), else by size and time. */
function changed(now: Stat | undefined, base: BaseEntry | undefined, side: 'local' | 'remote'): boolean {
  if (!now) return false;
  if (!base || base.dir !== now.dir) return true;
  if (now.dir) return false;
  if (now.hash && base.hash) return now.hash !== base.hash;
  return base.size !== now.size || base[side] !== now.mtime;
}

const depth = (p: string): number => p.split('/').length;
const under = (parent: string, p: string): boolean => p.startsWith(`${parent}/`);

/** The step for one file (both sides files, or missing). `needHash`: two files are only ever told apart by their content ids. */
function fileStep(p: string, l: Stat | undefined, r: Stat | undefined, b: BaseEntry | undefined, needHash: boolean): StepKind {
  const lc = changed(l, b, 'local');
  const rc = changed(r, b, 'remote');
  if (l && r) {
    if (needHash && !(l.hash && r.hash)) return 'wait';
    // Both content ids known: they say it (BLG-1373). Otherwise (an older Mac, or not hashed yet) by size.
    if (l.hash && r.hash) {
      if (l.hash === r.hash) return 'same';
      if (!b || b.dir || (lc && rc)) return 'conflict';
      return lc ? 'push' : rc ? 'pull' : 'conflict';
    }
    // First time both have it: the same size is taken as the same file.
    if (!b || b.dir) return l.size === r.size ? 'same' : 'conflict';
    if (lc && rc) return l.size === r.size && b.size !== l.size ? 'same' : 'conflict';
    return lc ? 'push' : rc ? 'pull' : 'same';
  }
  if (l) return b && !lc ? 'delete_local' : 'push';
  if (r) return b && !rc ? 'delete_remote' : 'pull';
  return 'forget';
}

/** The step for a path that is a folder on at least one side. */
function dirStep(l: Stat | undefined, r: Stat | undefined, b: BaseEntry | undefined): StepKind {
  if (l?.dir && r?.dir) return 'same';
  if (l?.dir && !r) return b ? 'delete_local' : 'mkdir_remote';
  if (r?.dir && !l) return b ? 'delete_remote' : 'mkdir_local';
  // A folder on one side, a file on the other: left alone (it shows as an error to fix by hand).
  return 'same';
}

/**
 * Every step, in the order they run: folders made (parents first), files moved, files removed,
 * then folders removed (deepest first). A folder is only removed when everything in it is going too:
 * a new file put in a folder deleted on the other side brings the folder back instead.
 */
export function planSync(base: Base, local: Tree, remote: Tree, opts: { readonly needHash?: boolean } = {}): Step[] {
  const paths = [...new Set([...base.keys(), ...local.keys(), ...remote.keys()])].sort();
  const kinds = new Map<string, StepKind>();
  for (const p of paths) {
    const l = local.get(p);
    const r = remote.get(p);
    const b = base.get(p);
    kinds.set(p, l?.dir || r?.dir ? dirStep(l, r, b) : fileStep(p, l, r, b, opts.needHash === true));
  }
  // A folder going away while something under it stays (or is new) is kept, and made again on the side that lost it.
  for (const [p, kind] of kinds) {
    if (kind !== 'delete_local' && kind !== 'delete_remote') continue;
    if (!local.get(p)?.dir && !remote.get(p)?.dir) continue;
    const keeps = [...kinds].some(([q, k]) => under(p, q) && k !== kind && k !== 'forget');
    if (keeps) kinds.set(p, kind === 'delete_local' ? 'mkdir_remote' : 'mkdir_local');
  }
  // A folder removed as a whole takes what's in it: no separate step for each file.
  const steps = [...kinds].map(([path, kind]) => ({ kind, path }));
  const removedDirs = steps.filter((s) => (s.kind === 'delete_local' && local.get(s.path)?.dir) || (s.kind === 'delete_remote' && remote.get(s.path)?.dir));
  const covered = (s: Step): boolean => removedDirs.some((d) => d.kind === s.kind && under(d.path, s.path));
  const kept = steps.filter((s) => !covered(s));
  const rank: Record<StepKind, number> = { same: 0, forget: 0, wait: 0, mkdir_local: 1, mkdir_remote: 1, pull: 2, push: 2, conflict: 2, delete_local: 3, delete_remote: 3 };
  return kept.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.kind.startsWith('delete') ? depth(b.path) - depth(a.path) : depth(a.path) - depth(b.path)) || a.path.localeCompare(b.path));
}

/**
 * The name a conflicting copy of this Mac's file goes up under: "notes (Kayra's conflict 2026-12-14
 * 15.40).md", and with the computer it was made on (BLG-1485): "notes (Kayra's conflict on Studio
 * 2026-12-14 15.40).md", so two computers of one person never make the same name.
 */
export function conflictName(p: string, who: string, at: Date, computer?: string): string {
  const slash = p.lastIndexOf('/');
  const dir = slash >= 0 ? p.slice(0, slash + 1) : '';
  const name = p.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}`;
  const clean = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
  const owner = clean(who) || upFirst(THIS_COMPUTER);
  const on = computer && clean(computer) ? ` on ${clean(computer)}` : '';
  return `${dir}${stem} (${owner}'s conflict${on} ${stamp})${ext}`;
}

/** Files and folders sync leaves alone: Finder's and Office's own, and Beluga's pieces in flight. */
const IGNORED = [/^\.DS_Store$/, /^\._/, /^Icon\r$/, /^~\$/, /^\.~lock\./, /\.beluga-part(-[\w-]+)?$/, /^\.Trash(es)?$/, /^\.Spotlight-V100$/, /^\.fseventsd$/];

export function isSyncIgnored(name: string): boolean {
  return IGNORED.some((re) => re.test(name));
}
