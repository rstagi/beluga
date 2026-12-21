import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isDenied } from '../core/shares.js';

/**
 * Local changes that came along (B2-57): a task started from a workspace's uncommitted (git) or
 * pending (Plastic) files has them as local changes of its own. They are not the task's work: a
 * commit or a check-in leaves a carried file out while it is still as it came. One the task then
 * changes (its content differs) or commits itself is the task's own from there on.
 */

/** A file that came along: its path ('/' separated, from the folder's top) and its content's hash as it came ('' : it came as a delete). */
export interface CarriedFile {
  readonly path: string;
  readonly hash: string;
}

/** What a task's record keeps of what came along. */
export interface Carried {
  /** The workspace they came from, by name. */
  readonly from: string;
  readonly files: readonly CarriedFile[];
}

/** The most files, and bytes, that come along: past these the start is refused. */
export const CARRY_MAX_FILES = 500;
export const CARRY_MAX_BYTES = 200 * 1024 * 1024;

/** Never a secret nor Beluga's own folder, as a fork's pending pack (core/friend-share/plastic-pack.ts). */
export const carriable = (rel: string): boolean => !isDenied(rel) && rel.split('/')[0] !== '.beluga';

/** Hashes by file, while its size and time stay: a refresh never reads an unchanged file again. */
const seen = new Map<string, { readonly size: number; readonly mtimeMs: number; readonly hash: string }>();

/** The hash of `rel` in `dir` as it is now ('' : not there, or not a file). */
export function fingerprint(dir: string, rel: string): string {
  const file = path.join(dir, rel);
  try {
    const st = statSync(file);
    if (!st.isFile()) return '';
    const was = seen.get(file);
    if (was && was.size === st.size && was.mtimeMs === st.mtimeMs) return was.hash;
    const hash = createHash('sha1').update(readFileSync(file)).digest('hex');
    seen.set(file, { size: st.size, mtimeMs: st.mtimeMs, hash });
    return hash;
  } catch {
    return '';
  }
}

/** Refuse a carry that is too large: `paths` as they are in `dir`. */
export function checkCarrySize(dir: string, paths: readonly string[]): void {
  if (paths.length > CARRY_MAX_FILES) throw new Error(`Too large: ${paths.length} files have local changes there, and at most ${CARRY_MAX_FILES} come along. Commit or check in some first.`);
  let bytes = 0;
  for (const rel of paths) {
    try {
      bytes += statSync(path.join(dir, rel)).size;
    } catch {
      // A delete: nothing to copy.
    }
  }
  if (bytes > CARRY_MAX_BYTES) throw new Error(`Too large: the local changes there are ${Math.ceil(bytes / (1024 * 1024))} MB, and at most ${CARRY_MAX_BYTES / (1024 * 1024)} MB come along.`);
}

/** The carried files that are still local only: among `dirty` (not committed, or pending) and as they came. */
export const carriedLeft = (dir: string, carried: Carried | undefined, dirty: ReadonlySet<string>): string[] => (carried?.files ?? []).filter((c) => dirty.has(c.path) && fingerprint(dir, c.path) === c.hash).map((c) => c.path);

/**
 * A workspace's local changes split in two (B2-145): `left`, the carried files still as they came,
 * and `own`, the rest (its own work). A Plastic move is one change with two paths: its old one counts with it.
 */
export function splitCarried<T extends { readonly path: string; readonly from?: string | undefined }>(dir: string, carried: Carried | undefined, dirty: readonly T[]): { readonly left: string[]; readonly own: T[] } {
  const left = carriedLeft(dir, carried, new Set(dirty.flatMap((f) => [f.path, ...(f.from ? [f.from] : [])])));
  return { left, own: dirty.filter((f) => !left.includes(f.path) && !(f.from && left.includes(f.from))) };
}
