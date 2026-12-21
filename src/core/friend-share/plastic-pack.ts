import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { CmRunner } from '../../workspaces/plastic.js';
import { type PendingFile, layPending, pendingFiles } from '../../workspaces/plastic-tasks.js';
import { isDenied } from '../shares.js';

/**
 * A Plastic task's pending pack, for a friend's fork (docs/plastic.md, Sharing): what isn't checked
 * in yet, as plain files. The rest is on the Plastic server already, and the fork starts at the
 * task's changeset there. New and changed files are copied, deleted ones (and a move's old path) only
 * listed. Never a secret (`isDenied`) nor Beluga's own folder, and nothing outside the folder. A file
 * copy on purpose: `cm patch --apply` needs GNU patch, and a shelve leaves new files out.
 */

export interface PendingPack {
  /** New and changed files copied into the pack. */
  readonly copied: number;
  /** Paths to delete where it's laid. */
  readonly deleted: readonly string[];
}

const kept = (rel: string): boolean => !isDenied(rel) && rel.split('/')[0] !== '.beluga';

/** Pack what's pending in the workspace at `dir` into the folder `out`. */
export async function packPending(cm: CmRunner, dir: string, out: string): Promise<PendingPack> {
  const files = (await pendingFiles(cm, dir)).filter((f) => kept(f.path));
  const copied = files.filter((f) => f.state !== 'deleted').map(({ from: _from, ...f }) => f);
  const deleted = [...files.filter((f) => f.state === 'deleted').map((f) => f.path), ...files.flatMap((f) => (f.from && kept(f.from) ? [f.from] : []))];
  layPending(copied, dir, out);
  return { copied: copied.length, deleted };
}

/** The files under `dir`, relative, with '/' (no links followed). */
function filesUnder(dir: string, rel = ''): string[] {
  let entries;
  try {
    entries = readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(dir, r) : e.isFile() ? [r] : [];
  });
}

/** Lay a pack (its copied files in `pack`, and the paths to delete) over the folder `to`: deletions first, then the files. */
export function layPack(pack: string, deleted: readonly string[], to: string): void {
  // A friend's list: what it may touch is checked again here (layPending keeps everything inside `to`).
  const files: PendingFile[] = [...deleted.map((p) => ({ path: p, added: 0, removed: 0, state: 'deleted' as const })), ...filesUnder(pack).map((p) => ({ path: p, added: 0, removed: 0, state: 'modified' as const }))];
  layPending(
    files.filter((f) => kept(f.path)),
    pack,
    to,
  );
}
