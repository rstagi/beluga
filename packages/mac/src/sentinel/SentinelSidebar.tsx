import { useMemo } from 'react';
import type { RunSummary, Sentinel } from '@beluga/core/sentinel/model.js';
import { RUN_STATE_INFO } from '@beluga/core/sentinel/model.js';
import { shownChannel } from '@beluga/core/store.js';
import { Icon } from '../components/Icon.js';
import { IconButton } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { runChatOf, sentinelRunGroups } from '../layout/places-model.js';
import { Row } from '../layout/sidebar-parts.js';
import { ago } from '../tasks/tasks-model.js';
import { headlineOf, iconOf } from './sentinel-model.js';
import { useSentinelActions } from './use-sentinel.js';
import x from './sentinel.module.css';

/** Runs listed under a sentinel; the rest are on its page. */
const RUNS_SHOWN = 10;

/**
 * The sidebar in Sentinel mode: each sentinel by name, its runs (the chats it had) under it. A
 * sentinel's name opens its definition; a run opens its chat (its page when it had none).
 */
export function SentinelSidebar() {
  const enabled = useApp((s) => s.sentinel.enabled);
  // The lists themselves (the same until they change), not a deep look at every run on each event (KLD-48).
  const items = useApp((s) => s.sentinel.items);
  const runs = useApp((s) => s.sentinel.runs);
  const groups = useMemo(() => sentinelRunGroups({ items, runs }), [items, runs]);
  if (!enabled) return <div className={x.sideNone}>Sentinel needs the Beluga app</div>;
  if (!groups.length) return <div className={x.sideNone}>No sentinels yet</div>;
  return (
    <section aria-label="Sentinels and their runs">
      {groups.map((g) => (
        <SentinelGroup key={g.sentinel.id} sentinel={g.sentinel} runs={g.runs} />
      ))}
    </section>
  );
}

function SentinelGroup({ sentinel, runs }: { sentinel: Sentinel; runs: readonly RunSummary[] }) {
  const a = useSentinelActions();
  const prefs = usePrefs();
  const key = `sentinel:${sentinel.id}`;
  const folded = prefs.folded.includes(key);
  const selected = useApp((s) => s.view.kind === 'sentinel_page' && s.view.id === sentinel.id);
  const fold = (): void => setPrefs({ folded: folded ? prefs.folded.filter((f) => f !== key) : [...prefs.folded, key] });
  return (
    <>
      <Row
        icon={<Icon name={iconOf(sentinel.icon)} size={13} />}
        label={sentinel.name}
        selected={selected}
        data-sentinel-row={sentinel.id}
        onClick={() => a.open(sentinel.id)}
        trailing={runs.length ? <IconButton size="small" icon={folded ? 'chevronRight' : 'chevronDown'} label={folded ? `Show ${sentinel.name}’s runs` : `Hide ${sentinel.name}’s runs`} aria-expanded={!folded} onClick={(e) => (e.stopPropagation(), fold())} /> : null}
      />
      {folded ? null : runs.slice(0, RUNS_SHOWN).map((run) => <RunLine key={run.id} run={run} />)}
      {!folded && runs.length > RUNS_SHOWN ? <Row indent={1} className={x.sideMore} label={`${runs.length - RUNS_SHOWN} more on its page`} onClick={() => a.open(sentinel.id)} /> : null}
    </>
  );
}

/** One run: what it came back with, and when. */
function RunLine({ run }: { run: RunSummary }) {
  const a = useSentinelActions();
  const chat = runChatOf(run);
  const selected = useApp((s) => (s.view.kind === 'sentinel_run' && s.view.runId === run.id) || (chat !== undefined && shownChannel(s.view) === chat));
  const headline = headlineOf(run);
  return (
    <Row
      indent={1}
      icon={<Icon name="chat" size={13} />}
      label={headline}
      selected={selected}
      data-run-row={run.id}
      detail={`${RUN_STATE_INFO[run.state].label} · ${new Date(run.startedAt).toLocaleString()}`}
      onClick={() => (chat ? a.openChannel(chat) : a.openRun(run.id))}
      trailing={<span className={x.sideWhen}>{ago(run.startedAt)}</span>}
    />
  );
}
