import { useEffect, useMemo, useState } from 'react';
import { HEAVY_RUNS_MAX, HEAVY_WORKERS_MAX, HEAVY_WORK_DEFAULT, type HeavyMode, type HeavyStatus, type HeavyWork, heavyBudgetLine, heavyFor, heavyTitle, withWaiting, heavyWhere } from '@beluga/shared/heavy-work.js';
import { Icon } from '../components/Icon.js';
import { Button, Segmented, cx } from '../components/ui.js';
import { HEAVY_ICON } from '../chat/HeavyWait.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { oneAtATime } from '../lib/one-at-a-time.js';
import { computerWord, takeTurnsLabel, thisComputer } from '../lib/os-words.js';
import { everyWhileShown, useClock } from '../lib/window-active.js';
import { Group, Row } from './settings-controls.js';
import h from './heavy-work.module.css';
import s from './settings.module.css';

const MODES: ReadonlyArray<{ value: HeavyMode; label: string; hint: string }> = [
  { value: 'gentle', label: 'Gentle', hint: `Fewer at once, fewer workers: the ${computerWord()} stays quick for you` },
  { value: 'auto', label: 'Auto', hint: `Sized to ${thisComputer()}’s memory and cores` },
  { value: 'fast', label: 'Fast', hint: `More at once: done sooner, the ${computerWord()} works harder` },
  { value: 'custom', label: 'Custom', hint: 'Your own numbers' },
  { value: 'off', label: 'Off', hint: 'No turns: every agent runs its tests at once' },
];

/** "Nothing heavy running now · 70% memory free". */
function nowLine(status: HeavyStatus | undefined): string {
  if (!status) return '…';
  const free = status.freeMemory !== undefined ? `${status.freeMemory}% memory free` : '';
  const counts = [status.running.length ? `${status.running.length} running` : '', status.waiting.length ? `${status.waiting.length} waiting` : ''].filter(Boolean).join(', ');
  return [counts || 'Nothing heavy running now', free].filter(Boolean).join(' · ') + '.';
}

/** What runs and what waits, one plain row each (BLG-1427): "E2E tests · one-you.spec.ts · blg-1426-two-your-dev · 3 min", and Run now on a waiting one. */
function NowList({ status, refresh }: { status: HeavyStatus; refresh: () => void }) {
  const { client } = useBeluga();
  const now = useClock(true);
  const runNow = (id: string): void =>
    void client.api.session
      .heavyRunNow(id)
      .then(refresh)
      .catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  if (!status.running.length && !status.waiting.length) return null;
  return (
    <ul className={h.list} aria-label="Tests and builds now">
      {status.running.map((r, i) => (
        <li key={r.id ?? `${r.label}-${i}`} className={h.item}>
          <Icon name={HEAVY_ICON[r.what?.kind ?? 'check']} size={12} />
          <span className={h.title}>{heavyTitle(r)}</span>
          <span className={h.where}>{heavyWhere(r)}</span>
          <span className={h.state}>{r.extra ? 'Running, past the limit' : 'Running'} · {heavyFor(r.since, now)}</span>
        </li>
      ))}
      {status.waiting.map((w) => (
        <li key={w.id} className={cx(h.item, h.waiting)}>
          <Icon name="clock" size={12} />
          <span className={h.title}>{heavyTitle(w)}</span>
          <span className={h.where}>{heavyWhere(w)}</span>
          <span className={h.state}>
            {w.reason === 'memory' ? 'Waits: memory low' : 'Waits for a turn'} · {heavyFor(w.since, now)}
          </span>
          <Button size="small" icon="play" onClick={() => runNow(w.id)} title="Starts it now, past the limit">
            Run now
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** A slider saved when you let go. */
function Slider({ label, value, max, onCommit }: { label: string; value: number; max: number; onCommit: (n: number) => void }) {
  const [n, setN] = useState(value);
  useEffect(() => setN(value), [value]);
  const commit = (): void => {
    if (n !== value) onCommit(n);
  };
  return (
    <span className={s.sliderEnds}>
      <span>Fewer</span>
      <input className={s.slider} type="range" aria-label={label} min={1} max={max} step={1} value={n} onChange={(e) => setN(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <span>More</span>
    </span>
  );
}

/**
 * Settings › Claude › Working at once › Tests and builds (BLG-1212): how your agents' heavy commands
 * take turns on this computer. A preset, or your own numbers; what this computer gets and what runs now.
 */
export function HeavyWorkSettings() {
  const api = useApi();
  const { client } = useBeluga();
  const pref: HeavyWork = useApp((st) => st.prefs.heavyWork) ?? HEAVY_WORK_DEFAULT;
  const [status, setStatus] = useState<HeavyStatus | undefined>();
  const refresh = useMemo(() => oneAtATime(() => client.call('session.heavyWork').then((v) => setStatus(withWaiting(v as HeavyStatus)), () => undefined)), [client]);
  useEffect(() => {
    refresh();
    return everyWhileShown(refresh, 5_000);
  }, [refresh, pref.mode, pref.runs, pref.workers]);
  const save = (patch: Partial<HeavyWork>): void => void api.session.setPrefs({ heavyWork: { ...pref, ...patch } });
  const cores = status?.size.cores ?? HEAVY_WORKERS_MAX;
  return (
    <Group title="Tests and builds">
      <Row label={takeTurnsLabel()} detail={status ? heavyBudgetLine(status) : `Tests, builds and type checks your agents start wait for a free turn, so the ${computerWord()} never runs out of memory.`}>
        <Segmented label="Tests and builds" radio size="small" value={pref.mode} options={MODES} onChange={(mode) => save(mode === 'custom' && status?.budget ? { mode, runs: status.budget.runs, workers: status.budget.workers } : { mode })} />
      </Row>
      {pref.mode === 'custom' ? (
        <>
          <Row label="At once" detail={`Up to ${pref.runs} test or build runs at the same time. Past that, one waits for a turn.`}>
            <Slider label="Runs at once" value={pref.runs} max={HEAVY_RUNS_MAX} onCommit={(runs) => save({ runs })} />
          </Row>
          <Row label="Workers each" detail={`Each run uses up to ${Math.min(pref.workers, cores)} workers (test files in parallel, build jobs).`}>
            <Slider label="Workers each" value={Math.min(pref.workers, cores)} max={Math.max(1, Math.min(cores, HEAVY_WORKERS_MAX))} onCommit={(workers) => save({ workers })} />
          </Row>
        </>
      ) : null}
      {pref.mode !== 'off' ? (
        <Row
          label="Now"
          detail={
            <>
              {nowLine(status)}
              {status ? <NowList status={status} refresh={refresh} /> : null}
            </>
          }
        />
      ) : null}
    </Group>
  );
}
