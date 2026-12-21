import { execFile } from 'node:child_process';

/** What a bounded command gave: its output, whether it exited cleanly, and whether its deadline ran out first. */
export interface BoundedRun {
  readonly ok: boolean;
  readonly out: string;
  readonly late: boolean;
}

/**
 * Run a command and answer by `ms` at the latest. execFile's own timeout only sends a signal and then
 * waits for the child to close: on macOS a `ps -E` or `lsof` stuck on a process never closes, and the
 * Delete dialog waited on it for good ("Looking for what's running in it…"). Here the deadline kills
 * it, lets go of its pipes and answers with what came so far (nothing).
 */
export function runBounded(cmd: string, args: readonly string[], ms: number, maxBuffer = 64 * 1024 * 1024): Promise<BoundedRun> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: BoundedRun): void => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      resolve(r);
    };
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile(cmd, [...args], { windowsHide: true, encoding: 'utf8', maxBuffer }, (err, out) => finish({ ok: !err, out: typeof out === 'string' ? out : '', late: false }));
    } catch {
      resolve({ ok: false, out: '', late: false });
      return;
    }
    child.on('error', () => finish({ ok: false, out: '', late: false }));
    child.stdin?.end();
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      finish({ ok: false, out: '', late: true });
    }, ms);
  });
}

/** `work`, or `fallback` once `ms` passed without an answer (the work goes on, unawaited). */
export function within<T>(work: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(fallback()), ms);
    work.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (err: unknown) => (clearTimeout(timer), reject(err)),
    );
  });
}
