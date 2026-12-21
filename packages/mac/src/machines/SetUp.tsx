import { useCallback, useEffect, useState } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { type SetupRun, type SetupStep, hostOf, setupLine } from '@beluga/machines/setup-model.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { copyText } from '../lib/copy.js';
import { openExternal } from '../lib/system.js';
import side from '../layout/Sidebar.module.css';
import c from './machines.module.css';

/**
 * Set Up a computer from here (BLG-1408): its steps as they go (installing gh and Claude Code the
 * computer's own way, then each sign-in), and a sign-in that waits on you with its link to open on
 * this device and gh's code (or a box for the code Claude's page shows). The daemon follows the run,
 * so one the phone started shows here too.
 */

const POLL_MS = 1_000;

const going = (run: SetupRun | null | undefined): boolean => run?.state === 'running' || run?.state === 'waiting';

/** Computer `id`'s Set Up as the daemon follows it, and how to start it. */
export function useSetUp(client: SocketClient, id: string, onDone: () => void): { run: SetupRun | null; start: () => void; starting: boolean; error?: string } {
  const [run, setRun] = useState<SetupRun | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const ask = useCallback(() => client.call('machines.setup.status', id).then((r) => setRun(r as SetupRun | null), () => undefined), [client, id]);
  useEffect(() => void ask(), [ask]);
  useEffect(() => {
    if (!going(run)) return;
    const timer = setTimeout(() => void ask(), POLL_MS);
    return () => clearTimeout(timer);
  }, [run, ask]);
  // Done: the row asks the computer again, so it says it's ready.
  useEffect(() => {
    if (run?.state === 'done') onDone();
  }, [run?.state]);
  const start = (): void => {
    setStarting(true);
    setError(undefined);
    void client
      .call('machines.setup.start', id)
      .then((r) => setRun(r as SetupRun), (err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setStarting(false));
  };
  return { run, start, starting, ...(error ? { error } : {}) };
}

function Mark({ step }: { step: SetupStep }) {
  switch (step.state) {
    case 'active':
      return <span className={side.making} aria-hidden="true" />;
    case 'done':
      return <Icon name="check" size={12} />;
    case 'failed':
      return <Icon name="alert" size={12} />;
    case 'waiting':
      return <Icon name="hand" size={12} />;
    case 'skipped':
      return <Icon name="minus" size={12} />;
    default:
      return <span className={c.todo} aria-hidden="true" />;
  }
}

/** A sign-in waiting on you: gh's code and its page, or Claude's page and the code to paste back. */
function SignIn({ client, id, step }: { client: SocketClient; id: string; step: SetupStep }) {
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const link = step.signIn!;
  const open = (): void => {
    if (link.code) void copyText(link.code);
    void openExternal(link.url);
  };
  const send = (): void => {
    if (!code.trim()) return;
    setSending(true);
    void client.call('machines.setup.paste', id, code.trim()).finally(() => setSending(false));
  };
  return (
    <div className={c.signIn} data-testid="setup-sign-in">
      {link.code ? (
        <>
          <button type="button" className={c.signInCode} title="Copy the code" onClick={() => void copyText(link.code!)}>
            {link.code}
            <Icon name="copy" size={13} />
          </button>
          <span className={c.stepDetail}>Enter it at {hostOf(link.url)}. The computer finishes by itself.</span>
          <Button size="small" variant="primary" icon="external" onClick={open}>
            Open GitHub
          </Button>
        </>
      ) : (
        <>
          <span className={c.stepDetail}>Sign in on the page, then paste the code it shows.</span>
          <Button size="small" icon="external" onClick={open}>
            Open Claude
          </Button>
          <form
            className={c.signInPaste}
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input className={c.nameInput} aria-label="Code from Claude" placeholder="Paste the code" value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} autoComplete="off" />
            <Button size="small" variant="primary" type="submit" disabled={!code.trim() || sending}>
              {sending ? 'Sending…' : 'Send'}
            </Button>
          </form>
        </>
      )}
    </div>
  );
}

/** The run's steps, under the computer's row. */
export function SetUpSteps({ client, id, run, onAgain }: { client: SocketClient; id: string; run: SetupRun; onAgain: () => void }) {
  const stop = (): void => void client.call('machines.setup.stop', id).catch(() => undefined);
  return (
    <section className={c.setup} aria-label={`Setting up ${run.computer}`} data-setup={run.state}>
      <div className={c.readyTitle} role="status">
        {setupLine(run)}
      </div>
      <ol className={c.steps}>
        {run.steps.map((step) => (
          <li key={step.id} className={c.step} data-state={step.state === 'waiting' ? 'asking' : step.state}>
            <span className={c.stepMark}>
              <Mark step={step} />
            </span>
            <span className={c.stepText}>
              <span className={c.stepLabel}>{step.label}</span>
              {step.error ? <span className={c.stepError}>{step.error}</span> : step.signIn ? <SignIn client={client} id={id} step={step} /> : step.detail ? <span className={c.stepDetail}>{step.detail}</span> : null}
            </span>
          </li>
        ))}
      </ol>
      <div className={c.side}>
        {going(run) ? (
          <Button size="small" variant="quiet" onClick={stop}>
            Stop
          </Button>
        ) : run.state === 'failed' ? (
          <Button size="small" onClick={onAgain}>
            Try Again
          </Button>
        ) : null}
      </div>
    </section>
  );
}
