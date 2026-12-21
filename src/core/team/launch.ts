import { keepFriendOffer } from '../friend-offers.js';
import type { GitHubRepo } from '../../workspaces/github.js';
import type { NoticeEvent } from '../notify.js';
import { type NetworkService, watchNetwork } from '../network.js';
import { machinesOf } from '../../machines/registry.js';
import type { Store } from '../store.js';
import { TeamBoards, type TeamDeps, type TeamPart } from './service.js';

/**
 * Team boards for the daemon (core/team/service.ts): whenever the network is on here. Every computer
 * of yours runs its own, for its own projects, and they keep your team-ups in step between them
 * (account.ts, BLG-1484). Started with the board (core/board/launch.ts), which hands over what the
 * parts need.
 */

const services = new WeakMap<object, TeamBoards>();

/** This session's team boards, or undefined while the network is off. */
export const teamOf = (session: object): TeamBoards | undefined => services.get(session);

/** This session's team boards, or a clear error while the network is off. */
export function needTeam(session: object): TeamBoards {
  const service = services.get(session);
  if (!service) throw new Error('Team boards need the Beluga network: turn it on in Settings › Network');
  return service;
}

export interface TeamHost {
  readonly session: object;
  readonly store: Store;
  /** Where its files live; null: memory only (the demo). */
  readonly dir: string | null;
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  readonly plasticOf?: TeamDeps['plasticOf'];
  readonly notify: (e: NoticeEvent) => void;
  readonly toast: (text: string, level: 'info' | 'success' | 'warn' | 'error') => void;
  /** The parts for one run of the service (board sync, plans…), made fresh each time the network starts. */
  readonly parts: (team: TeamBoards) => readonly TeamPart[];
}

export function launchTeam(host: TeamHost): () => void {
  const { session, store } = host;
  let current: TeamBoards | undefined;
  let runsFor: NetworkService | undefined;
  // This computer's id among your devices: only to read team files from before (team-files.ts).
  const here = (): string | undefined => {
    const id = machinesOf(session)?.here().id;
    return id && id !== 'here' ? id : undefined;
  };
  const apply = (net: NetworkService | undefined): void => {
    if (net === runsFor) return;
    current?.stop();
    services.delete(session);
    current = undefined;
    runsFor = net;
    if (!net) return;
    const team = new TeamBoards({
      store,
      mesh: net.mesh,
      dir: host.dir,
      repoOf: host.repoOf,
      ...(host.plasticOf ? { plasticOf: host.plasticOf } : {}),
      notify: host.notify,
      toast: host.toast,
      here,
      onFriendAsk: (ask) => keepFriendOffer({ store, notify: host.notify }, ask, net.mesh),
    });
    for (const part of host.parts(team)) team.use(part);
    // A teammate's identity moved (BLG-1477): their links and roster lines follow them.
    const onMoved = (m: { readonly from: string; readonly to: string }): void => team.movePeer(m.from, m.to);
    net.mesh.on('moved', onMoved);
    const stop = team.stop.bind(team);
    team.stop = () => {
      net.mesh.off('moved', onMoved);
      stop();
    };
    current = team;
    services.set(session, team);
    void team.start();
  };
  const off = watchNetwork(session, apply);
  return () => {
    off();
    current?.stop();
    services.delete(session);
  };
}
