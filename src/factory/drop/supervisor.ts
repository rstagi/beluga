import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ControlCall, FromDrop, ViewMessage } from './control.js';

/**
 * The factory's daemon starts the drop and watches it (BLG-1565). The drop runs with as little as
 * the system allows:
 *
 * - Linux with systemd: a transient unit (`systemd-run`) with no new privileges, its own users, a
 *   read-only view of the system, no home but its own folder (and Beluga's code, read-only), a private
 *   /tmp, network and Unix sockets only, and a memory cap.
 * - macOS, Windows, or Linux without systemd: a plain separate process, started in its folder with
 *   that folder as its home and nothing of the daemon's environment. The isolation is weaker there,
 *   and the factory's page says so (`isolation: 'process'`).
 *
 * Either way it is given its folder and nothing else, and the daemon only gives it members' public
 * keys, switches and limits, and moves a member's own mail.
 */

export type Isolation = 'systemd' | 'process';

export interface DropSpawn {
  readonly command: string;
  readonly args: readonly string[];
  /** The drop's own environment. */
  readonly env: Readonly<Record<string, string>>;
  /** What the command itself runs with, when not `env` (systemd-run needs the user's bus; the unit doesn't). */
  readonly spawnEnv?: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly isolation: Isolation;
}

export interface SpawnOptions {
  readonly platform: NodeJS.Platform;
  /** The drop's folder (its key and its mail): the only place it writes. */
  readonly folder: string;
  /** How to run this Beluga (node, its flags, cli.js) and the arguments that start the drop. */
  readonly self: { readonly command: string; readonly args: readonly string[] };
  /** systemd-run's path, when there is one (Linux). */
  readonly systemdRun?: string;
  /** Folders the drop may read (Beluga's code and node's, when they live under a home). */
  readonly readOnly?: readonly string[];
  /** More variables (a test network's bootstrap). */
  readonly env?: Readonly<Record<string, string>>;
  /** The user's bus, for systemd-run (never given to the drop). */
  readonly bus?: Readonly<Partial<Record<'XDG_RUNTIME_DIR' | 'DBUS_SESSION_BUS_ADDRESS', string>>>;
}

/** A path systemd can take in a property as it is (no spaces, quotes, colons or escapes to misread). */
const plainPath = (p: string): boolean => /^\/[\w./@+-]*$/.test(p);

/** The sandbox on Linux: as little as the drop needs (UDP to the network, its folder, its code read-only). */
export const SANDBOX = [
  'NoNewPrivileges=yes',
  'PrivateUsers=yes',
  'ProtectSystem=strict',
  'ProtectHome=tmpfs',
  'PrivateTmp=yes',
  'PrivateDevices=yes',
  'ProtectKernelTunables=yes',
  'ProtectKernelModules=yes',
  'ProtectKernelLogs=yes',
  'ProtectControlGroups=yes',
  'ProtectClock=yes',
  'ProtectHostname=yes',
  'ProtectProc=invisible',
  'ProcSubset=pid',
  'RestrictNamespaces=yes',
  'RestrictRealtime=yes',
  'RestrictSUIDSGID=yes',
  'LockPersonality=yes',
  'CapabilityBoundingSet=',
  'SystemCallFilter=@system-service',
  'SystemCallArchitectures=native',
  'RestrictAddressFamilies=AF_INET AF_INET6',
  // Not this computer's own services (the daemon's local API among them), nor link-local ones.
  'IPAddressDeny=localhost link-local multicast',
  'UMask=0077',
  'MemoryMax=512M',
  'TasksMax=64',
  'LimitNOFILE=1024',
  'CPUQuota=50%',
] as const;

/** How the drop is started here: pure, so what it may see is tested. */
export function dropSpawn(opts: SpawnOptions): DropSpawn {
  const folder = path.resolve(opts.folder);
  // What the drop gets: a PATH and its folder as its home, nothing of the daemon's own environment.
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: folder, ...(opts.env ?? {}) };
  const run = [...opts.self.args];
  const readOnly = (opts.readOnly ?? []).map((p) => path.resolve(p));
  if (opts.platform === 'linux' && opts.systemdRun && [folder, ...readOnly].every(plainPath)) {
    const props = [...SANDBOX, `BindPaths=${folder}`, ...(readOnly.length ? [`BindReadOnlyPaths=${readOnly.join(' ')}`] : [])];
    const setenv = Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`);
    // systemd-run itself needs the user's bus to reach their service manager; the unit doesn't get it.
    const bus: Record<string, string> = {};
    for (const k of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const) if (opts.bus?.[k]) bus[k] = opts.bus[k]!;
    return {
      command: opts.systemdRun,
      args: ['--user', '--pipe', '--quiet', '--collect', '--wait', `--working-directory=${folder}`, ...props.flatMap((p) => ['-p', p]), ...setenv, '--', opts.self.command, ...run],
      env,
      spawnEnv: { PATH: env.PATH!, ...bus },
      cwd: folder,
      isolation: 'systemd',
    };
  }
  return { command: opts.self.command, args: run, env, cwd: folder, isolation: 'process' };
}

/** systemd-run on this computer, when it has it (Linux). */
export function findSystemdRun(platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'linux') return undefined;
  const found = spawnSync('sh', ['-c', 'command -v systemd-run'], { encoding: 'utf8', windowsHide: true });
  const p = found.status === 0 ? found.stdout.trim() : '';
  return p || undefined;
}

export interface SupervisorOptions {
  readonly folder: string;
  readonly self: SpawnOptions['self'];
  readonly platform?: NodeJS.Platform;
  readonly systemdRun?: string | false;
  readonly readOnly?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly log?: (line: string) => void;
  /** On Linux, when systemd can't sandbox it, run it as a plain process anyway (default true; the view says the isolation is weaker). */
  readonly plainFallback?: boolean;
}

const RESTART_MS = [1_000, 5_000, 30_000, 120_000];
/** One line from the drop at most: a page of mail and its envelope. */
const MAX_LINE = 8 * 1024 * 1024;

/** A line from the drop, checked for shape (a drop is never trusted more than its folder). */
function parseFromDrop(line: string): FromDrop | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const m = v as Record<string, unknown>;
  if (m.t === 'ready' && typeof m.address === 'string' && /^[0-9a-f]{64}$/.test(m.address)) return { t: 'ready', address: m.address };
  if (m.t === 'log' && typeof m.line === 'string') return { t: 'log', line: m.line.slice(0, 300) };
  if (m.t === 'res' && typeof m.n === 'number' && typeof m.ok === 'boolean') return { t: 'res', n: m.n, ok: m.ok, value: m.value, ...(typeof m.error === 'string' ? { error: m.error.slice(0, 300) } : {}) };
  return undefined;
}

/** Lines from a stream, none longer than `max` (a longer one: `tooLong`). */
function readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void, tooLong: () => void, max = MAX_LINE): void {
  let buf = '';
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk: string | Buffer) => {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        onLine(line);
      } catch {
        // One bad line is dropped; the rest go on.
      }
      nl = buf.indexOf('\n');
    }
    if (buf.length > max) {
      buf = '';
      tooLong();
    }
  });
}

/** The daemon's side: start the drop, restart it when it stops, and talk to it. */
export class DropSupervisor {
  private child: ChildProcess | undefined;
  private view: ViewMessage | undefined;
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private stopped = false;
  private failures = 0;
  private ready: Promise<string> | undefined;
  private systemdFailed = false;
  address: string | undefined;
  isolation: Isolation = 'process';

  constructor(private readonly opts: SupervisorOptions) {}

  /** Start it (once); resolves with its address. */
  start(): Promise<string> {
    this.stopped = false;
    this.ready ??= this.launch();
    return this.ready;
  }

  private launch(): Promise<string> {
    mkdirSync(this.opts.folder, { recursive: true, mode: 0o700 });
    const systemdRun = this.opts.systemdRun === false || this.systemdFailed ? undefined : (this.opts.systemdRun ?? findSystemdRun(this.opts.platform));
    const bus = { ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}), ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}) };
    const spec = dropSpawn({ platform: this.opts.platform ?? process.platform, folder: this.opts.folder, self: this.opts.self, bus, ...(systemdRun ? { systemdRun } : {}), ...(this.opts.readOnly ? { readOnly: this.opts.readOnly } : {}), ...(this.opts.env ? { env: this.opts.env } : {}) });
    this.isolation = spec.isolation;
    const child = spawn(spec.command, [...spec.args], { cwd: spec.cwd, env: { ...(spec.spawnEnv ?? spec.env) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    let wasReady = false;
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      readLines(child.stdout!, (line) => {
        const msg = parseFromDrop(line);
        if (!msg) return;
        if (msg.t === 'ready') {
          wasReady = true;
          this.address = msg.address;
          this.failures = 0;
          if (this.view) this.send(this.view);
          if (!settled) {
            settled = true;
            resolve(msg.address);
          }
        } else if (msg.t === 'log') this.opts.log?.(msg.line);
        else if (msg.t === 'res') {
          const w = this.waiting.get(msg.n);
          this.waiting.delete(msg.n);
          if (msg.ok) w?.resolve(msg.value);
          else w?.reject(new Error(msg.error ?? 'It failed'));
        }
      }, () => {
        this.opts.log?.('drop: it sent more than a line may hold; it is stopped');
        child.kill('SIGKILL');
      });
      child.stderr?.on('data', (d: Buffer) => this.opts.log?.(`drop: ${d.toString('utf8').trim().slice(0, 300)}`));
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.once('exit', (code) => {
        if (this.child === child) this.child = undefined;
        for (const w of this.waiting.values()) w.reject(new Error('The drop stopped'));
        this.waiting.clear();
        // A sandbox this system can't make (it never got ready): a plain process instead, when allowed; the view says the isolation is weaker.
        if (spec.isolation === 'systemd' && !wasReady && this.opts.plainFallback !== false) {
          this.systemdFailed = true;
          this.opts.log?.('drop: systemd couldn’t start it sandboxed here; it runs as a plain process');
        }
        if (!settled) {
          settled = true;
          if (this.systemdFailed && spec.isolation === 'systemd' && !this.stopped) return void this.launch().then(resolve, reject);
          return reject(new Error(`The drop stopped before it was ready (${code})`));
        }
        if (this.stopped) return;
        const wait = RESTART_MS[Math.min(this.failures++, RESTART_MS.length - 1)]!;
        this.opts.log?.(`drop: stopped (${code}); starting it again in ${Math.round(wait / 1000)} s`);
        setTimeout(() => {
          if (!this.stopped) this.ready = this.launch().catch(() => '');
        }, wait).unref();
      });
    });
  }

  private send(msg: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify(msg)}\n`);
  }

  /** What it checks passes against (kept, and given again after a restart). */
  setView(view: ViewMessage): void {
    this.view = view;
    this.send(view);
  }

  /** One call; rejects when the drop isn't running. */
  call<T = unknown>(call: ControlCall, timeoutMs = 20_000): Promise<T> {
    if (!this.child) return Promise.reject(new Error('The drop isn’t running'));
    const n = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(n);
        reject(new Error('The drop didn’t answer'));
      }, timeoutMs);
      timer.unref();
      this.waiting.set(n, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ t: 'call', n, ...call });
    });
  }

  /** Whether it's running now. */
  get running(): boolean {
    return this.child !== undefined;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ready = undefined;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin?.end();
      child.kill('SIGTERM');
    });
  }
}
