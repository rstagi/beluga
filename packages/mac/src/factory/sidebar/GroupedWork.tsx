import { useMemo } from 'react';
import type { Workspace } from '@beluga/workspaces/types.js';
import { isPlanOwned } from '@beluga/core/plans/owner.js';
import { rowHolders } from '@beluga/core/threads/holder.js';
import { useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { Section } from '../../layout/sidebar-parts.js';
import { WorkspaceWithAgents } from '../../layout/SubAgents.js';
import type { RemoteWorkspace, Tagged } from '../../machines/remote-work.js';
import { RemoteWorkRow } from '../../machines/RemoteRows.js';
import { type FactoryMark, HERE, ME, type Placed, groupRows } from './sidebar-model.js';
import { useSidebarWork } from './use-sidebar-work.js';

/**
 * Group By place or person (BLG-1587): the same chats and worktrees the sidebar lists, under one of
 * the sidebar's own section headers per place (This Mac, each computer, each factory) or per person.
 */

type GroupRow = Placed & ({ readonly key: string; readonly local: Workspace } | { readonly key: string; readonly remote: Tagged<RemoteWorkspace>; readonly mark?: FactoryMark | undefined });

export function GroupedWork() {
  const { sources, marks, places, people, filter } = useSidebarWork();
  const local = useApp(
    (st) => {
      const holders = rowHolders(st);
      return st.projects.flatMap((p) => p.workspaces.filter((w) => w.kind !== 'main' && !w.archived && !holders.has(w.id) && !isPlanOwned(st, w.id)));
    },
    sameDeep,
  );
  const groups = useMemo(() => {
    const rows: GroupRow[] = [
      ...local.map((w) => ({ key: w.id, place: HERE, person: ME, local: w })),
      ...sources.flatMap((src) =>
        (src.snapshot?.projects ?? []).flatMap((p) =>
          p.workspaces
            .filter((w) => w.kind !== 'main')
            .map((w) => {
              const mark = marks.get(`${src.machine.id}/${w.id}`);
              const remote: Tagged<RemoteWorkspace> = { machine: src.machine, item: w, offline: !src.live || src.machine.status !== 'online', ...(src.at !== undefined ? { at: src.at } : {}) };
              return { key: `${src.machine.id}/${w.id}`, place: mark?.place ?? src.machine.id, person: mark?.person ?? ME, remote, mark };
            }),
        ),
      ),
    ];
    return groupRows(rows, filter, { places, people });
  }, [local, sources, marks, places, people, filter]);
  return (
    <>
      {groups.map((g) => (
        <Section key={g.key} id={`group:${filter.group}:${g.key}`} title={g.label} count={g.rows.length}>
          <div data-group-by={filter.group} data-group-key={g.key}>
            {g.rows.map((r) => ('local' in r ? <WorkspaceWithAgents key={r.key} ws={r.local} indent={0} /> : <RemoteWorkRow key={r.key} t={r.remote} indent={0} mark={r.mark} />))}
          </div>
        </Section>
      ))}
    </>
  );
}
