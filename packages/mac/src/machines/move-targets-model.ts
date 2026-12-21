import type { ContinueOnInput } from '@beluga/machines/move.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { MovePlace } from '@beluga/machines/move-plan.js';
import type { FactoryView, RunsWith } from '@beluga/shared/factory.js';
import { chosenChoice, runsWithChoices } from '../factory/item/runs-with-model.js';
import { switchPlaces, withFactories } from './runs-on-model.js';

/** Where work can move to (move-targets.ts): a place, and its computer (none: This Mac). */
export interface MoveTarget {
  readonly place: MovePlace;
  /** The computer (none: This Mac). */
  readonly machine?: MachineView;
  /** It doesn't answer now: a started worktree's Send wakes it first (BLG-1431). */
  readonly asleep?: boolean;
}

/** A computer of yours shown but not pickable, and why (BLG-1431: on another version). */
export interface HeldTarget {
  readonly machine: MachineView;
  readonly why: string;
}

export interface MovePlaces {
  /** No computer is paired and you're in no factory: there's nowhere to move to. */
  readonly none: boolean;
  readonly from: MovePlace;
  readonly targets: readonly MoveTarget[];
  readonly asleep: readonly MoveTarget[];
  readonly held: readonly HeldTarget[];
}

/**
 * Where work on the page you're on (`machine`: a computer's or a factory's pane, none: This Mac) can
 * move to. Your computers and the factories you're in (BLG-1530): machines.list leaves a member's
 * factory out, so without them a member with no computer of their own, on a factory's chat, had
 * nowhere to go, not even This Mac, and Continue On ▸ never showed. A factory that is offline is
 * left out: nothing wakes it.
 */
export function movePlaces(own: readonly MachineView[], factories: readonly Pick<FactoryView, 'id' | 'name' | 'online'>[], machine: string | undefined, hereName: string): MovePlaces {
  const machines = withFactories(own, factories);
  const isFactory = (m: MachineView): boolean => factories.some((f) => f.id.startsWith(m.id));
  const from: MovePlace = machine ? { id: machine, name: machines.find((m) => m.id === machine)?.name ?? 'that computer' } : { name: hereName };
  const places = switchPlaces(machines, machine);
  const at = (m: MachineView, asleep = false): MoveTarget => ({ place: { id: m.id, name: m.name }, machine: m, ...(asleep ? { asleep } : {}) });
  return {
    none: !machines.length,
    from,
    targets: [...(machine ? [{ place: { name: hereName } }] : []), ...places.filter((p) => !p.held && !p.asleep).map((p) => at(p.machine))],
    asleep: places.filter((p) => !p.held && p.asleep && !isFactory(p.machine)).map((p) => at(p.machine, true)),
    held: places.flatMap((p) => (p.held ? [{ machine: p.machine, why: p.held }] : [])),
  };
}

/** What Continue On ▸ hands continueOn: from the page's computer (a factory's member link too) to the target's. */
export function continueOnInput<C extends ContinueOnInput['from']>(
  where: { readonly from: MovePlace; readonly fromClient: C },
  target: MoveTarget,
  to: C,
  workspaceId: string,
  projectThere: ContinueOnInput['projectThere'],
  opts: { readonly wait?: boolean; readonly arrive?: ContinueOnInput['arrive'] } = {},
): ContinueOnInput {
  return {
    from: where.fromClient,
    to,
    workspaceId,
    fromPlace: where.from,
    toPlace: target.place,
    projectThere,
    ...(opts.wait ? { wait: true } : {}),
    ...(opts.arrive ? { arrive: opts.arrive } : {}),
  };
}

/** One Runs With choice under a factory row: what the work runs with there. */
export interface ArriveChoice {
  readonly key: string;
  readonly label: string;
  readonly runsWith: RunsWith;
  readonly why?: string;
  /** Your current pick there (or its default). */
  readonly picked: boolean;
}

/** A row of Continue On ▸: a place, and on a factory Open or Private with what it runs with there. */
export interface ContinueRow {
  readonly label: string;
  readonly target: MoveTarget;
  readonly hint?: string;
  /** Only on a factory. */
  readonly access?: 'open' | 'private';
  /** Only on a factory: step 3 of docs/factory.md, "Pick what it runs with on the factory". */
  readonly choices?: readonly ArriveChoice[];
}

type FactoryLike = Pick<FactoryView, 'id' | 'name' | 'you' | 'runners'>;

/** The factory a target is (its computer's id starts the factory's key), if it is one. */
export const factoryOf = <F extends Pick<FactoryView, 'id'>>(t: MoveTarget, factories: readonly F[]): F | undefined => (t.machine ? factories.find((f) => f.id.startsWith(t.machine!.id)) : undefined);

/**
 * Continue On ▸'s rows (BLG-1536): This Mac and each computer as one row; each factory twice, Open
 * and Private, each opening what it runs with there (your sign-in, the factory's own, its local
 * models). `stored`: your kept Runs With pick for a factory.
 */
export function continueRows(targets: readonly MoveTarget[], factories: readonly FactoryLike[], stored: (factory: string) => string | null): ContinueRow[] {
  return targets.flatMap((t): ContinueRow[] => {
    const factory = factoryOf(t, factories);
    if (!factory) return [{ label: t.place.name, target: t }];
    const all = runsWithChoices(factory);
    const pick = chosenChoice(all, stored(factory.id));
    const choices = all.map((c): ArriveChoice => ({ key: c.key, label: c.label, runsWith: c.runsWith, ...(c.why ? { why: c.why } : {}), picked: c.key === pick?.key }));
    return [
      { label: t.place.name, target: t, access: 'open', hint: `Open: everyone on ${factory.name} sees it and can work on it`, choices },
      { label: `${t.place.name}, Private`, target: t, access: 'private', hint: 'Only you, and whom you let in, see it there', choices },
    ];
  });
}
