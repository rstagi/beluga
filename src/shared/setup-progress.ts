/**
 * A setup command's live progress (BLG-1457): which of its `&&` steps runs now, for how long, and
 * its last lines of output, so a setup that takes minutes never looks stuck. Browser-safe: the
 * daemon keeps it, the Mac and the phone draw it.
 *
 * How the step is known: before each step the shell prints an invisible marker (an OSC escape
 * that terminals ignore, `instrumentSetup`), and `feedProgress` reads it from the output.
 */

/** One unit the shell runs: a single step, or several independent installs run at once. */
export interface SetupUnit {
  /** 1-based: the first and last of the command's steps it covers ("2–4/4" when at once). */
  readonly from: number;
  readonly to: number;
  readonly commands: readonly string[];
}

export interface SetupProgress {
  /** The command's steps, as written. */
  readonly steps: readonly string[];
  /** The step running now (1-based), and the last one it covers when several run at once. */
  readonly step?: number;
  readonly stepTo?: number;
  /** When the setup started (ms since epoch). */
  readonly since: number;
  /** The last lines of output, without colours or escapes. */
  readonly tail: readonly string[];
  /** The line being written now (no newline yet). */
  readonly partial?: string;
  /** Where the whole output is kept on disk. */
  readonly log?: string;
}

/** Lines kept in `tail`: what the expanded row shows (the full log is on disk). */
export const TAIL_LINES = 200;
const LINE_MAX = 400;

/** The marker's OSC number: unknown to terminals, so the Terminal tab shows nothing. */
const OSC = '7799';
// eslint-disable-next-line no-control-regex
const MARK = /\u001b\]7799;beluga-step=(\d+)(?:-(\d+))?\/(\d+)\u0007/g;
// Everything else that isn't text: colours, cursor moves, titles, other OSCs.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]|\u001b[=>78]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * The command's top-level `&&` steps, quotes and brackets respected. A command that also uses
 * `||`, `;`, `|` or `&` at the top is one step: its order can't be shown step by step.
 */
export function setupSteps(command: string): string[] {
  const steps: string[] = [];
  let quote: string | undefined;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === '&' && command[i + 1] === '&') {
      steps.push(command.slice(start, i).trim());
      start = i + 2;
      i++;
    } else if (depth === 0 && (c === ';' || c === '|' || c === '&' || c === '\n')) {
      return [command.trim()];
    }
  }
  if (quote) return [command.trim()];
  steps.push(command.slice(start).trim());
  return steps.filter(Boolean).length === steps.length ? steps : [command.trim()];
}

/** Each step on its own: the plain plan, when nothing runs at once. */
export const singleUnits = (steps: readonly string[]): SetupUnit[] => steps.map((c, i) => ({ from: i + 1, to: i + 1, commands: [c] }));

const marker = (u: SetupUnit, of: number): string => `printf '\\033]${OSC};beluga-step=${u.from}${u.to > u.from ? `-${u.to}` : ''}/${of}\\007'`;

/**
 * Units run at once, in sh: each in its own subshell, waited for, and the unit fails when any of
 * them did (after all of them ended, so none is cut off halfway through its install).
 */
function together(commands: readonly string[]): string {
  const started = commands.map((c, i) => `( ${c} ) & p${i}=$!`).join('; ');
  const waited = commands.map((_, i) => `wait $p${i} || s=1`).join('; ');
  return `{ s=0; ${started}; ${waited}; [ $s = 0 ]; }`;
}

/** The command for a posix shell, with a step marker before each unit. */
export function instrumentSetup(units: readonly SetupUnit[]): string {
  const of = units.length ? units[units.length - 1]!.to : 0;
  return units.map((u) => `${marker(u, of)} && ${u.commands.length > 1 ? together(u.commands) : u.commands[0]}`).join(' && ');
}

/** Output without the step markers (for words made from it, a model reading it). */
export const withoutMarks = (text: string): string => text.replace(MARK, '');

export function startProgress(command: string, now: number, log?: string): SetupProgress {
  return { steps: setupSteps(command), since: now, tail: [], ...(log ? { log } : {}) };
}

const clip = (line: string): string => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line);

/** What a line shows: after its last carriage return (a progress bar redrawn in place), without escapes. */
const shown = (raw: string): string => {
  const cr = raw.lastIndexOf('\r', raw.length - 2);
  // eslint-disable-next-line no-control-regex
  return (cr >= 0 ? raw.slice(cr + 1) : raw).replace(/\r$/, '').replace(ESCAPES, '').replace(/\u001b\][^\u0007]*$/, '').trimEnd();
};

/** Some output came: the step it marks, and its lines. A new object; `p` is left as it was. */
export function feedProgress(p: SetupProgress, chunk: string): SetupProgress {
  let step = p.step;
  let stepTo = p.stepTo;
  // With the unfinished line before it: a marker split between two chunks is whole here.
  const raw = (p.partial ?? '') + chunk;
  for (const m of raw.matchAll(MARK)) {
    step = Number(m[1]);
    stepTo = m[2] ? Number(m[2]) : undefined;
  }
  const text = raw.replace(MARK, '');
  const parts = text.split('\n');
  const partial = parts.pop() ?? '';
  const lines = parts.map(shown).filter((l) => l.trim()).map(clip);
  const tail = lines.length ? [...p.tail, ...lines].slice(-TAIL_LINES) : p.tail;
  const { partial: _was, step: _s, stepTo: _t, ...rest } = p;
  return {
    ...rest,
    tail,
    ...(step !== undefined ? { step } : {}),
    ...(stepTo !== undefined ? { stepTo } : {}),
    ...(partial ? { partial: partial.slice(-LINE_MAX * 4) } : {}),
  };
}

/** The progress worth sending often: the last few lines only (the rest is asked for when shown). */
export function progressBrief(p: SetupProgress, lines = 3): SetupProgress {
  return { ...p, tail: p.tail.slice(-lines) };
}

/** "1m 12s", "45s", "1h 03m". */
export function elapsedWords(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** "2/4 npm ci --prefix packages/companion", "2–4/4 npm ci --prefix a, npm ci --prefix b (at once)". */
export function stepWords(p: Pick<SetupProgress, 'steps' | 'step' | 'stepTo'>): string | undefined {
  if (!p.step || p.steps.length < 2) return p.steps.length === 1 && p.step ? p.steps[0] : undefined;
  const of = p.steps.length;
  if (p.stepTo && p.stepTo > p.step) {
    const these = p.steps.slice(p.step - 1, p.stepTo);
    return `${p.step}–${p.stepTo}/${of} ${these.join(', ')} (at once)`;
  }
  const command = p.steps[p.step - 1];
  return command ? `${p.step}/${of} ${command}` : `${p.step}/${of}`;
}

/** The last line it wrote (what it's doing right now). */
export function lastLine(p: Pick<SetupProgress, 'tail' | 'partial'>): string | undefined {
  const partial = p.partial ? shown(p.partial) : '';
  return partial.trim() ? clip(partial) : p.tail[p.tail.length - 1];
}

/** One line for a row: "2/4 npm ci --prefix packages/companion · 1m 12s". */
export function progressLine(p: SetupProgress, now: number): string {
  const step = stepWords(p);
  const time = elapsedWords(now - p.since);
  return step ? `${step} · ${time}` : `Running · ${time}`;
}
