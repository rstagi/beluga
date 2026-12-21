import { hkdfSync } from 'node:crypto';
import path from 'node:path';
import { signKeyPair } from '../companion/device-crypto.js';
import { type Identity, generateIdentity, identityFromPem, loadIdentity } from '../net/crypto.js';
import { readJson } from '../net/mesh/files.js';

/**
 * Which identity each part of this install uses, by one rule (BLG-846, BLG-1486), read at start:
 *
 *  - `local`: identity.json, what the device set and the companion read through. On a computer that
 *    joined your account (or gave your identity away before BLG-1486) it is a key of its own.
 *  - `you`: your account's identity whenever this install has it: identity.json when that is the
 *    account's, else this computer's copy of it (identity-standby.json, kept since it joined). Rooms
 *    you host or join from here sign with it, and the friends network runs with it (`accountIdentity`),
 *    so friends see the same you, with their trust, on every computer of yours.
 *    Never this computer's own key while a copy of the account's is here.
 */

export const IDENTITY_FILE = 'identity.json';
export const STANDBY_IDENTITY = 'identity-standby.json';
/** The identity this install had before it joined your account (enrol-self.ts). */
export const BEFORE_ENROL_IDENTITY = 'identity-before-enrol.json';

/** Whose set this install is in (device-set.json), when it says. */
const ownerOf = (dir: string): string | undefined => {
  const raw = readJson(path.join(dir, 'device-set.json')) as { owner?: { peerId?: unknown } } | undefined;
  return typeof raw?.owner?.peerId === 'string' ? raw.owner.peerId : undefined;
};

/** The account whose devices these are: the owner pinned when your identity left, else the signed roster's. */
export function accountOwnerOf(dir: string): string | undefined {
  const raw = readJson(path.join(dir, 'device-set.json')) as { owner?: { peerId?: unknown }; roster?: { owner?: unknown } } | undefined;
  if (typeof raw?.owner?.peerId === 'string') return raw.owner.peerId;
  return typeof raw?.roster?.owner === 'string' ? raw.roster.owner : undefined;
}

/**
 * Why the friends network mustn't start here with `peerId`, or undefined when it may (BLG-1471).
 * Friends know a person by one peer id: the account's. A computer of yours keeps a key of its own
 * (one it had before it joined, or from before BLG-1486); on the network it would be a new person,
 * under this computer's own name, with none of your friends. So only the account's key goes online.
 */
export function notTheAccount(dir: string, peerId: string): string | undefined {
  const owner = accountOwnerOf(dir);
  if (!owner || owner === peerId) return undefined;
  return 'This computer doesn’t keep your account’s key, so it stays off your friends network: friends keep seeing one of you.';
}

/** An identity file, if it holds a key (and it's `owner`'s, when given). */
export function readIdentityFile(file: string, owner?: string): Identity | undefined {
  const raw = readJson(file) as { privateKey?: unknown } | undefined;
  if (typeof raw?.privateKey !== 'string') return undefined;
  try {
    const identity = identityFromPem(raw.privateKey);
    return owner === undefined || identity.peerId === owner ? identity : undefined;
  } catch {
    return undefined;
  }
}

/** This Mac's standby copy of your identity, when it has one that is the owner's. */
export const standbyIdentity = (dir: string, owner = ownerOf(dir)): Identity | undefined => readIdentityFile(path.join(dir, STANDBY_IDENTITY), owner);

export interface StartIdentities {
  readonly local: Identity;
  readonly you: Identity;
}

/**
 * identity.json, or a one-off key for this run when the file is there but broken: Beluga still starts
 * (or a handover still ends), and the file stays as it is (replacing it would change your peer id and
 * the trust tied to it).
 */
export function identityOrOneOff(file: string, warn: (message: string) => void): Identity {
  try {
    return loadIdentity(file);
  } catch (err) {
    warn(`${err instanceof Error ? err.message : String(err)}. Beluga runs with a one-off identity until it's fixed: restore the file from a backup, or move it aside to get a new identity (friends will see you as someone new).`);
    return generateIdentity();
  }
}

/** The identities this install starts with (identity.json is made when missing, as ever). */
export function identitiesAtStart(dir: string, warn: (message: string) => void = (m) => console.error(m)): StartIdentities {
  const local = identityOrOneOff(path.join(dir, IDENTITY_FILE), warn);
  return { local, you: standbyIdentity(dir) ?? local };
}

/**
 * The account's identity on this install (BLG-1486), the only one that may go on the friends
 * network: `local` (identity.json) when it is the account's (or this install belongs to nobody
 * else), else this computer's copy of the account's key. Undefined when it has neither: a computer
 * of yours that only kept a key of its own never goes online with it.
 */
export function accountIdentity(dir: string, local: Identity): Identity | undefined {
  if (notTheAccount(dir, local.peerId) === undefined) return local;
  return standbyIdentity(dir, accountOwnerOf(dir));
}

/**
 * The key a new device of yours dials your others with the first time (BLG-1335), before they know
 * its own link key: derived from your identity (HKDF, 'beluga-peer-intro-v1'), so only an install
 * that holds your identity has it. It's let in to hand over the set and where it is dialed, nothing more.
 */
export function introKeyPair(identity: Identity): { publicKey: Buffer; secretKey: Buffer } {
  const d = identity.privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('Identity key has no private part');
  const seed = Buffer.from(hkdfSync('sha256', Buffer.from(d, 'base64url'), Buffer.from('beluga-intro'), Buffer.from('beluga-peer-intro-v1'), 32));
  const pair = signKeyPair(seed);
  return { publicKey: Buffer.from(pair.publicKey), secretKey: Buffer.from(pair.secretKey) };
}
