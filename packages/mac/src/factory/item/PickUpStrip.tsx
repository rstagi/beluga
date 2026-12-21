import { useState, useSyncExternalStore } from 'react';
import { continueHere } from '@beluga/machines/continue-there.js';
import type { WorktreeCheck } from '@beluga/core/worktree-move.js';
import { type FactoryView, type PickUp, pickUpNeedId } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { seenAgo } from '../../machines/model.js';
import c from '../../machines/machines.module.css';

/**
 * Ready to pick up, inside the chat (BLG-1617): on your work a factory ran while you were away, a
 * strip in place of "Yours on …" (the RunsThere pattern: words and one main action). Continue Here
 * is continueHere (machines/continue-there.ts), the same pull as the card's, from the factory here; while
 * it moves the strip says what comes along, and when it lands the chat opens here. Not Now hides
 * the card and this strip (needs.dismiss on this computer); the chat stays on the factory.
 */

/** The pick-up waiting on this chat, unless you said Not Now to it here. */
export function usePickUp(factory: FactoryView, itemId: string): PickUp | undefined {
  const { home } = useBeluga();
  const dismissed = useSyncExternalStore(
    (l) => home.store.subscribe(l),
    () => home.store.getState().dismissedNeeds,
  );
  const p = factory.pickUp?.find((x) => x.item.id === itemId);
  return p && !dismissed.includes(pickUpNeedId(factory.id, p)) ? p : undefined;
}

/** How many files changed, from a check (its list is cut, its last line "N more"). */
function changedCount(dirty: readonly string[]): number {
  const more = /^(\d+) more$/.exec(dirty.at(-1) ?? '');
  return more ? dirty.length - 1 + Number(more[1]) : dirty.length;
}

const bringing = (n: number): string => `bringing the branch, ${n ? `${n} changed file${n === 1 ? '' : 's'}, ` : ''}the scratch folder and the conversation`;

export function PickUpStrip({ factory, pickUp }: { readonly factory: FactoryView; readonly pickUp: PickUp }) {
  const { client, home } = useBeluga();
  const actions = useActions();
  const [moving, setMoving] = useState<string | undefined>();
  const here = upFirst(thisComputer());
  const id = pickUp.item.id;

  const notNow = (): void => void home.call('needs.dismiss', pickUpNeedId(factory.id, pickUp)).catch(() => undefined);
  const go = async (): Promise<void> => {
    setMoving(pickUp.running ? 'waiting for this turn to end' : 'getting ready');
    try {
      // The factory's own daemon is this pane's client: the move goes from it to this computer.
      const check = (await client.call('workspaces.moveCheck', id)) as WorktreeCheck;
      const sub = check.chat ? 'bringing the conversation' : bringing(changedCount(check.dirty));
      setMoving(sub);
      // The same pull as the card's Continue Here and Slack's Move to my computer (BLG-1616).
      const made = await continueHere({ local: home, remote: client, workspaceId: id, thereName: factory.name, hereName: here });
      toast(home, `${pickUp.title} continues on ${here}, with its branch, changes and conversation`, 'success');
      actions.run({ type: 'view', view: { kind: 'workspace', id: made, tab: 'chat' } });
    } catch (err) {
      setMoving(undefined);
      toast(home, `Couldn’t bring ${pickUp.title} here: ${err instanceof Error ? err.message : String(err)}. It stays on ${factory.name} as it was.`, 'error');
    }
  };

  const title = moving ? `Moving to ${here}…` : pickUp.running ? `Running on ${factory.name} while you were away` : `Ran on ${factory.name} while you were away`;
  const sub = moving ?? (pickUp.running ? 'it comes here once this turn ends' : pickUp.finished ? `finished ${seenAgo(Date.now() - pickUp.finished)}` : undefined);
  return (
    <div className={c.runsThere} role="status" aria-label="Ready to pick up" data-pick-up={id}>
      <span className={c.runsThereWords}>
        <span className={c.runsThereTitle}>{title}</span>
        {sub ? <span className={c.runsThereSub}>{sub}</span> : null}
      </span>
      {moving ? null : (
        <>
          <Button variant="quiet" size="small" onClick={notNow}>
            Not Now
          </Button>
          <Button variant="primary" size="small" onClick={() => void go()}>
            Continue Here
          </Button>
        </>
      )}
    </div>
  );
}
