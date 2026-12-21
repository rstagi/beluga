#!/usr/bin/env node
// Beluga runs on macOS, Windows and Linux (#526, #895): a screen names the computer it runs on
// ("this PC", "your computer", File Explorer), never "this Mac" on Windows. This checks only the
// lines a branch adds, so old code doesn't block anyone and new code can't bring the words back.
//
//   node scripts/check-computer-wording.mjs            lines added since origin/main (and uncommitted)
//   node scripts/check-computer-wording.mjs <base>     lines added since <base>
//   node scripts/check-computer-wording.mjs --all      every line, for a sweep
//
// The words come from src/shared/assistant.ts (daemon) and packages/mac/src/lib/os-words.ts (app).
// A line truly about a Mac only (its permissions, AppleScript, launchd) says so with the marker
// `computer-wording: mac` on it or on the line above. A whole Mac-only file goes in EXEMPT_FILES.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Mac words a person reads ("Mac mini" and the Mac App Store name things; 'finder' is an action's id). */
export const MAC_WORDS = /\b([Tt]his|[Yy]our|[Tt]he|a|own|my|both|other) Macs?(?! mini| App Store| or PCs?| and PCs?)\b|\bMac app\b|\bBeluga for Mac\b|\bFinder\b|\bSystem Settings\b/;

export const MARKER = 'computer-wording: mac';

/** Folders whose strings reach a screen, a notification, an error or the phone. */
export const CHECKED_DIRS = [
  'packages/mac/src',
  'packages/companion/app',
  'packages/companion/lib',
  'packages/companion/components',
  'src/ui',
  'src/shared',
  'src/core',
  'src/ipc',
  'src/machines',
  'src/net',
  'src/daemon',
  'src/workspaces',
  'src/external',
  'src/companion',
  'src/agent/runtime',
];

/** Files only a Mac (or an agent, not a screen) reads. */
export const EXEMPT_FILES = [
  // The words themselves.
  'src/shared/assistant.ts',
  'packages/mac/src/lib/os-words.ts',
  // macOS permissions: Notifications, Accessibility, Screen Recording, AppleScript (shown only on a Mac).
  'packages/mac/src/lib/sounds/access-model.ts',
  'packages/mac/src/onboarding/access-copy.ts',
  'packages/mac/src/onboarding/AccessSteps.tsx',
  'src/core/gateway/device.ts',
  'src/workspaces/trash.ts',
  'src/workspaces/regenerable.ts',
  // Prompts and tool descriptions for agents, not screens.
  'src/core/assistant/assistant.ts',
  'src/core/plans/prompt.ts',
  'src/core/chat/claude-prompt.ts',
  'src/core/sentinel/prompt.ts',
  'src/core/sentinel/tool-draft.ts',
  'src/core/gateway/result.ts',
  'src/core/gateway/demo.ts',
];

/** Folders only fake data lives in: the phone's demo daemon (e2e runs and GIFs). */
export const EXEMPT_DIRS = ['packages/companion/lib/link/demo'];

/** Whether a repo-relative path holds screen code this check reads. */
export function isChecked(rel) {
  if (!/\.(tsx?|mts)$/.test(rel) || /\.(test|spec)\.tsx?$/.test(rel) || rel.endsWith('.generated.ts') || rel.endsWith('.d.ts')) return false;
  if (rel.split('/').includes('node_modules') || EXEMPT_FILES.includes(rel) || EXEMPT_DIRS.some((d) => rel.startsWith(`${d}/`))) return false;
  return CHECKED_DIRS.some((d) => rel.startsWith(`${d}/`));
}

/**
 * The offending lines of one file. `lines` is the whole file (to know what is a comment and see the
 * marker above); `only` limits the report to those 1-based line numbers (the added ones).
 */
export function offendingLines(lines, only) {
  const out = [];
  let comment = false;
  lines.forEach((raw, i) => {
    const s = raw.trim();
    if (comment) {
      if (s.includes('*/')) comment = false;
      return;
    }
    if (s.startsWith('/*')) {
      if (!s.includes('*/')) comment = true;
      return;
    }
    if (only && !only.has(i + 1)) return;
    if (s.startsWith('//') || s.startsWith('*')) return;
    if (raw.includes(MARKER) || lines[i - 1]?.includes(MARKER)) return;
    const code = raw
      .replace(/\s\/\/\s.*$/, '')
      .replace(/\{\/\*.*?\*\/\}/g, '')
      .replace(/\/\*\*?.*?\*\//g, '');
    if (MAC_WORDS.test(code)) out.push({ line: i + 1, text: s.slice(0, 160) });
  });
  return out;
}

/** The added line numbers per file in a unified diff with zero context (`git diff -U0`). */
export function addedLines(diff) {
  const files = new Map();
  let current;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const name = line.slice(4).trim();
      current = name === '/dev/null' ? undefined : name.replace(/^b\//, '');
      if (current && !files.has(current)) files.set(current, new Set());
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) files.get(current).add(n);
    }
  }
  return files;
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function walk(root, dir, out) {
  let names;
  try {
    names = readdirSync(path.join(root, dir));
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const rel = `${dir}/${name}`;
    if (statSync(path.join(root, rel)).isDirectory()) walk(root, rel, out);
    else if (isChecked(rel)) out.push(rel);
  }
}

/** Every offender under `root`: on the added lines since `base`, or on every line with `all`. */
export function check(root, { base = 'origin/main', all = false } = {}) {
  let targets;
  if (all) {
    const files = [];
    for (const d of CHECKED_DIRS) walk(root, d, files);
    targets = new Map(files.map((f) => [f, undefined]));
  } else {
    // Committed since the branch left base, plus what isn't committed yet.
    const mergeBase = git(root, ['merge-base', base, 'HEAD']).trim();
    targets = new Map([...addedLines(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', mergeBase, '--', ...CHECKED_DIRS]))].filter(([f]) => isChecked(f)));
  }
  const out = [];
  for (const [file, only] of targets) {
    let text;
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const o of offendingLines(text.split('\n'), only)) out.push(`${file}:${o.line}: ${o.text}`);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const found = check(root, arg === '--all' ? { all: true } : { base: arg ?? 'origin/main' });
  if (found.length) {
    console.error(`"Mac" wording in shared text (#895). Beluga runs on macOS, Windows and Linux:`);
    for (const f of found) console.error(`  ${f}`);
    console.error(
      `\nUse the platform words instead: thisComputer() / yourComputer() / fileManager() from packages/mac/src/lib/os-words.ts,` +
        `\nor THIS_COMPUTER / YOUR_COMPUTER / FILE_MANAGER from src/shared/assistant.ts. On the phone, say "your computer".` +
        `\nA line only a Mac shows: add "// ${MARKER}" on it or on the line above.`,
    );
    process.exit(1);
  }
  console.log('Computer wording: no "this Mac" in shared text.');
}
