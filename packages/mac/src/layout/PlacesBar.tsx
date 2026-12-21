import { type ReactNode, useEffect, useRef } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { newShares } from '@beluga/core/store.js';
import { overviewNews } from '@beluga/ui/workspace-models.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Badge, Dot, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { macTabs } from '../lib/go.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { sameDeep } from '../lib/stable.js';
import { useWorkPlace } from '../work/WorkNav.js';
import { type PlaceMark, type SidebarMode, modeOfView, runChatOf, sentinelPlace } from './places-model.js';
import { Row } from './sidebar-parts.js';
import s from './PlacesBar.module.css';

/**
 * The places of the sidebar, in its bottom card: Chats, Work (plans and boards, BLG-197), Sentinel and
 * Files (BLG-205). A tile picks what the sidebar lists (its mode, kept across restarts) and opens the
 * place's page. What has news says so on its icon, in its hint and in its name for a screen reader.
 */
export function PlacesBar() {
  const actions = useActions();
  const work = useWorkPlace();
  const mode = useSidebarMode();
  const { overview, files, sentinel } = useApp(placesNow, sameDeep);
  const pick = (next: SidebarMode, open: () => void) => () => {
    setPrefs({ sidebarMode: next });
    open();
  };
  const go = (kind: 'overview' | 'sentinel' | 'files') => () => actions.run({ type: 'view', view: { kind } });
  // Out of Chats, the Overview's row is out of sight: its count shows on the Chats tile.
  const news = mode === 'chats' ? 0 : overview.count;
  return (
    <div className={s.bar} role="group" aria-label="Places">
      <Place icon="chat" label="Chats" hint="Chats, worktrees and channels" selected={mode === 'chats'} said={news ? `${news} new` : undefined} onClick={pick('chats', go('overview'))}>
        <Badge count={news} urgent={overview.urgent} />
      </Place>
      {work ? <Place icon="task" label="Work" hint={work.hint} selected={mode === 'work'} onClick={pick('work', work.open)} /> : null}
      <Place icon="sentinel" label="Sentinel" hint={sentinel.tip} selected={mode === 'sentinel'} said={sentinel.mark && MARK_WORDS[sentinel.mark]} mark={sentinel.mark} onClick={pick('sentinel', go('sentinel'))}>
        {sentinel.mark ? <Mark mark={sentinel.mark} /> : null}
      </Place>
      <Place icon="folder" label="Files" hint={files.hint} selected={mode === 'files'} said={files.count ? `${files.count} new` : undefined} onClick={pick('files', go('files'))}>
        <Badge count={files.count} />
      </Place>
    </div>
  );
}

/**
 * The sidebar's mode: the tile you picked, or the one whose page is open (a plan opened from ⌘K puts
 * Work in the sidebar). Work off (no tasks, no plans): Chats.
 */
export function useSidebarMode(): SidebarMode {
  const picked = usePrefs().sidebarMode;
  const workOn = useApp((st) => st.board.enabled || st.plans.enabled);
  return picked === 'work' && !workOn ? 'chats' : picked;
}

/**
 * Puts the mode of the page you open in the sidebar (places-model.ts, modeOfView). Not the page the
 * window starts on: the mode you left stays after a restart.
 */
export function useModeFollowsPage(): void {
  const view = useApp((st) => st.view);
  const runs = useApp((st) => st.sentinel.runs);
  const last = useRef(view);
  useEffect(() => {
    if (view === last.current) return;
    last.current = view;
    const now = getPrefs().sidebarMode;
    const next = modeOfView(view, now, (channel) => runs.some((r) => runChatOf(r) === channel));
    if (next !== now) setPrefs({ sidebarMode: next });
    // Only a new page moves it: runs coming and going don't.
  }, [view]);
}

/** The Overview, as a row under Channels in Chats mode: its name and its count of news. */
export function OverviewRow() {
  const actions = useActions();
  const overview = useApp(overviewNow, sameDeep);
  return (
    <Row
      icon={<Icon name="grid" size={14} />}
      label={overview.label}
      detail={overview.hint}
      selected={overview.selected}
      aria-label={overview.count ? `${overview.label}, ${overview.count} new` : overview.label}
      aria-current={overview.selected ? 'page' : undefined}
      onClick={() => actions.run({ type: 'view', view: { kind: 'overview' } })}
      trailing={<Badge count={overview.count} urgent={overview.urgent} />}
    />
  );
}

const MARK_WORDS: Readonly<Record<PlaceMark, string>> = { needs: 'needs you', problem: 'has a problem', live: 'running' };

/** Only what the bar shows: drawn again when that changes, not on every streamed event (KLD-48). */
function placesNow(state: AppState) {
  const files = macTabs(state).find((t) => t.kind === 'files');
  return {
    overview: overviewNow(state),
    files: { hint: files?.hint ?? 'Your files and shared folders', count: newShares(state) },
    sentinel: sentinelPlace(state),
  };
}

/** The Overview's row (and the Chats tile's count): its name, hint and news. */
function overviewNow(state: AppState) {
  const overview = macTabs(state).find((t) => t.kind === 'overview');
  const news = overviewNews(state);
  const inOverview = state.view.kind === 'overview';
  return { label: overview?.label ?? 'Overview', hint: overview?.hint ?? 'Overview', selected: inOverview, count: inOverview ? 0 : news.count, urgent: news.urgent };
}

/** `said`: what its mark means, after its name for a screen reader ("Sentinel, needs you"). */
function Place({ icon, label, hint, selected, said, mark, onClick, children }: { icon: IconName; label: string; hint: string; selected: boolean; said?: string | undefined; mark?: PlaceMark | undefined; onClick: () => void; children?: ReactNode }) {
  return (
    <Tip label={hint} side="top">
      <button type="button" className={cx(s.place, selected && s.selected)} aria-label={said ? `${label}, ${said}` : label} aria-current={selected ? 'page' : undefined} data-place-mark={mark} onClick={onClick}>
        <span className={s.icon}>
          <Icon name={icon} size={16} />
          <span className={s.mark}>{children}</span>
        </span>
        <span className={s.label}>{label}</span>
      </button>
    </Tip>
  );
}

function Mark({ mark }: { mark: PlaceMark }) {
  if (mark === 'problem') return <Icon name="alert" size={11} className={s.problem} />;
  // Running: a small breathing dot. The 13px dot matrix was too big for the icon's corner and sat on the icon.
  if (mark === 'live') return <span className={s.breathe}><Dot tone="claude" /></span>;
  return <Dot tone="warn" />;
}
