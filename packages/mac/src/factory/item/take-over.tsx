import type { FactoryItem, FactoryView, RunsWith } from '@beluga/shared/factory.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import { keyOf, runsWithChoices } from './runs-with-model.js';

/**
 * Take Over on a factory item (BLG-1541): Continue Here With… switches what it runs with on the
 * factory (a local model to your own Claude), keeping its conversation: the same agent resumes its
 * session as it is, another gets the recent conversation with your next message. For an item of
 * yours, or one you were let into. It is attended from then on.
 */

/** What the item runs with now, as the queue last said (undefined: not in the queue today). */
export const runsWithNow = (factory: FactoryView, item: FactoryItem): RunsWith | undefined => factory.queue.find((q) => q.id === `ws:${item.item.id}`)?.runsWith;

export function takeOverMenu(factory: FactoryView, item: FactoryItem, call: (method: 'factory.takeOver', args: readonly unknown[], done?: string) => unknown): ActionItem[] {
  if (item.item.kind !== 'worktree' && item.item.kind !== 'chat') return [];
  const now = runsWithNow(factory, item);
  const choices = runsWithChoices(factory).filter((c) => !now || c.key !== keyOf(now));
  return choices.map((c, n) => ({
    label: `Continue Here With ${c.label}`,
    icon: n === 0 ? ('forward' as const) : undefined,
    separate: n === 0,
    ...(c.why ? { disabled: true, hint: c.why } : {}),
    onSelect: () => void call('factory.takeOver', [factory.id, item.item.id, c.runsWith], `Continues with ${c.label}, with its conversation.`),
  })) as ActionItem[];
}
