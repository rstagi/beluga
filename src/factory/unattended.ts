import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { WRITE_TOOLS, insideFolder } from '../agent/policy.js';
import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';
import { type FactoryAgent, ItemEnding, NIGHT_ENDS, type QueueState, type RunsWith } from '../shared/factory.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';

/**
 * Unattended work on a factory (BLG-1541): an item that runs overnight without waiting on anyone.
 *
 * - Approvals: edits and commands inside the item's own worktree run without asking (as Full
 *   Autopilot does); anything outside it (another folder, a push to the default branch, a merge,
 *   deleting a branch, sending a file out) is refused, not asked, and noted.
 * - Questions: one nobody answers is parked on the item; the agent is told to go on with what it can
 *   and to list what it assumed. The item then ends as Waiting for you.
 * - Stuck: the same failing step again and again, no progress for a set time, or a model that stops
 *   calling tools ends the run as Stuck, with why; the queue moves on.
 * - It ends by committing its work on its branch (a draft pull request when the item says so), and
 *   keeps NOTES.md in its scratch folder for whoever takes over.
 *
 * The book (unattended.json in the factory's folder) holds the switch and how each item ended.
 */

export { NIGHT_ENDS };
export type NightEndState = (typeof NIGHT_ENDS)[number];
export const NightEnd = ItemEnding;
export type NightEnd = ItemEnding;
type Refused = ItemEnding['refused'][number];

const MAX_WHY = 400;
const MAX_NOTES = 4_000;
const MAX_LIST = 20;

const Item = z.object({ on: z.boolean(), draftPr: z.boolean().optional(), end: NightEnd.optional() });
const BookFile = z.object({ items: z.record(z.string().max(200), Item).catch({}) });

// ---- what the agent is told

export const NOTES_FILE = `${SCRATCH_DIR}/NOTES.md`;

export const UNATTENDED_BRIEF = [
  'This work runs unattended on the factory: nobody is watching, and nobody answers questions until morning.',
  '- Work only inside this worktree. Edits and commands here run without asking; anything outside it (another folder, a push to the default branch, a merge, deleting a branch, sending a file) is refused.',
  '- When you would ask a question, don’t wait: decide the most reasonable way, go on, and write what you assumed down.',
  `- Keep ${NOTES_FILE} short and current: what you did, what you assumed, what is left. Whoever takes over reads it first.`,
  '- Commit your work on this branch as you go. Never merge.',
].join('\n');

/** What a parked question answers: go on, and say what you assumed. */
export const PARKED_ANSWER = `Nobody is here to answer: the question is parked for the owner. Go on with what you can, choose the most reasonable option, and list what you assumed in ${NOTES_FILE}.`;

// ---- approvals

const GIT = String.raw`\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*`;
const MERGE = new RegExp(String.raw`${GIT}merge\b|\bgh\s+pr\s+merge\b`);
const DELETE_BRANCH = new RegExp(String.raw`${GIT}branch\b[^|;&\n]*\s(?:-d|-D|--delete)\b`);
const PUSH = new RegExp(String.raw`${GIT}push\b([^|;&\n]*)`, 'g');
const DEFAULT_BRANCHES = ['main', 'master', 'trunk', 'develop'];
/** A file written by the shell somewhere absolute (`> /etc/x`, `tee /x`): outside unless in the worktree or a temp folder. */
const SHELL_TARGET = /(?:>>?|\btee\s+(?:-a\s+)?)\s*(["']?)(\/[^\s"';|&]+)\1/g;
const TEMP = ['/tmp', '/private/tmp', '/var/folders', '/dev/null', '/dev/stdout', '/dev/stderr'];
/** Tools that send something out of the factory. */
const SENDS = new Set(['mcp__beluga__send_file', 'mcp__beluga__message_person', 'mcp__beluga__get_peer_file', 'mcp__beluga__run_on', 'mcp__beluga__run_on_peer', 'mcp__beluga_chats__merge_worktree']);

const pushRefusal = (args: string, defaults: readonly string[]): string | undefined => {
  const words = args.trim().split(/\s+/).filter(Boolean);
  if (words.some((w) => w === '--delete' || w === '-d' || /^\+?:/.test(w))) return 'deleting a branch';
  const refs = words.filter((w) => !w.startsWith('-')).slice(1);
  const hits = refs.some((r) => defaults.includes(r.replace(/^\+/, '').split(':').at(-1)!.replace(/^refs\/heads\//, '')));
  return hits ? 'a push to the default branch' : undefined;
};

export interface VetPlace {
  /** The item's own worktree. */
  readonly worktree: string;
  /** Its project's default branch (else main, master, trunk and develop all count). */
  readonly defaultBranch?: string;
}

/** Why an unattended run may not do this (refused, never asked); undefined: it runs. */
export function unattendedVeto(toolName: string, input: Record<string, unknown>, place: VetPlace): string | undefined {
  const refuse = (what: string): string => `Refused on an unattended run: ${what}. It is noted for the owner; go on without it.`;
  const field = WRITE_TOOLS[toolName];
  if (field) {
    const raw = input[field];
    const target = path.resolve(place.worktree, typeof raw === 'string' ? raw : '.');
    return insideFolder(path.resolve(place.worktree), target) ? undefined : refuse(`a change outside this worktree (${target})`);
  }
  if (SENDS.has(toolName)) return refuse('sending something out of the factory');
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return undefined;
  const command = typeof input.command === 'string' ? input.command : '';
  if (MERGE.test(command)) return refuse('a merge');
  if (DELETE_BRANCH.test(command)) return refuse('deleting a branch');
  const defaults = place.defaultBranch ? [place.defaultBranch] : DEFAULT_BRANCHES;
  for (const m of command.matchAll(PUSH)) {
    const why = pushRefusal(m[1] ?? '', defaults);
    if (why) return refuse(why);
  }
  for (const m of command.matchAll(SHELL_TARGET)) {
    const target = path.resolve(m[2]!);
    // Temp folders resolved as the target is: on Windows `/tmp` resolves to `<drive>:\tmp` (Git Bash's own temp folder).
    if (!insideFolder(path.resolve(place.worktree), target) && !TEMP.some((t) => insideFolder(path.resolve(t), target))) return refuse(`a change outside this worktree (${target})`);
  }
  return undefined;
}

// ---- stuck

export interface StuckLimits {
  /** The same failing step this many times in a row. */
  readonly sameFailures: number;
  /** No step at all for this long. */
  readonly idleMs: number;
}
export const STUCK_LIMITS: StuckLimits = { sameFailures: 3, idleMs: 20 * 60_000 };

/** A run that ended without a single step: the model stopped calling tools (small local models do this). */
export const TOOLLESS = 'The model stopped calling tools: it ended without doing a single step.';

/** One finished tool call, as the run's steps say it. */
export interface StepSeen {
  readonly tool: string;
  readonly input?: Record<string, unknown>;
  readonly ok: boolean;
  readonly output?: string;
}

const fingerprint = (s: StepSeen): string =>
  createHash('sha256')
    .update(`${s.tool}\n${JSON.stringify(s.input ?? {})}\n${(s.output ?? '').slice(0, 2_000)}`)
    .digest('hex');

/** Watches one run's steps: says why it is stuck, once it is. */
export class StuckWatch {
  private last?: string;
  private repeats = 0;
  /** Tool calls seen. */
  steps = 0;
  private lastStepAt: number;

  constructor(
    private readonly limits: StuckLimits = STUCK_LIMITS,
    private readonly now: () => number = Date.now,
  ) {
    this.lastStepAt = now();
  }

  /** A tool call finished: why it is stuck now, or undefined. */
  step(s: StepSeen): string | undefined {
    this.lastStepAt = this.now();
    this.steps += 1;
    if (s.ok) {
      this.last = undefined;
      this.repeats = 0;
      return undefined;
    }
    const f = fingerprint(s);
    this.repeats = f === this.last ? this.repeats + 1 : 1;
    this.last = f;
    if (this.repeats < this.limits.sameFailures) return undefined;
    const said = (s.output ?? '').trim().split('\n')[0]?.slice(0, 160);
    return `The same step failed ${this.repeats} times in a row (${s.tool}${said ? `: ${said}` : ''}).`;
  }

  /** Checked now and then: no progress for too long. */
  idle(): string | undefined {
    const quiet = this.now() - this.lastStepAt;
    return quiet >= this.limits.idleMs ? `No progress for ${Math.round(quiet / 60_000)} minutes.` : undefined;
  }
}

/** The queue's state for an item that ended unattended (undefined: as the queue says). */
export const queueStateOf = (end: NightEnd | undefined): QueueState | undefined => end?.state;

// ---- take over

/** The agent an item's Runs With runs on: a local model runs in Claude Code unless it says otherwise. */
export function agentOf(runsWith: RunsWith): FactoryAgent {
  if (runsWith.kind === 'mine') return runsWith.agent;
  if (runsWith.kind === 'local') return runsWith.agent ?? 'claude';
  const prefix = runsWith.id.split(':')[0];
  return prefix === 'codex' || prefix === 'opencode' ? prefix : 'claude';
}

/** How Take Over keeps the conversation: the same session when both are the same agent, else a fork with the handoff note. */
export const takeOverMode = (from: RunsWith, to: RunsWith): 'resume' | 'fork' => (agentOf(from) === agentOf(to) ? 'resume' : 'fork');

// ---- the book

export interface FinishPort {
  /** Commit what changed on the item's branch; its commit, or undefined when nothing changed. */
  commit(worktree: string, message: string): Promise<string | undefined>;
  /** A draft pull request, as the work's owner; its link. */
  draftPr?(worktree: string, title: string, body: string): Promise<string | undefined>;
  /** The item's NOTES.md, if any. */
  notes?(worktree: string): string | undefined;
}

/** One unattended run while it runs. */
export interface NightRun {
  readonly brief: string;
  /** Refused, never asked: noted on the item. */
  vet(toolName: string, input: Record<string, unknown>): string | undefined;
  /** A question nobody answers: parked, and the agent told to go on. */
  question(q: ClaudeQuestion): ClaudeAnswer;
  /** A finished step: why the run is stuck, when it is (the host stops it). */
  step(s: StepSeen): string | undefined;
  /** No progress for too long (checked now and then). */
  idle(): string | undefined;
  /** It ended: ok, or an error's words; `stuck` when Beluga stopped it for being stuck. */
  end(result: { readonly ok: boolean; readonly why?: string; readonly stuck?: string }): Promise<NightEnd>;
}

export interface UnattendedDeps {
  /** The factory's folder; undefined: kept in memory only. */
  readonly dir?: string;
  readonly finish?: FinishPort;
  readonly now?: () => number;
  readonly limits?: StuckLimits;
}

const textOf = (q: ClaudeQuestion): string => (q.kind === 'plan' ? 'Approve the plan?' : q.questions.map((x) => x.question).join(' / ')).slice(0, MAX_WHY);

export class UnattendedBook {
  private items: z.infer<typeof BookFile>['items'];

  constructor(private readonly deps: UnattendedDeps = {}) {
    this.items = this.read();
  }

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Whether an item runs unattended; one a sentinel or a plan started is, unless switched off. */
  isOn(workspaceId: string, startedBy?: 'sentinel' | 'plan' | 'person'): boolean {
    return this.items[workspaceId]?.on ?? (startedBy === 'sentinel' || startedBy === 'plan');
  }

  set(workspaceId: string, on: boolean, draftPr?: boolean): void {
    const had = this.items[workspaceId];
    this.write({ ...this.items, [workspaceId]: { ...had, on, ...(draftPr !== undefined ? { draftPr } : {}) } });
  }

  /** It opens a draft pull request when it ends. */
  draftPr(workspaceId: string): boolean {
    return this.items[workspaceId]?.draftPr === true;
  }

  /** How it ended last (undefined: it never ran unattended, or it was taken over since). */
  endOf(workspaceId: string): NightEnd | undefined {
    return this.items[workspaceId]?.end;
  }

  /** Taken over: no longer unattended, its end read and cleared. */
  takenOver(workspaceId: string): void {
    const had = this.items[workspaceId];
    if (!had) return;
    const { end: _e, ...rest } = had;
    this.write({ ...this.items, [workspaceId]: { ...rest, on: false } });
  }

  /** Forget an item (deleted). */
  forget(workspaceId: string): void {
    const { [workspaceId]: _had, ...rest } = this.items;
    this.write(rest);
  }

  /** One run of an item, in its worktree. */
  run(workspaceId: string, place: VetPlace & { readonly title?: string }, finishHere?: FinishPort): NightRun {
    const watch = new StuckWatch(this.deps.limits ?? STUCK_LIMITS, () => this.now);
    const questions: string[] = [];
    const refused: Refused[] = [];
    let stuck: string | undefined;
    const noteStuck = (why: string | undefined): string | undefined => {
      if (why && !stuck) stuck = why;
      return why;
    };
    return {
      brief: UNATTENDED_BRIEF,
      vet: (toolName, input) => {
        const why = unattendedVeto(toolName, input, place);
        if (why && refused.length < MAX_LIST) refused.push({ tool: toolName.slice(0, 80), why: why.slice(0, MAX_WHY), at: this.now });
        return why;
      },
      question: (q) => {
        if (questions.length < MAX_LIST) questions.push(textOf(q));
        // A plan goes ahead (nobody approves it tonight); each question is answered with "go on, and say what you assumed".
        if (q.kind === 'plan') return { kind: 'plan', approve: true, feedback: PARKED_ANSWER };
        return { kind: 'answers', answers: Object.fromEntries(q.questions.map((x) => [x.question.slice(0, 1000), PARKED_ANSWER])) };
      },
      step: (s) => noteStuck(watch.step(s)),
      idle: () => noteStuck(watch.idle()),
      end: async (result) => {
        const why = result.stuck ?? stuck ?? (result.ok && watch.steps === 0 && !questions.length ? TOOLLESS : undefined);
        const state: NightEndState = why ? 'stuck' : !result.ok ? 'failed' : questions.length ? 'waiting' : 'done';
        const finish = finishHere ?? this.deps.finish;
        const commit = await finish?.commit(place.worktree, `${place.title ?? 'Unattended work'}: ${state === 'done' ? 'done' : `so far (${state})`}`).catch(() => undefined);
        const wantsPr = this.items[workspaceId]?.draftPr === true;
        const pr = wantsPr && commit ? await finish?.draftPr?.(place.worktree, place.title ?? 'Unattended work', 'Unattended work from the factory. Its notes are in the item.').catch(() => undefined) : undefined;
        const notes = finish?.notes?.(place.worktree)?.slice(0, MAX_NOTES);
        const reason = why ?? (state === 'failed' ? result.why : state === 'waiting' ? `${questions.length === 1 ? 'A question is' : `${questions.length} questions are`} parked for you.` : undefined);
        const end: NightEnd = {
          state,
          at: this.now,
          questions,
          refused,
          ...(reason ? { why: reason.slice(0, MAX_WHY) } : {}),
          ...(notes ? { notes } : {}),
          ...(pr ? { pr } : {}),
          ...(commit ? { commit } : {}),
        };
        const had = this.items[workspaceId];
        this.write({ ...this.items, [workspaceId]: { on: had?.on ?? true, ...(had?.draftPr !== undefined ? { draftPr: had.draftPr } : {}), end } });
        return end;
      },
    };
  }

  // ---- inside

  private get file(): string | undefined {
    return this.deps.dir && path.join(this.deps.dir, 'unattended.json');
  }

  private read(): z.infer<typeof BookFile>['items'] {
    if (!this.file) return {};
    try {
      const parsed = BookFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data.items : {};
    } catch {
      return {};
    }
  }

  private write(items: z.infer<typeof BookFile>['items']): void {
    this.items = items;
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ items })}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Kept in memory: the next change writes it again.
    }
  }
}
