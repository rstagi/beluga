import { useMemo } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { useApp } from '../../lib/beluga.js';
import { usePrefs } from '../../lib/prefs.js';
import { computerTitle } from '../../lib/os-words.js';
import type { RemoteSource, Tagged } from '../../machines/remote-work.js';
import { useRemoteSources } from '../../machines/use-remote.js';
import { useFactories } from '../join/factories.js';
import { youIn } from '../page/page-model.js';
import { usePlaceFilter } from './place-filter.js';
import { ownListSources } from './factory-groups.js';
import { type FactoryMark, HERE, ME, type Named, type PlaceFilter, factoryListItems, factorySource, peopleOf, placeShows } from './sidebar-model.js';

/**
 * Every computer's and factory's work for the sidebar (BLG-1587): a factory's chats and worktrees as
 * its computer's rows, each with its marks, and only the rows the place filter shows. The sidebar's
 * remote rows (machines/RemoteRows.tsx) read this instead of the raw sources.
 */
export interface SidebarWork {
  /** The sources with only the rows that show: a factory's only with "Show factory work with my own" (BLG-1629). */
  readonly sources: readonly RemoteSource[];
  /** Every factory's source, turned into its rows and unfiltered: the Factories section reads these. */
  readonly factorySources: readonly RemoteSource[];
  /** A factory row's marks, by "computer id/workspace id". */
  readonly marks: ReadonlyMap<string, FactoryMark>;
  /** The places the filter can pick, This Mac first. */
  readonly places: readonly Named[];
  /** The people the filter can pick, you first. */
  readonly people: readonly Named[];
  readonly factories: readonly FactoryView[];
  readonly filter: PlaceFilter;
}

/** The factory a computer is (its id starts with the computer's), if it is one. */
export const factoryOn = (factories: readonly Pick<FactoryView, 'id'>[], machine: string): number => factories.findIndex((f) => f.id.startsWith(machine));

export function useSidebarWork(): SidebarWork {
  const raw = useRemoteSources();
  const factories = useFactories();
  const self = useApp((st) => st.network.self?.peerId);
  const filter = usePlaceFilter();
  const withMine = usePrefs().factoryWorkWithMine;
  return useMemo(() => {
    const marks = new Map<string, FactoryMark>();
    const isFactory = (machine: string): boolean => factoryOn(factories, machine) >= 0;
    const turnedAll = raw.map((src) => {
      const factory = factories[factoryOn(factories, src.machine.id)];
      const turned = factory ? factorySource(src, factory, youIn(factory, self)) : undefined;
      for (const [id, m] of turned?.marks ?? []) marks.set(`${src.machine.id}/${id}`, m);
      return { src, factory, turned };
    });
    const factorySources = turnedAll.flatMap((x) => (x.turned ? [x.turned.source] : []));
    const own = new Set(ownListSources(raw, isFactory, withMine));
    const sources = turnedAll.filter((x) => own.has(x.src)).map(({ src, factory, turned }) => {
      const source = turned?.source ?? src;
      const place = factory?.id ?? src.machine.id;
      if (!source.snapshot) return source;
      const projects = source.snapshot.projects.flatMap((p) => {
        const work = p.workspaces.filter((w) => w.kind !== 'main');
        const kept = p.workspaces.filter((w) => w.kind === 'main' || placeShows(filter, { place, person: turned?.marks.get(w.id)?.person ?? ME }));
        // A project whose rows all went goes too; one with none to begin with stays as it was.
        if (work.length && kept.every((w) => w.kind === 'main')) return [];
        if (!work.length && !placeShows(filter, { place, person: ME })) return [];
        return [{ ...p, workspaces: kept }];
      });
      return { ...source, snapshot: { ...source.snapshot, projects } };
    });
    const places: Named[] = [
      { id: HERE, label: `This ${computerTitle()}` },
      ...raw.filter((s) => factoryOn(factories, s.machine.id) < 0).map((s) => ({ id: s.machine.id, label: s.machine.name })),
      ...(withMine ? factories.map((f) => ({ id: f.id, label: f.name })) : []),
    ];
    // Off, no factory's rows are in your own lists: no one else to pick either.
    const people = withMine ? peopleOf(factories, (f) => youIn(f, self)) : peopleOf([], () => undefined);
    return { sources, factorySources, marks, places, people, factories, filter };
  }, [raw, factories, self, filter, withMine]);
}

/** Your computers' sources without the factories (Work and Sentinel list a factory's own items instead). */
export function useComputerSources(): readonly RemoteSource[] {
  const raw = useRemoteSources();
  const factories = useFactories();
  return useMemo(() => raw.filter((s) => factoryOn(factories, s.machine.id) < 0), [raw, factories]);
}

/**
 * A factory's plans or sentinels for Work and Sentinel (BLG-1587), as a computer's rows (opened on the
 * factory's computer) with the same marks as the sidebar, and only those the place filter shows.
 */
export function useFactoryList(kind: 'plan' | 'sentinel'): Array<Tagged<{ readonly id: string; readonly title: string; readonly project?: string; readonly mark: FactoryMark }>> {
  const raw = useRemoteSources();
  const factories = useFactories();
  const self = useApp((st) => st.network.self?.peerId);
  const filter = usePlaceFilter();
  return useMemo(
    () =>
      raw.flatMap((src) => {
        const factory = factories[factoryOn(factories, src.machine.id)];
        if (!factory) return [];
        const offline = !src.live || src.machine.status !== 'online';
        return factoryListItems(factory, kind, youIn(factory, self))
          .filter((x) => placeShows(filter, x.mark))
          .map((item) => ({ machine: src.machine, item, offline, ...(src.at !== undefined ? { at: src.at } : {}) }));
      }),
    [raw, factories, self, filter, kind],
  );
}
