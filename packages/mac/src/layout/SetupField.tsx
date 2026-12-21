import { useEffect, useState } from 'react';
import type { SetupRun } from '@beluga/core/work-store.js';
import { lastLine, progressLine } from '@beluga/shared/setup-progress.js';
import { Button, Dot } from '../components/ui.js';
import { useApi } from '../lib/beluga.js';
import { useClock } from '../lib/window-active.js';
import s from './SetupField.module.css';

/** While the log is open and setup runs: how often it's read again. */
const LOG_MS = 2000;

/**
 * A worktree's setup in the Inspector (BLG-1457): the step running ("2/4 npm ci --prefix
 * packages/companion"), for how long, and its last line, so a long install never looks stuck.
 * Show Log opens its whole output (kept on disk by the daemon), read again while it runs.
 */
export function SetupField({ wsId, run }: { wsId: string; run: SetupRun }) {
  const api = useApi();
  const running = run.status === 'running';
  const now = useClock(running);
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<string | undefined>();
  const p = run.progress;
  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = (): void =>
      void api.workbench.setupLog(wsId).then(
        (text) => live && setLog((text as string | undefined) ?? undefined),
        () => undefined,
      );
    read();
    if (!running) return () => void (live = false);
    const t = setInterval(read, LOG_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [api, wsId, open, running]);
  const status = running
    ? `${run.waiting ? 'Waiting for the main folder’s setup · ' : ''}${p ? progressLine(p, now) : 'Starting…'}`
    : run.status === 'done'
      ? 'Done'
      : `Failed${run.detail ? ` (${run.detail})` : ''}`;
  const last = p ? lastLine(p) : undefined;
  // The log, or (before it's read, or on a computer that keeps none) the last lines the state has.
  const shown = log ?? p?.tail.join('\n');
  return (
    <div className={s.setup}>
      <div className={s.row}>
        <span className={s.label}>Setup</span>
        <span className={s.value} role="status" aria-live="polite">
          {running ? <Dot tone="claude" live /> : null}
          <span className={run.status === 'failed' ? s.failed : undefined}>{status}</span>
        </span>
      </div>
      {last && (running || run.status === 'failed') ? (
        <div className={s.last} title={last}>
          {last}
        </div>
      ) : null}
      {p ? (
        <div className={s.actions}>
          <Button size="small" variant="quiet" icon={open ? 'chevronUp' : 'chevronDown'} onClick={() => setOpen(!open)}>
            {open ? 'Hide Log' : 'Show Log'}
          </Button>
        </div>
      ) : null}
      {open && shown !== undefined ? (
        <pre className={s.log} aria-label="Setup log">
          {shown || 'Nothing written yet.'}
        </pre>
      ) : null}
      {open && p?.log ? <div className={s.path}>{p.log}</div> : null}
    </div>
  );
}
