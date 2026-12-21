import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { promisify } from 'node:util';
import type { Session } from '../core/session.js';
import { belugaHome } from '../core/home.js';
import { computerName } from '../core/computer-name.js';
import { installedVersion } from '../core/version.js';
import { needForwarder } from './forward.js';
import { needMachines } from './registry.js';
import { type ProxyCommand, type SshHost, type SshPaths, HOST_SUFFIX, PROXY_FAIL, PROXY_OK, hostFor, includedNow, readHosts, sshPaths, writeSshFiles } from './ssh-config.js';

/**
 * The daemon's side of real ssh to your computers (BLG-1531). On the computer: who Beluga runs as,
 * its sshd's host keys, and letting a public key in. On this Mac: Set Up SSH for a computer (its
 * Host block, its host keys, this Mac's key let in there) and the one-time local port each
 * `beluga ssh-proxy` reaches it through (forward.ts openPort to its 127.0.0.1:22).
 */

const run = promisify(execFile);

/** What a computer says about ssh there (machines.ssh.here). */
export interface SshHere {
  readonly user: string;
  readonly hostKeys: readonly string[];
  /** Something answers on its 127.0.0.1:22. */
  readonly sshd: boolean;
}

/** What Set Up SSH answers (machines.ssh.setUp). */
export interface SshAccess {
  readonly host: string;
  readonly user: string;
  /** What to type: `ssh build-box.beluga`, or with -F while your ssh config doesn't include Beluga's. */
  readonly command: string;
  readonly sshd: boolean;
  readonly included: boolean;
  /** Said when ssh can't work yet (no sshd there, no ssh client here). */
  readonly problem?: string;
}

/** machines.ssh.status: Beluga's hosts, by computer, and whether your ssh config includes them. */
export interface SshStatus {
  readonly included: boolean;
  readonly hosts: Readonly<Record<string, string>>;
}

export const NO_SSHD = (name: string): string => `${name} has no SSH server running. Install it there: sudo apt install openssh-server (or your distribution's openssh-server), then try again.`;
export const NO_SSH_CLIENT = 'Windows’ own OpenSSH client isn’t installed. In PowerShell as administrator: Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0';

/** Where a computer's sshd keeps its public host keys. */
const hostKeyDir = (platform: NodeJS.Platform): string => (platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'ssh') : '/etc/ssh');

/** Something takes a connection on 127.0.0.1:port here. */
function answers(port: number, ms = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (yes: boolean): void => {
      clearTimeout(timer);
      sock.destroy();
      resolve(yes);
    };
    const timer = setTimeout(() => done(false), ms);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** On the computer: who Beluga runs as, its host keys, and whether sshd answers. */
export async function sshHere(platform: NodeJS.Platform = process.platform): Promise<SshHere> {
  const dir = hostKeyDir(platform);
  let hostKeys: string[] = [];
  try {
    hostKeys = readdirSync(dir)
      .filter((f) => /^ssh_host_[a-z0-9]+_key\.pub$/.test(f))
      .sort()
      .map((f) => readFileSync(path.join(dir, f), 'utf8').trim().split(/\s+/).slice(0, 2).join(' '))
      .filter(Boolean);
  } catch {
    // No sshd installed: no keys.
  }
  return { user: os.userInfo().username, hostKeys, sshd: await answers(22) };
}

/** The type and body of a public key line, which say whether two lines are the same key. */
const keyId = (line: string): string => line.trim().split(/\s+/).slice(0, 2).join(' ');

/**
 * On the computer: let a public key into ~/.ssh/authorized_keys (once). Only a bare key line is
 * taken: no options in front, one line. → whether it was added now.
 */
export function authorizeHere(key: string, home: string = os.homedir()): boolean {
  const line = key.trim();
  if (/[\r\n]/.test(line) || !/^(ssh-|ecdsa-|sk-)\S+ [A-Za-z0-9+/=]+( .*)?$/.test(line)) throw new Error('That isn’t one SSH public key');
  const dir = path.join(home, '.ssh');
  const file = path.join(dir, 'authorized_keys');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const had = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (had.split(/\r?\n/).some((l) => keyId(l) === keyId(line))) return false;
  appendFileSync(file, `${had && !had.endsWith('\n') ? '\n' : ''}${line}\n`, { mode: 0o600 });
  return true;
}

/** This Mac's public key for ssh: your id_ed25519.pub, else one Beluga makes in its own folder. */
export async function keyHere(home: string, belugaDir: string, platform: NodeJS.Platform = process.platform): Promise<{ readonly pub: string; readonly identityFile?: string }> {
  const yours = path.join(home, '.ssh', 'id_ed25519.pub');
  if (existsSync(yours)) return { pub: readFileSync(yours, 'utf8').trim() };
  const own = path.join(belugaDir, 'ssh', 'id_ed25519');
  if (!existsSync(`${own}.pub`)) {
    mkdirSync(path.dirname(own), { recursive: true, mode: 0o700 });
    const keygen = platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh-keygen.exe') : 'ssh-keygen';
    await run(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', `${os.userInfo().username}@${os.hostname()} (Beluga)`, '-f', own], { windowsHide: true });
  }
  return { pub: readFileSync(`${own}.pub`, 'utf8').trim(), identityFile: own };
}

/** A key line with a comment naming whose it is. */
export const namedKey = (pub: string, whose: string): string => `${keyId(pub)} ${whose.replace(/[\r\n]/g, ' ')}`;

/** No ssh client here (Windows without its OpenSSH). */
export const sshClientMissing = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === 'win32' && !existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'));

/**
 * How ssh runs `beluga ssh-proxy`: on Windows the installed beluga.cmd (docs/linux-windows.md),
 * from Homebrew its launcher, else this Node and this cli.js, each with its absolute path.
 */
export function proxyHere(platform: NodeJS.Platform = process.platform): ProxyCommand {
  const cli = process.argv[1] ? realpathSync(process.argv[1]) : undefined;
  if (platform === 'win32') {
    for (let dir = path.dirname(process.execPath), n = 0; n < 4; dir = path.dirname(dir), n++) {
      const cmd = path.join(dir, 'bin', 'beluga.cmd');
      if (existsSync(cmd)) return { argv: [cmd], platform };
    }
  }
  const root = process.env.BELUGA_SERVER_ROOT;
  if (root && existsSync(path.join(root, 'bin', 'beluga'))) return { argv: [path.join(root, 'bin', 'beluga')], platform };
  return { argv: [process.execPath, ...(cli ? [cli] : [])], platform };
}

export interface SshDeps {
  readonly home: string;
  readonly belugaDir: string;
  readonly platform: NodeJS.Platform;
  /** This Mac's name, for the key's comment. */
  readonly hereName: () => string;
  /** A computer you drive: its name. */
  readonly computer: (id: string) => { readonly name: string } | undefined;
  /** A call on the computer (door.ts). */
  readonly call: (id: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  /** One stream to 127.0.0.1:<port> there (forward.ts openPort). */
  readonly openPort: (id: string, port: number) => Promise<Duplex>;
  readonly proxy?: ProxyCommand;
  readonly log?: (line: string) => void;
}

/** Real ssh to your computers, from this Mac's daemon: its machines, forwarder and home. */
export function sshDepsOf(s: Session): SshDeps {
  const machines = needMachines(s);
  return {
    home: os.homedir(),
    belugaDir: belugaHome(),
    platform: process.platform,
    hereName: () => computerName(),
    computer: (id) => machines.book.get(id),
    call: (id, method, args) => machines.door.callAnyway(id, method, args, installedVersion()),
    openPort: (id, port) => needForwarder(s).openPort(id, port),
  };
}

const pathsOf = (d: Pick<SshDeps, 'home' | 'platform'>): SshPaths => sshPaths(d.home, d.platform === 'win32' ? path.win32 : path.posix);

export function sshStatus(d: SshDeps): SshStatus {
  const paths = pathsOf(d);
  return { included: includedNow(paths), hosts: Object.fromEntries(readHosts(paths).map((h) => [h.id, h.host])) };
}

/**
 * Set Up SSH for computer `id`: ask it who Beluga runs as and its host keys, let this Mac's key in
 * there, and write its Host block. `include`: you said yes to the Include line in your ssh config.
 */
export async function setUpSsh(d: SshDeps, id: string, include = false): Promise<SshAccess> {
  const computer = d.computer(id);
  if (!computer) throw new Error('That isn’t one of your computers');
  const here = (await d.call(id, 'machines.ssh.here', [])) as SshHere;
  const paths = pathsOf(d);
  const key = await keyHere(d.home, d.belugaDir, d.platform);
  await d.call(id, 'machines.ssh.authorize', [id, namedKey(key.pub, `${os.userInfo().username}@${d.hereName()} (Beluga)`)]);
  const hosts = readHosts(paths);
  const host: SshHost = { id, host: hostFor(id, computer.name, hosts), name: computer.name, user: here.user, hostKeys: [...here.hostKeys] };
  writeSshFiles([...hosts.filter((h) => h.id !== id), host], { paths, proxy: d.proxy ?? proxyHere(d.platform), ...(key.identityFile ? { identityFile: key.identityFile } : {}), include });
  const included = includedNow(paths);
  const problem = !here.sshd ? NO_SSHD(computer.name) : sshClientMissing(d.platform) ? NO_SSH_CLIENT : undefined;
  return { host: host.host, user: host.user, command: included ? `ssh ${host.host}` : `ssh -F "${paths.config}" ${host.host}`, sshd: here.sshd, included, ...(problem ? { problem } : {}) };
}

/** Beluga's own key for ssh, when it made one (you have no id_ed25519). */
function ownIdentity(d: Pick<SshDeps, 'home' | 'belugaDir'>): string | undefined {
  const own = path.join(d.belugaDir, 'ssh', 'id_ed25519');
  return existsSync(own) && !existsSync(path.join(d.home, '.ssh', 'id_ed25519.pub')) ? own : undefined;
}

/** Computers you no longer drive leave Beluga's ssh files (their host keys with them). */
export function pruneSsh(d: Pick<SshDeps, 'home' | 'belugaDir' | 'platform' | 'proxy'>, keep: (id: string) => boolean): void {
  const paths = pathsOf(d);
  if (!existsSync(paths.hostsFile)) return;
  const hosts = readHosts(paths);
  const left = hosts.filter((h) => keep(h.id));
  if (left.length === hosts.length) return;
  const identityFile = ownIdentity(d);
  writeSshFiles(left, { paths, proxy: d.proxy ?? proxyHere(d.platform), ...(identityFile ? { identityFile } : {}) });
}

/** Which computer `target` names: its Host (build-box.beluga), its slug, or its id. */
export function computerOf(d: SshDeps, target: string): string | undefined {
  const hosts = readHosts(pathsOf(d));
  const t = target.trim().toLowerCase();
  return hosts.find((h) => h.host === t || h.host === `${t}${HOST_SUFFIX}` || h.id === t)?.id ?? (d.computer(t) ? t : undefined);
}

/** How long a proxy port waits for `beluga ssh-proxy` to connect. */
const PROXY_WAIT_MS = 10_000;

/**
 * One `beluga ssh-proxy` session: a one-time port on 127.0.0.1 that takes the first connection that
 * sends its token, and pipes it to the computer's 127.0.0.1:22. → where, and the token.
 */
export async function openProxy(d: SshDeps, target: string): Promise<{ readonly port: number; readonly token: string }> {
  const id = computerOf(d, target);
  if (!id) throw new Error(`${target} isn’t one of your computers. Set up SSH for it from Settings › Your Computers › •••.`);
  const name = d.computer(id)?.name ?? target;
  const token = randomBytes(24).toString('hex');
  const want = Buffer.from(`${token}\n`);
  const server = net.createServer();
  const done = (): void => void server.close();
  const timer = setTimeout(done, PROXY_WAIT_MS);
  timer.unref();
  server.on('connection', (sock) => {
    let got = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      got = Buffer.concat([got, chunk]);
      if (got.length < want.length) return;
      sock.off('data', onData);
      if (!timingSafeEqual(got.subarray(0, want.length), want)) return void sock.destroy();
      clearTimeout(timer);
      done();
      sock.pause();
      const rest = got.subarray(want.length);
      d.openPort(id, 22).then(
        (stream) => {
          // One line says it's through (or why not, below); then the bytes are ssh's.
          sock.write(PROXY_OK);
          if (rest.length) stream.write(rest);
          sock.pipe(stream);
          stream.pipe(sock);
          stream.once('close', () => sock.destroy());
          sock.once('close', () => stream.destroy());
          stream.on('error', () => sock.destroy());
          sock.on('error', () => stream.destroy());
          sock.resume();
        },
        (err: unknown) => {
          sock.end(`${PROXY_FAIL}Can’t reach ${name}: ${(err instanceof Error ? err.message : String(err)).replace(/[\r\n]/g, ' ')}\n`);
        },
      );
    };
    sock.on('data', onData);
    sock.on('error', () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => resolve());
  });
  return { port: (server.address() as net.AddressInfo).port, token };
}
