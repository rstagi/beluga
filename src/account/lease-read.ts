import { existsSync } from 'node:fs';
import path from 'node:path';
import { dhtFromEnv } from '../companion/launch.js';
import { hex } from '../companion/device-crypto.js';
import { loadDeviceKeys } from '../machines/device-key.js';
import { type Lease, dhtLeaseBoard } from '../machines/lease.js';
import { type Where, readWhere } from '../machines/where.js';
import { createNode } from '../net/p2p.js';
import type { Identity } from '../net/crypto.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { computerName } from '../core/computer-name.js';
import { hardwareMarkHere } from '../machines/copy-check.js';
import { enrolSelf } from '../machines/enrol-self.js';
import { type MachinePlatform, platformHere } from '../machines/machines.js';
import type { EnrolOutcome, EnrolRequest } from './second-device.js';

/**
 * An older Beluga's lease as it stands (machines/lease.ts): read once over a DHT node of its own, for a
 * sign-in from a file (BLG-1347) and to leave the account's old address to an older computer of
 * yours that still holds it (core/network.ts). Unreadable or slow counts as none.
 */

const READ_MS = 8_000;

export async function readLeaseOnce(identity: Identity): Promise<Lease | undefined> {
  const { dht } = dhtFromEnv();
  const node = await createNode(dht ?? {});
  try {
    const read = dhtLeaseBoard(async () => node).read(identity);
    return await Promise.race([read, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_MS).unref?.())]);
  } catch {
    return undefined;
  } finally {
    await node.destroy().catch(() => undefined);
  }
}

/** Where a computer of yours said it is dialed (machines/where.ts), read once over a DHT node of its own. */
export async function readWhereOnce(identity: Identity): Promise<Where | undefined> {
  const { dht } = dhtFromEnv();
  const node = await createNode(dht ?? {});
  try {
    return await readWhere(node, identity);
  } catch {
    return undefined;
  } finally {
    await node.destroy().catch(() => undefined);
  }
}

/** This install's own device key (hex), when it has made one: never made here. */
export function thisDeviceKey(home: string): string | undefined {
  const file = path.join(home, 'device-key.json');
  if (!existsSync(file)) return undefined;
  try {
    return hex(loadDeviceKeys(file).device.publicKey);
  } catch {
    return undefined;
  }
}

/** "This Mac", "This PC": how the sign-in names this device. */
export const thisComputerName = (): string => THIS_COMPUTER.charAt(0).toUpperCase() + THIS_COMPUTER.slice(1);

/**
 * Signing in with a file where your account is live on another device (BLG-1347): this install
 * enrols itself as one more computer of yours (enrol-self.ts) with the file's identity and device
 * set, and runs your network beside the others. `here` names this device; the defaults are this computer's own.
 */
export function enrolHere(home: string, here: { readonly name?: string; readonly platform?: MachinePlatform; readonly mark?: string } = {}): (request: EnrolRequest) => Promise<EnrolOutcome> {
  return (request) => {
    const mark = 'mark' in here ? here.mark : hardwareMarkHere();
    return enrolSelf({ dir: home, identity: request.identity, name: here.name ?? computerName(), platform: here.platform ?? platformHere(), ...(mark ? { hardware: mark } : {}), ...(request.devset ? { devset: request.devset } : {}), lease: request.lease, ...(request.where ? { where: request.where } : {}) });
  };
}
