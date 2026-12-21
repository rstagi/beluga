import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, tryGit } from './git.js';

/**
 * Scratch projects: an agent's work that fits no project gets one of its own, set up with no
 * questions (a git folder on main, a .gitignore for what it builds, a README saying what it's for,
 * one commit). Kept, it moves to your projects folder; unused, it's archived and later deleted.
 */

const DAY_MS = 86_400_000;
/** No activity this long: the scratch project is archived (hidden). */
export const SCRATCH_ARCHIVE_MS = 30 * DAY_MS;
/** Archived this long: it is deleted (to the Trash), unless it has a remote or unpushed work. */
export const SCRATCH_DELETE_MS = 30 * DAY_MS;

/** Who wrote a scratch project's first note (what it's for): the note is written again once its first work is there. */
export const SCRATCH_NOTE_BY = 'Beluga';

/** A scratch project's first "About it" note: what it's for, from the task. */
export function scratchNote(purpose: string): string {
  return `A new project Beluga made for this: ${purpose.replace(/\s+/g, ' ').trim().slice(0, 400)}\n\nIt has only a README and a .gitignore so far.`;
}

/** What every new project leaves out of git. */
const ALWAYS = ['.DS_Store', '.env', '.env.*', '!.env.example', '.beluga/'];

/** What a kind of project leaves out, by words in what it's for. */
const KINDS: ReadonlyArray<{ readonly words: RegExp; readonly ignore: readonly string[] }> = [
  { words: /\b(node|npm|typescript|ts|javascript|js|react|next(\.js)?|vite|vue|svelte|deno|bun|web ?app|website)\b/i, ignore: ['node_modules/', 'dist/', 'build/', '.next/', 'coverage/', '*.log'] },
  { words: /\b(python|py|django|flask|fastapi|pandas|jupyter|notebook)\b/i, ignore: ['__pycache__/', '*.pyc', '.venv/', 'venv/', '.pytest_cache/', '*.egg-info/', '.ipynb_checkpoints/'] },
  { words: /\b(rust|cargo)\b/i, ignore: ['target/'] },
  { words: /\b(go|golang)\b/i, ignore: ['bin/', '*.test'] },
  { words: /\b(swift|ios|macos app|xcode)\b/i, ignore: ['.build/', 'DerivedData/', '*.xcuserstate'] },
  { words: /\b(java|kotlin|gradle|android)\b/i, ignore: ['build/', '.gradle/', '*.class'] },
];

/** A .gitignore that fits what the project is for. */
export function scratchGitignore(purpose: string): string {
  const extra = KINDS.filter((k) => k.words.test(purpose)).flatMap((k) => k.ignore);
  return `${[...new Set([...ALWAYS, ...extra])].join('\n')}\n`;
}

/** The README: its name, and one line saying what it is for. */
export function scratchReadme(name: string, purpose: string): string {
  const line = purpose.replace(/\s+/g, ' ').trim().slice(0, 200);
  return `# ${name}\n\n${line}\n`;
}

/** A short kebab-case name from words (the task, or a model's name for it), free in `parent`. */
export function scratchName(parent: string, words: string, taken: (dir: string) => boolean): string {
  const base =
    words
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter((w) => w && !STOP.has(w))
      .slice(0, 4)
      .join('-')
      .slice(0, 40)
      .replace(/-+$/, '') || 'scratch';
  let name = base;
  for (let i = 2; taken(path.join(parent, name)); i++) name = `${base}-${i}`;
  return name;
}

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'me', 'my', 'make', 'write', 'build', 'create', 'small', 'simple', 'new', 'please', 'that', 'this', 'it']);

/** Git won't commit without a name and email: the Mac's user name when none is set. */
async function author(dir: string): Promise<string[]> {
  if ((await tryGit(dir, ['config', 'user.email']))?.trim()) return [];
  const me = os.userInfo().username;
  return ['-c', `user.name=${me}`, '-c', `user.email=${me}@localhost`];
}

/**
 * Make the scratch project's folder: git on main, its .gitignore and README, one commit. Nothing is
 * left when it fails. The folder must be new: one there already (another chat took the name a moment
 * ago) throws EEXIST before anything is touched, so a failure never deletes a folder this didn't make.
 */
export async function makeScratchProject(dir: string, name: string, purpose: string): Promise<string> {
  mkdirSync(path.dirname(dir), { recursive: true });
  mkdirSync(dir);
  try {
    await git(dir, ['init', '--initial-branch=main']);
    writeFileSync(path.join(dir, '.gitignore'), scratchGitignore(purpose));
    writeFileSync(path.join(dir, 'README.md'), scratchReadme(name, purpose));
    await git(dir, ['add', '.gitignore', 'README.md']);
    await git(dir, [...(await author(dir)), 'commit', '-m', `Start ${name}`]);
    return dir;
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

/** A scratch project as the sweep sees it. */
export interface ScratchSweepInput {
  readonly root: string;
  readonly at: number;
  /** Its last activity: its newest commit, worktree or conversation. */
  readonly lastActive: number;
  readonly archivedAt?: number;
  readonly hasRemote: boolean;
  /** Commits or files not on any remote (a remote-less repository with work of its own counts). */
  readonly unpushed: boolean;
  /** Worktrees of it that are still there (not archived): a chat may still work in them. */
  readonly inUse?: boolean;
  /** Its folder is inside Beluga's scratch folder. Anything else is never archived or deleted. */
  readonly inScratchHome: boolean;
  /** What its work is now, in short (its newest commit, how many, changes not committed): a change is new work. */
  readonly work?: string;
  /** When it was last said that it has work that isn't elsewhere, and what that work was. */
  readonly told?: { readonly at: number; readonly work: string };
}

/** What the sweep does with one scratch project; `ask` says it has work that isn't elsewhere (`work`: what that is, to remember). */
export type ScratchAct = { readonly root: string; readonly act: 'archive' | 'delete' } | { readonly root: string; readonly act: 'ask'; readonly work: string };

/** `dir` is inside `home` (both real paths), never `home` itself. */
export function insideFolder(home: string, dir: string): boolean {
  const rel = path.relative(home, dir);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * What to do with unused scratch projects now: archive one with no activity for 30 days, delete one
 * archived for 30 days more. One with a remote, unpushed work or live worktrees is never deleted: it
 * is said once, and again only when its work changed or 30 more days passed.
 */
export function scratchSweep(all: readonly ScratchSweepInput[], now: number): ScratchAct[] {
  return all.flatMap((s): ScratchAct[] => {
    if (!s.inScratchHome) return [];
    if (s.archivedAt === undefined) return now - Math.max(s.at, s.lastActive) > SCRATCH_ARCHIVE_MS ? [{ root: s.root, act: 'archive' }] : [];
    if (now - s.archivedAt <= SCRATCH_DELETE_MS) return [];
    if (!(s.hasRemote || s.unpushed || s.inUse)) return [{ root: s.root, act: 'delete' }];
    // Said once: again only when its work changed, or it was left as it was for another 30 days.
    const work = s.work ?? '';
    if (s.told && s.told.work === work && now - s.told.at <= SCRATCH_DELETE_MS) return [];
    return [{ root: s.root, act: 'ask', work }];
  });
}
