import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { canClone, freeSpace } from './clone-tree.js';
import { walkSize } from './disk.js';
import { fromGit, tryGit } from './git.js';
import { indexEntries, indexTotals } from './index-stat.js';
import { type FolderWeight, heavyFolders } from './lean-worktree.js';
import { writeJson } from './store.js';
import type { RepoWeight } from '../shared/worktree-copy.js';

/**
 * What Beluga knows of each project's weight (BLG-1051), to pick how its worktrees are made:
 * what git tracks (read from the main folder's index, at once), what else the main folder holds
 * (measured with du at the lowest priority, in the background, once a day) and how long its last
 * full copy took. The slow parts are kept in repo-weights.json so a restart doesn't measure again.
 */

interface Kept {
  readonly ignoredBytes?: number;
  readonly depBytes?: number;
  readonly measuredAt?: number;
  readonly fullSeconds?: number;
}

const DAY = 24 * 60 * 60_000;
const DU_TIMEOUT = 10 * 60_000;

/** Not counted with what git ignores: git's own folder, and dependencies (reused on their own, dep-reuse.ts). */
const NOT_COUNTED = ['.git', 'node_modules', '.venv', 'venv'];

/** Bytes in `dir` but git's own folder and dependencies, at the lowest priority (du; Windows: undefined, not measured there). */
function sizeWithoutGit(dir: string): Promise<number | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined);
  const args = process.platform === 'darwin' ? ['-n', '19', 'du', '-sk', ...NOT_COUNTED.flatMap((n) => ['-I', n]), dir] : ['-n', '19', 'du', '-sk', ...NOT_COUNTED.map((n) => `--exclude=${n}`), dir];
  return new Promise((resolve) => {
    execFile('nice', args, { windowsHide: true, timeout: DU_TIMEOUT, maxBuffer: 1024 * 1024 }, (_err, stdout) => {
      const kb = Number(/^(\d+)/.exec(stdout ?? '')?.[1]);
      resolve(Number.isFinite(kb) && kb > 0 ? kb * 1024 : undefined);
    });
  });
}

/** Dependency folders: each worktree installs them again, where they can't be cloned. */
const DEPS = new Set(['node_modules', '.venv', 'venv']);
/** How deep a package with dependencies of its own is looked for (dep-reuse.ts looks as deep). */
const DEPS_DEPTH = 3;

/**
 * Bytes of dependencies in `root` and its packages (walked in Node). Windows only: the number
 * decides one thing, whether a Dev Drive is worth offering (copy-choice.ts), and only Windows has those.
 */
export async function depsSize(root: string, platform: NodeJS.Platform = process.platform): Promise<number | undefined> {
  if (platform !== 'win32') return undefined;
  const deadline = Date.now() + DU_TIMEOUT;
  let total = 0;
  const pending: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (pending.length && Date.now() < deadline) {
    const { dir, depth } = pending.pop()!;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.name === '.git' || e.name === '.beluga') continue;
      const p = path.join(dir, e.name);
      if (DEPS.has(e.name)) total += (await walkSize(p, Math.max(1, deadline - Date.now()))) ?? 0;
      else if (depth < DEPS_DEPTH) pending.push({ dir: p, depth: depth + 1 });
    }
  }
  return total;
}

/**
 * Files and bytes git tracks in `root`, from its index (as checked out), and the folders a
 * code-only worktree would leave out (lean-worktree.ts).
 */
export async function trackedOf(root: string): Promise<{ files: number; bytes: number; heavy: FolderWeight[] } | undefined> {
  const rel = (await tryGit(root, ['rev-parse', '--git-path', 'index']))?.trim();
  if (!rel) return undefined;
  const hashLen = (await tryGit(root, ['rev-parse', '--show-object-format']))?.trim() === 'sha256' ? 32 : 20;
  try {
    const index = readFileSync(path.resolve(root, fromGit(rel)));
    const totals = indexTotals(index, hashLen);
    if (!totals) return undefined;
    return { ...totals, heavy: heavyFolders(indexEntries(index, hashLen) ?? []) };
  } catch {
    return undefined;
  }
}

export class RepoWeights {
  private kept: Record<string, Kept>;
  private readonly measuring = new Set<string>();

  constructor(
    private readonly file: string,
    /** Where a project's worktrees go (Beluga's folder, or its own drive on Windows). */
    private readonly worktreesDir: (root: string) => string,
    private readonly measure: (dir: string) => Promise<number | undefined> = sizeWithoutGit,
    private readonly measureDeps: (dir: string) => Promise<number | undefined> = depsSize,
  ) {
    try {
      this.kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Kept>;
    } catch {
      this.kept = {};
    }
  }

  private keep(root: string, patch: Kept): void {
    this.kept = { ...this.kept, [root]: { ...this.kept[root], ...patch } };
    try {
      // Beluga's folder only as it is: a measurement that ends after it's gone (a test's) doesn't make it again.
      if (existsSync(path.dirname(this.file))) writeJson(this.file, this.kept);
    } catch {
      // Only a cache: measured again next time.
    }
  }

  /** The project's weight now (undefined: its index can't be read). Starts measuring what else is in it when that's due. */
  async weigh(root: string): Promise<RepoWeight | undefined> {
    const tracked = await trackedOf(root);
    if (!tracked) return undefined;
    const clone = await canClone(root, this.worktreesDir(root));
    const k = this.kept[root] ?? {};
    if (!k.measuredAt || Date.now() - k.measuredAt > DAY) this.measureLater(root, tracked.bytes);
    return {
      trackedFiles: tracked.files,
      trackedBytes: tracked.bytes,
      ...(k.ignoredBytes !== undefined ? { ignoredBytes: k.ignoredBytes } : {}),
      ...(k.depBytes !== undefined ? { depBytes: k.depBytes } : {}),
      freeBytes: freeSpace(this.worktreesDir(root)),
      canClone: clone.ok,
      ...(clone.why ? { cantClone: clone.why } : {}),
      ...(k.fullSeconds !== undefined ? { fullSeconds: k.fullSeconds } : {}),
      ...(tracked.heavy.length ? { heavy: tracked.heavy } : {}),
    };
  }

  /** How long a full copy of the project just took. */
  learnFull(root: string, seconds: number): void {
    this.keep(root, { fullSeconds: Math.max(1, Math.round(seconds)) });
  }

  /** Measure what the main folder holds beyond what git tracks, once at a time per project. */
  private measureLater(root: string, trackedBytes: number): void {
    if (this.measuring.has(root)) return;
    this.measuring.add(root);
    void Promise.all([this.measure(root), this.measureDeps(root)])
      .then(([total, deps]) => {
        if (total === undefined && deps === undefined) return;
        this.keep(root, { ...(total !== undefined ? { ignoredBytes: Math.max(0, total - trackedBytes) } : {}), ...(deps !== undefined ? { depBytes: deps } : {}), measuredAt: Date.now() });
      })
      .finally(() => this.measuring.delete(root));
  }

  /** Wait for a measurement under way (tests). */
  get busy(): boolean {
    return this.measuring.size > 0;
  }
}
