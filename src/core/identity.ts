import type { KeyObject } from 'node:crypto';
import type { Identity } from '../net/crypto.js';

/**
 * identity.json as the parts that follow it read it: the device set, the companion and the friends
 * network (which goes online with the account's key, machines/net-start.ts). Signing in, out or into
 * another account (account/engine.ts) and a copy's choice (machines/copy-choice.ts) swap it while
 * Beluga runs. Each part reads `identity` when it needs it, so a swap reaches all of them at once;
 * the friends network is restarted around it.
 *
 * Rooms keep the key they joined with: their hub checked it once, at the door.
 */
export interface SwappableIdentity {
  /** Always the current one: its fields are read through, never copied. */
  readonly identity: Identity;
  current(): Identity;
  swap(next: Identity): void;
}

export function swappableIdentity(initial: Identity): SwappableIdentity {
  let now = initial;
  const identity: Identity = {
    get publicKey(): string {
      return now.publicKey;
    },
    get privateKey(): KeyObject {
      return now.privateKey;
    },
    get peerId(): string {
      return now.peerId;
    },
  };
  return {
    identity,
    current: () => now,
    swap: (next) => {
      now = next;
    },
  };
}
