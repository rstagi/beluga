import type { FactoryItem, FactoryView } from '@beluga/shared/factory.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import { Dot, Tip } from '../../components/ui.js';
import i from './item.module.css';

/**
 * Unattended work on a factory item (BLG-1541): its owner's switch (it runs overnight without
 * asking anyone; inside its worktree only), whether it opens a draft pull request when it ends, and
 * one line saying how it ended: Done, Stuck (with why) or Waiting for you (a parked question).
 */

type Ended = NonNullable<FactoryItem['ended']>;

const ENDED_WORDS: Readonly<Record<Ended['state'], string>> = { done: 'Done overnight', stuck: 'Stuck', waiting: 'Waiting for you', failed: 'Failed' };
const ENDED_TONE: Readonly<Record<Ended['state'], 'ok' | 'warn' | 'error' | 'info'>> = { done: 'ok', stuck: 'warn', waiting: 'info', failed: 'error' };

/** How its last unattended run ended, in a few words (its why in the tip). */
export function NightLine({ ended }: { readonly ended: Ended | undefined }) {
  if (!ended) return null;
  return (
    <Tip label={ended.why ?? ENDED_WORDS[ended.state]}>
      <span className={i.badge} data-night-ended={ended.state}>
        <Dot tone={ENDED_TONE[ended.state]} /> {ENDED_WORDS[ended.state]}
      </span>
    </Tip>
  );
}

/** The owner's switches in the item's ••• menu. */
export function nightMenu(factory: FactoryView, item: FactoryItem, call: (method: 'factory.unattended.set', args: readonly unknown[], done?: string) => unknown): ActionItem[] {
  if (item.item.kind !== 'worktree' && item.item.kind !== 'chat') return [];
  const on = item.unattended === true;
  const set = (next: { on: boolean; draftPr?: boolean }, done?: string): void => void call('factory.unattended.set', [factory.id, item.item.id, next], done);
  return [
    {
      label: 'Run Unattended',
      icon: 'clock',
      hint: 'Runs overnight without asking anyone: inside its worktree only. Questions wait for you.',
      toggle: true,
      checked: on,
      onSelect: () => set({ on: !on }, on ? undefined : 'Runs unattended: it asks nobody, and questions wait for you.'),
    },
    { label: 'Draft Pull Request When It Ends', icon: 'pr', toggle: true, checked: item.draftPr === true, disabled: !on, onSelect: () => set({ on, draftPr: item.draftPr !== true }) },
  ];
}
