import { hkdfSync } from 'node:crypto';
import type DHT from 'hyperdht';
import { z } from 'zod';
import type { Identity } from '../net/crypto.js';

/**
 * Where a computer of yours is dialed (BLG-1486), for a computer that has only your account's key:
 * one signed in with your account file, with no copy of another's folder. Every Mac or PC of yours
 * writes a small record on the DHT every few minutes, under a key only your identity derives
 * ('beluga-where-v1'): its device id, name, and the address and relay your other devices dial it
 * at. Whichever wrote last is the one a new computer introduces itself to; the first sync then lists
 * the rest (machines.ts `others`).
 *
 * Not the lease of before (lease.ts): another key, so an older Beluga of yours never reads this as
 * someone holding your account, and nothing here decides who runs what.
 */

export const WHERE_EVERY_MS = 5 * 60_000;
/** A record this old is still worth a try: its computer may only sleep. */
export const WHERE_KEEP_MS = 30 * 24 * 60 * 60_000;
const READ_MS = 8_000;

export const Where = z.object({
  v: z.literal(1),
  holder: z.string().regex(/^[0-9a-f]{16}$/),
  name: z.string().min(1).max(64),
  at: z.number().int().min(0),
  address: z.string().regex(/^[0-9a-f]{64}$/),
  relays: z.array(z.string().max(300)).max(4).default([]),
});
export type Where = z.infer<typeof Where>;

async function whereKeyPair(identity: Identity): Promise<{ publicKey: Buffer; secretKey: Buffer }> {
  const DHTClass = (await import('hyperdht')).default;
  const d = identity.privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('Identity key has no private part');
  return DHTClass.keyPair(Buffer.from(hkdfSync('sha256', Buffer.from(d, 'base64url'), Buffer.from('beluga-where'), Buffer.from('beluga-where-v1'), 32)));
}

const within = <T>(ms: number, p: Promise<T>): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())]);

/** The record as it stands, read through `node`; undefined when none (or it doesn't read). */
export async function readWhere(node: DHT, identity: Identity): Promise<Where | undefined> {
  const keyPair = await whereKeyPair(identity);
  const got = await within(READ_MS, node.mutableGet(keyPair.publicKey, { latest: true }).catch(() => null));
  if (!got) return undefined;
  try {
    const parsed = Where.safeParse(JSON.parse(got.value.toString('utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Say where this computer is dialed (one record for the account: the latest writer's stands). */
export async function writeWhere(node: DHT, identity: Identity, where: Omit<Where, 'v'>): Promise<void> {
  const keyPair = await whereKeyPair(identity);
  const got = await within(READ_MS, node.mutableGet(keyPair.publicKey, { latest: true }).catch(() => null));
  await node.mutablePut(keyPair, Buffer.from(JSON.stringify({ v: 1, ...where })), { seq: (got?.seq ?? 0) + 1 });
}
