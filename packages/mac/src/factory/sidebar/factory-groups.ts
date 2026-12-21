// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { FactoryView } from '../../../../../src/shared/factory.js';
import type { RemoteSource, RemoteWorkspace, Tagged } from '../../machines/remote-work.js';
import { type FactoryMark, ME } from './sidebar-model.js';

/**
 * The sidebar's Factories section (BLG-1629), as plain data: one group per factory you're in, with
 * your items there (Mine) and other members' (Others', folded by default). A factory's items stay out
 * of your own Chats and Projects unless you ask for them there. No DOM (tests/factory-sidebar-model.test.ts).
 */

/** The section's own fold, and each factory's, in the window's folded list (like any sidebar section). */
export const FACTORIES_SECTION = 'factories';
export const factoryFoldKey = (id: string): string => `factory:${id}`;
/** Others' starts folded: this key in the folded list means it's open. */
export const othersOpenKey = (id: string): string => `factory-others-open:${id}`;

/** Whether a factory's Others' is open: folded until you open it. */
export const othersOpen = (folded: readonly string[], id: string): boolean => folded.includes(othersOpenKey(id));

/** The folded list with one key turned the other way. */
export const toggled = (folded: readonly string[], key: string): string[] => (folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key]);

export type FactoryRow = Tagged<RemoteWorkspace> & { readonly mark: FactoryMark | undefined };

export interface FactoryGroup {
  readonly factory: FactoryView;
  /** The computer the factory is (its rows open there); none while no screen of it is open yet. */
  readonly machine?: string;
  readonly mine: readonly FactoryRow[];
  readonly others: readonly FactoryRow[];
}

/** A factory's chats and worktrees, as `factorySource` turned them, split into yours and others'. */
export function factoryGroupsOf(
  factories: readonly FactoryView[],
  sources: readonly RemoteSource[],
  marks: ReadonlyMap<string, FactoryMark>,
  machineOf: (f: FactoryView) => string,
): FactoryGroup[] {
  return factories.map((factory) => {
    const machine = machineOf(factory);
    const src = sources.find((s) => s.machine.id === machine);
    if (!src) return { factory, mine: [], others: [] };
    const offline = !src.live || src.machine.status !== 'online';
    const rows: FactoryRow[] = (src.snapshot?.projects ?? []).flatMap((p) =>
      p.workspaces
        .filter((w) => w.kind !== 'main')
        .map((w) => ({ machine: src.machine, item: w, offline, ...(src.at !== undefined ? { at: src.at } : {}), mark: marks.get(`${machine}/${w.id}`) })),
    );
    const mine = rows.filter((r) => (r.mark?.person ?? ME) === ME);
    return { factory, machine, mine, others: rows.filter((r) => !mine.includes(r)) };
  });
}

/** Your own lists' sources: a factory's go only while you asked for its work with your own. */
export const ownListSources = (sources: readonly RemoteSource[], isFactory: (machine: string) => boolean, withMine: boolean): RemoteSource[] =>
  withMine ? [...sources] : sources.filter((s) => !isFactory(s.machine.id));

/**
 * Who is online there, for the group's line: you count while the factory is online (you are reaching
 * it now), even when its list of members is older than your link.
 */
export function factoryPresence(factory: Pick<FactoryView, 'online' | 'members'>, you: string | undefined): { readonly online: number; readonly total: number } {
  const online = factory.members.filter((m) => m.online || (factory.online && m.peerId === you)).length;
  return { online, total: factory.members.length };
}

/** The group's line under its name, and its tooltip. */
export function presenceLine(factory: Pick<FactoryView, 'online' | 'members' | 'name'>, you: string | undefined): string {
  if (!factory.online) return `${factory.name} is offline`;
  const { online, total } = factoryPresence(factory, you);
  return `${online} of ${total} online`;
}
