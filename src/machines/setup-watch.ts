import { type SetupAsk, type SetupRun, type SetupStep, cleanCode, setupSteps } from './setup-model.js';

/**
 * Set Up as your app follows it (BLG-1408): started on a computer of yours over the device link,
 * then asked how it's going every couple of seconds until it's done, by the daemon itself, so the
 * Mac's Settings and the phone read the same run whichever started it, and nobody has to keep a
 * screen open. One run per computer; the last one stays to say how it ended.
 */

export interface SetupWatchDeps {
  /** Ask computer `id` (Machines.setUp). */
  readonly ask: (id: string, ask: SetupAsk) => Promise<SetupRun>;
  /** Its run moved on (the phone's views, the computer's info once it's done). */
  readonly changed?: (id: string, run: SetupRun) => void;
  readonly pollMs?: number;
  /** How long a computer may not answer before the run is said lost. */
  readonly lostMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const POLL_MS = 2_000;
const LOST_MS = 90_000;

const going = (run: SetupRun | undefined): boolean => run?.state === 'running' || run?.state === 'waiting';

export class SetupWatch {
  private readonly runs = new Map<string, SetupRun>();
  private readonly polling = new Set<string>();

  constructor(private readonly deps: SetupWatchDeps) {}

  /** Set Up on computer `id` (or the one going on there). */
  async start(id: string, what?: { readonly desktop?: boolean }): Promise<SetupRun> {
    const run = await this.deps.ask(id, what?.desktop ? { desktop: true } : { start: true });
    this.keep(id, run);
    this.follow(id);
    return run;
  }

  /** The run on computer `id` as last heard (null: none). */
  status(id: string): SetupRun | null {
    return this.runs.get(id) ?? null;
  }

  /** Every computer's run, for the phone's Needs You. */
  all(): ReadonlyArray<{ readonly id: string; readonly run: SetupRun }> {
    return [...this.runs].map(([id, run]) => ({ id, run }));
  }

  /** Claude's code, pasted here, goes to the sign-in there. */
  async paste(id: string, code: string): Promise<SetupRun> {
    const run = this.runs.get(id);
    if (!run || !going(run)) throw new Error('Nothing is waiting for a code there now');
    const next = await this.deps.ask(id, { id: run.id, paste: cleanCode(code) });
    this.keep(id, next);
    this.follow(id);
    return next;
  }

  async stop(id: string): Promise<SetupRun | null> {
    const run = this.runs.get(id);
    if (!run) return null;
    const next = await this.deps.ask(id, { id: run.id, stop: true });
    this.keep(id, next);
    return next;
  }

  private keep(id: string, run: SetupRun): void {
    const before = this.runs.get(id);
    this.runs.set(id, run);
    if (JSON.stringify(before) !== JSON.stringify(run)) this.deps.changed?.(id, run);
  }

  /** Asked until it ends; a computer that stops answering for long ends it as lost. */
  private follow(id: string): void {
    if (this.polling.has(id) || !going(this.runs.get(id))) return;
    this.polling.add(id);
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
    const now = this.deps.now ?? Date.now;
    void (async () => {
      let heard = now();
      while (going(this.runs.get(id))) {
        await sleep(this.deps.pollMs ?? POLL_MS);
        const run = this.runs.get(id)!;
        try {
          this.keep(id, await this.deps.ask(id, { id: run.id }));
          heard = now();
        } catch (err) {
          if (now() - heard < (this.deps.lostMs ?? LOST_MS)) continue;
          const words = `${run.computer} stopped answering while setting up${err instanceof Error ? ` (${err.message})` : ''}`;
          this.keep(id, { ...run, state: 'failed', steps: run.steps.map(({ signIn: _link, ...s }) => (s.state === 'active' || s.state === 'waiting' ? { ...s, state: 'failed' as const, error: words } : s)) });
        }
      }
    })().finally(() => this.polling.delete(id));
  }
}

/**
 * The demo's Set Up (BLG-779 computers): the build-box has no gh, so it's installed and signed in,
 * played out over a few seconds (GitHub's page is "visited" after ten), for the e2e tests and GIFs.
 */
export function demoSetUp(): SetupWatchDeps['ask'] {
  const runs = new Map<string, { run: SetupRun; at: number }>();
  const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let n = 0;
  return async (machine, ask) => {
    const kept = runs.get(machine);
    if (ask.start && (!kept || kept.run.state === 'done' || kept.run.state === 'failed')) {
      const steps = setupSteps({ gh: 'missing', claude: 'ready' }).map((st, i) => (i ? st : { ...st, state: 'active' as const, detail: 'gh from GitHub, for you only…' }));
      const run: SetupRun = { id: id(++n), computer: 'build-box', state: 'running', at: Date.now(), steps };
      runs.set(machine, { run, at: Date.now() });
      return run;
    }
    if (!kept) throw new Error('Nothing is setting up there');
    if (kept.run.state === 'done' || kept.run.state === 'failed') return kept.run;
    const s = (Date.now() - kept.at) / 1000;
    const [install, signIn] = kept.run.steps;
    const steps: SetupStep[] = [
      s > 3 ? { ...install!, state: 'done', detail: 'gh from GitHub, for you only' } : install!,
      s > 13 ? { id: signIn!.id, item: 'gh', kind: 'signIn', label: signIn!.label, state: 'done', detail: 'Signed in' } : s > 3 ? { ...signIn!, state: 'waiting', detail: 'Enter the code on GitHub’s page', signIn: { url: 'https://github.com/login/device', code: '8FF6-8DD1' } } : signIn!,
    ];
    const state = ask.stop ? 'failed' : steps.every((x) => x.state === 'done') ? 'done' : steps.some((x) => x.state === 'waiting') ? 'waiting' : 'running';
    const run: SetupRun = { ...kept.run, steps: ask.stop ? steps.map(({ signIn: _l, ...x }) => (x.state === 'done' ? x : { ...x, state: 'skipped' as const, detail: 'Stopped' })) : steps, state };
    runs.set(machine, { run, at: kept.at });
    return run;
  };
}
