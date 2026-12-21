import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A project with its git outside its folder (side-git.ts) is reached only through GIT_DIR and
 * GIT_WORK_TREE. A git spawned without them there finds no repository and answers with empty lists,
 * no error. So every spawn of git outside git.ts passes gitEnv(…).
 */

const SRC = path.join(import.meta.dirname, '..', 'src');
/** Where git never runs in a project's folder: git.ts itself, the demo's own repositories, a clone into a new folder, and the CLI (its own process, no project list). */
const EXEMPT = new Set(['workspaces/git.ts', 'demo.ts', 'demo-history.ts', 'cli/project.ts', 'cli/chat.ts']);
const SPAWN = /\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*['"]git['"]/;

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

describe('git spawned outside git.ts', () => {
  it('every literal execFile(\'git\', …) passes gitEnv (wrappers like run(cmd, …) aren\'t checked)', () => {
    const missing: string[] = [];
    for (const file of files(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      if (EXEMPT.has(rel)) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (SPAWN.test(line) && !line.includes('gitEnv(')) missing.push(`${rel}:${i + 1}`);
        });
    }
    expect(missing).toEqual([]);
  });
});
