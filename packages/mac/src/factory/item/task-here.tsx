import { useState } from 'react';
import type { ClaimableTask, FactoryView } from '@beluga/shared/factory.js';
import { Button, Tip } from '../../components/ui.js';
import { useBeluga } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import { useFactoryCall } from '../page/use-factory-call.js';

/**
 * Do It on My Mac beside Claim on a factory's task (BLG-1537): the factory claims it for you, its
 * worktree starts on this computer, and the team sees on the factory that you do it here and how it
 * stands as it moves. This computer needs the project; when it doesn't, it says so.
 */
export function DoItHere({ factory, task }: { readonly factory: FactoryView; readonly task: ClaimableTask }) {
  const call = useFactoryCall();
  const { home } = useBeluga();
  const [busy, setBusy] = useState(false);
  const go = async (): Promise<void> => {
    setBusy(true);
    const made = await call('factory.task.doHere', [factory.id, task.key], `${task.key} is yours: its worktree starts on ${thisComputer()}.`);
    setBusy(false);
    if (typeof made === 'string') home.store.dispatch({ type: 'view', view: { kind: 'workspace', id: made, tab: 'chat' } });
  };
  return (
    <Tip label={`Claims it on ${factory.name} and starts its worktree on ${thisComputer()}; the team sees how it stands`}>
      <Button size="small" icon="laptop" disabled={busy} onClick={() => void go()}>
        Do It on My Mac
      </Button>
    </Tip>
  );
}

/** Who does a claimed task where ("Theo on their Mac"), when it's done on a member's computer. */
export const doneWhere = (task: Pick<ClaimableTask, 'on'>): string | undefined => (task.on ? `on ${task.on}` : undefined);
