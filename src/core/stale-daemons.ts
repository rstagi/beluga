import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * One Beluga per home (BLG-1503). After an update, a Beluga of the version before could keep
 * running next to the new one: a login service's `up --foreground` from the day before, or a
 * daemon whose app was replaced under it. Both are this computer on your friends network and to
 * your other computers, with the same addresses: links and receipts go to either process, the
 * friends network runs in the old one (it holds network.lock), and messages wait for minutes.
 *
 * So a daemon that starts first stops an older one still running here, before it reads any file
 * the old one may still write. It looks where a running Beluga leaves its pid: daemon.json (with
 * its version) and network.lock (the process on the network; its version in network-holder.json
 * since this fix, none before). It never stops a newer Beluga, nor a process that isn't Beluga's.
 */

/** How long an older Beluga gets to stop by itself (it hands what waits to friends' mailboxes), before it's killed. */
export const STOP_WAIT_MS = 8_000;
/** After the kill, how long to wait for it to be gone. */
const KILL_WAIT_MS = 2_000;
const POLL_MS = 100;

/** Who holds network.lock: its version (network.lock itself stays a bare pid, as older Belugas read it). */
export const HOLDER_FILE = 'network-holder.json';

export interface Running {
  readonly pid: number;
  /** Its version, when it said (daemon.json, network-holder.json); undefined: a Beluga from before this fix. */
  readonly version?: string;
  /** daemon.json names it: the Beluga the app and the CLI talk to. */
  readonly named: boolean;
}

export interface StaleDeps {
  readonly pid: number;
  /** This Beluga's version ('unknown' in development: then nothing is stopped). */
  readonly version: string;
  readonly alive: (pid: number) => boolean;
  /** Its command line, when it can be read. */
  readonly command: (pid: number) => string | undefined;
  readonly signal: (pid: number, signal: NodeJS.Signals) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
}

/**
 * A released Beluga's version: the engine's, then the app it shipped in (`0.6.2+mac.3.14.15`). A
 * development run says only the engine's (`0.6.2`), and never stops anything, nor is stopped.
 */
const RELEASE = /^(\d+)\.(\d+)\.(\d+)\+[a-z]+\.(\d+)\.(\d+)\.(\d+)$/;

/** `a` older than `b`, both releases: the engine first, then the app. */
export function olderVersion(a: string, b: string): boolean {
  const pa = RELEASE.exec(a)?.slice(1).map(Number);
  const pb = RELEASE.exec(b)?.slice(1).map(Number);
  if (!pa || !pb) return false;
  for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i]! < pb[i]!;
  return false;
}

/** A Beluga engine: `cli.js daemon …` (the app's, the CLI's) or `cli.js up --foreground` (the login service). */
export function isBelugaDaemon(command: string | undefined): boolean {
  return command !== undefined && /\b(cli\.js|beluga)\s+(daemon|up)\b/.test(command);
}

/**
 * Whether `other` must stop for this Beluga: it's Beluga's, and older; or from before this fix (it
 * left no version) while this one is a release; or the same version but nobody talks to it (daemon.json
 * names another): one left behind. A newer one is never stopped (this one is the stale one then).
 */
export function mustStop(other: Running, deps: Pick<StaleDeps, 'pid' | 'version' | 'alive' | 'command'>): boolean {
  if (other.pid === deps.pid || !deps.alive(other.pid) || !RELEASE.test(deps.version)) return false;
  if (!isBelugaDaemon(deps.command(other.pid))) return false;
  if (other.version === undefined) return true;
  if (!RELEASE.test(other.version)) return false;
  if (olderVersion(other.version, deps.version)) return true;
  return !other.named && !olderVersion(deps.version, other.version);
}

/** Stop it: asked first, killed if it doesn't go in time. → whether it's gone. */
async function stop(pid: number, deps: StaleDeps): Promise<boolean> {
  const gone = async (ms: number): Promise<boolean> => {
    for (let waited = 0; waited < ms; waited += POLL_MS) {
      if (!deps.alive(pid)) return true;
      await deps.sleep(POLL_MS);
    }
    return !deps.alive(pid);
  };
  deps.signal(pid, 'SIGTERM');
  if (await gone(STOP_WAIT_MS)) return true;
  deps.signal(pid, 'SIGKILL');
  return gone(KILL_WAIT_MS);
}

/** Stop every older Beluga still running in this home. → the pids stopped. */
export async function stopStaleDaemons(found: readonly Running[], deps: StaleDeps): Promise<number[]> {
  const stopped: number[] = [];
  const seen = new Set<number>();
  for (const other of found) {
    if (seen.has(other.pid)) continue;
    seen.add(other.pid);
    if (!mustStop(other, deps)) continue;
    deps.log(`stopping an older Beluga still running here (process ${other.pid}, ${other.version ?? 'an older version'}): one Beluga per computer`);
    try {
      if (await stop(other.pid, deps)) stopped.push(other.pid);
      else deps.log(`the older Beluga (process ${other.pid}) didn't stop`);
    } catch (err) {
      deps.log(`couldn't stop the older Beluga (process ${other.pid}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return stopped;
}

/** Where Belugas running in `home` left their pid (daemon.json first: it says its version). */
export function runningIn(home: string, read: (file: string) => string | undefined = readText): Running[] {
  const out: Running[] = [];
  const info = parse(read(path.join(home, 'daemon.json')));
  const namedPid = typeof info?.pid === 'number' ? info.pid : undefined;
  if (namedPid) out.push({ pid: namedPid, named: true, ...(typeof info?.version === 'string' ? { version: info.version } : {}) });
  const lockPid = Number(read(path.join(home, 'network.lock'))?.trim()) || undefined;
  if (lockPid && lockPid !== namedPid) {
    const holder = parse(read(path.join(home, HOLDER_FILE)));
    const version = holder?.pid === lockPid && typeof holder.version === 'string' ? holder.version : undefined;
    out.push({ pid: lockPid, named: false, ...(version ? { version } : {}) });
  }
  return out;
}

/** Say which version holds network.lock (read by `runningIn` in the next Beluga). */
export function writeHolder(home: string, pid: number, version: string): void {
  try {
    writeFileSync(path.join(home, HOLDER_FILE), JSON.stringify({ pid, version }), { mode: 0o600 });
  } catch {
    // Without it the next Beluga takes this one for an older one only if it's a release itself.
  }
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function parse(text: string | undefined): { pid?: unknown; version?: unknown } | undefined {
  if (!text) return undefined;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as { pid?: unknown; version?: unknown }) : undefined;
  } catch {
    return undefined;
  }
}

/** The real computer: `ps` for a command line (none on Windows: nothing is stopped there). */
export function systemDeps(version: string, log: (line: string) => void): StaleDeps {
  return {
    pid: process.pid,
    version,
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    command: (pid) => {
      if (process.platform === 'win32') return undefined;
      try {
        return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000, windowsHide: true }).trim() || undefined;
      } catch {
        return undefined;
      }
    },
    signal: (pid, sig) => void process.kill(pid, sig),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log,
  };
}
