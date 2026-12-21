import { useMemo } from 'react';
import type { RunSummary, Sentinel } from '@beluga/core/sentinel/model.js';
import { RUN_STATE_INFO } from '@beluga/core/sentinel/model.js';
import { shownChannel } from '@beluga/core/store.js';
import { Icon } from '../components/Icon.js';
import { Dot, IconButton } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { runChatOf, sentinelRunGroups } from '../layout/places-model.js';
import { Row } from '../layout/sidebar-parts.js';
import { ago } from '../tasks/tasks-model.js';
import { brokenWords, headlineOf, iconOf, nextText } from './sentinel-model.js';
import { useSentinelActions } from './use-sentinel.js';
import x from './sentinel.module.css';

/** Runs listed under an opened sentinel; the rest are on its page. */
const RUNS_SHOWN = 5;

type DotTone = Parameters<typeof Dot>[0]['tone'];

/** A run state's dot: its tone, with the quiet ones grey. */
const dotTone = (state: RunSummary['state']): DotTone => {
  const tone = RUN_STATE_INFO[state].tone;
  return tone === 'neutral' ? 'muted' : tone;
};

/**
 * The sidebar in Sentinel mode: one row per sentinel, with how its last run went and when it runs
 * next under its name. Its runs show when you open it (the chevron). A sentinel's name opens its
 * page; a run opens its chat (its page when it had none).
 */
export function SentinelSidebar() {
  const enabled = useApp((s) => s.sentinel.enabled);
  // The lists themselves (the same until they change), not a deep look at every run on each event (KLD-48).
  const items = useApp((s) => s.sentinel.items);
  const runs = useApp((s) => s.sentinel.runs);
  const nextAt = useApp((s) => s.sentinel.nextAt);
  const groups = useMemo(() => sentinelRunGroups({ items, runs }), [items, runs]);
  if (!enabled) return <div className={x.sideNone}>Sentinel needs the Beluga app</div>;
  if (!groups.length) return <div className={x.sideNone}>No sentinels yet</div>;
  return (
    <section aria-label="Sentinels and their runs" className={x.sideList}>
      {groups.map((g) => (
        <SentinelGroup key={g.sentinel.id} sentinel={g.sentinel} runs={g.runs} next={nextAt[g.sentinel.id]} />
      ))}
    </section>
  );
}

/** What a sentinel's second line says: why it stopped, that it's paused, or its last run and next one. */
export function sentinelSummary(sentinel: Sentinel, last: RunSummary | undefined, next: number | undefined, now: number): string {
  const broken = brokenWords(sentinel);
  if (broken) return broken;
  const lastText = last ? `${RUN_STATE_INFO[last.state].label} ${ago(last.startedAt, now)}` : undefined;
  if (sentinel.paused) return lastText ? `Paused · ${lastText}` : 'Paused';
  const nextPart = next !== undefined ? `next ${nextText(next, now)}` : undefined;
  if (!lastText) return nextPart ? `No runs yet · ${nextPart}` : 'No runs yet';
  return nextPart ? `${lastText} · ${nextPart}` : lastText;
}

function SentinelGroup({ sentinel, runs, next }: { sentinel: Sentinel; runs: readonly RunSummary[]; next: number | undefined }) {
  const a = useSentinelActions();
  const open = usePrefs().openSentinels.includes(sentinel.id);
  const selected = useApp((s) => s.view.kind === 'sentinel_page' && s.view.id === sentinel.id);
  const last = runs[0];
  const toggle = (): void => {
    const rest = getPrefs().openSentinels.filter((id) => id !== sentinel.id);
    setPrefs({ openSentinels: open ? rest : [...rest, sentinel.id] });
  };
  const trailing = (
    <span className={x.sideTrail}>
      {last ? <Dot tone={brokenWords(sentinel) ? 'error' : dotTone(last.state)} /> : null}
      {runs.length ? <IconButton size="small" icon={open ? 'chevronDown' : 'chevronRight'} label={open ? `Hide ${sentinel.name}’s runs` : `Show ${sentinel.name}’s runs`} aria-expanded={open} onClick={(e) => (e.stopPropagation(), toggle())} /> : null}
    </span>
  );
  return (
    <div className={x.sideGroup}>
      <Row
        icon={<Icon name={iconOf(sentinel.icon)} size={14} />}
        label={sentinel.name}
        selected={selected}
        className={sentinel.paused ? x.sidePaused : undefined}
        data-sentinel-row={sentinel.id}
        second={{ line: sentinelSummary(sentinel, last, next, Date.now()) }}
        onClick={() => a.open(sentinel.id)}
        trailing={trailing}
      />
      {open ? runs.slice(0, RUNS_SHOWN).map((run) => <RunLine key={run.id} run={run} />) : null}
      {open && runs.length > RUNS_SHOWN ? <Row indent={1} className={x.sideMore} label={`All ${runs.length} runs`} onClick={() => a.open(sentinel.id)} /> : null}
    </div>
  );
}

/** One run: a dot for how it went, what it came back with, and when. */
function RunLine({ run }: { run: RunSummary }) {
  const a = useSentinelActions();
  const chat = runChatOf(run);
  const selected = useApp((s) => (s.view.kind === 'sentinel_run' && s.view.runId === run.id) || (chat !== undefined && shownChannel(s.view) === chat));
  return (
    <Row
      indent={1}
      icon={<Dot tone={dotTone(run.state)} />}
      label={headlineOf(run)}
      selected={selected}
      className={x.sideRun}
      data-run-row={run.id}
      detail={`${RUN_STATE_INFO[run.state].label} · ${new Date(run.startedAt).toLocaleString()}`}
      onClick={() => (chat ? a.openChannel(chat) : a.openRun(run.id))}
      trailing={<span className={x.sideWhen}>{ago(run.startedAt)}</span>}
    />
  );
}
