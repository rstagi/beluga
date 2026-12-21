import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { type Identity, generateIdentity, saveIdentity } from '../net/crypto.js';
import { LEASE_FOLDERS, NETWORK_DIRS, NETWORK_FILES } from './network-files.js';
import { type CopyView, acceptHardware, copyViewOf, takeHeld } from './copy-check.js';
import { enrolSelf } from './enrol-self.js';
import { IDENTITY_FILE, STANDBY_IDENTITY, readIdentityFile, standbyIdentity } from './identity-load.js';
import type { MachinePlatform } from './machines.js';

/**
 * What a copied Beluga becomes (BLG-1339), once you chose on its sheet or in `beluga computers`:
 *
 *  - Make It One of My Devices: your identity, which the copy holds, signs it into your set as a new
 *    peer with its own device key and address (enrol-self.ts). It runs your network as one more of
 *    your computers, and the device it came from lists it after their first sync.
 *  - Start Fresh: the copied account (your identity, devices, friends and chats) moves aside into a
 *    folder of its own in ~/.beluga, kept and not deleted, and this computer starts as someone new.
 *
 * Either way this hardware is written down (no longer a copy), and what was held offline starts.
 */

/** Everything that is the copied account, moved aside by Start Fresh (projects, settings and the rest stay). */
const ACCOUNT_FILES = [
  IDENTITY_FILE,
  STANDBY_IDENTITY,
  'device-key.json',
  'device-set.json',
  'companion-seed.json',
  'machines.json',
  'devices.json',
  'always-on.json',
  'self-enrol.json',
  'friends-mirror.json',
  'phone-push.json',
  'settings-sync.json',
  ...NETWORK_FILES,
  ...NETWORK_DIRS,
  'account-devices.json',
  'device-lists.json',
  ...LEASE_FOLDERS,
] as const;

export interface CopyHere {
  /** This computer's name and platform, for its certificate. */
  readonly name: string;
  readonly platform: MachinePlatform;
  /** This hardware's mark (hardwareMarkHere): written down once you chose. */
  readonly mark: string | undefined;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

export interface CopyChosen extends CopyView {
  /** Make It One of My Devices: this device's new id, and the computer of yours it reaches first. */
  readonly device?: string;
  readonly next?: { readonly id: string; readonly name: string };
  /** Start Fresh: where the copied account was kept. */
  readonly keptIn?: string;
}

/** Your identity as the copy holds it: its standby copy (a peer's), else identity.json. */
function yoursHere(dir: string): Identity | undefined {
  return standbyIdentity(dir) ?? readIdentityFile(path.join(dir, IDENTITY_FILE));
}

/** Make It One of My Devices. */
export async function makeItMine(session: object, dir: string, here: CopyHere): Promise<CopyChosen> {
  if (!copyViewOf(session).copied) return { copied: false };
  const identity = yoursHere(dir);
  if (!identity) throw new Error('This copy has no identity of yours to sign it in with: choose Start Fresh.');
  const enrolled = await enrolSelf({ dir, identity, name: here.name, platform: here.platform, ...(here.mark ? { hardware: here.mark } : {}), ...(here.now ? { now: here.now } : {}), ...(here.log ? { log: here.log } : {}) });
  release(session, dir, here.mark);
  return { copied: false, device: enrolled.device, ...(enrolled.next ? { next: enrolled.next } : {}) };
}

/** Start Fresh: the copied account kept aside, a new identity here. */
export function startFresh(session: object, dir: string, here: CopyHere): CopyChosen {
  if (!copyViewOf(session).copied) return { copied: false };
  const at = new Date((here.now ?? Date.now)()).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const keptIn = path.join(dir, `copied-account-${at}`);
  mkdirSync(keptIn, { recursive: true, mode: 0o700 });
  for (const name of ACCOUNT_FILES) {
    const from = path.join(dir, name);
    if (existsSync(from)) renameSync(from, path.join(keptIn, name));
  }
  saveIdentity(path.join(dir, IDENTITY_FILE), generateIdentity());
  here.log?.(`copy: the copied account is kept in ${keptIn}; this computer starts as someone new`);
  release(session, dir, here.mark);
  return { copied: false, keptIn };
}

/** No longer a copy: this hardware written down, your identity read again, and what was held starts. */
function release(session: object, dir: string, mark: string | undefined): void {
  if (mark) acceptHardware(dir, mark);
  const h = takeHeld(session);
  h?.reload?.();
  h?.online();
}
