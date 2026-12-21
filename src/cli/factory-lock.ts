import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LockPolicy, hostLockPlace, lockDir, lockFile, posixTrust } from '../factory/lock.js';
import { type DeviceReading, type Finding, HARDEN_STEPS, checkDevice, readDevice } from '../factory/lock-check.js';
import type { Exit, Io } from './io.js';

/**
 * `beluga factory lock`, `lock status` and `unlock` (BLG-1581): the only way the device lock
 * changes. Set and unlock need administrator rights and the device's own console: a remote session
 * (ssh, a Beluga terminal, a Beluga agent's shell, remote desktop) is refused. Whoever holds the
 * device's administrator password is the root of this lock.
 */

/** Where the command runs, as a port (tests stand it in). */
export interface LockHost {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  /** Whether this process has administrator rights (root; an elevated Windows terminal). */
  isAdmin(): boolean;
  /** Whether this is the device's own console; when not, what was seen. */
  session(): { readonly local: boolean; readonly why: string };
  read(file: string): string | undefined;
  /** Write the policy where only the administrator can change it. */
  write(dir: string, file: string, text: string): void;
  /** Why the file there wouldn't be trusted (status only). */
  untrusted(): string | undefined;
  now(): number;
}

export interface LockArgs {
  readonly tailscale?: boolean;
  readonly domain?: string;
  readonly tailnet?: string;
  readonly grace?: string;
}

const run = (cmd: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
};

/** Markers a remote or Beluga-started shell leaves (sudo may clear them: the checks below don't rely on them). */
export function remoteByEnv(env: NodeJS.ProcessEnv): string | undefined {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return 'an ssh session';
  if (env.TERM_PROGRAM === 'beluga') return 'a Beluga terminal';
  if (env.BELUGA_TOOLS_URL || env.CLAUDECODE || env.CODEX_SANDBOX) return 'a Beluga agent’s shell';
  if (env.SESSIONNAME && /^RDP-/i.test(env.SESSIONNAME)) return 'a remote desktop session';
  return undefined;
}

/** Any process above this one that is an ssh server (POSIX). */
function sshAncestor(): boolean {
  let pid = process.ppid;
  for (let i = 0; i < 32 && pid > 1; i++) {
    const line = run('ps', ['-o', 'ppid=,comm=', '-p', String(pid)])?.trim();
    if (!line) return false;
    const [ppid, ...comm] = line.split(/\s+/);
    if (/(^|\/)sshd\b/.test(comm.join(' '))) return true;
    pid = Number(ppid);
  }
  return false;
}

/**
 * Linux: the login session this process is in (systemd-logind, from /proc/self/cgroup), and its
 * Remote, Service and Type properties (loginctl show-session). A process outside any login session
 * (the daemon's service, its terminals and its agents) is not at the console.
 */
export function linuxSession(cgroup: string, show: (id: string) => string | undefined, tty: () => string | undefined): { readonly local: boolean; readonly why: string } {
  const id = /\/session-([A-Za-z0-9]+)\.scope/.exec(cgroup)?.[1];
  if (!id) return { local: false, why: 'not in a login session (a service, a Beluga terminal or an agent’s shell)' };
  const props = show(id);
  if (props) {
    const prop = (k: string): string => new RegExp(`^${k}=(.*)$`, 'm').exec(props)?.[1]?.trim() ?? '';
    if (prop('Remote') === 'yes') return { local: false, why: `a remote login (${prop('Service') || 'remote'})` };
    if (/ssh/i.test(prop('Service'))) return { local: false, why: 'an ssh session' };
    // The device's own screen and keyboard are a seat (seat0); a virtual screen (Xvnc, xrdp, the factory's remote Desktop) has none.
    if (/vnc|xrdp|rdp/i.test(prop('Service'))) return { local: false, why: 'a remote desktop' };
    if (/^Seat=/m.test(props) && !prop('Seat')) return { local: false, why: 'a virtual screen with no seat (a remote desktop)' };
    if (['tty', 'x11', 'wayland', 'mir'].includes(prop('Type'))) return { local: true, why: `the device’s console (${prop('Type')})` };
    return { local: false, why: `a session of type ${prop('Type') || 'unknown'}` };
  }
  // No loginctl: a real console terminal only.
  const t = tty();
  if (t && /^\/dev\/(tty\d+|console)$/.test(t)) return { local: true, why: `the device’s console (${t})` };
  return { local: false, why: 'not a console terminal Beluga can confirm' };
}

/** macOS: this terminal's line in `who`, which names the remote host in brackets for a remote login. */
export function macSession(tty: string | undefined, who: string | undefined): { readonly local: boolean; readonly why: string } {
  if (!tty || tty === '??') return { local: false, why: 'no terminal (a service or an agent’s shell)' };
  const line = (who ?? '').split('\n').find((l) => l.split(/\s+/)[1] === tty || l.split(/\s+/)[1] === `tty${tty}`);
  const host = line ? /\(([^)]+)\)\s*$/.exec(line)?.[1] : undefined;
  if (host && !/^:\d/.test(host)) return { local: false, why: `a remote login from ${host}` };
  return { local: true, why: 'the device’s own terminal' };
}

/** This machine. */
export function hostLock(): LockHost {
  const platform = process.platform;
  const env = process.env;
  return {
    platform,
    env,
    isAdmin: () => (platform === 'win32' ? run('net', ['session']) !== undefined : typeof process.geteuid === 'function' && process.geteuid() === 0),
    session: () => {
      const byEnv = remoteByEnv(env);
      if (byEnv) return { local: false, why: byEnv };
      if (platform === 'win32') return env.SESSIONNAME === 'Console' ? { local: true, why: 'the device’s console' } : { local: false, why: 'not the console session' };
      if (sshAncestor()) return { local: false, why: 'an ssh session' };
      if (platform === 'darwin') return macSession(run('ps', ['-o', 'tty=', '-p', String(process.pid)])?.trim(), run('who', []));
      const cgroup = existsSync('/proc/self/cgroup') ? readFileSync('/proc/self/cgroup', 'utf8') : '';
      return linuxSession(
        cgroup,
        (id) => run('loginctl', ['show-session', id, '-p', 'Remote', '-p', 'Service', '-p', 'Type', '-p', 'Seat']),
        () => {
          try {
            return readlinkSync('/proc/self/fd/0');
          } catch {
            return undefined;
          }
        },
      );
    },
    read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined),
    write: (dir, file, text) => {
      if (platform === 'win32') {
        mkdirSync(dir, { recursive: true });
        // Only Administrators and SYSTEM change it; everyone may read it (the factory's own user too).
        execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX'], { windowsHide: true, stdio: 'ignore' });
      } else {
        mkdirSync(dir, { recursive: true, mode: 0o755 });
        const st = lstatSync(dir);
        if (st.uid !== 0 || st.mode & 0o022) throw new Error(`${dir} must be owned by root and writable by root only. Fix it with: sudo chown root:root '${dir}' && sudo chmod 755 '${dir}'`);
      }
      const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
      writeFileSync(tmp, text, { mode: 0o644 });
      if (platform !== 'win32') chmodSync(tmp, 0o644);
      renameSync(tmp, file);
    },
    untrusted: () => {
      try {
        const place = hostLockPlace(platform, env);
        if (platform === 'win32') return place.untrusted();
        // As the factory's daemon would see it: whoever runs status, root is not the daemon.
        return posixTrust(lstatSync(place.file), lstatSync(place.dir), 1);
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    now: () => Date.now(),
  };
}

const SUDO = (platform: NodeJS.Platform, line: string): string => (platform === 'win32' ? `in a terminal opened with “Run as administrator”: ${line}` : `with sudo: sudo ${line}`);

/** Set and unlock: the device's console and administrator rights, or a refusal that says what to do instead. */
function mayChange(host: LockHost, line: string, io: Io): boolean {
  const s = host.session();
  if (!s.local) {
    io.err(`Refused: this is ${s.why}. Use the device’s own screen and keyboard: the lock is changed only at the device itself, so nothing remote (or in Beluga) can loosen it.\nSit at the device’s own console (its keyboard and screen, or the server’s out-of-band console) and run there: ${host.platform === 'win32' ? '' : 'sudo '}${line}\n`);
    return false;
  }
  if (!host.isAdmin()) {
    io.err(`Refused: changing the lock needs the device’s administrator rights. Run it again ${SUDO(host.platform, line)}\n`);
    return false;
  }
  return true;
}

export function factoryLock(args: LockArgs, io: Io, host: LockHost = hostLock()): Exit {
  const domains = (args.domain ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  if (!args.tailscale || !domains.length) {
    io.err('Say how the factory may be reached: beluga factory lock --tailscale --domain company.com[,other.com] [--tailnet <name>]\n');
    return 2;
  }
  const grace = args.grace === undefined ? 0 : Number(args.grace);
  const parsed = LockPolicy.safeParse({ require: 'tailscale', domains, ...(args.tailnet ? { tailnet: args.tailnet } : {}), graceHours: grace, since: host.now() });
  if (!parsed.success) {
    io.err(`That lock can't be set: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'lock'}: ${i.message}`).join('; ')}\n`);
    return 2;
  }
  const line = `beluga factory lock --tailscale --domain ${domains.join(',')}${args.tailnet ? ` --tailnet ${args.tailnet}` : ''}`;
  if (!mayChange(host, line, io)) return 1;
  try {
    host.write(lockDir(host.platform, host.env), lockFile(host.platform, host.env), `${JSON.stringify(parsed.data, null, 2)}\n`);
  } catch (err) {
    io.err(`Couldn't write the lock: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  io.out(`Locked. The factory is reached only over Tailscale, by logins at ${domains.join(', ')}.\nThe running factory picks it up within seconds. It is in ${lockFile(host.platform, host.env)}; only the device’s administrator can change it.\n`);
  return 0;
}

export function factoryUnlock(io: Io, host: LockHost = hostLock()): Exit {
  if (!mayChange(host, 'beluga factory unlock', io)) return 1;
  try {
    host.write(lockDir(host.platform, host.env), lockFile(host.platform, host.env), `${JSON.stringify({ require: 'none', since: host.now() }, null, 2)}\n`);
  } catch (err) {
    io.err(`Couldn't remove the lock: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  io.out('Unlocked. The factory is reached the usual way again (members only).\n');
  return 0;
}

/** Read-only: anyone may look, from anywhere. */
export function factoryLockStatus(io: Io, host: LockHost = hostLock()): Exit {
  const file = lockFile(host.platform, host.env);
  let text: string | undefined;
  try {
    text = host.read(file);
  } catch (err) {
    io.out(`The lock file ${file} can't be read (${err instanceof Error ? err.message : String(err)}).\n`);
    return 1;
  }
  if (text === undefined) {
    io.out(`Not locked (no ${file}). If the factory obeyed a lock before, it stays locked until \`sudo beluga factory unlock\` at the device.\n`);
    return 0;
  }
  let policy: LockPolicy | undefined;
  try {
    const raw = JSON.parse(text) as { require?: unknown };
    if (raw.require === 'none') {
      io.out('Not locked: unlocked by the device’s administrator.\n');
      return 0;
    }
    const parsed = LockPolicy.safeParse(raw);
    policy = parsed.success ? parsed.data : undefined;
  } catch {
    policy = undefined;
  }
  if (!policy) {
    io.out(`${file} isn't a lock Beluga can read: nobody gets in until it is fixed.\n`);
    return 1;
  }
  const since = policy.since ? ` since ${new Date(policy.since).toISOString().slice(0, 16).replace('T', ' ')}` : '';
  io.out(`Locked${since}: only over Tailscale${policy.tailnet ? ` (tailnet ${policy.tailnet})` : ''}, by logins at ${policy.domains.join(', ')}.\n`);
  const bad = host.untrusted();
  if (bad) {
    io.out(`PROBLEM: Beluga ignores this file: ${bad}.\n`);
    return 1;
  }
  return 0;
}

/** This device on the tailnet, for the Device Lock page (read-only; the existing runner). */
export interface TailnetHere {
  readonly connected: boolean;
  readonly name?: string;
  readonly tailnet?: string;
  readonly login?: string;
  readonly why?: string;
}

export const tailnetHere = async (): Promise<TailnetHere> => {
  const { TailscaleReach } = await import('../daemon/reach/tailscale.js');
  try {
    const self = await new TailscaleReach().self();
    const tailnet = self.name.split('.').slice(1).join('.');
    return { connected: true, name: self.name, ...(tailnet ? { tailnet } : {}), ...(self.login ? { login: self.login } : {}) };
  } catch (err) {
    return { connected: false, why: err instanceof Error ? err.message : String(err) };
  }
};

const factoryHere = (isFactory: (home: string) => boolean, home: () => string): boolean => {
  try {
    return isFactory(home());
  } catch {
    return false;
  }
};

/**
 * `beluga factory lock status --json` (BLG-1585): what the Device Lock page in the app on the device
 * shows: the lock as its file says, whether this session is at the device (the same check lock and
 * unlock make), and this device's Tailscale. Read-only, no administrator rights.
 */
export async function factoryLockStatusJson(io: Io, host: LockHost = hostLock(), tailnet: () => Promise<TailnetHere> = tailnetHere): Promise<Exit> {
  const file = lockFile(host.platform, host.env);
  let lock: Record<string, unknown> = { state: 'none' };
  try {
    const text = host.read(file);
    if (text !== undefined) {
      const raw = JSON.parse(text) as { require?: unknown };
      const parsed = LockPolicy.safeParse(raw);
      lock = raw.require === 'none' ? { state: 'none' } : parsed.success ? { state: 'locked', ...parsed.data } : { state: 'unreadable' };
      const bad = parsed.success ? host.untrusted() : undefined;
      if (bad) lock = { ...lock, problem: `Beluga ignores this file: ${bad}.` };
    }
  } catch (err) {
    lock = { state: 'unreadable', problem: err instanceof Error ? err.message : String(err) };
  }
  const here = host.session();
  const { isFactory } = await import('../factory/service.js');
  const { belugaHome } = await import('../core/home.js');
  io.out(`${JSON.stringify({ factory: factoryHere(isFactory, belugaHome), file, lock, here: { atDevice: here.local, why: here.why }, platform: host.platform, tailscale: await tailnet() })}\n`);
  return 0;
}

// ---------------------------------------------------------------- the whole device (BLG-1583)

export interface DeviceDeps {
  readonly read: () => Promise<DeviceReading>;
  /** Run one command as this process (harden is already root). */
  readonly run: (args: readonly string[]) => Promise<{ readonly code: number; readonly out: string; readonly err: string }>;
}

const hostDevice = (): DeviceDeps => ({
  read: () => readDevice(),
  run: (args) =>
    new Promise((resolve) => {
      execFile(args[0]!, args.slice(1), { windowsHide: true, timeout: 60_000 }, (err, out, errOut) => resolve({ code: err ? 1 : 0, out: String(out ?? ''), err: String(errOut ?? '') }));
    }),
});

function sayFindings(findings: readonly Finding[], io: Io): void {
  if (!findings.length) {
    io.out('Nothing listens beyond the tailnet, and the firewall keeps it that way.\n');
    return;
  }
  io.out(`${findings.length} thing${findings.length === 1 ? '' : 's'} to close:\n`);
  for (const f of findings) io.out(`\n  ${f.level === 'bad' ? '!' : '-'} ${f.what}\n    ${f.line}\n`);
}

/** Read-only: what still listens beyond the tailnet, each with its line. Changes nothing. */
export async function factoryLockCheck(io: Io, deps: DeviceDeps = hostDevice(), json = false): Promise<Exit> {
  const findings = checkDevice(await deps.read());
  if (json) {
    io.out(`${JSON.stringify({ findings })}\n`);
    return findings.some((f) => f.level === 'bad') ? 1 : 0;
  }
  sayFindings(findings, io);
  return findings.some((f) => f.level === 'bad') ? 1 : 0;
}

/**
 * The firewall part, at the console with administrator rights: only the tailnet comes in (ufw, on
 * Linux). It shows what it will run and asks first. It never touches the ssh server's or the model
 * server's own settings: it says those lines.
 */
export async function factoryLockHarden(io: Io, ask: (q: string) => Promise<string>, host: LockHost = hostLock(), deps: DeviceDeps = hostDevice(), yes = false): Promise<Exit> {
  if (!mayChange(host, 'beluga factory lock harden', io)) return 1;
  const before = await deps.read();
  if (host.platform !== 'linux' || before.firewall.tool === 'none') {
    io.out(`Beluga sets the firewall only with ufw on Linux. Here, close each of these by hand:\n`);
    sayFindings(checkDevice(before), io);
    return 1;
  }
  if (!before.tailscale) {
    io.err('Tailscale isn’t running here: turning on the firewall now would leave nobody a way in. Start it first: sudo tailscale up\n');
    return 1;
  }
  io.out(`This lets in only the tailnet (and keeps everything going out). It runs:\n\n${HARDEN_STEPS.map((s) => `  ${s.join(' ')}`).join('\n')}\n\n`);
  // --yes: the Device Lock page showed these same steps and asked first (the guards above still hold).
  const said = yes ? 'y' : (await ask('Run these now? [y/N] ')).trim().toLowerCase();
  if (said !== 'y' && said !== 'yes') {
    io.out('Nothing changed.\n');
    return 1;
  }
  for (const step of HARDEN_STEPS) {
    const r = await deps.run(step);
    if (r.code !== 0) {
      io.err(`\`${step.join(' ')}\` didn’t work: ${(r.err || r.out).trim() || 'no reason given'}\nNothing after it ran.\n`);
      return 1;
    }
  }
  io.out('The firewall now lets in only the tailnet.\n\n');
  const after = checkDevice(await deps.read());
  sayFindings(after, io);
  return 0;
}
