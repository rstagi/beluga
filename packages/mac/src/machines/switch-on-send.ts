import { useSyncExternalStore } from 'react';
import { continueOn } from '@beluga/machines/move.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { useMachine } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { type HeldTarget, type MoveTarget, useMoveTargets } from './move-targets.js';
import { carryImages } from './carry-images.js';
import { onMachine } from './pane-model.js';
import { noteStarted } from './started.js';

/**
 * Runs on, in a worktree that has started (BLG-1413): picking another computer (or This Mac) moves
 * nothing yet. The chip shows the pick and can be undone; your next message runs Continue On to it
 * (src/machines/move.ts: its branch, changes not committed, scratch folder and conversation) and
 * then goes to its agent there, so the conversation goes on where you picked. While its agent is
 * at work, the move waits for its turn to end. A computer of yours that's asleep is offered too
 * (BLG-1431): Send wakes it first (machines.reach), as starting new work there does; if it doesn't
 * answer, nothing moves and the message stays in the box with the no-answer words.
 */

/** Where the pick goes: a computer's id, or `here` for This Mac. */
export type SwitchTo = string;
export const SWITCH_HERE = 'here';

export interface WorktreeSwitch {
  readonly to: SwitchTo;
  /** picked: waits for Send; waiting: its agent's turn first; moving: on its way; failed: it stayed. */
  readonly phase: 'picked' | 'waiting' | 'moving' | 'failed';
  /** The step it's on ("Sending beluga/x…"), or why it failed. */
  readonly words?: string;
}

let switches: Readonly<Record<string, WorktreeSwitch>> = {};
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A worktree's pick is per pane (This Mac's, or a computer's page). */
const keyOf = (machine: string | undefined, wsId: string): string => `${machine ?? SWITCH_HERE}:${wsId}`;

function put(key: string, next: WorktreeSwitch | undefined): void {
  const { [key]: _gone, ...rest } = switches;
  switches = next ? { ...rest, [key]: next } : rest;
  for (const l of [...listeners]) l();
}

const toOf = (t: MoveTarget): SwitchTo => t.machine?.id ?? SWITCH_HERE;

export interface SwitchControl {
  readonly pending: WorktreeSwitch | undefined;
  /** Where it can go: awake first, then asleep (woken on Send). */
  readonly targets: readonly MoveTarget[];
  /** Your computers it can't go to now (another version), each with why. */
  readonly held: readonly HeldTarget[];
  /** Where it is now. */
  readonly fromName: string;
  /** The computer it's picked for (none: not picked, or gone from the list). */
  readonly target: MoveTarget | undefined;
  readonly pick: (to: SwitchTo) => void;
  readonly undo: () => void;
  /** Send with a pick waiting: the move, then `text` to its agent there. False: no pick, send as usual. */
  readonly send: (text: string, putBack: (text: string) => void) => boolean;
}

/** The pick for a started worktree on this pane, and the move it makes on Send. */
export function useWorktreeSwitch(ws: Workspace | undefined): SwitchControl | undefined {
  const machine = useMachine();
  const actions = useActions();
  const where = useMoveTargets();
  const key = ws ? keyOf(machine, ws.id) : '';
  const pending = useSyncExternalStore(subscribe, () => (key ? switches[key] : undefined));
  if (!ws || where.none || ws.kind !== 'worktree' || !ws.branch || ws.archived) return undefined;
  const targets = [...where.targets, ...where.asleep];
  const target = pending ? targets.find((t) => toOf(t) === pending.to) : undefined;

  const run = async (picked: MoveTarget, text: string, putBack: (text: string) => void): Promise<void> => {
    const at = (phase: WorktreeSwitch['phase'], words?: string): void => put(key, { to: toOf(picked), phase, ...(words ? { words } : {}) });
    at('moving', picked.asleep ? `Waking ${picked.place.name}…` : undefined);
    let t = picked;
    let to: Awaited<ReturnType<typeof where.clientFor>>;
    let made: string;
    try {
      t = await where.reach(picked, ws.agent?.runtime ?? 'claude');
      if (picked.asleep) at('moving');
      to = await where.clientFor(t);
      made = await continueOn({
        from: where.fromClient,
        to,
        workspaceId: ws.id,
        fromPlace: where.from,
        toPlace: t.place,
        projectThere: (project) => where.projectOn(t, to, project, (words) => at('moving', words)),
        wait: true,
        onStep: (words) => at('moving', words),
        // Said after its step: the chip says it waits for the turn.
        onWaiting: () => at('waiting'),
      });
    } catch (err) {
      putBack(text);
      // The chip already says "Stays on …": its words are only why.
      at('failed', err instanceof Error ? err.message : String(err));
      return;
    }
    if (t.machine) noteStarted(t.machine.id, `ws:${made}`);
    put(key, undefined);
    const page = { kind: 'workspace' as const, id: made, tab: 'chat' as const };
    actions.run({ type: 'view', view: t.machine ? onMachine(t.machine.id, page) : page });
    // Its agent there gets the conversation with this message (carryFrom). It moved either way:
    // a message that didn't go waits in the box there.
    // Pictures pasted where it was go with it (carry-images.ts).
    await carryImages(where.fromClient, to, text)
      .then((carried) => to.call('session.submit', carried, { channel: `ws:${made}` }))
      .catch(() => putBack(text));
  };

  return {
    pending,
    targets,
    held: where.held,
    fromName: where.from.name,
    target,
    // Picking where it is now (or a computer no longer there) takes the pick back.
    pick: (to) => put(key, targets.some((t) => toOf(t) === to) ? { to, phase: 'picked' } : undefined),
    undo: () => put(key, undefined),
    send: (text, putBack) => {
      if (!pending) return false;
      // The computer picked left the list before Send (BLG-1426: removed, or now on another version): the message stays in the box, never sent here unasked.
      if (!target) {
        if (pending.phase !== 'picked') return false;
        putBack(text);
        put(key, { to: pending.to, phase: 'failed', words: 'the computer you picked can’t take it now: pick another, or Dismiss to send it here' });
        return true;
      }
      // On its way: this message waits in the box, for the worktree where it lands.
      if (pending.phase === 'moving' || pending.phase === 'waiting') putBack(text);
      else void run(target, text, putBack);
      return true;
    },
  };
}
