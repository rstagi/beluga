import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CommandEstimate, StepRecord } from '../shared/steps.js';
import { type FileTimes, type TestRun, cleanFiles, fileTimesOf, filesEstimate, testRunOf, trimFiles, withFileRun } from './test-file-times.js';

/**
 * How long slow commands took in a project, so the next run of the same command can show a bar
 * that fills as it goes (BLG-1378). Only what was slow is remembered: a command starts being
 * kept the first time it takes a minute or more, and only its recent runs count. Commands are
 * compared by a normalized form (commandKey), so running it from another worktree, into another
 * temp file or through a different `| tail` is still the same command. A script given inline (a
 * heredoc, a long `-c "…"`) counts by a hash of its code without comments, spacing or long strings,
 * and a slow command chained after quick steps (`<edit script>; git diff; verify.sh`) is also kept
 * under its own key; with several slow parts, they are kept together without the quick steps
 * around them. `npx tool` is `tool`, and an npm script (`npm test`) is the command it runs when that
 * is one simple command. A command never seen gets the time of a very similar one (most words shared,
 * same program), or the sum of its parts' times. A plain `sleep N` in a chain is a known wait: it is
 * taken out of the time kept and added back exactly to the estimate. A wait loop (`until …; do sleep`)
 * ends when something else is done, so it is neither kept nor estimated. Kept on this computer
 * only (`~/.beluga/command-times.json`); nothing here is sent anywhere.
 */

/** A command is first remembered when one run takes this long. */
export const TRACK_MIN_MS = 60_000;
/** Once remembered, runs at least this long count too (a quicker run is something else: a cache, an early failure). */
export const SAMPLE_MIN_MS = 15_000;
/** An estimate is shown only when the usual time is this long. */
export const SHOW_MIN_MS = 60_000;
/** Runs kept per command, all of them used for the estimate. */
export const MAX_SAMPLES = 5;
/**
 * A command not run for this long is forgotten. Runs don't expire by age otherwise: a command run
 * once a month keeps its history, and old runs go only when the command changed (DRIFT).
 */
export const FORGET_AFTER_MS = 180 * 24 * 60 * 60 * 1000;
/** A command that ran only once (most are one-off chains) is forgotten sooner. */
export const FORGET_ONE_RUN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Two newest runs that agree with each other and are this far (either way) from an older run say
 * the command changed: that older run goes. One odd run alone (a cold cache) changes nothing.
 */
const DRIFT = 2;
/** Commands kept per project (commands run once go first, then the least recently run). */
export const MAX_COMMANDS = 60;
/** Commands kept in all, across projects: the file stays a few hundred KB at most. */
export const MAX_TOTAL = 300;
/** Projects kept (the least recently used go). */
const MAX_PROJECTS = 20;
/** Times this far apart (slowest over fastest) are too unsteady to promise anything. */
const MAX_SPREAD = 4;
const SAVE_DELAY_MS = 3_000;
/** The longest command form kept. */
const MAX_KEY = 300;

export interface Sample {
  /** When it ended. */
  readonly at: number;
  readonly ms: number;
}

interface Entry {
  readonly samples: readonly Sample[];
  /** The command's words (with its scripts' words), for finding similar commands. */
  readonly words?: readonly string[];
}

interface Project {
  readonly usedAt: number;
  readonly commands: Readonly<Record<string, Entry>>;
  /** How long each test file takes here (test-file-times.ts). */
  readonly files?: FileTimes;
}

type Book = Readonly<Record<string, Project>>;

// ---- The command, normalized ----

const FILTERS = /^(tail|head|grep|egrep|rg|sort|uniq|wc|tee|cat|less|more|cut|awk|sed|jq|tr|column|nl|fold|xargs\s+echo)\b/;

/**
 * Steps that take a moment, around the one that is slow (`git diff --stat; kill …; sleep 2;
 * verify.sh`): a compound command is also remembered under the one part that isn't one of these.
 */
const QUICK = /^(?:cd|pushd|popd|export|unset|set|source|true|false|echo|printf|sleep|kill|pkill|killall|lsof|ps|pgrep|rm|rmdir|mkdir|cp|mv|ln|touch|chmod|ls|pwd|which|date|test|wait|git (?:-C \S+ )?(?:diff|status|log|show|add|rm|mv|restore|checkout|switch|stash|branch|rev-parse|commit|tag|fetch|config|remote|worktree list|merge|reset|cherry-pick|apply))\b|^[.[](?=\s)/;
/** A step that only changes folder: kept in a chain's work (`(cd packages/mac && tsc`), since the work depends on it. */
const CD = /^\(*\s*(?:cd|pushd)\s/;
/** A quoted string longer than this (an inline `python -c "…"` script) is kept as a hash of its text. */
const LONG_QUOTE = 120;

/** A loop that waits for something else (`until …`, `while …; do sleep`): its time says nothing about the next run. */
const WAIT_LOOP = /(?:^|[;&|\n(]\s*)until\s|(?:^|[;&|\n(]\s*)(?:while|for)\s[\s\S]*?\bdo\b[\s\S]*?\bsleep\b/;
/** A step that only sleeps: `sleep 30`, `sleep 1.5m`. */
const SLEEP = /^\s*sleep\s+(\d+(?:\.\d+)?)([smhd]?)\s*$/;
const SLEEP_UNIT: Readonly<Record<string, number>> = { '': 1_000, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** How long a step that only sleeps waits, else 0. */
function sleepOf(part: string): number {
  const m = SLEEP.exec(part);
  return m ? Math.round(Number(m[1]) * SLEEP_UNIT[m[2] ?? '']!) : 0;
}

/** A string in a script longer than this is text (an edit's words), not an argument: it doesn't count. */
const SCRIPT_TEXT = 40;
/** Words kept per command for finding similar ones. */
const MAX_WORDS = 40;
/** How alike two commands' words must be (shared over all) to share an estimate. */
const SIMILAR = 0.75;

/** A short hash of a script's text, in letters only (numbers in keys are folded to `#`). */
function textHash(text: string): string {
  return createHash('sha256')
    .update(text)
    .digest('hex')
    .slice(0, 12)
    .replace(/[0-9]/g, (d) => String.fromCharCode(103 + Number(d)));
}

type ScriptLang = 'js' | 'hash';

/** The language of a script from the program that runs it (`node -e`, `python3 - <<EOF`). */
function langBefore(text: string): ScriptLang {
  return /\b(?:node|deno|bun|tsx|ts-node)\b[^\n;|&]*$/.test(text.slice(-80)) ? 'js' : 'hash';
}

/**
 * A script's code without what doesn't change how long it runs: comments, blank lines, spacing,
 * numbers and long strings (an edit's words). Short strings (paths, arguments) stay.
 */
export function scriptCore(code: string, lang: ScriptLang): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const c = code[i]!;
    const lineComment = lang === 'js' ? c === '/' && code[i + 1] === '/' : c === '#' && (i === 0 || /\s/.test(code[i - 1]!));
    if (lineComment) {
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (lang === 'js' && c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'" || (lang === 'js' && c === '`')) {
      const fence = lang === 'hash' && code.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + fence.length;
      while (j < code.length && !code.startsWith(fence, j)) j += code[j] === '\\' ? 2 : 1;
      const inner = code.slice(i + fence.length, j);
      out += inner.length > SCRIPT_TEXT ? `${fence}${fence}` : `${fence}${inner}${fence}`;
      i = j + fence.length;
      continue;
    }
    out += c;
    i++;
  }
  return out
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Scripts seen while shaping a command: hash → the words of its code (for finding similar ones). */
type ScriptWords = Map<string, readonly string[]>;

/** A script as `script:<hash>` of its code, its words noted for similarity. */
function scriptToken(code: string, lang: ScriptLang, words: ScriptWords): string {
  const core = scriptCore(code, lang);
  const hash = textHash(core);
  words.set(hash, [...new Set(core.replace(/(['"`])\1/g, ' ').match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? [])]);
  return `script:${hash}`;
}

/**
 * Heredoc bodies (`python3 - <<'EOF' … EOF`) as a hash of their code: the same script run again,
 * even with other comments or words in it, is the same command.
 */
function hashHeredocs(raw: string, words: ScriptWords): string {
  return raw.replace(/<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\3[ \t]*(?=\n|$)|$)/g, (_m, _dash: string, _q: string, _tag: string, rest: string, body: string, at: number) => `<<${scriptToken(body, langBefore(raw.slice(0, at)), words)}${rest}`);
}

/** The words of a command's key (and of the scripts in it), for comparing it with others. */
function keyWords(key: string, scripts?: ScriptWords): readonly string[] {
  const words = new Set<string>();
  const plain = key.replace(/script:([a-z]{12})/g, (_m, hash: string) => {
    // Without the script's words (a key read back from disk), its hash stands for it.
    const known = scripts?.get(hash);
    for (const w of known ?? [`script:${hash}`]) words.add(w);
    return ' ';
  });
  for (const w of plain.split(/[\s/=:,.'"()[\]{}<>|&;$@-]+/)) if (w && w !== '#') words.add(w);
  return [...words].slice(0, MAX_WORDS);
}

/** Shared words over all words. */
function likeness(a: readonly string[], b: ReadonlySet<string>): number {
  if (!a.length || !b.size) return 0;
  let shared = 0;
  for (const w of new Set(a)) if (b.has(w)) shared++;
  return shared / (new Set(a).size + b.size - shared);
}

// ---- One work, many names ----

/** A package runner in front of a tool (`npx vitest`, `pnpm exec tsc`): the tool is what runs. */
const RUNNER = /^(\s*\(*\s*)(?:npx(?:\s+--(?:no|yes))?|pnpm exec|bunx)\s+(?=[a-z@])/;
/** `npm test`, `npm run typecheck`: an npm script by name, with what follows `--`. */
const NPM_SCRIPT = /^(\s*\(*\s*)npm\s+(?:(?:run|run-script)\s+(?:(?:-s|--silent)\s+)?([\w:.-]+)|(test|t))(?:\s+--)?(?=\s|$)(.*)$/s;
/** A script simple enough to stand for its npm name: one command, no chaining, pipes, variables or quotes. */
const SIMPLE_SCRIPT = /^[\w@./:=,+-]+(?: [\w@./:=,+-]+)*$/;

/** package.json scripts by file, with the time the file changed (read again when it changes). */
const scriptCache = new Map<string, { readonly mtimeMs: number; readonly scripts: Readonly<Record<string, string>> }>();

/** The scripts in a folder's package.json (none when there is no such file or it can't be read). */
function npmScripts(dir: string): Readonly<Record<string, string>> {
  const file = path.join(dir, 'package.json');
  try {
    const { mtimeMs } = statSync(file);
    const hit = scriptCache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.scripts;
    const raw = (JSON.parse(readFileSync(file, 'utf8')) as { scripts?: unknown }).scripts;
    const scripts = raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
    if (scriptCache.size > 50) scriptCache.delete(scriptCache.keys().next().value!);
    scriptCache.set(file, { mtimeMs, scripts });
    return scripts;
  } catch {
    return {};
  }
}

/**
 * One step under the name of the work it does: `npx vitest run` is `vitest run`, and `npm test`
 * is `vitest run` when that is the project's test script. Scripts are read from `scriptsDir`
 * only (none: npm names stay as they are).
 */
function sameWork(step: string, scriptsDir: string | undefined): string {
  const named = scriptsDir ? NPM_SCRIPT.exec(step) : null;
  // `--prefix` and workspaces run another package.json's script.
  const elsewhere = named && /(?:^|\s)(?:--prefix|-C|-w|--workspaces?)(?:[\s=]|$)/.test(named[4] ?? '');
  const name = named && !elsewhere ? (named[2] ?? (named[3] === 't' ? 'test' : named[3]!)) : undefined;
  const all = name ? npmScripts(scriptsDir!) : {};
  // npm also runs `pre<name>` and `post<name>`: then the script is more than its command.
  const script = name && !all[`pre${name}`] && !all[`post${name}`] ? all[name]?.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, '') : undefined;
  const resolved = named && script && SIMPLE_SCRIPT.test(script) ? `${named[1]}${script}${named[4] ?? ''}` : step;
  return resolved.replace(RUNNER, '$1');
}

/** The program a key runs (`pnpm`, `python#`, `./verify.sh`). */
function programOf(key: string): string {
  return key.split(' ')[0] ?? '';
}

/** The shape of a command: its key, and the key of its one slow part when it chains quick steps around it. */
export interface CommandShape {
  readonly key: string;
  readonly slowPart?: string;
  /** The key of its work steps alone, when quick steps or edit scripts sit around two or more of them. */
  readonly work?: string;
  /** The keys of its parts that aren't quick steps (for an estimate when the whole was never seen). */
  readonly parts: readonly string[];
  /** The words of the key and of each part, for finding similar commands. */
  readonly words: Readonly<Record<string, readonly string[]>>;
  /** A loop that waits for something else: not timed. */
  readonly waits: boolean;
  /** What its plain `sleep N` steps wait in all (0: none). */
  readonly sleepMs: number;
  /** The kind of work it does (`group:e2e:1`), when every slow part is a known kind (groupOf). */
  readonly group?: string;
  /** The test files it runs, when its one work step is a Vitest or Playwright run in its own folder. */
  readonly test?: TestRun;
}

// ---- Kinds of work ----

/**
 * The kind of work one slow step does, by the tool it runs, with what changes its time much (how
 * many e2e specs, all tests or some). Commands of one kind take alike times on a quiet computer;
 * how busy the computer is changes them more (a 20 s spec takes 3 min next to ten other runs), so
 * a kind gives a range, never a bar (BLG-1449).
 */
function kindOf(part: string): string | undefined {
  const p = part.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, 'Q').replace(/^\(+|\)+$/g, '').trim();
  const e2e = /(?:\bnpm run (?:-s )?e[2#]e\b(?:\s+--)?|\bplaywright test\b)(.*)$/.exec(p);
  if (e2e) {
    const words = e2e[1]!.trim().split(/\s+/).filter(Boolean);
    let specs = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (w.startsWith('-')) {
        if (!w.includes('=') && /^(?:-g|--grep|--project|--reporter|--workers|--retries|-j)$/.test(w)) i++;
        continue;
      }
      specs++;
    }
    return `e2e:${specs === 0 ? 'all' : specs === 1 ? '1' : specs <= 3 ? '2-3' : '4+'}`;
  }
  const vitest = /\bvitest run\b(.*)$/.exec(p);
  if (vitest) return vitest[1]!.trim().split(/\s+/).some((w) => w && !w.startsWith('-')) ? 'vitest:some' : 'vitest:all';
  if (/^npm (?:run )?test\b/.test(p)) return 'vitest:all';
  if (/\btsc\b.*--noEmit|\bnpm run (?:-s )?typecheck\b/.test(p)) return 'typecheck';
  if (/^(?:npm ci|npm install|pnpm install|yarn install)\b/.test(p)) return 'install';
  if (/^cargo (?:build|check|test)\b/.test(p)) return 'cargo';
  return undefined;
}

/** How a kind reads in the chat: "e2e, 1 spec", "typecheck, then vitest on some files". */
export function groupWords(group: string): string {
  const one: Readonly<Record<string, string>> = {
    'e2e:1': 'e2e, 1 spec',
    'e2e:2-3': 'e2e, 2 to 3 specs',
    'e2e:4+': 'e2e, 4 specs or more',
    'e2e:all': 'all e2e tests',
    'vitest:some': 'vitest on some files',
    'vitest:all': 'all vitest tests',
    typecheck: 'typecheck',
    install: 'install',
    cargo: 'cargo',
  };
  return group
    .replace(/^group:/, '')
    .split('+')
    .map((k) => one[k] ?? k)
    .join(', then ');
}

/** The kind of a command's slow steps, or undefined when one of them is no known kind (it could be anything). */
function groupOf(steps: readonly string[]): string | undefined {
  const kinds: string[] = [];
  for (const step of steps) {
    // Steps that only move around or read output (`(cd packages/mac`, `grep -c failed log`) aren't work.
    const bare = step.replace(/^\(+\s*/, '');
    if (!bare || QUICK.test(bare) || FILTERS.test(bare)) continue;
    const kind = kindOf(step);
    if (!kind) return undefined;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  // In a set order: `vitest; typecheck` is the same work as `typecheck; vitest`.
  return kinds.length ? `group:${[...kinds].sort().join('+')}` : undefined;
}

/**
 * The command in the form runs of "the same command" share, or undefined when it isn't one to
 * time. Drops what changes from run to run but not what runs: `cd <dir> &&`, env assignments,
 * output redirection and filter pipes (`| tail -5`, `| grep …`), the worktree's and home's paths,
 * temp folders and numbers. Heredoc bodies and long quoted scripts become a hash of their text.
 */
export function commandKey(command: unknown, cwd?: string): string | undefined {
  return commandShape(command, cwd)?.key;
}

export function commandShape(command: unknown, cwd?: string): CommandShape | undefined {
  const raw = Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : '';
  if (!raw.trim()) return undefined;
  // Quoted strings are set aside first: their `|`, `;` and `>` aren't the shell's.
  const quoted: string[] = [];
  const scripts: ScriptWords = new Map();
  let text = hashHeredocs(raw, scripts)
    .replace(/\\\r?\n/g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (q, at: number, all: string) => `\u0000${quoted.push(q.length > LONG_QUOTE ? `'${scriptToken(q.slice(1, -1), langBefore(all.slice(0, at)), scripts)}'` : q) - 1}\u0000`);
  if (cwd) text = text.split(cwd).join('.');
  // npm scripts are read from the command's own folder: a `cd` elsewhere could point at another package.json.
  const scriptsDir = cwd && !/(?:^|[\s;&|(])(?:cd|pushd)\s+(?!\.(?:\s|;|&|$))/.test(text) ? cwd : undefined;
  text = text
    .replace(/(^|[;&|\n]\s*)cd\s+\S+\s*(&&|;)\s*/g, '$1')
    .replace(/(^|[;&|\n]\s*)((?:[A-Z_][A-Z0-9_]*=\S*\s+)+)/g, '$1')
    .replace(/(^|[;&|\n]\s*)timeout\s+\d+[smh]?\s+/g, '$1')
    .replace(/\d*>>?&?\s*(?:\/dev\/null|&?\d|\S+)/g, '')
    .replace(/<\s*\/dev\/null/g, '');
  // Filter pipes, from the end: what they keep of the output doesn't change how long it runs.
  const split = text.split(/(;|&&|\|\||\n)/).map((part) => {
    if (isSep(part)) return part;
    const pipes = part.split(/\|(?!\|)/);
    while (pipes.length > 1 && FILTERS.test(pipes[pipes.length - 1]!.trim())) pipes.pop();
    return sameWork(pipes.join('|'), scriptsDir);
  });
  const finish = (t: string): string => {
    let out = t.replace(/\u0000(\d+)\u0000/g, (_, i: string) => quoted[Number(i)] ?? '');
    const home = homedir();
    if (home && home.length > 1) out = out.split(home).join('~');
    if (cwd) out = out.split(cwd).join('.');
    out = out
      .replace(/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s"';|&]*/g, '<tmp>')
      .replace(/\.beluga\/scratch\/[^\s"';|&]*/g, '<scratch>')
      .replace(/\d+(?:\.\d+)?/g, '#')
      .replace(/\s+/g, ' ')
      .replace(/\s*(;|&&|\|\|)\s*$/g, '')
      .replace(/^\s*(;|&&|\|\|)\s*/g, '')
      .trim();
    return out.length <= MAX_KEY ? out : out.slice(0, MAX_KEY);
  };
  const key = finish(split.join(''));
  if (!key) return undefined;
  // The parts that do the work: not quick steps, and not inline scripts (an edit script around a
  // slow command is quick; when the script is the whole command, the whole key covers it).
  const parts = [...new Set(split.filter((p) => !isSep(p)).map(finish).filter(isWork))];
  const steps = split.filter((p) => !isSep(p));
  const waits = WAIT_LOOP.test(split.join(''));
  const sleepMs = waits ? 0 : steps.reduce((sum, p) => sum + sleepOf(p), 0);
  const slowPart = parts.length === 1 && parts[0] !== key ? parts[0] : undefined;
  const work = slowPart || parts.length < 2 ? undefined : workOf(split, finish);
  const workKey = work && work !== key ? work : undefined;
  const words = Object.fromEntries([key, ...parts, ...(workKey ? [workKey] : [])].map((k) => [k, keyWords(k, scripts)]));
  const group = waits ? undefined : groupOf(parts.length ? parts : QUICK.test(key) ? [] : [key]);
  // Test files are read with numbers and quotes as typed (`e2e/a.spec.ts`, not the key's `e#e`).
  const workSteps = steps.filter((p) => isWork(finish(p)));
  const test = scriptsDir && !waits && workSteps.length === 1 ? testRunOf(workSteps[0]!.replace(/\u0000(\d+)\u0000/g, (_, i: string) => quoted[Number(i)] ?? '')) : undefined;
  return { key, parts: parts.filter((p) => p !== key), words, waits, sleepMs, ...(slowPart ? { slowPart } : {}), ...(workKey ? { work: workKey } : {}), ...(group ? { group } : {}), ...(test ? { test } : {}) };
}

/** A shell separator between steps. */
function isSep(token: string): boolean {
  return /^(;|&&|\|\||\n)$/.test(token);
}

/** A step that does the work: not a quick step, not an inline (edit) script, not a loop or if keyword. */
function isWork(step: string): boolean {
  return !!step && !QUICK.test(step) && !/<<script:|'script:/.test(step) && !/^(?:do|done|then|fi|else|esac)\b/.test(step);
}

/**
 * A chain with only its work steps and the folder changes they depend on, each with the separator
 * before it: `<edit script>; git add a; npm run typecheck && (cd mac && tsc` is `tsc --noEmit && (cd mac && tsc`.
 */
function workOf(split: readonly string[], finish: (t: string) => string): string | undefined {
  const kept: string[] = [];
  let sep = '';
  for (const token of split) {
    if (isSep(token)) {
      sep = token;
      continue;
    }
    const step = finish(token);
    const bare = step.replace(/^\(+\s*/, '');
    if (CD.test(step) || (isWork(step) && !FILTERS.test(bare))) kept.push(kept.length ? `${sep === '\n' ? ';' : sep} ${token}` : token);
  }
  // A folder change with no work after it says nothing.
  while (kept.length && CD.test(finish(kept.at(-1)!).replace(/^(;|&&|\|\|)\s*/, ''))) kept.pop();
  return kept.length ? finish(kept.join('')) : undefined;
}

/** The project a folder belongs to: a worktree's main checkout, else the git root, else the folder. */
export function projectOf(cwd: string): string {
  let dir = path.resolve(cwd);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) return dir;
      // A worktree: ".git" names its folder inside the main checkout's .git (…/.git/worktrees/<name>).
      const to = /gitdir:\s*(.+)/.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
      const at = to ? /^(.*?)[\\/]\.git[\\/]worktrees[\\/]/.exec(path.resolve(dir, to)) : null;
      return at?.[1] ?? dir;
    } catch {
      const up = path.dirname(dir);
      if (up === dir) return path.resolve(cwd);
      dir = up;
    }
  }
}

// ---- The rules ----

/** What the recent runs say this command takes, or undefined when they don't say enough. */
export function estimateOf(samples: readonly Sample[], now: number): CommandEstimate | undefined {
  const last = samples.at(-1);
  if (!last || now - last.at > FORGET_AFTER_MS) return undefined;
  const recent = samples.slice(-MAX_SAMPLES);
  const times = recent.map((x) => x.ms).sort((a, b) => a - b);
  const mid = times.length >> 1;
  const ms = Math.round(times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2);
  if (ms < SHOW_MIN_MS) return undefined;
  const low = times[0]!;
  const high = times[times.length - 1]!;
  if (times.length >= 3 && high > low * MAX_SPREAD) return undefined;
  return { ms, runs: recent.length, lowMs: low, highMs: high };
}

/**
 * The samples after one more run: kept when it's slow enough to count. A kind of work (`drift`
 * false) keeps its spread: its runs differ by nature, not because the command changed.
 */
export function withRun(samples: readonly Sample[], ms: number, at: number, drift = true): readonly Sample[] | undefined {
  const known = samples.length > 0;
  if (ms < (known ? SAMPLE_MIN_MS : TRACK_MIN_MS)) return undefined;
  const last = samples.at(-1);
  const kept = last && at - last.at > FORGET_AFTER_MS ? [] : samples;
  const next = [...kept, { at, ms: Math.round(ms) }];
  return (drift ? withoutDrift(next) : next).slice(-MAX_SAMPLES);
}

/** The runs without the older ones the two newest (when they agree) show to be from before a change. */
function withoutDrift(samples: readonly Sample[]): readonly Sample[] {
  if (samples.length < 3) return samples;
  const a = samples.at(-1)!.ms;
  const b = samples.at(-2)!.ms;
  if (Math.max(a, b) > Math.min(a, b) * DRIFT) return samples;
  const mid = (a + b) / 2;
  const far = (x: Sample): boolean => x.ms > mid * DRIFT || x.ms * DRIFT < mid;
  return [...samples.slice(0, -2).filter((x) => !far(x)), ...samples.slice(-2)];
}

/** A finished Bash step whose time says how long the command takes (not stopped, not timed out, not in the background). */
export function timedRun(record: StepRecord): boolean {
  if (record.tool !== 'Bash' || record.status === 'running' || record.durationMs === undefined) return false;
  if (record.input?.run_in_background === true) return false;
  const out = record.output ?? '';
  if (record.isError && /Stopped before it finished|timed out|Interrupted|aborted/i.test(out.slice(0, 400))) return false;
  return true;
}

// ---- The store ----

export interface CommandTimesOptions {
  /** Where the times are kept (none: in memory only). */
  readonly file?: string;
  readonly now?: () => number;
}

export class CommandTimes {
  private book: Book;
  private readonly now: () => number;
  private timer?: NodeJS.Timeout;
  /** Folder → project, worked out once. */
  private readonly projects = new Map<string, string>();
  /** Running steps looked up (by step id): the estimate they got, or null for none, so each is looked up once. */
  private readonly given = new Map<string, CommandEstimate | null>();

  constructor(private readonly opts: CommandTimesOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.book = this.load();
  }

  /**
   * A step on its way to the chat: a running Bash step gets the usual time of its command (when
   * there is one), and a finished one is remembered. Returns the step to keep.
   */
  observe(record: StepRecord, cwd: string | undefined): StepRecord {
    if (record.tool !== 'Bash' || !cwd || record.input?.run_in_background === true) return record;
    if (record.status === 'running') {
      let estimate = this.given.get(record.id);
      if (estimate === undefined) {
        estimate = this.estimate(cwd, record.input?.command) ?? null;
        this.given.set(record.id, estimate);
        if (this.given.size > 200) this.given.delete(this.given.keys().next().value!);
      }
      return estimate ? { ...record, estimate } : record;
    }
    const estimate = this.given.get(record.id);
    this.given.delete(record.id);
    if (timedRun(record)) this.record(cwd, record.input?.command, record.durationMs!, record.output);
    return estimate ? { ...record, estimate } : record;
  }

  /**
   * The usual time of this command, or of a very similar one. When it was never seen whole, the
   * sum of its parts' usual times (`<edit script>; build; verify.sh` takes what build and verify take).
   */
  estimate(cwd: string, command: unknown): CommandEstimate | undefined {
    const shape = commandShape(command, cwd);
    if (!shape || shape.waits) return undefined;
    const commands = this.book[this.projectFor(cwd)]?.commands ?? {};
    const now = this.now();
    const of = (key: string): CommandEstimate | undefined => exactOrSimilar(commands, key, shape.words[key] ?? [], now);
    const files = (): CommandEstimate | undefined => testFilesEstimate(this.book[this.projectFor(cwd)]?.files, shape.test);
    return withSleep(of(shape.key) ?? (shape.work ? of(shape.work) : undefined) ?? sumOf(shape.parts.map(of).filter((e): e is CommandEstimate => !!e)) ?? files() ?? groupEstimate(commands, shape.group, now), shape.sleepMs);
  }

  /**
   * One run: kept under the command, and under its one slow part when quick steps were around it.
   * In a chain where every part but one has a usual time, what's left is that part's time. A test
   * run whose output lists every file also teaches each file's time (any run, quick ones too).
   */
  record(cwd: string, command: unknown, totalMs: number, output?: string): void {
    const shape = commandShape(command, cwd);
    if (!shape || shape.waits) return;
    // What the command did besides sleeping: the sleep is added back, exactly, to the next estimate.
    const ms = Math.max(0, totalMs - shape.sleepMs);
    const project = this.projectFor(cwd);
    const now = this.now();
    const old = this.book[project];
    // Quick steps around the slow part or parts (`<edit script>; tests`): kept under those only. The
    // whole chain is a one-off, and its estimate comes from them anyway.
    const runs: Array<readonly [string, number]> = [[shape.slowPart ?? shape.work ?? shape.key, ms]];
    if (!shape.slowPart && old && shape.parts.length > 1) {
      const known = shape.parts.map((p) => old.commands[p] && estimateOf(old.commands[p]!.samples, now));
      const unknown = shape.parts.filter((_, i) => !known[i]);
      if (unknown.length === 1) runs.push([unknown[0]!, ms - known.reduce((sum, e) => sum + (e?.ms ?? 0), 0)]);
    }
    const updates: Record<string, Entry> = {};
    for (const [key, time] of runs) {
      const samples = withRun(old?.commands[key]?.samples ?? [], time, now);
      if (samples) updates[key] = { samples, words: shape.words[key] ?? keyWords(key) };
    }
    // Its kind too: the range a command never seen whole gets (groupEstimate).
    if (shape.group) {
      const samples = withRun(old?.commands[shape.group]?.samples ?? [], ms, now, false);
      if (samples) updates[shape.group] = { samples };
    }
    const perFile = shape.test && output ? fileTimesOf(shape.test.runner, output) : undefined;
    const files = perFile ? withFileRun(old?.files ?? {}, shape.test!.runner, perFile, ms, now, shape.test!.filters.length === 0) : old?.files;
    if (!Object.keys(updates).length && files === old?.files) return;
    this.book = trimBook({ ...this.book, [project]: { usedAt: now, commands: { ...old?.commands, ...updates }, ...(files ? { files } : {}) } }, now);
    this.saveSoon();
  }

  /** Write now (Beluga is quitting). */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.save();
  }

  private projectFor(cwd: string): string {
    let p = this.projects.get(cwd);
    if (!p) {
      p = projectOf(cwd);
      this.projects.set(cwd, p);
    }
    return p;
  }

  private load(): Book {
    const file = this.opts.file;
    if (!file || !existsSync(file)) return {};
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { projects?: unknown };
      return data && typeof data.projects === 'object' && data.projects ? trimBook(cleanBook(data.projects as Record<string, unknown>), this.now()) : {};
    } catch {
      return {};
    }
  }

  private saveSoon(): void {
    if (!this.opts.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, SAVE_DELAY_MS);
    this.timer.unref?.();
  }

  private save(): void {
    const file = this.opts.file;
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, projects: this.book }), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {
      // Times are a nicety: a full disk must not stop Claude.
    }
  }
}

/**
 * The usual time of this command; else of the most alike command that runs the same program,
 * when they share most of their words (`vitest run a.test.ts` and `b.test.ts` don't: too few words).
 */
function exactOrSimilar(commands: Readonly<Record<string, Entry>>, key: string, words: readonly string[], now: number): CommandEstimate | undefined {
  const exact = commands[key];
  if (exact) return estimateOf(exact.samples, now);
  const mine = new Set(words);
  const program = programOf(key);
  let best: { readonly score: number; readonly at: number; readonly estimate: CommandEstimate } | undefined;
  for (const [other, entry] of Object.entries(commands)) {
    if (programOf(other) !== program || other.startsWith('group:')) continue;
    const score = likeness(entry.words ?? keyWords(other), mine);
    if (score < SIMILAR || (best && score < best.score)) continue;
    const at = entry.samples.at(-1)?.at ?? 0;
    if (best && score === best.score && at <= best.at) continue;
    const estimate = estimateOf(entry.samples, now);
    if (estimate) best = { score, at, estimate };
  }
  return best?.estimate;
}

/** Runs of a kind needed before it gives a range: one or two say little about a whole kind. */
const GROUP_MIN_RUNS = 3;

/** The range a kind of work usually takes here (low to high of its recent runs), when its runs agree enough. */
function groupEstimate(commands: Readonly<Record<string, Entry>>, group: string | undefined, now: number): CommandEstimate | undefined {
  const entry = group ? commands[group] : undefined;
  if (!group || !entry || entry.samples.length < GROUP_MIN_RUNS) return undefined;
  const estimate = estimateOf(entry.samples, now);
  return estimate ? { ...estimate, group: groupWords(group) } : undefined;
}

/** A run of some test files: the sum of their usual times, as a range (files run side by side, so it moves). */
function testFilesEstimate(files: FileTimes | undefined, test: TestRun | undefined): CommandEstimate | undefined {
  const est = files && test ? filesEstimate(files, test) : undefined;
  if (!est || est.ms < SHOW_MIN_MS) return undefined;
  return { ms: est.ms, runs: est.runs, lowMs: est.lowMs, highMs: est.highMs, files: est.files };
}

/** An estimate with a known sleep added; a sleep alone is an estimate once it is long enough to show. */
function withSleep(rest: CommandEstimate | undefined, sleepMs: number): CommandEstimate | undefined {
  if (!sleepMs) return rest;
  if (rest) return { ...rest, ms: rest.ms + sleepMs, lowMs: rest.lowMs + sleepMs, highMs: rest.highMs + sleepMs, sleepMs };
  return sleepMs >= SHOW_MIN_MS ? { ms: sleepMs, runs: 0, lowMs: sleepMs, highMs: sleepMs, sleepMs } : undefined;
}

/** Parts run one after another: their times add up. */
function sumOf(parts: readonly CommandEstimate[]): CommandEstimate | undefined {
  if (!parts.length) return undefined;
  if (parts.length === 1) return parts[0];
  return parts.reduce((a, b) => ({ ms: a.ms + b.ms, runs: Math.min(a.runs, b.runs), lowMs: a.lowMs + b.lowMs, highMs: a.highMs + b.highMs }));
}

/** When a command last ran. */
const lastAt = (e: Entry): number => e.samples.at(-1)?.at ?? 0;

/** Whether a command is still worth keeping: run recently enough (sooner gone when it ran only once). */
function alive(e: Entry, now: number): boolean {
  return now - lastAt(e) <= (e.samples.length > 1 ? FORGET_AFTER_MS : FORGET_ONE_RUN_AFTER_MS);
}

/** Which commands stay first when there are too many: those run more than once, then the most recent. */
const keepRank = (e: Entry): number => (e.samples.length > 1 ? 1e15 : 0) + lastAt(e);

/**
 * The book within its limits: forgotten commands out, at most MAX_COMMANDS per project and
 * MAX_TOTAL in all (one-off commands go first, the oldest of them first), at most MAX_PROJECTS.
 */
export function trimBook(book: Book, now: number): Book {
  const projects = lastN(book, MAX_PROJECTS, (p) => p.usedAt);
  const perProject = Object.entries(projects).map(([name, p]) => {
    const live = Object.fromEntries(Object.entries(p.commands).filter(([, e]) => alive(e, now)));
    return [name, p, lastN(live, MAX_COMMANDS, keepRank)] as const;
  });
  const all = perProject.flatMap(([name, , commands]) => Object.entries(commands).map(([key, e]) => ({ id: `${name}\u0000${key}`, e })));
  const kept = new Set(all.sort((a, b) => keepRank(b.e) - keepRank(a.e)).slice(0, MAX_TOTAL).map((x) => x.id));
  return Object.fromEntries(
    perProject
      .map(([name, p, commands]) => {
        const files = p.files ? trimFiles(p.files, now - FORGET_AFTER_MS) : {};
        const keptCommands = Object.fromEntries(Object.entries(commands).filter(([key]) => kept.has(`${name}\u0000${key}`)));
        return [name, { usedAt: p.usedAt, commands: keptCommands, ...(Object.keys(files).length ? { files } : {}) }] as const;
      })
      .filter(([, p]) => Object.keys(p.commands).length > 0 || p.files),
  );
}

/** The `n` entries with the highest `rank`. */
function lastN<T>(all: Readonly<Record<string, T>>, n: number, rank: (v: T) => number): Readonly<Record<string, T>> {
  const keys = Object.keys(all);
  if (keys.length <= n) return all;
  return Object.fromEntries(
    Object.entries(all)
      .sort((a, b) => rank(b[1]) - rank(a[1]))
      .slice(0, n),
  );
}

/** A book read from disk, with anything malformed left out. */
function cleanBook(raw: Readonly<Record<string, unknown>>): Book {
  const out: Record<string, Project> = {};
  for (const [project, p] of Object.entries(raw)) {
    const v = p as { usedAt?: unknown; commands?: unknown; files?: unknown };
    if (!v || typeof v.usedAt !== 'number' || !v.commands || typeof v.commands !== 'object') continue;
    const commands: Record<string, Entry> = {};
    for (const [key, e] of Object.entries(v.commands as Record<string, unknown>)) {
      // Kept before sleeps were taken out (and wait loops left out): their times include the waits.
      if (/\bsleep\b|(?:^|[;&|(]\s*)until\s/.test(key)) continue;
      const samples = (e as { samples?: unknown })?.samples;
      if (!Array.isArray(samples)) continue;
      const ok = samples.filter((x): x is Sample => typeof x?.at === 'number' && typeof x?.ms === 'number' && x.ms >= 0).slice(-MAX_SAMPLES);
      const words = (e as { words?: unknown })?.words;
      const okWords = Array.isArray(words) ? words.filter((w): w is string => typeof w === 'string').slice(0, MAX_WORDS) : undefined;
      if (ok.length) commands[key] = okWords?.length ? { samples: ok, words: okWords } : { samples: ok };
    }
    const files = cleanFiles(v.files);
    out[project] = { usedAt: v.usedAt, commands, ...(Object.keys(files).length ? { files } : {}) };
  }
  return out;
}
