import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { MovePlace } from '@beluga/machines/move-plan.js';
import { sameRepo } from '@beluga/shared/repo-key.js';
import { useBeluga } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { useMemo } from 'react';
import { useFactories } from '../factory/join/factories.js';
import { type HeldTarget, type MoveTarget, movePlaces } from './move-targets-model.js';
import { clientOf, plasticReady, projectReadyOn, reachNow } from './start-there.js';
import { useMachines } from './use-machines.js';

/**
 * Where Move To ▸ can send work from the page you're on (BLG-806, BLG-807): your other computers
 * that can take it now, and This Mac from a computer's page. Each knows its client and finds the
 * work's project there (by origin, else name), getting it ready on a computer that lacks it.
 */

export type { HeldTarget, MoveTarget } from './move-targets-model.js';

export interface MoveTargets {
  /** No computer is paired: there's nowhere to move to. */
  readonly none: boolean;
  /** Where the work is now. */
  readonly from: MovePlace;
  /** That computer's client (the page's). */
  readonly fromClient: SocketClient;
  readonly targets: readonly MoveTarget[];
  /** Your computers that don't answer now: only a started worktree's Runs on offers them (it wakes them on Send). */
  readonly asleep: readonly MoveTarget[];
  /** Your computers on another version: shown, not pickable. */
  readonly held: readonly HeldTarget[];
  /** Wakes a sleeping computer (machines.reach, a few tries) and checks it can run `runtime`; throws the no-answer words. */
  readonly reach: (t: MoveTarget, runtime: string) => Promise<MoveTarget>;
  readonly clientFor: (t: MoveTarget) => Promise<SocketClient>;
  /** The project's id there; `say` hears each step of getting it ready. */
  readonly projectOn: (t: MoveTarget, client: SocketClient, project: { readonly name: string; readonly origin?: string }, say: (words: string) => void) => Promise<string>;
}

/** A project on This Mac: the one with the same origin, else the same name. */
export async function projectHere(home: SocketClient, project: { readonly name: string; readonly origin?: string }): Promise<string> {
  const mine = home.store.getState().projects.filter((p) => p.root && !p.error);
  if (project.origin) {
    for (const p of mine) {
      const origin = (await home.call('projects.origin', p.id).catch(() => null)) as string | null;
      if (origin && sameRepo(origin, project.origin)) return p.id;
    }
  }
  const named = mine.find((p) => p.name === project.name);
  if (named) return named.id;
  throw new Error(`${upFirst(thisComputer())} doesn’t have ${project.name}: add it, then move it again`);
}

export function useMoveTargets(): MoveTargets {
  const { home, client, machine, ui } = useBeluga();
  const machines = useMachines(home);
  const factories = useFactories();
  const hereName = upFirst(thisComputer());
  // Your computers and the factories you're in: a member's factory isn't one of their computers.
  const p = useMemo(() => movePlaces(machines, factories, machine, hereName), [machines, factories, machine, hereName]);
  const at = (m: MachineView): MoveTarget => ({ place: { id: m.id, name: m.name }, machine: m });
  return {
    none: p.none,
    from: p.from,
    fromClient: client,
    targets: p.targets,
    asleep: p.asleep,
    held: p.held,
    reach: async (t, runtime) => (t.machine && t.asleep ? at(await reachNow(home, t.machine, runtime)) : t),
    clientFor: async (t) => (t.machine ? clientOf(t.machine, { home, windowUi: ui.windowStore }) : home),
    projectOn: async (t, to, project, say) => {
      if (!t.machine) return projectHere(home, project);
      // A Plastic project: made there on the branch it's on where it comes from, code only when it is there.
      const from = project.origin?.startsWith('plastic:') ? client.store.getState().projects.find((p) => p.name === project.name && p.root) : undefined;
      const plastic = from ? await plasticReady(client, from.id) : undefined;
      return projectReadyOn(to, t.machine, { ...project, ...(plastic ? { plastic } : {}) }, () => say(`Getting ${project.name} ready on ${t.place.name}…`));
    },
  };
}
