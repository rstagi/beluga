import { execFile } from 'node:child_process';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
export { formatBytes } from '../shared/format.js';

/**
 * Bytes used by a folder (du), or undefined when it can't be measured in time. du runs at the
 * lowest CPU priority (BLG-407), so it never takes the computer from you or Claude; same number.
 * Windows has no du on the daemon's PATH (and Git's du.exe crawls a big worktree for minutes),
 * so there the folder is walked in Node instead.
 */
export function folderSize(dir: string, timeoutMs = 30_000): Promise<number | undefined> {
  const run = (cmd: string, args: readonly string[]): Promise<{ missing: boolean; size: number | undefined }> =>
    new Promise((resolve) => {
      execFile(cmd, [...args], { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        // du exits non-zero on unreadable subfolders but still prints a total.
        const kb = Number(/^(\d+)/.exec(stdout ?? '')?.[1]);
        resolve({ missing: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT', size: Number.isFinite(kb) && kb >= 0 ? kb * 1024 : undefined });
      });
    });
  if (process.platform === 'win32') return walkSize(dir, timeoutMs);
  // No nice here (a trimmed-down system): du as it is.
  return run('nice', ['-n', '19', 'du', '-sk', dir]).then((r) => (r.missing ? run('du', ['-sk', dir]).then((d) => d.size) : r.size));
}

/**
 * Bytes used by a folder, walked in Node: every regular file, rounded up to whole KiB like
 * `du -sk`; symlinks and junctions aren't followed, unreadable subfolders are skipped. Past the
 * time budget it answers with what it has counted so far (a number, so the UI stops waiting).
 * Undefined only when the folder itself can't be read.
 *
 * Windows has no du of its own. The nearest is a PowerShell one-liner
 * (`Get-ChildItem -Recurse -Force -File | Measure-Object Length -Sum`), which does the same sum
 * in a few seconds, but it means starting powershell.exe (a second or more each time) for every
 * workspace, every 5 minutes; this walk does the same work in-process, with nothing to spawn.
 */
export async function walkSize(dir: string, timeoutMs = 30_000): Promise<number | undefined> {
  const deadline = Date.now() + timeoutMs;
  const kib = (bytes: number): number => Math.ceil(bytes / 1024) * 1024;
  let total = 0;
  const pending = [dir];
  let first = true;
  while (pending.length && Date.now() < deadline) {
    const folder = pending.pop()!;
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      if (first) return undefined;
      continue;
    }
    first = false;
    const files: string[] = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) pending.push(path.join(folder, e.name));
      else if (e.isFile()) files.push(path.join(folder, e.name));
    }
    const sizes = await mapLimited(files, (f) => stat(f).then((s) => s.size, () => 0));
    for (const s of sizes) total += kib(s);
  }
  return total;
}

/**
 * The space an instant copy takes of its own (BLG-1058): a clone shares every block with the folder
 * it came from until one side changes it, so what's its own is what was written into it since it
 * was made (`since`, epoch ms: before its files were cloned). Clones keep their files' modification
 * times, so a file changed or added since then is counted whole (allocated blocks, as du does) and
 * every other file not at all. Symlinks aren't followed. Past the time budget it answers with what
 * it has counted so far; undefined only when the folder can't be read.
 */
export async function ownSize(dir: string, since: number, timeoutMs = 30_000): Promise<number | undefined> {
  const deadline = Date.now() + timeoutMs;
  let total = 0;
  const pending = [dir];
  let first = true;
  while (pending.length && Date.now() < deadline) {
    const folder = pending.pop()!;
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      if (first) return undefined;
      continue;
    }
    first = false;
    const files: string[] = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) pending.push(path.join(folder, e.name));
      else if (e.isFile()) files.push(path.join(folder, e.name));
    }
    const sizes = await mapLimited(files, (f) => lstat(f).then((s) => (s.mtimeMs >= since ? allocated(s) : 0), () => 0));
    for (const s of sizes) total += s;
  }
  return total;
}

/**
 * At most this many stat calls from a walk at once (BLG-1322). Node runs fs calls on a pool of 4
 * threads: a folder of 20k files sent at once queued 20k calls in front of every other read the
 * daemon makes (env scans, history, settings), which then waited for seconds.
 */
export const STAT_BATCH = 16;

/** `fn` over `items`, `limit` at a time, results in order. */
export async function mapLimited<T, R>(items: readonly T[], fn: (item: T) => Promise<R>, limit = STAT_BATCH): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** What a file takes on disk: its allocated blocks where the system says (512 bytes each), else its size. */
const allocated = (s: { blocks?: number; size: number }): number => (typeof s.blocks === 'number' && s.blocks > 0 ? s.blocks * 512 : s.size);

/**
 * Measure folders one at a time (so a dozen worktrees don't hammer the disk at once). `onEach`
 * hears every size as it comes, so a screen needn't wait for the whole round (a big main folder
 * can take the full time budget).
 */
export async function measureAll(dirs: ReadonlyArray<{ id: string; path: string }>, measure = folderSize, onEach?: (id: string, size: number) => void): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const d of dirs) {
    const size = await measure(d.path);
    if (size === undefined) continue;
    out[d.id] = size;
    onEach?.(d.id, size);
  }
  return out;
}
