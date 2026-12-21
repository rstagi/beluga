import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { depsSize } from '../src/workspaces/repo-weight.js';

/**
 * What a project's dependencies weigh: the number that offers a Dev Drive to a small repo whose
 * worktrees each install a big node_modules again (copy-choice.ts).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, number>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'beluga-deps-'));
  dirs.push(root);
  for (const [rel, bytes] of Object.entries(files)) {
    const file = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(bytes));
  }
  return root;
}

describe('depsSize', () => {
  it('adds up the dependencies of the project and of its packages, and nothing else', async () => {
    const root = tree({
      'node_modules/a/index.js': 4096,
      'packages/app/node_modules/b/index.js': 2048,
      'services/api/.venv/lib/site.py': 1024,
      'src/index.ts': 8192,
      '.git/objects/pack': 8192,
    });
    expect(await depsSize(root, 'win32')).toBe(4096 + 2048 + 1024);
  });

  it('is zero for a project without dependencies, and not measured off Windows', async () => {
    const root = tree({ 'src/index.ts': 1024 });
    expect(await depsSize(root, 'win32')).toBe(0);
    expect(await depsSize(root, 'darwin')).toBeUndefined();
  });
});
