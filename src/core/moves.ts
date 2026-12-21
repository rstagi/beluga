import type { People } from './people.js';
import { watchNetwork } from './network.js';

/**
 * Friends whose identity moved (BLG-1477, net/mesh/moves.ts): whenever the network is on, the trust
 * level you chose for someone follows them from their old id to the new one. Their record and chat
 * move in the mesh itself; team links in core/team/launch.ts.
 */
export function launchMoves(host: { readonly session: object; readonly people: People }): () => void {
  let detach: (() => void) | undefined;
  const off = watchNetwork(host.session, (service) => {
    detach?.();
    detach = undefined;
    if (!service) return;
    const onMoved = (m: { readonly from: string; readonly to: string }): void => host.people.movePeer(m.from, m.to);
    service.mesh.on('moved', onMoved);
    detach = () => void service.mesh.off('moved', onMoved);
  });
  return () => {
    off();
    detach?.();
  };
}
