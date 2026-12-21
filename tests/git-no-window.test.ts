import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * B2-134: a daemon with no console of its own (the lab, a service) gives every console program it
 * starts a new window on Windows, unless it starts it with windowsHide (Node then passes
 * CREATE_NO_WINDOW). git runs all the time, and gh and other helpers run git too, so every program
 * the engine starts in the background passes it. Left out: src/cli (it runs in your own terminal)
 * and os-open's spawnOptions, which must show what it opens.
 */

const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const p = path.join(dir, name);
  return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
});

const STARTERS = ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork'];

/** The names that start a program in this file: child_process's own, renamed on import, or wrapped by promisify (B2-134). */
function starters(text: string): RegExp {
  const imported = text.match(/import\s*\{([^}]*)\}\s*from\s*'(?:node:)?child_process'/)?.[1] ?? '';
  const names = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync']);
  for (const part of imported.split(',')) {
    const [name, as] = part.trim().split(/\s+as\s+/);
    if (name && STARTERS.includes(name)) names.add(as ?? name);
  }
  for (const m of text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*promisify\((\w+)\)/g)) if (names.has(m[2]!)) names.add(m[1]!);
  const any = [...names].join('|');
  return new RegExp(`(?<![.\\w])(promisify\\((?:${any})\\)|${any})\\(`, 'g');
}

/** The call's own text, up to its closing parenthesis. */
function callText(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

describe('no console window for what the engine starts', () => {
  it('every child process the engine starts passes windowsHide: true', () => {
    const missing: string[] = [];
    let gitStarts = 0;
    for (const file of sources('src')) {
      if (file.startsWith(path.join('src', 'cli') + path.sep)) continue;
      const text = readFileSync(file, 'utf8');
      if (!text.includes('child_process')) continue;
      for (const m of text.matchAll(starters(text))) {
        // Words about spawn in a comment start nothing.
        const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
        if (/^\s*(\*|\/\/)/.test(line)) continue;
        const call = callText(text, m.index! + m[1]!.length);
        if (/^\(\s*'git'/.test(call)) gitStarts++;
        if (call.includes('spawnOptions(')) continue;
        if (!/windowsHide:\s*true/.test(call)) missing.push(`${file}:${text.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(gitStarts).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('a start through a promisified or renamed wrapper is found too (B2-134)', () => {
    const text = "import { execFile as ef, exec } from 'node:child_process';\nconst run = promisify(ef);\nrun('git', ['status'], { cwd });\nexec('dir');\npromisify(ef)('tar', []);\n";
    expect([...text.matchAll(starters(text))].map((m) => m[1])).toEqual(['run', 'exec', 'promisify(ef)']);
  });
});
