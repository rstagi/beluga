import { type KeyObject, hkdfSync } from 'node:crypto';
import type { KeyPair } from 'hyperdht';
import { z } from 'zod';
import { type Identity, peerIdFor } from '../crypto.js';
import { canonical } from './files.js';
import { signText, signWithAddress, verifyAddress, verifyText, x25519Private, x25519PublicHex } from './keys.js';
import { PeerIdSchema } from './schemas.js';

/**
 * One person, many computers (BLG-1482). Every computer of an account is a full peer on the
 * network, at an address of its own (made from that computer's own seed, never from the account
 * key, so two of them never fight over one address). The account says which addresses are its
 * computers in a device list that its key signs:
 *
 *  - each entry is proven by the computer's own address key too (`own`), so an account can't
 *    claim someone else's address;
 *  - `seq` only grows: an older list, or a list replayed, never replaces a newer one;
 *  - `gone` keeps every computer that was forgotten, with when: an entry for that address counts
 *    only if it was signed in after it (paired again), and a list that drops a `gone` is refused.
 *
 * Friends learn the list over any link of the account (`devs` frames), keep the newest, and link
 * to every computer in it. Any computer of the account holds the key and can sign the list: two
 * lists signed apart are merged (union, forgets win) and signed again with the next `seq`.
 */

export const DEVICES_LABEL = 'beluga-mesh-devices-v1';
const OWN_LABEL = 'beluga-mesh-device-own-v1';

/** Computers one account has on the network at once (phones aren't on it). */
export const MAX_NET_DEVICES = 16;
export const MAX_GONE = 256;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const b64 = z.string().max(200).regex(/^[A-Za-z0-9+/=_-]*$/);
const ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const DeviceEntrySchema = z.object({
  /** The computer's network address (its Noise public key, hex). */
  addr: hex64,
  /** When it was signed in (a forget before this no longer covers it). */
  at: ts,
  /** Its device key in your device set (machines/controllers.ts), when it has one: a forget there finds it here. */
  dev: hex64.optional(),
  /** The address key's signature: this address agreed to be this account's computer. */
  own: b64,
  /**
   * Its own box key (X25519, hex; BLG-1483): your other computers seal updates to it that a friend
   * keeps while it's off (held-updates.ts). Signed with the list; a list from before it has none.
   */
  box: hex64.optional(),
});
export type DeviceEntry = z.infer<typeof DeviceEntrySchema>;

export const GoneSchema = z.object({ addr: hex64, at: ts });
export type Gone = z.infer<typeof GoneSchema>;

export const DeviceListSchema = z.object({
  v: z.literal(1),
  owner: PeerIdSchema,
  /** The account's identity key (base64 SPKI DER): its hash is `owner`. */
  key: z.string().min(40).max(200),
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  devices: z.array(DeviceEntrySchema).max(MAX_NET_DEVICES),
  gone: z.array(GoneSchema).max(MAX_GONE),
  sig: b64,
});
export type DeviceList = z.infer<typeof DeviceListSchema>;

/** This computer's own address keys on the network, from its device seed (never from the account key). */
export async function deviceKeyPair(seed: Uint8Array): Promise<KeyPair> {
  if (seed.length !== 32) throw new Error('A device seed is 32 bytes');
  const DHT = (await import('hyperdht')).default;
  return DHT.keyPair(Buffer.from(hkdfSync('sha256', Buffer.from(seed), Buffer.from('beluga-mesh'), Buffer.from('mesh-device-v1'), 32)));
}

/** This computer's own box key, from its device seed (never from the account key). */
export function deviceBox(seed: Uint8Array): { readonly privateKey: KeyObject; readonly box: string } {
  const privateKey = x25519Private(Buffer.from(hkdfSync('sha256', Buffer.from(seed), Buffer.from('beluga-mesh'), Buffer.from('mesh-device-box-v1'), 32)));
  return { privateKey, box: x25519PublicHex(privateKey) };
}

/** A seed for a computer that has none of its own (tests, a mesh started on its own): stable for one identity. */
export function fallbackSeed(identity: Identity): Buffer {
  const d = identity.privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('Identity key has no private part');
  return Buffer.from(hkdfSync('sha256', Buffer.from(d, 'base64url'), Buffer.from('beluga-mesh'), Buffer.from('mesh-device-fallback-v1'), 32));
}

const ownText = (owner: string, addr: string, at: number): string => `${owner}:${addr}:${at}`;

/** This computer's entry, proven by its own address key. */
export function deviceEntry(owner: string, keyPair: KeyPair, at: number, dev?: string, box?: string): DeviceEntry {
  const addr = keyPair.publicKey.toString('hex');
  return { addr, at, ...(dev ? { dev } : {}), own: signWithAddress(keyPair, OWN_LABEL, ownText(owner, addr, at)), ...(box ? { box } : {}) };
}

const body = (list: Omit<DeviceList, 'sig'> & { sig?: string }): Omit<DeviceList, 'sig'> => {
  const { sig: _sig, ...rest } = list;
  return rest;
};

/** An entry counts: no forget at or after when it was signed in. */
export const live = (list: Pick<DeviceList, 'gone'>, e: Pick<DeviceEntry, 'addr' | 'at'>): boolean => !list.gone.some((g) => g.addr === e.addr && g.at >= e.at);

/** The addresses a list says are the account's computers now. */
export const liveAddresses = (list: DeviceList): string[] => list.devices.filter((e) => live(list, e)).map((e) => e.addr);

/** Sign a list (any computer of the account: they all hold its key). Entries are kept in address order. */
export function signDeviceList(identity: Identity, list: Omit<DeviceList, 'sig' | 'v' | 'owner' | 'key'>): DeviceList {
  const unsigned: Omit<DeviceList, 'sig'> = {
    v: 1,
    owner: identity.peerId,
    key: identity.publicKey,
    seq: list.seq,
    devices: [...list.devices].sort((a, b) => (a.addr < b.addr ? -1 : 1)),
    gone: [...list.gone].sort((a, b) => (a.addr < b.addr ? -1 : a.addr > b.addr ? 1 : a.at - b.at)),
  };
  return { ...unsigned, sig: signText(identity, DEVICES_LABEL, canonical(unsigned)) };
}

/**
 * A list is genuine: shaped right, its key hashes to its owner (and is the one you know, `key`),
 * the account signed it, every entry's address agreed, and no address twice.
 */
export function verifyDeviceList(raw: unknown, expect?: { readonly peerId: string; readonly key?: string }): DeviceList | undefined {
  const parsed = DeviceListSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const list = parsed.data;
  if (peerIdFor(list.key) !== list.owner) return undefined;
  if (expect && (expect.peerId !== list.owner || (expect.key !== undefined && expect.key !== list.key))) return undefined;
  if (new Set(list.devices.map((e) => e.addr)).size !== list.devices.length) return undefined;
  if (!verifyText(list.key, DEVICES_LABEL, canonical(body(list)), list.sig)) return undefined;
  for (const e of list.devices) if (!verifyAddress(e.addr, OWN_LABEL, ownText(list.owner, e.addr, e.at), e.own)) return undefined;
  return list;
}

/** Which of two genuine lists of one account to keep: the higher `seq`, then (the same `seq` signed apart) the higher signature. */
export const newer = (a: DeviceList, b: DeviceList | undefined): boolean => !b || a.seq > b.seq || (a.seq === b.seq && a.sig > b.sig);

/**
 * Whether `next` may replace `have` on a friend's Mac: newer, and it keeps every forget `have`
 * had (a list that brings a forgotten computer back without signing it in again is refused).
 */
export function mayReplace(next: DeviceList, have: DeviceList | undefined): boolean {
  if (!have) return true;
  if (!newer(next, have)) return false;
  return have.gone.every((g) => next.gone.some((n) => n.addr === g.addr && n.at >= g.at));
}

/**
 * Two lists of one account, merged: every computer either knows of (the later sign-in of each),
 * every forget either knows of (the later of each), and what a forget covers left out. The caller
 * signs the result with the next `seq` when it differs from both.
 */
export function mergeDevices(a: Pick<DeviceList, 'devices' | 'gone'>, b: Pick<DeviceList, 'devices' | 'gone'>): { devices: DeviceEntry[]; gone: Gone[] } {
  const gone = new Map<string, Gone>();
  for (const g of [...a.gone, ...b.gone]) if ((gone.get(g.addr)?.at ?? -1) < g.at) gone.set(g.addr, g);
  const devices = new Map<string, DeviceEntry>();
  for (const e of [...a.devices, ...b.devices]) {
    const had = devices.get(e.addr);
    if (!had || had.at < e.at || (had.at === e.at && ((!had.dev && e.dev) || (!had.box && e.box)))) devices.set(e.addr, e);
  }
  const keptGone = [...gone.values()].sort((x, y) => y.at - x.at).slice(0, MAX_GONE);
  const all = { gone: keptGone };
  const kept = [...devices.values()].filter((e) => live(all, e)).sort((x, y) => y.at - x.at).slice(0, MAX_NET_DEVICES);
  return { devices: kept, gone: keptGone };
}

/** Two lists say the same (ignoring `seq` and the signature). */
export function sameDevices(a: Pick<DeviceList, 'devices' | 'gone'>, b: Pick<DeviceList, 'devices' | 'gone'>): boolean {
  const key = (l: Pick<DeviceList, 'devices' | 'gone'>): string =>
    canonical({ d: [...l.devices].map((e) => `${e.addr}:${e.at}:${e.dev ?? ''}:${e.box ?? ''}`).sort(), g: [...l.gone].map((g) => `${g.addr}:${g.at}`).sort() });
  return key(a) === key(b);
}
