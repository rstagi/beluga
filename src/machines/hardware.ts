import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

/**
 * This computer's own hardware id (BLG-1328), to tell a copied ~/.beluga from the one it was made
 * on: a Mac's IOPlatformUUID, Linux's machine-id, Windows' MachineGuid. Kept only as a hash
 * (hardwareMark), never sent anywhere. Undefined when it can't be read, or in a container, whose
 * id changes with each new container while its ~/.beluga stays: no check is made then.
 */

export interface HardwareReaders {
  readonly platform: NodeJS.Platform;
  /** A program's output, or undefined when it fails. */
  readonly run: (cmd: string, args: readonly string[]) => string | undefined;
  /** A file's text, or undefined when it isn't there. */
  readonly read: (file: string) => string | undefined;
  readonly exists: (file: string) => boolean;
}

export const realHardwareReaders: HardwareReaders = {
  platform: process.platform,
  run: (cmd, args) => {
    try {
      return execFileSync(cmd, [...args], { encoding: 'utf8', timeout: 3_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      return undefined;
    }
  },
  read: (file) => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
  },
  exists: existsSync,
};

/** The id as the system says it, or undefined. */
export function hardwareId(r: HardwareReaders = realHardwareReaders): string | undefined {
  if (r.platform === 'darwin') {
    const out = r.run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
    return /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/.exec(out ?? '')?.[1]?.toUpperCase();
  }
  if (r.platform === 'linux') {
    if (r.exists('/.dockerenv') || r.exists('/run/.containerenv')) return undefined;
    const id = (r.read('/etc/machine-id') ?? r.read('/var/lib/dbus/machine-id'))?.trim();
    return id && /^[0-9a-f]{32}$/.test(id) ? id : undefined;
  }
  if (r.platform === 'win32') {
    const out = r.run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']);
    return /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/.exec(out ?? '')?.[1]?.toLowerCase();
  }
  return undefined;
}

/** What ~/.beluga keeps: a hash of the id, so the file says nothing about the computer by itself. */
export const hardwareMark = (id: string): string => createHash('sha256').update(`beluga-hardware:${id}`).digest('hex').slice(0, 32);
