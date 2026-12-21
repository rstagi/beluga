import { readFile } from 'node:fs/promises';
import { type SetupProgress, feedProgress, lastLine, progressLine, startProgress } from '../shared/setup-progress.js';
import { openSetupLog } from '../workspaces/setup-plan.js';
import type { SetupRun } from './work-store.js';

/**
 * Worktree setups as they run (BLG-1457): each one's progress (read from its output), kept in the
 * shared state a few times a second at most, and its whole output in a log on disk. Also the
 * project-level setups this computer is still running (getting a project ready here), which a
 * new worktree's own setup waits for: the worktree and its agent don't.
 */

/** How often a running setup's progress goes to every screen. */
export const PROGRESS_MS = 1000;
/** Lines of output kept in the shared state (the expanded row asks for the log for more). */
export const STATE_LINES = 12;
/** The longest one setup_status call waits. */
export const WAIT_MAX_MS = 9 * 60_000;

export interface SetupRunsDeps {
  readonly get: (wsId: string) => SetupRun | undefined;
  readonly set: (wsId: string, run: SetupRun | undefined) => void;
  readonly now?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (t: unknown) => void;
}

/** Output from something that runs (a PTY, a child process). */
export interface OutputSource {
  onData(listener: (data: string) => void): () => void;
}

interface Tracked {
  progress: SetupProgress;
  readonly command: string;
  readonly log: ReturnType<typeof openSetupLog>;
  off: () => void;
  timer?: unknown;
}

/** A project's setup still running on this computer (it was just made ready here). */
export interface ProjectSetup {
  readonly done: Promise<void>;
  readonly progress: () => SetupProgress | undefined;
  readonly command: () => string | undefined;
}

export class SetupRuns {
  private readonly tracked = new Map<string, Tracked>();
  private readonly projects = new Map<string, ProjectSetup>();
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(private readonly deps: SetupRunsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Follow a worktree's setup: its output feeds its progress and its log. */
  track(wsId: string, command: string, source: OutputSource, logFile?: string): void {
    this.stop(wsId);
    const log = logFile ? openSetupLog(logFile, `$ ${command}\n# started ${new Date(this.now()).toISOString()}`) : { write: () => undefined, end: () => undefined };
    const entry: Tracked = { progress: startProgress(command, this.now(), logFile), command, log, off: () => undefined };
    entry.off = source.onData((data) => {
      entry.progress = feedProgress(entry.progress, data);
      log.write(data);
      this.schedule(wsId, entry);
    });
    this.tracked.set(wsId, entry);
    this.publish(wsId, entry);
  }

  /** At most one update per PROGRESS_MS: the latest progress when the timer fires. */
  private schedule(wsId: string, entry: Tracked): void {
    if (entry.timer !== undefined) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    entry.timer = set(() => {
      entry.timer = undefined;
      if (this.tracked.get(wsId) === entry) this.publish(wsId, entry);
    }, PROGRESS_MS);
  }

  private publish(wsId: string, entry: Tracked): void {
    const run = this.deps.get(wsId);
    if (run && run.status !== 'running') return;
    this.deps.set(wsId, { status: 'running', command: entry.command, progress: { ...entry.progress, tail: entry.progress.tail.slice(-STATE_LINES) } });
  }

  /** The setup ended: its last progress, its log closed. → the progress to keep with how it ended. */
  finish(wsId: string, footer: string): SetupProgress | undefined {
    const entry = this.tracked.get(wsId);
    if (!entry) return undefined;
    this.stop(wsId);
    entry.log.end(footer);
    return { ...entry.progress, tail: entry.progress.tail.slice(-STATE_LINES) };
  }

  private stop(wsId: string): void {
    const entry = this.tracked.get(wsId);
    if (!entry) return;
    entry.off();
    if (entry.timer !== undefined) (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(entry.timer);
    this.tracked.delete(wsId);
  }

  /** A worktree's setup state changed: whoever waits on it hears. */
  changed(wsId: string): void {
    const run = this.deps.get(wsId);
    if (run?.status === 'running') return;
    const waiting = this.waiters.get(wsId);
    this.waiters.delete(wsId);
    for (const w of waiting ?? []) w();
  }

  /** Wait until a worktree's setup isn't running (or `ms` passed). → whether it's still running. */
  wait(wsId: string, ms: number): Promise<boolean> {
    if (this.deps.get(wsId)?.status !== 'running') return Promise.resolve(false);
    return new Promise((resolve) => {
      const set = this.waiters.get(wsId) ?? new Set();
      this.waiters.set(wsId, set);
      const timer = setTimeout(() => {
        set.delete(done);
        resolve(this.deps.get(wsId)?.status === 'running');
      }, Math.min(ms, WAIT_MAX_MS));
      const done = (): void => {
        clearTimeout(timer);
        resolve(false);
      };
      set.add(done);
    });
  }

  /** The whole log of a worktree's setup (its last `max` characters). */
  async log(wsId: string, max = 256 * 1024): Promise<string | undefined> {
    const file = this.deps.get(wsId)?.progress?.log;
    if (!file) return undefined;
    const text = await readFile(file, 'utf8').catch(() => undefined);
    return text === undefined ? undefined : text.length > max ? `…\n${text.slice(-max)}` : text;
  }

  /** A project's setup running here now (getting it ready): new worktrees' setups wait for it. */
  holdProject(projectId: string, setup: ProjectSetup): void {
    this.projects.set(projectId, setup);
    void setup.done.finally(() => {
      if (this.projects.get(projectId) === setup) this.projects.delete(projectId);
    });
  }

  projectSetup(projectId: string): ProjectSetup | undefined {
    return this.projects.get(projectId);
  }
}

/** What the agent is told of its worktree's setup right now; undefined when it isn't running. */
export function setupRunningWords(run: SetupRun | undefined, now: number): string | undefined {
  if (run?.status !== 'running') return undefined;
  const p = run.progress;
  const where = p ? progressLine(p, now) : 'starting';
  const last = p ? lastLine(p) : undefined;
  return `${run.waiting ? "Waiting for this computer's main folder to finish its setup first" : `Setup is still running in this worktree (${where})`}${last ? `; its last line: ${last}` : ''}.`;
}

/** The answer to setup_status: how it is, in words, with its log. */
export function setupStatusWords(run: SetupRun | undefined, now: number, stillRunning: boolean): string {
  if (!run) return 'No setup is running in this worktree, and none ran here since Beluga started: its dependencies are as they are.';
  const log = run.progress?.log ? ` Its full output: ${run.progress.log}` : '';
  if (run.status === 'running' || stillRunning) return `${setupRunningWords(run, now) ?? 'Setup is still running.'} Call setup_status with wait: true again to keep waiting.${log}`;
  if (run.status === 'done') return `Setup finished: \`${run.command}\` worked. Dependencies are installed.${log}`;
  const last = run.progress ? lastLine(run.progress) : undefined;
  return `Setup failed: \`${run.command}\` ${run.detail ?? 'did not finish'}${last ? ` (last line: ${last})` : ''}. Install what your task needs yourself.${log}`;
}
