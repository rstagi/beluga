import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { isSideGitRoot } from './git.js';

const SKIP = new Set(['node_modules', 'Library', 'Applications', 'Pictures', 'Music', 'Movies', 'dist', 'build', 'vendor']);
const MAX_PROJECTS = 300;

/** True when `dir` is the main checkout of a git repo (a `.git` folder, not a worktree's `.git` file), a project with its git kept outside it (side-git.ts), or a Plastic project. */
export function isMainCheckout(dir: string): boolean {
  try {
    return statSync(path.join(dir, '.git')).isDirectory();
  } catch {
    return isSideGitRoot(dir) || isPlasticProject(dir);
  }
}

/**
 * A Plastic workspace whose tasks use Plastic (plastic-tasks.ts): no git of its own, none kept by
 * Beluga, and not one of Beluga's own (a task's or a review's, in a `.beluga` folder).
 */
export function isPlasticProject(dir: string): boolean {
  return existsSync(path.join(dir, '.plastic')) && !existsSync(path.join(dir, '.git')) && !isSideGitRoot(dir) && !path.resolve(dir).split(/[\\/]/).includes('.beluga');
}

/** Find git projects inside parent folders (two levels deep, skipping heavy/hidden folders). */
export function findProjects(roots: readonly string[], depth = 2): string[] {
  const found = new Set<string>();
  const walk = (dir: string, level: number): void => {
    if (found.size >= MAX_PROJECTS) return;
    if (isMainCheckout(dir)) {
      found.add(dir);
      return;
    }
    if (level >= depth) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name))
        .map((d) => d.name);
    } catch {
      return;
    }
    for (const name of entries.sort()) walk(path.join(dir, name), level + 1);
  };
  const seen = new Set<string>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    // ~/Projects and ~/projects are the same folder on case-insensitive disks: scan it once.
    const canonical = realpathSync.native(root);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    walk(canonical, 0);
  }
  return [...found];
}
