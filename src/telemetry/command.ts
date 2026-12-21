/**
 * Which command a shell line is about, for a Bash span's name and attributes ("Bash:git", subcommand
 * "commit"). Worked out on this computer from the command's text; only program names and the
 * subcommands of a few known tools come out, never arguments, paths or values.
 *
 * The rule: split on `&&`, `||`, `;` and new lines; drop setup segments (cd, export, source, bare
 * VAR= assignments); a pipeline is its first command; wrappers (timeout, env, xargs, npx, bunx,
 * uv run, sudo…) are unwrapped; the last meaningful segment names the line. Shell keywords (do,
 * done, then, fi, a `for` or `case` header, a case's pattern) are never a command: a loop is what
 * runs in it.
 *
 * A line that waits on purpose (a `sleep` of WAIT_SECONDS or more or of a length it can't read
 * like `sleep $n`, or any sleep in a loop) is named
 * `sleep`, unless one of its commands tests, commits or opens a pull request: polling like
 * `sleep 60; gh run view` spends its time in the sleep, and naming it by the check made a quick
 * command look hung (Ratel B4). Every command it ran is still in `commands`.
 */

export interface CommandFacts {
  /** The program the line is about: "git", "npm", "vitest". "other" when it isn't a plain name. */
  readonly command: string;
  /** Its subcommand, for tools that have them: "commit", "pr create", "run build". */
  readonly subcommand?: string;
  /** Every command of the line, in order (each pipeline stage of each segment), at most MAX_COMMANDS. */
  readonly commands: readonly string[];
  /** How many segments the line has (split on `&&`, `||`, `;` and new lines). */
  readonly segments: number;
  /** What the line did that matters afterwards, each once: a commit, a pull request opened, a test run. */
  readonly effects?: readonly CommandEffect[];
}

export type CommandEffect = 'commit' | 'pr_open' | 'test';

/** A line longer than this is cut before it is read. */
const MAX_LINE = 20_000;
const MAX_COMMANDS = 20;

/** Segments that only prepare the shell. */
const SETUP = new Set(['cd', 'pushd', 'popd', 'export', 'source', '.', 'set', 'unset']);
/** Commands that say little about what a line did, when another command is there. */
const TRIVIAL = new Set(['echo', 'printf', 'true', 'false', ':', 'sleep', 'wait']);
/** Keywords that open a command list: what follows them in the stage is the command. */
const OPENERS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '!']);
/** A stage that is only syntax: a loop's or a case's header, a function, or what closes a block. */
const SYNTAX = new Set(['for', 'select', 'case', 'function', 'in', 'fi', 'done', 'esac', '}']);
/** What ends a block: a pipe after one filters the block's output. */
const BLOCK_ENDS = new Set(['}', 'done', 'fi', 'esac']);
/** Loops: a sleep in one is a poll. */
const LOOPS = new Set(['while', 'until', 'for']);
/** A sleep this long (in seconds) or longer is a wait on purpose, not a pause before the next step. */
const WAIT_SECONDS = 5;
const SLEEP_ARG = /^(\d+(?:\.\d+)?)([smhd]?)$/;
const UNIT_SECONDS: Readonly<Record<string, number>> = { '': 1, s: 1, m: 60, h: 3600, d: 86_400 };
/** Programs that run another program: the flags of each that take a value. */
const WRAPPERS: Readonly<Record<string, ReadonlySet<string>>> = {
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  xargs: new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a']),
  npx: new Set(['-p', '--package', '-c', '--call']),
  bunx: new Set(['-p', '--package']),
  sudo: new Set(['-u', '-g', '-C', '-p']),
  nice: new Set(['-n']),
  nohup: new Set(),
  time: new Set(),
  command: new Set(),
  exec: new Set(),
};
/** `uv run`'s flags that take a value. */
const UV_RUN = new Set(['--with', '--with-requirements', '--python', '-p', '--project', '--directory', '--env-file', '--group', '--extra']);
/** Tools whose first word after the name says what they do: the flags of each that take a value. */
const SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  git: new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']),
  gh: new Set(['-R', '--repo']),
  npm: new Set(['--prefix', '-w', '--workspace', '-C']),
  pnpm: new Set(['--filter', '-F', '-C', '--dir']),
  yarn: new Set(['--cwd']),
  bun: new Set(['--cwd']),
  docker: new Set(['-H', '--host', '--context', '-c', '--config']),
  kubectl: new Set(['-n', '--namespace', '--context', '--kubeconfig']),
  cargo: new Set(['--manifest-path']),
  go: new Set(),
  brew: new Set(),
  pip: new Set(),
  pip3: new Set(),
  uv: new Set(),
  make: new Set(['-C', '-f', '-j']),
  terraform: new Set(['-chdir']),
  helm: new Set(['-n', '--namespace', '--kube-context']),
  cm: new Set(),
};
/** Subcommands that are a group: the word after them is kept too ("pr create", "run build", "compose up"). */
const GROUPS: Readonly<Record<string, ReadonlySet<string>>> = {
  gh: new Set(['pr', 'issue', 'repo', 'run', 'workflow', 'release', 'gist', 'secret', 'variable', 'label', 'project', 'cache', 'auth', 'extension', 'search', 'ruleset']),
  npm: new Set(['run', 'run-script']),
  pnpm: new Set(['run']),
  yarn: new Set(['run']),
  bun: new Set(['run']),
  docker: new Set(['compose', 'buildx', 'image', 'container', 'volume', 'network', 'system']),
};

/** Programs that run tests whatever comes after them. */
const TEST_RUNNERS = new Set(['vitest', 'jest', 'pytest', 'playwright', 'mocha', 'rspec', 'phpunit', 'ava', 'tox', 'nox']);
/** Tools whose `test` subcommand runs tests (`npm test`, `npm run test:unit`, `cargo test`, `make test`). */
const TEST_TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'make', 'deno', 'dotnet', 'gradle', 'mvn']);
const TEST_SUBCOMMAND = /^(?:run(?:-script)? )?test(?:[:._-][\w:.-]*)?$/;

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PROGRAM = /^[A-Za-z0-9_][A-Za-z0-9_.+@-]{0,39}$/;
const SUBCOMMAND = /^[A-Za-z][A-Za-z0-9:_.-]{0,23}$/;

export function commandFacts(line: string): CommandFacts | undefined {
  const raw = segmentsOf(line.slice(0, MAX_LINE));
  const loop = raw.some((stages) => LOOPS.has(stages[0]?.[0] ?? ''));
  const all = raw.map((stages) => stages.map(commandOf).filter((c): c is Named => c !== undefined));
  const segments = all.filter((s) => s.length);
  if (!segments.length) return undefined;
  // `{ npm test; } | tail`, `done | sort`: what follows a block's end only filters its output.
  const named = all.filter((s, i) => s.length && !BLOCK_ENDS.has(raw[i]![0]![0]!));
  const firsts = (named.length ? named : segments).map((s) => s[0]!);
  const effects = EFFECTS.filter((e) => segments.some((s) => effectOf(s[0]!) === e));
  const wait = effects.length ? undefined : firsts.find((c) => c.name === 'sleep' && (loop || (c.seconds ?? WAIT_SECONDS) >= WAIT_SECONDS));
  const primary = wait ?? lastWhere(firsts, (c) => !SETUP.has(c.name) && !TRIVIAL.has(c.name)) ?? lastWhere(firsts, (c) => !SETUP.has(c.name)) ?? firsts.at(-1)!;
  return {
    command: primary.name,
    ...(primary.subcommand ? { subcommand: primary.subcommand } : {}),
    commands: segments.flatMap((s) => s.map((c) => c.name)).slice(0, MAX_COMMANDS),
    segments: segments.length,
    ...(effects.length ? { effects } : {}),
  };
}

interface Named {
  readonly name: string;
  readonly subcommand?: string;
  /** A sleep's length, when its argument says it plainly (`sleep 30`, `sleep 1m`). */
  readonly seconds?: number;
}

/** How long `sleep <args>` waits, when it says so plainly (several arguments add up, as GNU sleep does). */
function sleepSeconds(args: readonly string[]): number | undefined {
  let total = 0;
  for (const a of args) {
    const m = SLEEP_ARG.exec(a);
    if (!m) return undefined;
    total += Number(m[1]) * UNIT_SECONDS[m[2]!]!;
  }
  return args.length ? total : undefined;
}

const EFFECTS: readonly CommandEffect[] = ['commit', 'pr_open', 'test'];

/** What a segment's command did that matters afterwards, from its name and subcommand alone. */
function effectOf(c: Named): CommandEffect | undefined {
  if (c.name === 'git' && c.subcommand === 'commit') return 'commit';
  if (c.name === 'gh' && c.subcommand === 'pr create') return 'pr_open';
  // Plastic SCM: a check-in is its commit, a code review its pull request.
  if (c.name === 'cm' && (c.subcommand === 'checkin' || c.subcommand === 'ci')) return 'commit';
  if (c.name === 'cm' && c.subcommand === 'codereview') return 'pr_open';
  if (TEST_RUNNERS.has(c.name) || (TEST_TOOLS.has(c.name) && TEST_SUBCOMMAND.test(c.subcommand ?? ''))) return 'test';
  return undefined;
}

const lastWhere = <T>(list: readonly T[], test: (v: T) => boolean): T | undefined => [...list].reverse().find(test);

/** One pipeline stage's words as the program it runs: assignments and wrappers taken off. Nothing: only assignments. */
function commandOf(words: readonly string[]): Named | undefined {
  let start = 0;
  while (start < words.length && OPENERS.has(words[start]!)) start++;
  if (SYNTAX.has(words[start] ?? '')) return undefined;
  let rest: readonly string[] = words.slice(start).filter((w) => w !== '{' && w !== '}' && w !== '!');
  for (;;) {
    while (rest[0] !== undefined && ASSIGNMENT.test(rest[0])) rest = rest.slice(1);
    const head = rest[0];
    if (head === undefined) return undefined;
    const name = programOf(head);
    const inner = name === 'uv' && rest[1] === 'run' ? afterFlags(rest.slice(2), UV_RUN) : WRAPPERS[name] ? afterFlags(rest.slice(1), WRAPPERS[name]!) : undefined;
    // `timeout 30 npm test`: its duration comes before the command.
    const unwrapped = inner && name === 'timeout' ? inner.slice(1) : inner;
    if (name === 'sleep') {
      const seconds = sleepSeconds(rest.slice(1));
      return seconds === undefined ? { name } : { name, seconds };
    }
    if (!unwrapped?.length) return { name, ...subcommandOf(name, rest.slice(1)) };
    rest = unwrapped;
  }
}

/** A word as a program's name: without its folder; "other" when it isn't a plain name (a variable, a masked value). */
function programOf(word: string): string {
  const base = word.split('/').at(-1) ?? '';
  return PROGRAM.test(base) || SETUP.has(base) || TRIVIAL.has(base) ? base : 'other';
}

/** The words after a program's own flags (those in `valued` take the next word with them). */
function afterFlags(words: readonly string[], valued: ReadonlySet<string>): readonly string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    if (w === '--') return words.slice(i + 1);
    if (ASSIGNMENT.test(w)) i++;
    else if (!w.startsWith('-')) break;
    else i += valued.has(w) ? 2 : 1;
  }
  return words.slice(i);
}

function subcommandOf(name: string, args: readonly string[]): { subcommand?: string } {
  const valued = SUBCOMMANDS[name];
  if (!valued) return {};
  const [first, ...more] = afterFlags(args, valued);
  if (!first || !SUBCOMMAND.test(first)) return {};
  const second = GROUPS[name]?.has(first) ? afterFlags(more, new Set())[0] : undefined;
  return { subcommand: second && SUBCOMMAND.test(second) ? `${first} ${second}` : first };
}

/**
 * A line as its segments, each a pipeline of stages, each a list of words. Quotes, `$(…)`, backticks
 * and here-documents are never split: what is in them is one word's text (or dropped).
 */
function segmentsOf(line: string): string[][][] {
  const segments: string[][][] = [];
  let stages: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote = '';
  let depth = 0;
  /** Subshells and groups `(` open at the top level: a `)` with none open ends a case's pattern. */
  let open = 0;
  const heredocs: string[] = [];
  /** A here-document opened at `i` (`<<EOF`, `<<-'EOF'`, `<<"EOF"`, `<<\EOF`): how many characters its opener takes. */
  const heredocAt = (i: number): number => {
    if (line[i + 1] !== '<' || line[i + 2] === '<') return 0;
    const m = /^<<-?\s*(?:\\|(['"]?))([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line.slice(i, i + 80));
    if (!m) return 0;
    heredocs.push(m[2]!);
    return m[0].length;
  };
  /** Past the bodies of the here-documents opened on the line that ends at `i`: where the next line starts, less one. */
  const skipBodies = (i: number): number => {
    let at = i + 1;
    while (heredocs.length) {
      const end = heredocs.shift()!;
      for (;;) {
        const stop = line.indexOf('\n', at);
        const text = line.slice(at, stop < 0 ? line.length : stop);
        at = stop < 0 ? line.length : stop + 1;
        if (text.trim() === end || stop < 0) break;
      }
    }
    return at - 1;
  };
  const endWord = (): void => {
    if (word) words.push(word);
    word = '';
  };
  const endStage = (): void => {
    endWord();
    if (words.length) stages.push(words);
    words = [];
  };
  const endSegment = (): void => {
    endStage();
    if (stages.length) segments.push(stages);
    stages = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const next = line[i + 1];
    if (c === '\\' && quote !== "'") {
      // A backslash before a new line continues the line; before anything else it keeps that character.
      if (next !== '\n') word += next ?? '';
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = '';
      else word += c;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    // A here-document, also inside `$(…)`: its body is skipped up to its end word.
    const opener = c === '<' ? heredocAt(i) : 0;
    if (opener) {
      i += opener - 1;
      continue;
    }
    if (c === '\n' && heredocs.length) {
      if (depth === 0) endSegment();
      i = skipBodies(i);
      continue;
    }
    if (depth > 0) {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      word += c;
      continue;
    }
    if (c === '$' && next === '(') {
      depth = 1;
      word += '$(';
      i++;
      continue;
    }
    if (c === '\n') {
      endSegment();
      continue;
    }
    if (c === ';' || (c === '&' && next === '&') || (c === '|' && next === '|')) {
      endSegment();
      if (c !== ';') i++;
      continue;
    }
    if (c === '|') {
      endStage();
      if (next === '&') i++;
      continue;
    }
    // A lone `&` puts a command in the background; beside `>` it is a redirection (2>&1, &>).
    if (c === '&' && next !== '>' && line[i - 1] !== '>') {
      endSegment();
      continue;
    }
    if (c === '(') {
      open++;
      endWord();
      continue;
    }
    if (c === ')') {
      // None open: it ends a case's pattern (`a)`, `*)`), which is no command.
      if (open > 0) {
        open--;
        endWord();
      } else {
        word = '';
        words = [];
      }
      continue;
    }
    // A comment runs to the end of its line.
    if (c === '#' && !word) {
      const stop = line.indexOf('\n', i);
      i = (stop < 0 ? line.length : stop) - 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      continue;
    }
    word += c;
  }
  endSegment();
  return segments;
}
