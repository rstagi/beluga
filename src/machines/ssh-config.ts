import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Real ssh to every computer you drive (BLG-1531): `ssh build-box.beluga` from any terminal or
 * editor, through `beluga ssh-proxy` (src/cli/ssh-proxy.ts), with no port opened on the computer.
 *
 * Beluga keeps its own files in ~/.ssh/beluga (%USERPROFILE%\.ssh\beluga on Windows):
 * - hosts.json: what it knows of each computer (its Host name, Linux user, host keys).
 * - config: one `Host <name>.beluga` block per computer, made from hosts.json.
 * - known_hosts: each computer's host keys, sent over the link, so ssh never asks on first use.
 * Your own ~/.ssh/config only gets one `Include` line at its top, after you said yes once; every
 * other line of it stays as it was. A second run with nothing new writes nothing.
 */

/** The path functions of one platform (path.posix or path.win32), so tests build Windows paths anywhere. */
export type PathApi = Pick<typeof path.posix, 'join' | 'sep'>;

export interface SshHost {
  /** The computer's device id. */
  readonly id: string;
  /** Its Host name, `<slug>.beluga`. */
  readonly host: string;
  /** Its name as Beluga shows it. */
  readonly name: string;
  /** The user Beluga runs as there. */
  readonly user: string;
  /** Its sshd's public host keys (`ssh-ed25519 AAAA…`), as it sent them. */
  readonly hostKeys: readonly string[];
}

export interface SshPaths {
  /** ~/.ssh */
  readonly sshDir: string;
  /** ~/.ssh/config, yours. */
  readonly userConfig: string;
  /** ~/.ssh/beluga */
  readonly dir: string;
  readonly config: string;
  readonly knownHosts: string;
  readonly hostsFile: string;
}

export function sshPaths(home: string, p: PathApi = path): SshPaths {
  const sshDir = p.join(home, '.ssh');
  const dir = p.join(sshDir, 'beluga');
  return { sshDir, userConfig: p.join(sshDir, 'config'), dir, config: p.join(dir, 'config'), knownHosts: p.join(dir, 'known_hosts'), hostsFile: p.join(dir, 'hosts.json') };
}

/** How ssh starts the proxy: the program and its first words, before `ssh-proxy <host>`. */
export interface ProxyCommand {
  readonly argv: readonly string[];
  readonly platform: NodeJS.Platform;
}

/** The proxy port's first line to `beluga ssh-proxy`: through, or `! why`. */
export const PROXY_OK = 'ok\n';
export const PROXY_FAIL = '! ';

/** The suffix every host Beluga writes ends with. */
export const HOST_SUFFIX = '.beluga';

/** A computer's name as a Host: lower case, letters, digits and dashes ("Build Box" → build-box). */
export function hostSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'computer';
}

/**
 * The Host name for a computer: its slug, kept when it already had one, else one no other computer
 * here has (build-box, build-box-2…).
 */
export function hostFor(id: string, name: string, hosts: readonly SshHost[]): string {
  const had = hosts.find((h) => h.id === id);
  if (had) return had.host;
  const taken = new Set(hosts.map((h) => h.host));
  const base = hostSlug(name);
  for (let n = 1; ; n++) {
    const host = `${n === 1 ? base : `${base}-${n}`}${HOST_SUFFIX}`;
    if (!taken.has(host)) return host;
  }
}

/** A path in an ssh config: forward slashes on Windows too (its OpenSSH takes them), quoted. */
const configPath = (file: string, platform: NodeJS.Platform): string => `"${platform === 'win32' ? file.replace(/\\/g, '/') : file}"`;

/** One word of a ProxyCommand: quoted when it has to be (a path with a space). */
function commandWord(word: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(word)) return word;
  return platform === 'win32' ? `"${word.replace(/"/g, '""')}"` : `'${word.replace(/'/g, `'\\''`)}'`;
}

const safeWord = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '');

/** ~/.ssh/beluga/config: one block per computer, sorted by Host so the file never moves for nothing. */
export function renderConfig(hosts: readonly SshHost[], proxy: ProxyCommand, paths: SshPaths, identityFile?: string): string {
  const lines = ['# Written by Beluga: one Host per computer you drive. It is written again when they change; edit ~/.ssh/config instead.', ''];
  for (const h of [...hosts].sort((a, b) => a.host.localeCompare(b.host))) {
    lines.push(
      `# ${h.name.replace(/[\r\n]/g, ' ')} (${h.id})`,
      `Host ${h.host}`,
      `  HostName ${h.host}`,
      `  User ${safeWord(h.user)}`,
      `  ProxyCommand ${[...proxy.argv, 'ssh-proxy', h.host].map((w) => commandWord(w, proxy.platform)).join(' ')}`,
      `  UserKnownHostsFile ${configPath(paths.knownHosts, proxy.platform)}`,
      `  StrictHostKeyChecking ${h.hostKeys.length ? 'yes' : 'ask'}`,
      ...(identityFile ? [`  IdentityFile ${configPath(identityFile, proxy.platform)}`] : []),
      '  ServerAliveInterval 30',
      '',
    );
  }
  return lines.join('\n');
}

/** A public host key line it sent, kept only when it looks like one. */
const HOST_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+$/;

/** ~/.ssh/beluga/known_hosts: each computer's host keys under its Host name. */
export function renderKnownHosts(hosts: readonly SshHost[]): string {
  const lines: string[] = [];
  for (const h of [...hosts].sort((a, b) => a.host.localeCompare(b.host))) {
    for (const key of h.hostKeys) {
      const [type, body] = key.trim().split(/\s+/);
      const line = `${type} ${body}`;
      if (HOST_KEY.test(line)) lines.push(`${h.host} ${line}`);
    }
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

const includeLine = (paths: SshPaths, platform: NodeJS.Platform): string => `Include ${configPath(paths.config, platform)}`;

/** Your ssh config already includes Beluga's (any Include line naming beluga/config). */
export function hasInclude(userConfig: string): boolean {
  return userConfig.split(/\r?\n/).some((l) => /^\s*Include\s+.*beluga[\\/]config\b/i.test(l));
}

/**
 * Your ssh config with Beluga's Include at its top (Include must come before any Host to apply to
 * all of them). Every line you had stays, in order, with its own line endings; already there: as it was.
 */
export function withInclude(userConfig: string, paths: SshPaths, platform: NodeJS.Platform): string {
  if (hasInclude(userConfig)) return userConfig;
  const eol = userConfig.includes('\r\n') || (platform === 'win32' && !userConfig) ? '\r\n' : '\n';
  const top = `# Added by Beluga: ssh <computer>.beluga reaches your computers through it.${eol}${includeLine(paths, platform)}${eol}`;
  return userConfig ? `${top}${eol}${userConfig}` : top;
}

/** What Beluga keeps in hosts.json (missing or unreadable: none). */
export function readHosts(paths: SshPaths): SshHost[] {
  try {
    const raw = JSON.parse(readFileSync(paths.hostsFile, 'utf8')) as { hosts?: unknown };
    if (!Array.isArray(raw.hosts)) return [];
    return raw.hosts.filter(
      (h): h is SshHost =>
        !!h && typeof h === 'object' && typeof (h as SshHost).id === 'string' && typeof (h as SshHost).host === 'string' && typeof (h as SshHost).name === 'string' && typeof (h as SshHost).user === 'string' && Array.isArray((h as SshHost).hostKeys),
    );
  } catch {
    return [];
  }
}

/** Write a file only when it changes (atomically), and say whether it did. */
function writeIfChanged(file: string, text: string, mode: number): boolean {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (before === text) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
  return true;
}

export interface WriteSshOptions {
  readonly paths: SshPaths;
  readonly proxy: ProxyCommand;
  /** A key Beluga made for this computer (none: ssh uses yours). */
  readonly identityFile?: string;
  /** Add the Include line to your ssh config (you said yes). */
  readonly include?: boolean;
}

/** → which files changed (none on a second run with the same hosts). */
export function writeSshFiles(hosts: readonly SshHost[], opts: WriteSshOptions): string[] {
  const { paths, proxy } = opts;
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  const changed: string[] = [];
  const sorted = [...hosts].sort((a, b) => a.host.localeCompare(b.host));
  if (writeIfChanged(paths.hostsFile, `${JSON.stringify({ hosts: sorted }, null, 2)}\n`, 0o600)) changed.push(paths.hostsFile);
  if (writeIfChanged(paths.config, renderConfig(sorted, proxy, paths, opts.identityFile), 0o600)) changed.push(paths.config);
  if (writeIfChanged(paths.knownHosts, renderKnownHosts(sorted), 0o600)) changed.push(paths.knownHosts);
  if (opts.include) {
    const mine = existsSync(paths.userConfig) ? readFileSync(paths.userConfig, 'utf8') : '';
    if (writeIfChanged(paths.userConfig, withInclude(mine, paths, proxy.platform), 0o600)) changed.push(paths.userConfig);
  }
  return changed;
}

/** Your ssh config includes Beluga's now. */
export const includedNow = (paths: SshPaths): boolean => existsSync(paths.userConfig) && hasInclude(readFileSync(paths.userConfig, 'utf8'));
