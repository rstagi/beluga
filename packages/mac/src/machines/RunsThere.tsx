import { useEffect, useSyncExternalStore } from 'react';
import { channelOf } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { continueOn } from '@beluga/machines/move.js';
import type { MachineView } from '@beluga/machines/machines.js';
import { Button } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { type UiStore, toast, useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { sameDeep } from '../lib/stable.js';
import { MachineMark } from './MachineMark.js';
import { seenAgo } from './model.js';
import { type MoveHere, dueMoves, getMoves, moveKey, putMove, subscribeMoves } from './move-here-model.js';
import { projectHere } from './move-targets.js';
import { clientOf } from './start-there.js';
import { useMachines } from './use-machines.js';
import c from './machines.module.css';

/**
 * A worktree that runs on another computer of yours (BLG-1466), on its page here: a line above the
 * box says where it runs and that you drive it from here, with Move to This Mac. While that
 * computer is off, the line says so and offers Move When It's Back, which waits (machines/move-here-model.ts)
 * and starts by itself once it answers.
 */

const useMoves = () => useSyncExternalStore(subscribeMoves, getMoves);

/** The worktree on this page, when it runs on one of your computers and can move. */
function useRemoteWorktree(): { readonly id: string; readonly name: string } | undefined {
  const machine = useMachine();
  const found = useApp((st) => {
    const channel = channelOf(st.view);
    if (!channel.startsWith('ws:')) return undefined;
    const ws = st.projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3));
    return ws && ws.kind === 'worktree' && ws.branch && !ws.archived ? { id: ws.id, name: ws.name } : undefined;
  }, sameDeep);
  return machine ? found : undefined;
}

export function RunsThereStrip() {
  const { home } = useBeluga();
  const machineId = useMachine();
  const ws = useRemoteWorktree();
  const machines = useMachines(home);
  const moves = useMoves();
  const actions = useActions();
  const machine = machines.find((m) => m.id === machineId);
  const key = machine && ws ? moveKey(machine.id, ws.id) : '';
  const move = key ? moves[key] : undefined;

  // Done: open it here, where it now runs.
  useEffect(() => {
    if (move?.phase !== 'done' || !move.made) return;
    putMove(key, undefined);
    actions.run({ type: 'view', view: { kind: 'workspace', id: move.made, tab: 'chat' } });
  }, [move, key, actions]);

  if (!machine || !ws) return null;
  const here = upFirst(thisComputer());
  const online = machine.status === 'online';
  const ask = (): void => putMove(key, { machine: machine.id, machineName: machine.name, wsId: ws.id, wsName: ws.name, phase: 'waiting' });
  const cancel = (): void => putMove(key, undefined);
  const { title, sub, action } = stripWords(machine, move, here, online, { ask, cancel });

  return (
    <div className={c.runsThere} role="status" aria-label={`Runs on ${machine.name}`}>
      <MachineMark machine={machine} size={14} />
      <span className={c.runsThereWords}>
        <span className={c.runsThereTitle}>{title}</span>
        {sub ? <span className={c.runsThereSub}>{sub}</span> : null}
      </span>
      {action ? (
        <Button variant="quiet" size="small" onClick={action.run}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

interface StripWords {
  readonly title: string;
  readonly sub?: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

function stripWords(machine: MachineView, move: MoveHere | undefined, here: string, online: boolean, on: { ask: () => void; cancel: () => void }): StripWords {
  const name = machine.name;
  if (move?.phase === 'moving' || move?.phase === 'done') return { title: `Moving to ${here}…`, ...(move.words ? { sub: move.words } : {}) };
  if (move?.phase === 'waiting') {
    return online
      ? { title: `Moving to ${here}…`, sub: `${name} answers: starting the move` }
      : { title: `Moves to ${here} when ${name} is back`, sub: 'Its branch, changes and conversation are on it, so the move waits for it', action: { label: 'Cancel', run: on.cancel } };
  }
  if (move?.phase === 'failed') return { title: `Couldn’t move it to ${here}`, sub: `${move.words ?? 'Something went wrong'}. It stays on ${name}.`, action: { label: 'Try Again', run: on.ask } };
  if (online) return { title: `Runs on ${name}`, sub: `You drive it from here. Its files and agent are on ${name}.`, action: { label: `Move to ${here}`, run: on.ask } };
  const seen = machine.lastSeen ? `, seen ${seenAgo(Date.now() - machine.lastSeen)}` : '';
  return { title: `Runs on ${name}, which is offline${seen}`, sub: `Moving it to ${here} needs ${name} on.`, action: { label: 'Move When It’s Back', run: on.ask } };
}

/** Starts each waiting Move to This Mac once its computer answers (mounted once, App). */
export function useMoveHereRunner(home: SocketClient, windowUi: UiStore): void {
  const machines = useMachines(home);
  const moves = useMoves();
  useEffect(() => {
    const online = new Set(machines.filter((m) => m.status === 'online').map((m) => m.id));
    for (const move of dueMoves(moves, online)) {
      const machine = machines.find((m) => m.id === move.machine);
      if (machine) void runMove(home, windowUi, machine, move);
    }
  }, [machines, moves, home, windowUi]);
}

async function runMove(home: SocketClient, windowUi: UiStore, machine: MachineView, move: MoveHere): Promise<void> {
  const key = moveKey(move.machine, move.wsId);
  const here = upFirst(thisComputer());
  const step = (words: string): void => putMove(key, { ...move, phase: 'moving', words });
  step(`Reaching ${machine.name}…`);
  try {
    const from = await clientOf(machine, { home, windowUi });
    const made = await continueOn({
      from,
      to: home,
      workspaceId: move.wsId,
      fromPlace: { id: machine.id, name: machine.name },
      toPlace: { name: here },
      projectThere: (project) => projectHere(home, project),
      wait: true,
      onStep: step,
    });
    putMove(key, { ...move, phase: 'done', made });
    toast(home, `${move.wsName} now runs on ${here}, with its branch, changes and conversation`, 'success');
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    putMove(key, { ...move, phase: 'failed', words: why });
    toast(home, `Couldn’t move ${move.wsName} to ${here}: ${why}. It stays on ${machine.name}.`, 'error');
  }
}
