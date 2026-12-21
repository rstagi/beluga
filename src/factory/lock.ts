import { execFileSync } from 'node:child_process';
import { type Stats, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { FactoryLock } from '../shared/factory.js';

/**
 * The device lock (BLG-1581): one small policy file that says how this factory may be reached.
 * Only the device's administrator writes it (`sudo beluga factory lock` at its console,
 * src/cli/factory-lock.ts). Beluga only reads it: there is no API method, admin action or agent
 * tool for it. Whoever holds the device's administrator password is the root of this lock.
 *
 * The daemon trusts the file only when its owner and mode are right (root-owned, not writable by
 * the daemon's own user, its folder too). A file it could write itself is ignored and reported.
 * A lock once obeyed is remembered: if the file goes missing or turns unreadable, the factory stays
 * locked until the administrator runs `beluga factory unlock`, which writes an explicit "unlocked"
 * record (never a missing file).
 */

const Domain = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'a domain like company.com');

/** The lock as the file holds it. */
export const LockPolicy = z
  .object({
    require: z.literal('tailscale'),
    domains: z.array(Domain).min(1).max(20),
    tailnet: z.string().min(1).max(120).optional(),
    graceHours: z.number().int().min(0).max(168).default(0),
    /** When the administrator set it (ms). */
    since: z.number().int().nonnegative().optional(),
  })
  .strict();
export type LockPolicy = z.infer<typeof LockPolicy>;

/** What `beluga factory unlock` leaves: the administrator said there is no lock. */
const Unlocked = z.object({ require: z.literal('none'), since: z.number().int().nonnegative().optional() }).strict();
const LockFile = z.union([LockPolicy, Unlocked]);

/**
 * What the factory obeys now.
 * `none`: no lock. `locked`: the policy, from the file or remembered. `closed`: a trusted file that
 * can't be read and no lock to remember: nobody gets in until the administrator fixes it.
 */
export type LockState =
  | { readonly kind: 'none'; readonly problem?: string }
  | { readonly kind: 'locked'; readonly policy: LockPolicy; readonly from: 'file' | 'remembered'; readonly problem?: string }
  | { readonly kind: 'closed'; readonly problem: string };

// ---------------------------------------------------------------- where it lives, by platform

export type LockPlatform = 'linux' | 'darwin' | 'win32';

/** Where the policy lives on each system: a folder only the administrator can write. */
export function lockDir(platform: LockPlatform | NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'darwin') return '/Library/Application Support/Beluga';
  if (platform === 'win32') return path.win32.join(env.ProgramData ?? 'C:\\ProgramData', 'Beluga');
  return '/etc/beluga';
}
export const LOCK_FILE_NAME = 'factory-lock.json';
export const lockFile = (platform: LockPlatform | NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): string =>
  (platform === 'win32' ? path.win32 : path.posix).join(lockDir(platform, env), LOCK_FILE_NAME);

/** The small port the daemon reads the lock through: the file and whether its owner is right. */
export interface LockPlace {
  readonly dir: string;
  readonly file: string;
  /** The file's text, or undefined when it isn't there. Throws when it is there and can't be read. */
  read(): string | undefined;
  /** Why the file (and its folder) can't be trusted, or undefined when only the administrator can write them. */
  untrusted(): string | undefined;
}

/** POSIX (Linux, macOS): root owns the file and its folder; neither is writable by group or others; neither is a link. */
export function posixTrust(file: Pick<Stats, 'uid' | 'mode'> & { isFile(): boolean; isSymbolicLink(): boolean }, dir: Pick<Stats, 'uid' | 'mode'> & { isDirectory(): boolean; isSymbolicLink(): boolean }, daemonUid: number): string | undefined {
  if (daemonUid === 0) return 'Beluga runs as root here, so it could write the lock itself: run the factory as its own ordinary user.';
  if (dir.isSymbolicLink() || !dir.isDirectory()) return 'its folder is a link or not a folder';
  if (dir.uid !== 0) return 'its folder is not owned by root';
  if (dir.mode & 0o022) return 'its folder can be written by others than root';
  if (file.isSymbolicLink() || !file.isFile()) return 'it is a link or not a plain file';
  if (file.uid !== 0) return 'it is not owned by root';
  if (file.mode & 0o022) return 'it can be written by others than root';
  return undefined;
}

/** Windows: only Administrators and SYSTEM may change it (icacls lines naming anyone else with write rights). */
export function windowsTrust(icacls: string): string | undefined {
  const WRITE = /\((?:[^)]*,)?(?:F|M|W|WD|AD|WDAC|WO|GA|GW)(?:,[^)]*)?\)/;
  const ADMIN = /(BUILTIN\\Administrators|NT AUTHORITY\\SYSTEM|NT SERVICE\\TrustedInstaller)/i;
  for (const line of icacls.split(/\r?\n/)) {
    const ace = line.trim();
    if (!ace.includes(':') || !WRITE.test(ace)) continue;
    if (!ADMIN.test(ace)) return `it can be changed by someone other than Administrators (${ace.slice(0, 80)})`;
  }
  return undefined;
}

/** This machine's place. */
export function hostLockPlace(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): LockPlace {
  const dir = lockDir(platform, env);
  const file = lockFile(platform, env);
  return {
    dir,
    file,
    read: () => (existsSync(file) ? readFileSync(file, 'utf8') : undefined),
    untrusted: () => {
      if (platform === 'win32') {
        const out = (p: string): string => execFileSync('icacls', [p], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
        return windowsTrust(out(dir)) ?? windowsTrust(out(file));
      }
      const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
      return posixTrust(lstatSync(file), lstatSync(dir), uid);
    },
  };
}

// ---------------------------------------------------------------- reading it, and remembering it

/** The note of the last lock obeyed, in the factory's own folder (agents' tool gates refuse it already). */
const Obeyed = z.object({ v: z.literal(1), policy: LockPolicy, at: z.number().int().nonnegative() }).strict();

export const UNLOCK_LINE = 'Only the device’s administrator can remove it: `sudo beluga factory unlock` at the device itself.';

export interface LockWatchOptions {
  readonly place: LockPlace;
  /** The note of the last lock obeyed (~/.beluga/factory/lock-obeyed.json). */
  readonly note: string;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  /** How often to look again when the folder can't be watched (ms). */
  readonly pollMs?: number;
}

/** Reads the lock at start and again when it changes; says what the factory obeys. */
export class LockWatch {
  private current: LockState = { kind: 'none' };
  private readonly listeners = new Set<(s: LockState) => void>();
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setInterval>;
  private lastLogged?: string;

  constructor(private readonly opts: LockWatchOptions) {
    this.current = this.evaluate();
  }

  get state(): LockState {
    return this.current;
  }

  onChange(fn: (s: LockState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Read the file again; tell listeners when what is obeyed changed. */
  refresh(): LockState {
    const before = JSON.stringify(this.current);
    this.current = this.evaluate();
    if (JSON.stringify(this.current) !== before) for (const fn of this.listeners) fn(this.current);
    return this.current;
  }

  start(): void {
    try {
      this.watcher = watch(this.opts.place.dir, () => this.refresh());
      this.watcher.on('error', () => undefined);
    } catch {
      // The folder isn't there yet: polling finds it.
    }
    this.timer = setInterval(() => this.refresh(), this.opts.pollMs ?? 5_000);
    this.timer.unref?.();
  }

  stop(): void {
    this.watcher?.close();
    if (this.timer) clearInterval(this.timer);
  }

  private remembered(): LockPolicy | undefined {
    try {
      const parsed = Obeyed.safeParse(JSON.parse(readFileSync(this.opts.note, 'utf8')));
      return parsed.success ? parsed.data.policy : undefined;
    } catch {
      return undefined;
    }
  }

  private remember(policy: LockPolicy | undefined): void {
    if (!policy) {
      rmSync(this.opts.note, { force: true });
      return;
    }
    const old = this.remembered();
    if (old && JSON.stringify(old) === JSON.stringify(policy)) return;
    mkdirSync(path.dirname(this.opts.note), { recursive: true });
    const tmp = `${this.opts.note}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, policy, at: (this.opts.now ?? Date.now)() }), { mode: 0o600 });
    renameSync(tmp, this.opts.note);
  }

  /** Said once per new problem, loudly. */
  private report(problem: string | undefined): void {
    if (problem && problem !== this.lastLogged) this.opts.log?.(`factory lock: PROBLEM: ${problem}`);
    this.lastLogged = problem;
  }

  private evaluate(): LockState {
    const state = this.read();
    this.report(state.problem);
    return state;
  }

  private read(): LockState {
    const { place } = this.opts;
    const kept = this.remembered();
    const stay = (problem: string): LockState => (kept ? { kind: 'locked', policy: kept, from: 'remembered', problem: `${problem} The last lock stays in force. ${UNLOCK_LINE}` } : { kind: 'none', problem });
    let text: string | undefined;
    try {
      text = place.read();
    } catch (err) {
      const why = `The lock file ${place.file} can't be read (${err instanceof Error ? err.message : String(err)}).`;
      return kept ? stay(why) : { kind: 'closed', problem: `${why} Nobody gets in until the device’s administrator fixes it.` };
    }
    if (text === undefined) return kept ? stay(`The lock file ${place.file} is missing.`) : { kind: 'none' };
    let untrusted: string | undefined;
    try {
      untrusted = place.untrusted();
    } catch (err) {
      untrusted = `its owner can't be checked (${err instanceof Error ? err.message : String(err)})`;
    }
    if (untrusted) return stay(`The lock file ${place.file} is ignored: ${untrusted}. Only a file the device’s administrator owns counts.`);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = undefined;
    }
    const parsed = LockFile.safeParse(raw);
    if (!parsed.success) {
      const why = `The lock file ${place.file} isn't a lock Beluga can read.`;
      return kept ? stay(why) : { kind: 'closed', problem: `${why} Nobody gets in until the device’s administrator fixes it.` };
    }
    if (parsed.data.require === 'none') {
      this.remember(undefined);
      return { kind: 'none' };
    }
    this.remember(parsed.data);
    return { kind: 'locked', policy: parsed.data, from: 'file' };
  }
}

/** Whether this factory obeys a lock now (before its FactoryHere is made): `dir` is ~/.beluga/factory. */
export function lockedNow(dir: string): boolean {
  return new LockWatch({ place: hostLockPlace(), note: path.join(dir, 'lock-obeyed.json') }).state.kind !== 'none';
}

/** The one read-only field the app sees (FactoryView.lock). */
export function lockView(state: LockState): FactoryLock {
  if (state.kind === 'none') return { state: 'none', ...(state.problem ? { problem: state.problem.slice(0, 400) } : {}) };
  if (state.kind === 'closed') return { state: 'closed', problem: state.problem.slice(0, 400) };
  const p = state.policy;
  return { state: 'locked', require: p.require, domains: [...p.domains], ...(p.tailnet ? { tailnet: p.tailnet } : {}), ...(p.since !== undefined ? { since: p.since } : {}), ...(state.problem ? { problem: state.problem.slice(0, 400) } : {}) };
}

// ---------------------------------------------------------------- no way in from Beluga

export { LOCK_REFUSED, isLockMethod } from '../shared/factory.js';

/** Whether a path is the lock's folder or in it (agents may read it, never write it). */
export function inLockDir(p: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  const lib = platform === 'win32' ? path.win32 : path.posix;
  const root = lib.resolve(lockDir(platform, env));
  const abs = lib.resolve(p);
  const norm = (s: string): string => (platform === 'win32' || platform === 'darwin' ? s.toLowerCase() : s);
  return norm(abs) === norm(root) || norm(abs).startsWith(norm(root) + lib.sep);
}

// ---------------------------------------------------------------- the agent side

export const LOCK_WRITE_REFUSED = 'Beluga blocked this: that is the factory’s lock, which only the device’s administrator changes, at the device. Reading it is fine.';
const WRITE_TOOLS: Readonly<Record<string, string>> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };
const SHELLS = new Set(['Bash', 'PowerShell']);
/** A command that could change files: redirections and the usual writers. */
const WRITES = /(^|[^<2&])>|\b(?:tee|rm|rmdir|mv|cp|ln|chmod|chown|chgrp|chattr|setfacl|icacls|takeown|touch|mkdir|truncate|dd|install|rsync|sed\s+-[a-z]*i|perl\s+-[a-z]*i|sudo|doas|pkexec|su|beluga\s+factory\s+(?:lock|unlock)|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Set-Acl)\b/i;

/**
 * Whether an agent's tool call would change the lock's folder (refused for everyone, whoever
 * approves, even where the file system would allow it). Reads go through.
 */
export function lockWriteVeto(toolName: string, input: Record<string, unknown>, cwd: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (SHELLS.has(toolName)) {
    const command = typeof input.command === 'string' ? input.command : '';
    const dir = lockDir(platform, env);
    const names = [dir, dir.replace(/ /g, '\\ '), LOCK_FILE_NAME].some((n) => command.toLowerCase().includes(n.toLowerCase()));
    return names && WRITES.test(command) ? LOCK_WRITE_REFUSED : undefined;
  }
  const field = WRITE_TOOLS[toolName];
  const raw = field ? input[field] : undefined;
  if (typeof raw !== 'string' || !raw) return undefined;
  const lib = platform === 'win32' ? path.win32 : path.posix;
  return inLockDir(lib.resolve(cwd, raw), platform, env) ? LOCK_WRITE_REFUSED : undefined;
}
