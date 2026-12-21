import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';

/**
 * This Mac's own kind (BLG-1441), asked of its daemon once (machines.here), so where work runs
 * draws This Mac as it is: a MacBook's laptop, an iMac, a Mac mini or a Mac Studio, a PC, Linux.
 */

export type HereLook = Pick<MachineView, 'kind' | 'platform' | 'distro'>;

let look: HereLook | undefined;
let asked: SocketClient | undefined;
const listeners = new Set<() => void>();

export const subscribeHere = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** This Mac's kind if its daemon has said (undefined: not yet, or an older daemon). */
export const hereLookNow = (): HereLook | undefined => look;

/** Ask this Mac's daemon, once per connection. */
export function askHere(home: SocketClient): void {
  if (asked === home) return;
  asked = home;
  void home.call('machines.here').then(
    (v) => {
      look = v as HereLook;
      for (const l of [...listeners]) l();
    },
    () => {
      // An older daemon without machines.here: the laptop stays, and the next view asks again.
      if (asked === home) asked = undefined;
    },
  );
}
