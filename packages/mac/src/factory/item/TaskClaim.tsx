import { useState } from 'react';
import type { ClaimableTask, FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { clientOf } from '../../machines/start-there.js';
import { useMachines } from '../../machines/use-machines.js';
import { nameIn, useFactoryCall } from '../page/use-factory-call.js';
import { taskClaimState } from './owner-actions.js';
import { DoItHere, doneWhere } from './task-here.js';

/**
 * A board task on a factory's plan (BLG-1572): Claim one nobody holds, then Start Here (its worktree
 * starts on the factory, Claimed, yours); Release for whoever has it or an admin. One someone else
 * holds says who.
 */
export function TaskClaim({ factory, task, you }: { readonly factory: FactoryView; readonly task: ClaimableTask; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const { home, ui } = useBeluga();
  const machine = useMachines(home).find((m) => factory.id.startsWith(m.id));
  const [busy, setBusy] = useState(false);
  const state = taskClaimState(task, you, factory.you.role === 'admin');
  const ref = { kind: 'task' as const, id: task.key };
  const startHere = async (): Promise<void> => {
    if (!machine) return;
    setBusy(true);
    try {
      const client = await clientOf(machine, { home, windowUi: ui.windowStore });
      await client.call('board.start', task.key, { claude: true });
      toast(home, `${task.key} started on ${factory.name}`, 'success');
    } catch (err) {
      toast(home, `Couldn’t start ${task.key} on ${factory.name}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const holder = task.claimedBy && task.claimedBy !== you ? nameIn(factory, task.claimedBy) : undefined;
  return (
    <span data-task-claim={state}>
      {holder ? <span>{holder} has it{task.on ? ` · ${doneWhere(task)}` : ''}</span> : null}
      {!holder && task.on ? <span>You do it {doneWhere(task)}</span> : null}
      {state === 'free' ? (
        <>
          <Button size="small" onClick={() => void call('factory.claim', [factory.id, ref], `${task.key} is yours now.`)}>
            Claim
          </Button>
          <DoItHere factory={factory} task={task} />
        </>
      ) : null}
      {state === 'yours' ? (
        <Button size="small" variant="primary" disabled={busy || !machine} onClick={() => void startHere()}>
          Start Here
        </Button>
      ) : null}
      {state === 'yours' || state === 'release' ? (
        <Button size="small" variant="quiet" onClick={() => void call('factory.release', [factory.id, ref], `${task.key} is free again.`)}>
          Release
        </Button>
      ) : null}
    </span>
  );
}
