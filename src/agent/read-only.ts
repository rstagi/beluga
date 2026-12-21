/**
 * Shell commands that only look: what Claude may run in a project's main folder, where nothing
 * may change (work happens in worktrees). Deliberately conservative: anything not clearly
 * read-only (redirects into files, command substitution, unknown programs, flags that write or
 * run other programs) counts as a change. Browser-safe: no Node imports.
 */

/** Programs that never write, with flags that would make them write or run something else. */
const PROGRAMS: Readonly<Record<string, readonly string[]>> = {
  ls: [],
  cat: [],
  head: [],
  tail: [],
  wc: [],
  pwd: [],
  echo: [],
  printf: [],
  true: [],
  file: [],
  stat: [],
  du: [],
  df: [],
  which: [],
  type: [],
  tree: ['-o'],
  grep: [],
  egrep: [],
  fgrep: [],
  rg: ['--pre'],
  find: ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'],
  sort: ['-o', '--output'],
  cut: [],
  tr: [],
  nl: [],
  column: [],
  jq: [],
  diff: [],
  basename: [],
  dirname: [],
  realpath: [],
  readlink: [],
  date: [],
  cd: [],
};

/** git subcommands that only read (some only in a listing form, checked below). */
const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'grep', 'shortlog', 'describe', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'ls-remote',
  'cat-file', 'merge-base', 'name-rev', 'for-each-ref', 'show-ref', 'count-objects', 'check-ignore', 'whatchanged', 'version', 'help',
  'branch', 'tag', 'remote', 'config', 'stash', 'worktree', 'reflog',
]);

/** Flags that make `git branch` list rather than create, rename or delete. */
const BRANCH_LIST = /^(-a|-r|-l|-v|-vv|--all|--remotes|--list|--verbose|--show-current|--no-color|--color(=.*)?|--sort=.*|--format=.*|--contains|--no-contains|--merged|--no-merged|--points-at|--column|--no-column|--abbrev=.*)$/;

/** Split a command line into its simple commands (on |, ||, &&, ;, & and newlines), keeping quotes intact. */
export function segments(command: string): string[] | undefined {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      if (ch === '\\' && quote === '"') {
        cur += ch + (command[++i] ?? '');
        continue;
      }
      cur += ch;
      continue;
    }
    // Outside quotes a backslash makes the next character plain (\' is not a quote, \; not a separator).
    if (ch === '\\') {
      cur += ch + (command[++i] ?? '');
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '|' || ch === ';' || ch === '&' || ch === '\n') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (quote) return undefined;
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The words of one simple command (quotes removed). */
export function words(segment: string): string[] {
  return (segment.match(/'[^']*'|"(?:\\.|[^"\\])*"|[^\s]+/g) ?? []).map((w) => w.replace(/^'(.*)'$/s, '$1').replace(/^"(.*)"$/s, '$1'));
}

/** Output redirection that only goes to the terminal or nowhere (2>&1, >/dev/null). */
export const HARMLESS_REDIRECT = /\d?>&\d|\d?>\s*\/dev\/null/g;

function gitReads(args: readonly string[]): boolean {
  let i = 0;
  // Global options before the subcommand: only the harmless ones.
  while (i < args.length && args[i]!.startsWith('-')) {
    const a = args[i]!;
    if (a === '--no-pager' || a === '-P' || a === '--no-optional-locks') i++;
    else if (a === '-C') i += 2;
    else return false;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub || !GIT_READ.has(sub)) return false;
  // --output writes a file; grep -O opens a pager program.
  if (rest.some((a) => a.startsWith('--output') || a === '-O' || a.startsWith('--open-files-in-pager'))) return false;
  const positional = rest.filter((a) => !a.startsWith('-'));
  switch (sub) {
    case 'branch':
      // Listing, optionally with a pattern after --list / -l.
      return rest.every((a) => !a.startsWith('-') || BRANCH_LIST.test(a)) && (positional.length === 0 || rest.includes('--list') || rest.includes('-l'));
    case 'tag':
      return rest.length === 0 || rest.includes('-l') || rest.includes('--list');
    case 'remote':
      return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose') || rest[0] === 'show' || rest[0] === 'get-url';
    case 'config':
      return rest.some((a) => ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(a)) && !rest.some((a) => ['--add', '--unset', '--unset-all', '--replace-all', '--rename-section', '--remove-section', '-e', '--edit'].includes(a));
    case 'stash':
      return rest[0] === 'list' || rest[0] === 'show';
    case 'worktree':
      return rest[0] === 'list';
    case 'reflog':
      return rest.length === 0 || rest[0] === 'show' || rest[0]!.startsWith('-');
    default:
      return true;
  }
}

function npmReads(args: readonly string[]): boolean {
  return ['ls', 'list', 'view', 'info', 'outdated', 'why', 'explain', '--version', '-v'].includes(args[0] ?? '');
}

/**
 * Environment settings a read-only command may lead with (they only change how it prints). Others
 * can run programs (GIT_EXTERNAL_DIFF, GIT_SSH_COMMAND, PATH…), and a bare `PATH=…` would last
 * for the commands after it.
 */
const SAFE_ENV = /^(GIT_PAGER|PAGER|LESS|LANG|LC_ALL|LC_CTYPE|TERM|NO_COLOR|COLUMNS|TZ)=[\w.:/=-]*$/;

/** A line or a range of lines: `12`, `$`, `/pattern/`, `12,40`, `/a/,/b/`. */
const SED_ADDRESS = String.raw`(\d+|\$|/(?:\\.|[^/\\])*/)`;
/** Scripts that only print or stop: `12,40p`, `/x/p`, `5q`, `=` (sed's `w`, `e`, `r` and `s///w` write or run things). */
const SED_PRINT = new RegExp(String.raw`^(${SED_ADDRESS}(,${SED_ADDRESS})?)?\s*[pq=]$`);

/** `sed` that only prints (`sed -n '12,40p' file`): never in place, and only print scripts. */
function sedPrints(args: readonly string[]): boolean {
  let script = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-n' || a === '--quiet' || a === '--silent' || a === '-E' || a === '-r' || a === '--regexp-extended') continue;
    if (a === '-e' || a === '--expression') {
      const next = args[++i];
      if (next === undefined || !SED_PRINT.test(next)) return false;
      script = true;
      continue;
    }
    // -i, -f (a script file), -s… anything else isn't plainly a read.
    if (a.startsWith('-')) return false;
    // The first word that isn't a flag is the script (when -e gave none); the rest are files.
    if (!script) {
      if (!SED_PRINT.test(a)) return false;
      script = true;
    }
  }
  return script;
}

const CM_READS = new Set(['status', 'log', 'find', 'cat', 'history', 'ls', 'wi', 'workspaceinfo', 'getstatus', 'version']);

function simpleReads(segment: string): boolean {
  const all = words(segment);
  const start = all.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  // A bare assignment changes the shell for what follows: not a read.
  if (start < 0) return false;
  if (!all.slice(0, start).every((w) => SAFE_ENV.test(w))) return false;
  const [program, ...args] = all.slice(start);
  if (!program) return true;
  if (program === 'git') return gitReads(args);
  // Plastic's cm, only what looks (never diff: with two revisions it opens a window).
  if (program === 'cm') return CM_READS.has(args[0] ?? '') && !args.some((a) => a.startsWith('--file') || a.startsWith('--download'));
  if (program === 'npm' || program === 'pnpm' || program === 'yarn') return npmReads(args);
  if (program === 'node' || program === 'python3' || program === 'python') return args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === '-V');
  if (program === 'sed') return sedPrints(args);
  // The variables' names and values, printed (with a program after it, env would run that).
  if (program === 'env') return args.every((a) => a === '-0' || a === '--null');
  if (program === 'printenv') return args.every((a) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(a) || a === '-0' || a === '--null');
  const banned = PROGRAMS[program];
  if (!banned) return false;
  return !args.some((a) => banned.some((b) => a === b || a.startsWith(`${b}=`)));
}

/** True when running `command` can't change anything (files, git, processes). */
export function isReadOnlyCommand(command: string): boolean {
  const text = command.trim();
  if (!text) return false;
  // Command and process substitution run commands we can't see; here-docs and redirects write.
  if (/\$\(|`|<\(|>\(|<</.test(text)) return false;
  if (text.replace(HARMLESS_REDIRECT, '').includes('>')) return false;
  const parts = segments(text.replace(HARMLESS_REDIRECT, ''));
  if (!parts?.length) return false;
  return parts.every(simpleReads);
}
