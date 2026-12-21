import { hkdfSync } from 'node:crypto';
import type DHT from 'hyperdht';
import { z } from 'zod';
import type { Identity } from '../net/crypto.js';

/**
 * The lease of before BLG-1486, read only. Until then one computer of yours at a time was you on
 * the network, and it renewed a small record on the DHT every 15 seconds, under a key only your
 * identity derives ({ holder, name, at }). Every computer of yours runs the network now, so nothing
 * of this Beluga writes it any more. It is still read, for computers of yours on an older Beluga:
 *
 *  - Signing in with an account file (account/second-device.ts): a fresh lease says the account is
 *    live on another computer, so this one joins as one more of yours rather than being a second you.
 *  - The account's old address (core/network.ts): while an older Beluga of yours renews the lease it
 *    listens there itself, so no new computer keeps that address open at the same time.
 */

/** A lease not seen moving for this long is stale: its holder sleeps, dropped, or updated. */
export const TAKEOVER_MS = 45_000;
const READ_MS = 8_000;

/** `address` (additive, BLG-1335): where the holder is dialed, so an install that has only your identity finds it. */
export const Lease = z.object({ v: z.literal(1), holder: z.string().regex(/^[0-9a-f]{16}$/), name: z.string().min(1).max(64), at: z.number().int().min(0), address: z.string().regex(/^[0-9a-f]{64}$/).optional().catch(undefined) });
export type Lease = z.infer<typeof Lease> & { readonly seq: number };

/** Where the lease is read from: the DHT, or memory in tests. */
export interface LeaseBoard {
  read(identity: Identity): Promise<Lease | undefined>;
}

/** The lease's DHT key pair: HKDF of your identity's seed, 'beluga-lease-v1' (only your identity derives it). */
async function leaseKeyPair(identity: Identity): Promise<{ publicKey: Buffer; secretKey: Buffer }> {
  const DHTClass = (await import('hyperdht')).default;
  const d = identity.privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('Identity key has no private part');
  return DHTClass.keyPair(Buffer.from(hkdfSync('sha256', Buffer.from(d, 'base64url'), Buffer.from('beluga-lease'), Buffer.from('beluga-lease-v1'), 32)));
}

const within = <T>(ms: number, p: Promise<T>): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())]);

/** The lease on the DHT, through a node of the caller's. */
export function dhtLeaseBoard(node: () => Promise<DHT>): LeaseBoard {
  return {
    read: async (identity) => {
      const keyPair = await leaseKeyPair(identity);
      const got = await within(READ_MS, (await node()).mutableGet(keyPair.publicKey, { latest: true }).catch(() => null));
      if (!got) return undefined;
      try {
        const parsed = Lease.safeParse(JSON.parse(got.value.toString('utf8')));
        return parsed.success ? { ...parsed.data, seq: got.seq } : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
