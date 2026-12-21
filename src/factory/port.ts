import type { DeviceCert, DeviceRoster, Forget } from '../companion/protocol.js';
import type { MessageSocket } from '../net/transport.js';
import type { Admitted } from './members.js';

/** What a factory's Machines asks of its member book (BLG-1522): the firewall's question, and members' rosters. */
export interface FactoryPort {
  /** An app of a live member, by its link key (hex). */
  admit(linkHex: string): Admitted | undefined;
  /** A member's app told its roster and forgets: returns the devices newly cut off. */
  takeRoster(peerId: string, roster: DeviceRoster | undefined, forgotten: readonly Forget[]): DeviceCert[];
  /** A phone of a live member, by its link key (BLG-1570). */
  phone?(linkHex: string): Admitted | undefined;
  /** Why a member may not make this call (their phone's calls pass it too), or undefined. */
  refuses?(peer: string, method: string, args: readonly unknown[]): string | undefined;
  /** The items a member may not see. */
  hidden?(peer: string): ReadonlySet<string>;
  /** A member's link opened for mail (BLG-1561): `first` is its one request. */
  mail?(socket: MessageSocket, peer: string, first: string): void;
  /** The loopback ports of its own local runners, the only ones a member's models link may open (BLG-1626). */
  modelPorts?(): ReadonlySet<number>;
}

/** A port to a factory made after Machines (launch.ts makes Machines first): each question goes to it once it's there. */
export function lazyPort(get: () => { readonly port: FactoryPort } | undefined): FactoryPort {
  return {
    admit: (linkHex) => get()?.port.admit(linkHex),
    takeRoster: (peerId, roster, forgotten) => get()?.port.takeRoster(peerId, roster, forgotten) ?? [],
    phone: (linkHex) => get()?.port.phone?.(linkHex),
    refuses: (peer, method, args) => {
      const f = get();
      return f ? f.port.refuses?.(peer, method, args) : 'This factory isn’t ready yet.';
    },
    hidden: (peer) => get()?.port.hidden?.(peer) ?? new Set<string>(),
    mail: (socket, peer, first) => {
      const f = get();
      if (f?.port.mail) return f.port.mail(socket, peer, first);
      socket.close(1013, 'This factory isn’t ready yet');
    },
  };
}
