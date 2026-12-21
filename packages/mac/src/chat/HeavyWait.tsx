import { useEffect, useMemo, useState } from 'react';
import { type HeavyKind, type HeavyStatus, type HeavyWaiting, heavyFor, heavyTitle, withWaiting, heavyWaitReason, heavyWhere } from '@beluga/shared/heavy-work.js';
import { Icon } from '../components/Icon.js';
import { Button, Tip, cx } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { oneAtATime } from '../lib/one-at-a-time.js';
import { computerWord } from '../lib/os-words.js';
import { useClock, everyWhileShown } from '../lib/window-active.js';
import s from './heavy-wait.module.css';

/** How often a running Bash step asks whether it waits for a turn (ms). */
const POLL_MS = 2_000;

/** An icon for each kind of heavy work. */
export const HEAVY_ICON: Readonly<Record<HeavyKind, 'flask' | 'eye' | 'wrench' | 'check' | 'spark'>> = { tests: 'flask', e2e: 'eye', build: 'wrench', typecheck: 'check', lint: 'spark', check: 'check' };

/** The waiting entry for this tool call, if it waits (the gate files it by a trimmed id). */
const waitOf = (status: HeavyStatus | undefined, toolUseId: string): HeavyWaiting | undefined => status?.waiting.find((w) => w.id && toolUseId.endsWith(w.id));

/**
 * A test or build of yours that waits for a turn on this computer (BLG-1427): under its step in the
 * chat, what it waits for, how busy the computer is (turns taken, memory free), what runs now,
 * and Run now, which starts it at once past the limit. Nothing shows while it doesn't wait.
 */
export function HeavyWait({ toolUseId }: { toolUseId: string }) {
  const { client, ui } = useBeluga();
  const [status, setStatus] = useState<HeavyStatus | undefined>();
  const [starting, setStarting] = useState(false);
  const refresh = useMemo(() => oneAtATime(() => client.call('session.heavyWork').then((v) => setStatus(withWaiting(v as HeavyStatus)), () => undefined)), [client]);
  useEffect(() => {
    refresh();
    return everyWhileShown(refresh, POLL_MS);
  }, [refresh]);
  const wait = waitOf(status, toolUseId);
  const now = useClock(Boolean(wait));
  if (!status || !wait) return null;

  const runNow = (): void => {
    setStarting(true);
    void client.api.session
      .heavyRunNow(wait.id)
      .then(refresh)
      .catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => setStarting(false));
  };
  return <HeavyWaitView status={status} wait={wait} now={now} starting={starting} onRunNow={runNow} onSettings={() => ui.patch({ settings: 'claude' })} />;
}

interface HeavyWaitViewProps {
  readonly status: HeavyStatus;
  readonly wait: HeavyWaiting;
  readonly now: number;
  readonly starting: boolean;
  readonly onRunNow: () => void;
  readonly onSettings: () => void;
}

/** The strip itself, from what the gate says now. */
export function HeavyWaitView({ status, wait, now, starting, onRunNow, onSettings }: HeavyWaitViewProps) {
  const limit = wait.reason === 'memory' ? 1 : (status.budget?.runs ?? status.running.length);
  const turns = Math.max(limit, status.running.length);
  const free = status.freeMemory;
  return (
    <div className={s.wait} role="status" aria-label="Waiting for a turn">
      <span className={s.icon}>
        <Icon name="gauge" size={14} />
      </span>
      <div className={s.body}>
        <div className={s.title}>
          Waiting for a turn · {heavyTitle(wait)}
          <span className={s.since}>{heavyFor(wait.since, now)}</span>
        </div>
        <div className={s.detail}>{heavyWaitReason(status, wait.reason)}</div>
        <div className={s.meters}>
          <Tip label={`${status.running.length} of ${limit} turns taken`}>
            <span className={s.meter}>
              <span className={s.meterLabel}>Turns</span>
              <span className={s.pills} aria-label={`${status.running.length} of ${limit} turns taken`}>
                {Array.from({ length: Math.min(turns, 12) }, (_, i) => (
                  <span key={i} className={cx(s.pill, i < status.running.length && s.pillOn)} />
                ))}
              </span>
            </span>
          </Tip>
          {free !== undefined ? (
            <Tip label={`${free}% of this ${computerWord()}’s memory is free`}>
              <span className={s.meter}>
                <span className={s.meterLabel}>Memory free</span>
                <span className={s.bar} aria-label={`${free}% memory free`}>
                  <span className={cx(s.barFill, wait.reason === 'memory' && s.barLow)} style={{ width: `${Math.max(2, Math.min(100, free))}%` }} />
                </span>
                <span className={s.meterValue}>{free}%</span>
              </span>
            </Tip>
          ) : null}
        </div>
        {status.running.length ? (
          <ul className={s.runs} aria-label="Running now">
            {status.running.map((r, i) => (
              <li key={r.id ?? `${r.label}-${i}`} className={s.run}>
                <Icon name={HEAVY_ICON[r.what?.kind ?? 'check']} size={10} />
                <span className={s.runTitle}>{heavyTitle(r)}</span>
                <span className={s.runWhere}>{heavyWhere(r)}</span>
                <span className={s.runFor}>{heavyFor(r.since, now)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className={s.actions}>
          <Button size="small" variant="primary" icon="play" onClick={onRunNow} disabled={starting} title={`Starts it now, past the limit. The ${computerWord()} works harder for a while.`}>
            {starting ? 'Starting…' : 'Run now'}
          </Button>
          <Button size="small" variant="quiet" icon="gear" onClick={onSettings} title="Settings › Claude › Working at once">
            Change the limit
          </Button>
        </div>
      </div>
    </div>
  );
}
