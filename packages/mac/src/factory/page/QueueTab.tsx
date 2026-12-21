import type { FactoryView, QueueItem } from '@beluga/shared/factory.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Avatar, Dot, IconButton } from '../../components/ui.js';
import { useClock } from '../../lib/window-active.js';
import { howLong, mayManage, queueGroups, runsWithWords } from './page-model.js';
import { nameIn, useFactoryCall } from './use-factory-call.js';
import p from './page.module.css';

/**
 * The factory's queue (BLG-1528): what runs now, what waits (with its place), and what finished since
 * yesterday; each with its owner, what it runs with and how long. Its owner or an admin moves or
 * cancels it behind •••.
 */
export function QueueTab({ factory, you }: { readonly factory: FactoryView; readonly you: string | undefined }) {
  const now = useClock(true, 30_000);
  const { running, waiting, finished } = queueGroups(factory.queue, now);
  return (
    <div className={p.stack}>
      <div className={p.dim}>
        Runs {factory.limits.running} at once, {factory.limits.perMember} per person.
      </div>
      <Section title="Running now" items={running} none="Nothing runs right now." factory={factory} you={you} now={now} waiting={waiting.length} />
      <Section title="Waiting" items={waiting} none="Nothing waits." factory={factory} you={you} now={now} waiting={waiting.length} />
      {finished.length ? <Section title="Finished since yesterday" items={finished} none="" factory={factory} you={you} now={now} waiting={waiting.length} /> : null}
    </div>
  );
}

interface SectionProps {
  readonly title: string;
  readonly items: readonly QueueItem[];
  readonly none: string;
  readonly factory: FactoryView;
  readonly you: string | undefined;
  readonly now: number;
  readonly waiting: number;
}

function Section({ title, items, none, factory, you, now, waiting }: SectionProps) {
  return (
    <div className={p.section}>
      <div className={p.sectionTitle}>{title}</div>
      <div className={p.list} role="list" aria-label={title}>
        {items.length ? items.map((q) => <QueueRow key={q.id} factory={factory} item={q} you={you} now={now} waiting={waiting} />) : <div className={p.empty}>{none}</div>}
      </div>
    </div>
  );
}

const stateLine = (q: QueueItem, now: number): string => {
  const long = howLong(q.at, now);
  switch (q.state) {
    case 'running':
      return `running for ${long}`;
    case 'queued':
      return `waiting ${long}`;
    case 'done':
      return `done ${long} ago`;
    case 'failed':
      return `failed ${long} ago`;
    case 'stuck':
      return `stuck ${long} ago${q.why ? `: ${q.why}` : ''}`;
    case 'waiting':
      return `waiting for you since ${long} ago${q.why ? `: ${q.why}` : ''}`;
  }
};

function QueueRow({ factory, item, you, now, waiting }: { readonly factory: FactoryView; readonly item: QueueItem; readonly you: string | undefined; readonly now: number; readonly waiting: number }) {
  const call = useFactoryCall();
  const owner = nameIn(factory, item.owner);
  const move = (to: number): void => void call('factory.queue.move', [factory.id, item.id, to]);
  const queued = item.state === 'queued';
  const menu: ActionItem[] = [
    ...(queued
      ? [
          { label: 'Move to the Front', icon: 'chevronUp' as const, disabled: item.position <= 1, onSelect: () => move(1) },
          { label: 'Move Up', disabled: item.position <= 1, onSelect: () => move(item.position - 1) },
          { label: 'Move Down', disabled: item.position >= waiting, onSelect: () => move(item.position + 1) },
        ]
      : []),
    { label: item.state === 'running' ? 'Stop and Cancel' : 'Cancel', icon: 'x', danger: true, separate: queued, onSelect: () => void call('factory.queue.cancel', [factory.id, item.id], `Canceled: ${item.what}`) },
  ];
  const manages = mayManage(factory, item, you) && (item.state === 'queued' || item.state === 'running');
  return (
    <div className={p.row} role="listitem" data-queue-item={item.id}>
      {queued ? <span className={p.place}>{item.position}</span> : item.state === 'running' ? <Dot tone="claude" live /> : <Dot tone={item.state === 'failed' ? 'error' : item.state === 'stuck' ? 'warn' : item.state === 'waiting' ? 'info' : 'ok'} />}
      <Avatar name={owner} id={item.owner} size={22} />
      <span className={p.rowText}>
        <span className={p.rowTitle}>{item.what}</span>
        <span className={p.dim}>
          {item.owner === you ? 'You' : owner} · {runsWithWords(item.runsWith, factory.runners, item.owner === you ? 'Your' : `${owner}’s`, factory.name)} · {stateLine(item, now)}
        </span>
      </span>
      {manages ? (
        <ActionsDropdown items={menu}>
          <IconButton icon="more" label={`More for ${item.what}`} />
        </ActionsDropdown>
      ) : null}
    </div>
  );
}
