import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import { git } from '../workspaces/git.js';

/**
 * What goes along when a worktree continues on another computer (BLG-1413), besides its branch:
 * its changes not committed, as a patch made without touching its branch, its staging or its files
 * (a stash-like snapshot through a throwaway index), applied there as changes not committed again;
 * and its `.beluga/scratch` folder, newest files first up to a size. Nothing is dropped here: the
 * old worktree's archive keeps all of it.
 */

/** Changes not committed bigger than this don't go: commit them (the branch can be any size) or move them by hand. */
export const MAX_WIP = 24 * 1024 * 1024;
/** The scratch folder goes up to this much, newest first; the rest stays in the archive there. */
export const MAX_SCRATCH = 24 * 1024 * 1024;
const MAX_FILES = 2_000;
const DIFF_MS = 120_000;

export const ScratchFiles = z.array(z.object({ path: z.string().min(1).max(500), data: z.string() }).strict()).max(MAX_FILES);
export type ScratchFile = z.infer<typeof ScratchFiles>[number];

/** Its changes not committed (tracked and untracked, as git sees them) as a binary patch on HEAD, base64; none: undefined. */
export async function packWip(dir: string): Promise<string | undefined> {
  const tmp = mkdtempSync(path.join(tmpdir(), 'beluga-wip-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
    const out = path.join(tmp, 'wip.patch');
    await git(dir, ['read-tree', 'HEAD'], DIFF_MS, env);
    // The scratch folder goes on its own (packScratch), even where git doesn't ignore it.
    await git(dir, ['add', '-A', '--', '.', `:(exclude)${SCRATCH_DIR}`], DIFF_MS, env);
    await git(dir, ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', `--output=${out}`, 'HEAD'], DIFF_MS, env);
    const size = statSync(out).size;
    if (!size) return undefined;
    if (size > MAX_WIP) throw new Error(`Its changes not committed are too big to carry over (${Math.round(size / 1024 / 1024)} MB): commit them, then continue it`);
    return readFileSync(out).toString('base64');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The patch applied in a new worktree on the same commit: the changes are there, not committed, as they were. */
export async function applyWip(dir: string, wip: string): Promise<void> {
  const tmp = mkdtempSync(path.join(tmpdir(), 'beluga-wip-'));
  try {
    const file = path.join(tmp, 'wip.patch');
    writeFileSync(file, Buffer.from(wip, 'base64'), { mode: 0o600 });
    await git(dir, ['apply', '--binary', '--whitespace=nowarn', file], DIFF_MS).catch((err: unknown) => {
      throw new Error(`Its changes not committed didn’t apply there: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Every file in `.beluga/scratch`, newest first, up to MAX_SCRATCH. → the files and how many stayed behind. */
export function packScratch(dir: string): { readonly files: ScratchFile[]; readonly left: number } {
  const root = path.join(dir, SCRATCH_DIR);
  const found: { rel: string; size: number; mtime: number }[] = [];
  const walk = (rel: string): void => {
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const st = statSync(path.join(root, r));
        found.push({ rel: r, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk('');
  found.sort((a, b) => b.mtime - a.mtime);
  const files: ScratchFile[] = [];
  let total = 0;
  for (const f of found) {
    if (files.length >= MAX_FILES || total + f.size > MAX_SCRATCH) continue;
    total += f.size;
    files.push({ path: f.rel, data: readFileSync(path.join(root, f.rel)).toString('base64') });
  }
  return { files, left: found.length - files.length };
}

/** A scratch path that stays inside the folder (no `..`, nothing absolute), else undefined. */
export function safeScratchPath(rel: string): string | undefined {
  const parts = rel.split(/[\\/]+/);
  if (!rel || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || parts.some((p) => !p || p === '.' || p === '..')) return undefined;
  return parts.join(path.sep);
}

/** The scratch files written into the new worktree's `.beluga/scratch`. → how many were written. */
export function landScratch(dir: string, files: readonly ScratchFile[]): number {
  const root = path.join(dir, SCRATCH_DIR);
  let n = 0;
  for (const f of files) {
    const rel = safeScratchPath(f.path);
    if (!rel) continue;
    const to = path.join(root, rel);
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, Buffer.from(f.data, 'base64'));
    n++;
  }
  return n;
}
