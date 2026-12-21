import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { belugaHome } from '../../core/home.js';
import { killTree, ownGroup } from '../../core/process-tree.js';
import { findProgram } from '../setup.js';
import { Desktop, type DesktopDeps, type Running } from './desktop.js';
import { LOOPBACK, displayOf } from './model.js';

/** This computer's real Xvnc, vncpasswd and desktop session (BLG-1534). */

const START_MS = 15_000;

/** A free port on 127.0.0.1 (the OS picks one; it is free again when this returns). */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

/** One password through `vncpasswd -f` → its 8 obfuscated bytes. */
function obfuscate(vncpasswd: string, password: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(vncpasswd, ['-f'], { encoding: 'buffer', timeout: 10_000, windowsHide: true }, (err, stdout) => (err ? reject(new Error(`vncpasswd failed: ${err.message}`)) : resolve(stdout)));
    child.stdin?.end(`${password}\n${password}\n`);
  });
}

/** The password file Xvnc reads (-rfbauth): the full password's 8 bytes, then the view-only one's. Made new, 0600. */
async function writePasswords(home: string, full: string, viewOnly: string): Promise<string> {
  const vncpasswd = findProgram('vncpasswd');
  if (!vncpasswd) throw new Error('vncpasswd isn’t installed');
  const dir = path.join(home, 'desktop');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const [a, b] = await Promise.all([obfuscate(vncpasswd, full), obfuscate(vncpasswd, viewOnly)]);
  const file = path.join(dir, 'passwd');
  await writeFile(file, Buffer.concat([a.subarray(0, 8), b.subarray(0, 8)]), { mode: 0o600 });
  await chmod(file, 0o600);
  return file;
}

function running(child: ReturnType<typeof spawn>, display: Promise<string>): Running {
  const exits: Array<(code: number | null) => void> = [];
  let ended: { code: number | null } | undefined;
  const end = (code: number | null): void => {
    if (ended) return;
    ended = { code };
    for (const l of exits) l(code);
  };
  child.on('error', () => end(-1));
  child.on('exit', (code) => end(code));
  display.catch(() => undefined);
  return {
    display,
    onExit: (l) => (ended ? l(ended.code) : void exits.push(l)),
    kill: () => killTree(child),
  };
}

function startXvnc(args: readonly string[]): Running {
  const xvnc = findProgram('Xvnc') ?? 'Xvnc';
  const child = spawn(xvnc, [...args], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'], detached: ownGroup(), windowsHide: true });
  let err = '';
  child.stderr?.on('data', (b: Buffer) => (err = `${err}${b.toString('utf8')}`.slice(-4000)));
  const display = new Promise<string>((resolve, reject) => {
    let said = '';
    const timer = setTimeout(() => reject(new Error('Xvnc didn’t say its display')), START_MS);
    (child.stdio[3] as NodeJS.ReadableStream | null)?.on('data', (b: Buffer) => {
      said += b.toString('utf8');
      const d = displayOf(said);
      if (d) {
        clearTimeout(timer);
        resolve(d);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Xvnc ended (${code ?? 'signal'}): ${err.trim().split('\n').pop() ?? ''}`));
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  return running(child, display);
}

function startSession(session: { readonly program: string; readonly args: readonly string[] }, display: string): Running {
  const program = findProgram(session.program) ?? session.program;
  const dbus = findProgram('dbus-launch');
  const [file, args] = dbus ? [dbus, ['--exit-with-session', program, ...session.args]] : [program, [...session.args]];
  const env = { ...process.env, DISPLAY: display, XDG_SESSION_TYPE: 'x11' } as NodeJS.ProcessEnv;
  delete env.WAYLAND_DISPLAY;
  const child = spawn(file, args, { stdio: 'ignore', detached: ownGroup(), env, windowsHide: true });
  return running(child, Promise.resolve(display));
}

function waitForPort(port: number): Promise<void> {
  const until = Date.now() + START_MS;
  return new Promise((resolve, reject) => {
    const tryOnce = (): void => {
      const socket = net.connect(port, LOOPBACK);
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > until) reject(new Error(`VNC didn’t open port ${port}`));
        else setTimeout(tryOnce, 200);
      });
    };
    tryOnce();
  });
}

/** While the desktop is on, programs started from here (agent runs, terminals) draw on it, unless they have a display already. */
function displayForRuns(): (display: string | undefined) => void {
  const before = process.env.DISPLAY;
  return (display) => {
    if (before) return;
    if (display) process.env.DISPLAY = display;
    else delete process.env.DISPLAY;
  };
}

export function realDesktopDeps(home = belugaHome()): DesktopDeps {
  return {
    has: (program) => Boolean(findProgram(program)),
    freePort: freeLoopbackPort,
    writePasswords: (full, viewOnly) => writePasswords(home, full, viewOnly),
    startXvnc,
    startSession,
    waitForPort,
    onDisplay: displayForRuns(),
  };
}

let here: Desktop | undefined;

/** This computer's one desktop (made on first use; stopped when the daemon exits). */
export function desktopHere(): Desktop {
  if (!here) {
    const desktop = new Desktop(realDesktopDeps());
    here = desktop;
    process.once('exit', () => desktop.stop());
  }
  return here;
}
