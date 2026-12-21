import { rmSync } from 'node:fs';
import path from 'node:path';
import { deviceKeys, hex, roleOf } from '../companion/device-crypto.js';
import type { DeviceCert } from '../companion/protocol.js';
import type { Identity } from '../net/crypto.js';
import { readJson } from '../net/mesh/files.js';
import { loadDeviceSeed } from './device-key.js';
import { accountIdentity } from './identity-load.js';
import { LEASE_FOLDERS } from './network-files.js';

/**
 * How this computer goes on your friends network (BLG-1486): every computer of your account runs
 * it, each as itself. Nothing is handed between them any more, so the only questions are with
 * which key and as which computer.
 *
 *  - The key is always the account's (identity-load.ts `accountIdentity`): identity.json on the
 *    computer that held it before, this computer's copy of it on the others. A computer with only
 *    a key of its own (a stand-in left from before, or none kept) stays off: it never goes online
 *    as someone new.
 *  - Its address on the network is its own, made from its device seed (device-key.ts), and the
 *    account's list of computers names it by its device key, so a Forget in Your Computers reaches
 *    the network too.
 *  - A Mac or PC with the app is one of your computers on the network. A computer without the app
 *    only does work, unless you let it be one of your computers on the network (Be Me While My
 *    Devices Sleep, the synced `standbyComputers`); then it joins as one more, always on, behind your
 *    computers with the app.
 */

export interface NetStart {
  readonly identity: Identity;
  readonly device: { readonly seed: Uint8Array; readonly dev: string; readonly app: boolean };
}

export interface NetStartOptions {
  /** identity.json as this run read it (core/identity.ts swappable: read through). */
  readonly local: Identity;
  /** This install runs the app (join.ts hasScreen), asked only when the device set doesn't say. */
  readonly screen: () => boolean;
  /** The computers allowed on the network without the app, by device id (synced settings). */
  readonly standbyComputers: readonly string[];
}

/** This install's own certificate in your device set, when it has one. */
function selfCert(dir: string): DeviceCert | undefined {
  const raw = readJson(path.join(dir, 'device-set.json')) as { self?: DeviceCert } | undefined;
  return raw?.self && typeof raw.self.device === 'string' ? raw.self : undefined;
}

/** With which key and as which computer this one goes on the network, or why it doesn't. */
export function netStart(dir: string, opts: NetStartOptions): NetStart | { readonly why: string } {
  const identity = accountIdentity(dir, opts.local);
  if (!identity) return { why: 'This computer doesn’t keep your account’s key, so it stays off your friends network. Add it from one of your Macs or PCs again to put it on.' };
  const seed = loadDeviceSeed(path.join(dir, 'device-key.json'));
  const dev = hex(deviceKeys(seed).device.publicKey);
  const self = selfCert(dir);
  const headless = self !== undefined && roleOf(self) === 'computer';
  if (headless && !opts.standbyComputers.includes(dev.slice(0, 16))) return { why: 'This computer only does work for your other devices. Turn on Be Me While My Devices Sleep for it in Your Computers to put it on your friends network too.' };
  // A copy of the account's key: a fresh object, so the network keeps it even if identity.json is swapped meanwhile.
  const snapshot: Identity = { peerId: identity.peerId, publicKey: identity.publicKey, privateKey: identity.privateKey };
  return { identity: snapshot, device: { seed, dev, app: headless ? false : self !== undefined || opts.screen() } };
}

/** What only the lease and handovers of before BLG-1486 used: never read again, so it goes once the network runs here. */
const LEASE_LEFTOVERS = ['always-on.json', 'standin-settings.json', 'friends-mirror.json'] as const;

/**
 * Once the network runs here with the account's key, the files of the lease era go: where your
 * network was, the replicas of it and the handovers' staging. Never a key: identity.json and this
 * computer's copy of the account's key stay where they are.
 */
export function dropLeaseLeftovers(dir: string): void {
  for (const f of LEASE_LEFTOVERS) rmSync(path.join(dir, f), { force: true });
  for (const d of LEASE_FOLDERS) rmSync(path.join(dir, d), { recursive: true, force: true });
}
