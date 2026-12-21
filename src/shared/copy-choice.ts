import { shortBranch } from './branch-label.js';
import { formatBytes } from './format.js';
import { type CopyChoice, type CopyKind, type CopyMode, type CopySource, type RepoWeight, TURNS_WHY } from './worktree-copy.js';

/**
 * Which way a project's new worktrees are made (BLG-1051, BLG-1066), and the sentence that says
 * why. Pure.
 *
 * Automatic makes an instant copy when a full one would cost something you'd notice, whatever the
 * project is (a game, an engine of your own, a dataset, a monorepo): it would take 15 s or more,
 * take a gigabyte or more of space, or eat into the space that's left. An instant copy starts as
 * clean as a full one, so that's all it takes. It brings the caches too (an instant copy with
 * caches) only when the main folder holds 5 GB or more that git ignores besides dependencies
 * (an engine's imported assets, builds, data), which would take long to make again. Anything
 * smaller gets a full copy, as always.
 */

const GB = 1024 ** 3;
/** A full copy you'd notice: this slow, or this big. */
export const NOTICEABLE_SECONDS = 15;
export const NOTICEABLE_BYTES = GB;
/** A full copy this slow (or tight on space) is worth leaving the heavy folders out for, where nothing can clone. */
export const LEAN_SECONDS = 60;
/** Worth a code-only worktree when what's left out is at least this share of the project. */
export const LEAN_SHARE = 0.5;
/** What git ignores in the main folder (besides dependencies) that's worth carrying instead of making again. */
export const IGNORED_WORTH = 5 * GB;
/** A full copy that takes this share of the free space, or leaves less than this free, is too much. */
export const SPACE_SHARE = 0.1;
export const SPACE_LEFT = 20 * GB;
/** Below this a full copy never counts as eating into the space (whatever is left). */
const SPACE_MIN = 512 * 1024 ** 2;
/** Kept free after a full copy, or it's refused before it starts. */
export const SPACE_MARGIN = 2 * GB;
/** How fast a checkout writes, as measured on a Mac (35 s for 60,000 files and 1.5 GB). */
const BYTES_PER_SECOND = 80 * 1024 ** 2;
const FILES_PER_SECOND = 4000;

/** About how long a full copy takes: what this project's last one took, else worked out from its size. */
export function fullSeconds(w: Pick<RepoWeight, 'trackedBytes' | 'trackedFiles' | 'fullSeconds'>): number {
  return w.fullSeconds ?? Math.ceil(w.trackedBytes / BYTES_PER_SECOND + w.trackedFiles / FILES_PER_SECOND);
}

/** "about 4 min", "about 40 s", "a few seconds" */
export function duration(seconds: number): string {
  if (seconds < 10) return 'a few seconds';
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} s`;
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min`;
  return `about ${(seconds / 3600).toFixed(1).replace(/\.0$/, '')} h`;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** What a full copy would cost here that you'd notice; empty when nothing. */
export function costs(w: RepoWeight): string[] {
  const out: string[] = [];
  const secs = fullSeconds(w);
  if (secs >= NOTICEABLE_SECONDS) out.push(`a full copy takes ${duration(secs)}`);
  const share = w.freeBytes > 0 ? w.trackedBytes / w.freeBytes : 1;
  if (w.trackedBytes >= SPACE_MIN && (share >= SPACE_SHARE || w.freeBytes - w.trackedBytes < SPACE_LEFT)) out.push(`it would use ${formatBytes(w.trackedBytes)} of the ${formatBytes(w.freeBytes)} free`);
  else if (w.trackedBytes >= NOTICEABLE_BYTES) out.push(`each full copy takes ${formatBytes(w.trackedBytes)} of space`);
  return out;
}

/** The caches worth bringing along, in words; undefined when there aren't enough to matter. */
export function cachesWorth(w: RepoWeight): string | undefined {
  return (w.ignoredBytes ?? 0) >= IGNORED_WORTH ? `${formatBytes(w.ignoredBytes!)} of caches, builds and data that git ignores would have to be made again` : undefined;
}

const joined = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** The folders a code-only worktree leaves out, when that's worth it (most of the project's bytes). */
function leanOf(w: RepoWeight | undefined): { folders: string[]; bytes: number } | undefined {
  const heavy = w?.heavy ?? [];
  const bytes = heavy.reduce((n, f) => n + f.bytes, 0);
  return w && heavy.length && bytes >= w.trackedBytes * LEAN_SHARE ? { folders: heavy.map((f) => f.path), bytes } : undefined;
}

const listed = (w: RepoWeight, folders: readonly string[]): string => joined(folders.slice(0, 3).map((f) => `${f} (${formatBytes(w.heavy?.find((h) => h.path === f)?.bytes ?? 0)})`)) + (folders.length > 3 ? ` and ${folders.length - 3} more` : '');
const LEAN = 'Agents work on the code; the engine can’t open it. Bring the folders in from its Inspector when you need them.';

const CLEAN = 'An instant copy takes seconds, shares its space with the main folder and starts as clean as a full copy.';
const CACHED = 'It takes seconds, shares its space with the main folder and brings what git ignores along, so nothing is made again.';

/** The first Windows build with Dev Drives (Windows 11 22H2, build 22621). */
export const DEV_DRIVE_BUILD = 22621;

/** Whether this system can have a Dev Drive at all: Windows 11 22H2 or later. */
export const hasDevDrives = (platform: string, release: string): boolean => platform === 'win32' && Number(release.split('.')[2]) >= DEV_DRIVE_BUILD;

/**
 * Whether a Dev Drive would make this project's worktrees instant (BLG-1062): Windows 11 with Dev
 * Drives (`release` as os.release() says it, "10.0.22631"), a drive that can't clone, no
 * submodules, and worktrees that cost something you'd notice. Their size counts what git ignores
 * and their dependencies too (node_modules, venvs: installed again in each worktree, cloned on a Dev Drive).
 */
export function devDriveHelps(platform: string, release: string, weight: RepoWeight | undefined, submodules: boolean): boolean {
  return hasDevDrives(platform, release) && !submodules && weight !== undefined && !weight.canClone && (costs(weight).length > 0 || weight.trackedBytes + (weight.ignoredBytes ?? 0) + (weight.depBytes ?? 0) >= NOTICEABLE_BYTES);
}

/**
 * Heavy enough to ask about, unprompted (BLG-1069): a full copy of a minute or more, or one that
 * eats into the space left. Lighter costs only get the quiet line in Project Settings.
 */
export function worthAsking(choice: Pick<CopyChoice, 'fullSeconds' | 'weight'>): boolean {
  if (!choice.weight) return false;
  return choice.fullSeconds >= LEAN_SECONDS || costs(choice.weight).some((c) => c.startsWith('it would use'));
}

/** How tasks will work in a project just added, said on its row: which way (`way`, for tests) and in words. `via`: a Plastic project's tasks, on Plastic or on git kept outside its folder; `branch`: the Plastic branch they start from. */
export function addedLine(use: CopyKind, via?: 'plastic' | 'side_git' | 'folder_git', branch?: string): { readonly way: 'instant' | 'full' | 'lean'; readonly text: string } {
  const way = use === 'cached' ? 'instant' : use;
  if (via === 'folder_git') return { way, text: 'Tasks use this folder’s git. To use Plastic instead, open Project Settings.' };
  const tasks = branch ? `${PLASTIC_TASKS}, from ${shortBranch(branch)}` : PLASTIC_TASKS;
  if (via === 'plastic') return { way, text: way === 'lean' ? `${tasks}, code only: art files are left out, so Unity can’t open a task folder. Full copies: Project Settings.` : way === 'instant' ? `${tasks}, copied in seconds.` : `${tasks}.` };
  const text = { instant: 'Each task works in an instant copy. It takes seconds and almost no space.', full: 'Each task works in its own copy on a new branch.', lean: 'Each task works in a copy of the code. The big asset folders are left out.' }[way];
  return { way, text: via === 'side_git' ? `${text} The first add takes a while.` : text };
}

const PLASTIC_TASKS = 'Each task gets its own Plastic workspace and branch';
/** A Plastic project's `why`, for one whose tasks keep their work as pending changes: those have no branch. */
export const plasticWhy = (why: string, pending: boolean): string => (pending ? why.replace(PLASTIC_TASKS, 'Each task gets its own Plastic workspace') : why);
/** A Plastic task's instant copy, said where it's picked. */
/** A Plastic task's work, said in the task draft and in Project Settings: its own branch, or pending changes. */
export const PLASTIC_OWN_BRANCH = 'Checked in to its own branch';
export const PLASTIC_PENDING = 'Its changes go in your main folder as pending changes';
export const PLASTIC_INSTANT ='Copied from the main folder in seconds, sharing its space, with what Plastic ignores';

/** What a Plastic-mode project can't do, said where each would be (Turns, rewind, fork, sharing). */
/** Where a new worktree starts, in the project's own words: a Plastic project has no origin (B2-107). */
export const startsFrom = (project?: { readonly base?: string; readonly plastic?: { readonly native?: boolean } }): string =>
  project?.plastic?.native ? `from ${project.base ?? 'the worked-on branch'}` : 'from the latest origin';
/** What a branch is ahead by, and what is not saved to it yet: Plastic has changesets and pending changes. */
export const aheadWord = (plastic: unknown): 'changeset' | 'commit' => (plastic ? 'changeset' : 'commit');
export const unsavedWord = (plastic: unknown): string => (plastic ? 'pending change' : 'uncommitted file');

export const NEEDS_GIT_WORKTREES = 'Needs git worktrees (Project Settings)';

/** Pull requests, Actions and Issues: GitHub's, which a project kept on Plastic has none of. */
export const NEEDS_GITHUB = 'Needs a project on GitHub';

/**
 * The extras: what a project on Plastic can't have by nature, each with its reason. They are shown
 * disabled with it, never hidden. Everything else must work there (docs/plastic.md › Limits).
 */
export const EXTRAS = {
  /** A worktree's pull request: Create PR, PR #12, a worktree made from a pull request. */
  pr: NEEDS_GITHUB,
  /** Open on GitHub, and the project page's GitHub line. */
  github: NEEDS_GITHUB,
  /** The rule your agent titles pull requests by. */
  prTitle: NEEDS_GITHUB,
  /** A plan that ends with one pull request. */
  planPr: NEEDS_GITHUB,
} as const;
export type Extra = keyof typeof EXTRAS;

/** Why this project can't use an extra; undefined when it can. On Plastic with no git remote, it can't. */
export function extraWhy(project: { readonly plastic?: unknown; readonly sync?: { readonly upstream?: unknown } } | undefined, extra: Extra): string | undefined {
  return project?.plastic && !project.sync?.upstream ? EXTRAS[extra] : undefined;
}

/**
 * A Plastic-mode project's task folders (plastic-tasks.ts). Where the disk clones (`canClone`: a Dev
 * Drive, APFS), an instant copy of the main folder made into its own workspace, with every file and
 * what Plastic ignores. Elsewhere a full workspace, or code only (art types left out) when the
 * project is heavy, a gigabyte or more and most of it art. `full` and `lean` pick one; an instant
 * copy asked for where none can be made gets what Automatic gives there.
 */
export function plasticCopy(mode: CopyMode, source: CopySource, w: { readonly bytes: number; readonly art: number; readonly files: number }, canClone = false): CopyChoice {
  const heavy = w.bytes >= GB && w.art >= w.bytes / 2;
  const instant = canClone && mode !== 'full' && mode !== 'lean';
  const lean = !instant && (mode === 'lean' || (mode !== 'full' && heavy));
  const size = `${formatBytes(w.bytes)} in ${count(w.files)} files, ${formatBytes(w.art)} of it art`;
  return {
    mode,
    source,
    use: instant ? 'instant' : lean ? 'lean' : 'full',
    plastic: true,
    instantPossible: canClone,
    leanPossible: true,
    leanFolders: [],
    fullSeconds: 0,
    fullBytes: w.bytes,
    fullFits: true,
    plasticWeight: { bytes: w.bytes, art: w.art, files: w.files },
    why: instant
      ? `${PLASTIC_TASKS}, copied from the main folder in seconds (${size}). It shares the main folder’s space and brings what Plastic ignores along.`
      : lean
        ? `${PLASTIC_TASKS}, code only: art files are left out (${size}), so Unity can’t open a task folder.`
        : `${PLASTIC_TASKS}, with every file (${size}).`,
  };
}

/** What picking `mode` would give a Plastic project, before it's saved: the same weights as `choice`, read back from its numbers. */
export function plasticPick(choice: CopyChoice, mode: CopyMode): CopyChoice {
  return { ...plasticCopy(mode, choice.source, choice.plasticWeight ?? { bytes: choice.fullBytes, art: 0, files: 0 }, choice.instantPossible), ...(choice.devDriveHelps ? { devDriveHelps: true } : {}) };
}

/** Why Turns isn't used for a project with its git outside its folder: a task's turn commits in the main folder. */
export const TURNS_NEED_GIT = 'Turns in the main folder needs git in the project folder, so tasks get worktrees.';

/**
 * What a project's new worktrees are, from what you chose and what's known of it (`weight`: unknown
 * yet). `gitOutside`: its git is kept outside its folder (side-git.ts), so Turns isn't possible.
 */
export function pickCopy(mode: CopyMode, source: CopySource, weight: RepoWeight | undefined, opts: { readonly gitOutside?: boolean } = {}): CopyChoice {
  if (mode === 'turns' && opts.gitOutside) {
    const auto = pickCopy('auto', source, weight, opts);
    return { ...auto, mode, why: `${TURNS_NEED_GIT} ${auto.why}` };
  }
  const instantPossible = weight?.canClone ?? false;
  const secs = weight ? fullSeconds(weight) : 0;
  const bytes = weight?.trackedBytes ?? 0;
  const fullFits = !weight || weight.trackedBytes + SPACE_MARGIN <= weight.freeBytes;
  const lean = leanOf(weight);
  const base = { mode, source, instantPossible, leanPossible: Boolean(lean), leanFolders: lean?.folders ?? [], fullSeconds: secs, fullBytes: bytes, fullFits, ...(weight ? { weight } : {}), ...(opts.gitOutside ? { gitOutside: true } : {}) };
  const size = weight ? `${formatBytes(weight.trackedBytes)} in ${count(weight.trackedFiles)} files` : '';
  const cant = weight?.cantClone ?? 'this disk can’t make instant copies';

  if (mode === 'full') return { ...base, use: 'full', why: weight ? `Each worktree is a fresh checkout of ${size}, ${duration(secs)} each.` : 'Each worktree is a fresh checkout.' };
  if (mode === 'turns') return { ...base, use: 'full', turns: true, why: TURNS_WHY };
  if (mode === 'lean') {
    if (!lean || !weight) return { ...base, use: 'full', why: 'Full copies: nothing in this project is heavy enough to leave out.' };
    return { ...base, use: 'lean', why: `Each worktree leaves out ${listed(weight, lean.folders)}, so it’s made in seconds. ${LEAN}` };
  }
  if (mode === 'instant' || mode === 'cached') {
    if (!instantPossible) return { ...base, use: 'full', why: `Full copies for now: ${cant}.` };
    return { ...base, use: mode, why: mode === 'instant' ? `Each worktree is cloned from the main folder. ${CLEAN}` : `Each worktree is cloned from the main folder with everything in it. ${CACHED}` };
  }
  if (!weight) return { ...base, use: 'full', why: 'Measuring this project. Until then each worktree is a fresh checkout.' };
  const cost = costs(weight);
  const caches = cachesWorth(weight);
  if (!cost.length && !caches) return { ...base, use: 'full', why: `Full copy: ${size} is quick to check out (${duration(secs)}).` };
  const reason = joined([...cost, ...(caches ? [caches] : [])]);
  if (!instantPossible) {
    // Where nothing can clone: a heavy project leaves its heavy folders out instead (BLG-1063).
    const heavyEnough = secs >= LEAN_SECONDS || cost.some((c) => c.startsWith('it would use'));
    if (lean && heavyEnough) return { ...base, use: 'lean', why: `Code only: this project is ${size}, ${reason}, and ${cant}. Each worktree leaves out ${listed(weight, lean.folders)}, so it’s made in seconds. ${LEAN}` };
    return { ...base, use: 'full', why: `Full copy, although ${reason}: ${cant}.` };
  }
  if (caches) return { ...base, use: 'cached', why: `Instant copy with caches: this project is ${size}, ${reason}. ${CACHED}` };
  return { ...base, use: 'instant', why: `Instant copy: this project is ${size}, ${reason}. ${CLEAN}` };
}
