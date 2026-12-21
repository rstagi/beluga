import { hasDevDrives } from './copy-choice.js';
import { formatBytes } from './format.js';

/**
 * A Dev Drive Beluga makes itself: what it would do on this computer, decided from the
 * drives it has. Types, words and the decision only: browser-safe, the Mac shows them.
 */

const GB = 1024 ** 3;
/** Windows' smallest Dev Drive. */
export const DEV_DRIVE_MIN = 50 * GB;
/** Left free on the drive that holds it, and on a Dev Drive a project moves onto. */
export const DEV_DRIVE_MARGIN = 10 * GB;

/** A drive with a letter, as Windows lists it. */
export interface Volume {
  /** "C" */
  readonly letter: string;
  /** "NTFS", "ReFS" */
  readonly fileSystem: string;
  /** Not removable, not a network drive. */
  readonly fixed: boolean;
  readonly freeBytes: number;
}

export type DevDrivePlan =
  /** The project is on a Dev Drive already (`drive`: "E:\\"): nothing to make or move. */
  | { readonly kind: 'on'; readonly drive: string }
  /** One is already there, with room: only the move is left. `drive`: "E:\\". */
  | { readonly kind: 'use'; readonly drive: string; readonly freeBytes: number }
  /** A growable virtual disk `file` on `host` ("D:\\"), up to `sizeBytes`, shown as `letter` ("F"). */
  | { readonly kind: 'make'; readonly host: string; readonly file: string; readonly letter: string; readonly sizeBytes: number }
  | { readonly kind: 'cant'; readonly why: string };

/** What making one came to. `declined`: Windows' administrator prompt wasn't approved. */
export type DevDriveMade = { readonly ok: true; readonly drive: string } | { readonly ok: false; readonly declined?: boolean; readonly why: string };

/** A project moved: where its files are now, and its old copy when it couldn't go to the Recycle Bin. */
export interface DevDriveMoved {
  readonly to: string;
  readonly leftover?: string;
}

/** What has the project's folder in use: a Beluga agent at work (`name`: its worktree, or the main folder), or a program (`pid`). */
export interface DevDriveUser {
  readonly kind: 'agent' | 'program';
  readonly name: string;
  readonly pid?: number;
}

/** A move's answer: done, or held by what uses the folder (nothing was changed; the move can stop them and go on). */
export type DevDriveMove = DevDriveMoved | { readonly inUse: readonly DevDriveUser[] };

/** A line for what uses the folder: "An agent in fix-ui, Code.exe, node.exe (3)". */
export function usersLine(users: readonly DevDriveUser[]): string {
  const counts = new Map<string, number>();
  for (const u of users) {
    const label = u.kind === 'agent' ? `an agent in ${u.name}` : u.name;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const line = [...counts].map(([label, n]) => (n > 1 ? `${label} (${n})` : label)).join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export const DECLINED = 'Windows didn’t get an administrator’s approval, so nothing was changed.';

export interface DevDriveFacts {
  readonly platform: string;
  /** As os.release() says it: "10.0.26100". */
  readonly release: string;
  readonly volumes: readonly Volume[];
  /** Every drive letter in use, network drives too. */
  readonly letters: readonly string[];
  /** The project's size, and the drive it's on ("C"). */
  readonly projectBytes: number;
  readonly projectDrive: string;
}

/**
 * What Beluga would do for a project on a drive that can't clone: use the Dev Drive there is, make
 * one (on the drive with the most room: half its free space, three times the project and 50 GB at
 * least, never its last 10 GB; the disk grows only as files go on it), or why it can't.
 */
export function planDevDrive(f: DevDriveFacts): DevDrivePlan {
  if (f.platform !== 'win32') return { kind: 'cant', why: 'Only Windows needs a Dev Drive.' };
  if (!hasDevDrives(f.platform, f.release)) return { kind: 'cant', why: 'A Dev Drive needs Windows 11 (22H2 or later).' };
  const up = (s: string): string => s.toUpperCase();
  const fixed = f.volumes.filter((v) => v.fixed && /^[A-Za-z]$/.test(v.letter)).sort((a, b) => b.freeBytes - a.freeBytes);
  const need = f.projectBytes + DEV_DRIVE_MARGIN;
  // shortcut: any fixed ReFS drive counts as a Dev Drive (asking Windows needs an administrator); if one doesn't clone, the project's copies stay full after the move, and it's time to ask `fsutil devdrv query`.
  const home = fixed.find((v) => up(v.letter) === up(f.projectDrive));
  if (home && up(home.fileSystem) === 'REFS') return { kind: 'on', drive: `${up(home.letter)}:\\` };
  const there = fixed.filter((v) => up(v.fileSystem) === 'REFS' && up(v.letter) !== up(f.projectDrive));
  if (there[0]) {
    const v = there[0];
    if (v.freeBytes >= need) return { kind: 'use', drive: `${up(v.letter)}:\\`, freeBytes: v.freeBytes };
    return { kind: 'cant', why: `Your Dev Drive ${up(v.letter)}: has ${formatBytes(v.freeBytes)} free. This project needs ${formatBytes(need)}.` };
  }
  const host = fixed.find((v) => up(v.fileSystem) === 'NTFS');
  const most = host ? `${up(host.letter)}: has the most, ${formatBytes(host.freeBytes)}` : 'none of yours can hold one';
  if (!host || host.freeBytes - DEV_DRIVE_MARGIN < DEV_DRIVE_MIN) return { kind: 'cant', why: `A Dev Drive needs ${formatBytes(DEV_DRIVE_MIN + DEV_DRIVE_MARGIN)} free on a drive: ${most}.` };
  if (host.freeBytes < need) return { kind: 'cant', why: `This project needs ${formatBytes(need)} free on a drive: ${most}.` };
  const used = new Set(f.letters.map(up));
  const letter = [...'DEFGHIJKLMNOPQRSTUVWXYZ'].find((l) => !used.has(l));
  if (!letter) return { kind: 'cant', why: 'Every drive letter is in use.' };
  const sizeBytes = Math.min(Math.max(DEV_DRIVE_MIN, f.projectBytes * 3, Math.floor(host.freeBytes / 2)), host.freeBytes - DEV_DRIVE_MARGIN);
  return { kind: 'make', host: `${up(host.letter)}:\\`, file: `${up(host.letter)}:\\Beluga\\DevDrive.vhdx`, letter, sizeBytes };
}
