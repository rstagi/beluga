import type { PilotDeps } from '../core/plans/pilot.js';
import { type MilestonePlace, type MilestonePlaces, awayWork } from '../core/plans/remote-milestone.js';
import type { Session } from '../core/session.js';
import { installedVersion } from '../core/version.js';
import { readyThere } from './continue-there.js';
import { ownDevicesPort } from './own-devices.js';
import { placeNewWork } from './placement.js';
import { machinesOf } from './registry.js';

/**
 * Where a plan's milestones can be built (BLG-1559), as this daemon reaches it: your own computers
 * and the factories you're in, over the links Continue On uses. `runsOn` is a computer's or a
 * factory's id or name, `here`, or `best` (the placement rule, counting a factory's limits).
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function milestonePlaces(session: Session): MilestonePlaces {
  const hereName = (): string => machinesOf(session)?.hereName?.() ?? 'this computer';
  const devices = () => {
    const machines = machinesOf(session);
    return machines ? ownDevicesPort(machines, { version: installedVersion() }).list() : [];
  };
  const factories = () => session.store.getState().factories ?? [];
  const placeOf = (id: string, name?: string): MilestonePlace | undefined => {
    const d = devices().find((x) => x.id === id);
    return d ? { id: d.id, name: name ?? d.name, online: d.online && !d.cannot } : undefined;
  };
  return {
    resolve: (runsOn, runtime) => {
      const want = runsOn.trim().toLowerCase();
      if (!want || want === 'here') return 'here';
      if (want === 'best') {
        const machines = machinesOf(session);
        if (!machines) return 'here';
        const picked = placeNewWork('best', machines.list(), { name: hereName() }, { ...(runtime ? { runtime } : {}), factories: factories() });
        return picked.where === 'here' ? 'here' : placeOf(picked.id, picked.name);
      }
      const all = devices();
      const device = all.find((d) => d.id === runsOn) ?? all.find((d) => d.name.toLowerCase() === want);
      if (device) return placeOf(device.id);
      // A factory by its name or id: the computer it runs on.
      const factory = factories().find((f) => f.id === runsOn || f.name.toLowerCase() === want);
      const on = factory && all.find((d) => factory.id.startsWith(d.id));
      return on ? placeOf(on.id, factory.name) : undefined;
    },
    names: () => ['here', 'best', ...devices().map((d) => d.name), ...factories().map((f) => f.name)],
    hereName,
  };
}

/** The daemon's milestones-elsewhere wiring for the plan pilot; none without worktrees. */
export function milestoneAway(session: Session): PilotDeps['away'] {
  const ws = session.workspaces;
  if (!ws) return undefined;
  const places = milestonePlaces(session);
  const link = <T>(id: string, work: (remote: { call(method: string, ...args: unknown[]): Promise<unknown> }) => Promise<T>): Promise<T> => {
    const machines = machinesOf(session);
    if (!machines) return Promise.reject(new Error('Building a milestone on another computer needs the Beluga app'));
    return ownDevicesPort(machines, { version: installedVersion() }).link!(id, work);
  };
  return {
    places,
    work: awayWork({
      link,
      readyThere: (remote, name, project) => readyThere(remote, name, project, sleep),
      project: (id) => {
        const p = session.store.getState().projects.find((x) => x.id === id && x.root);
        return p ? { root: p.root, name: p.name } : undefined;
      },
      hereName: places.hereName!,
      makeWorktree: async (project, name, branch, from) => {
        const made = await ws.manager.createWorktreeOn(project, name, branch, { continuedFrom: from });
        await ws.refresh();
        return { id: made.id, path: made.path };
      },
      dropWorktree: async (id) => void (await ws.archive(id, true, { quiet: true })),
      saveHistory: (id, items) => ws.manager.saveHistory(id, items),
    }),
  };
}
