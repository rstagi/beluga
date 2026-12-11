import type { ReactNode } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { newShares } from '@beluga/core/store.js';
import { overviewNews } from '@beluga/ui/workspace-models.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Badge, Dot, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { macTabs } from '../lib/go.js';
import { sameDeep } from '../lib/stable.js';
import { isSentinelView } from '../sentinel/sentinel-model.js';
import { useWorkPlace } from '../work/WorkNav.js';
import { type PlaceMark, sentinelPlace } from './places-model.js';
import s from './PlacesBar.module.css';

/**
 * The places of the sidebar, in its bottom card: Overview, Work (tasks, GitHub's issues and plans,
 * BLG-197), Sentinel and Files (folders friends and the room share, BLG-205). The lists above are for
 * conversations alone. What has news says so on its icon, in its hint and in its name for a screen reader.
 */
export function PlacesBar() {
  const actions = useActions();
  const work = useWorkPlace();
  const { overview, files, sentinel } = useApp(placesNow, sameDeep);
  const go = (kind: 'overview' | 'sentinel' | 'files') => () => actions.run({ type: 'view', view: { kind } });
  return (
    <div className={s.bar} role="group" aria-label="Places">
      <Place icon="grid" label={overview.label} hint={overview.hint} selected={overview.selected} said={overview.count ? `${overview.count} new` : undefined} onClick={go('overview')}>
        <Badge count={overview.count} urgent={overview.urgent} />
      </Place>
      {work ? <Place icon="task" label="Work" hint={work.hint} selected={work.selected} onClick={work.open} /> : null}
      <Place icon="sentinel" label="Sentinel" hint={sentinel.tip} selected={sentinel.selected} said={sentinel.mark && MARK_WORDS[sentinel.mark]} mark={sentinel.mark} onClick={go('sentinel')}>
        {sentinel.mark ? <Mark mark={sentinel.mark} /> : null}
      </Place>
      <Place icon="folder" label="Files" hint={files.hint} selected={files.selected} said={files.count ? `${files.count} new` : undefined} onClick={go('files')}>
        <Badge count={files.count} />
      </Place>
    </div>
  );
}

const MARK_WORDS: Readonly<Record<PlaceMark, string>> = { needs: 'needs you', problem: 'has a problem', live: 'running' };

/** Only what the bar shows: drawn again when that changes, not on every streamed event (KLD-48). */
function placesNow(state: AppState) {
  const tabs = macTabs(state);
  const overview = tabs.find((t) => t.kind === 'overview');
  const files = tabs.find((t) => t.kind === 'files');
  const news = overviewNews(state);
  const inOverview = state.view.kind === 'overview';
  return {
    overview: { label: overview?.label ?? 'Overview', hint: overview?.hint ?? 'Overview', selected: inOverview, count: inOverview ? 0 : news.count, urgent: news.urgent },
    files: { hint: files?.hint ?? 'Folders friends share with you', selected: state.view.kind === 'files', count: newShares(state) },
    sentinel: { ...sentinelPlace(state), selected: isSentinelView(state.view.kind) },
  };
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
  return mark === 'live' ? <Dot tone="claude" live /> : <Dot tone="warn" />;
}
