import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeBinary, claudeStatus } from '../agent/runtime/claude/status.js';
import { forgetSignIns, ghStatus } from './info.js';
import { hostReadyDeps } from './ready.js';
import { missingPrograms } from './desktop/model.js';
import type { ReadyPlatform } from './ready-model.js';
import {
  type ItemState,
  type SetupAsk,
  type SetupCommand,
  type SetupItem,
  type SetupRun,
  type SetupStep,
  type SetupSystem,
  cleanCode,
  claudeSignInLink,
  ghDeviceCode,
  installTrouble,
  installWay,
  setupSteps,
  signInTrouble,
  withSetupStep,
} from './setup-model.js';

/**
 * Set Up, run here on the computer (BLG-1408), asked by your app or phone over your device link:
 * what isn't ready (gh, Claude Code) is installed the system's own way, then each is signed in
 * with its own device sign-in. Its link and code go back to the device in front of you; you open
 * the link there, and this computer finishes (Claude's code comes back to paste in). One at a time.
 */

/** A program running here, read as it prints. */
export interface Live {
  onOut(listener: (text: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
  write(text: string): void;
  kill(): void;
}

export interface SetupDeps {
  readonly name: () => string;
  readonly platform: ReadyPlatform;
  /** Where a program is here (none: not installed). */
  readonly find: (program: 'gh' | 'claude' | 'winget' | 'brew' | LinuxPackages | 'Xvnc') => string | undefined;
  readonly ghState: () => Promise<ItemState>;
  readonly claudeState: () => Promise<ItemState>;
  /** Whether a desktop can start here (BLG-1534): Xvnc, vncpasswd and a desktop session. */
  readonly desktopState?: () => ItemState;
  /** Beluga runs as root here (installs need no sudo). */
  readonly root?: () => boolean;
  readonly run: (command: SetupCommand, timeoutMs: number) => Promise<{ readonly code: number; readonly out: string }>;
  readonly spawn: (file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Live;
  /** Something was installed or signed in: what this computer says of itself is asked again, and a new program's folder goes on the PATH. */
  readonly changed: (installed?: string) => void;
  readonly now?: () => number;
}

type LinuxPackages = 'apt-get' | 'dnf' | 'zypper' | 'pacman';
const PACKAGE_MANAGERS: ReadonlyArray<readonly [LinuxPackages, NonNullable<SetupSystem['linuxPackages']>]> = [
  ['apt-get', 'apt'],
  ['dnf', 'dnf'],
  ['zypper', 'zypper'],
  ['pacman', 'pacman'],
];
/** The program an item's install leaves here. */
const PROGRAM_OF: Readonly<Record<SetupItem, 'gh' | 'claude' | 'Xvnc'>> = { gh: 'gh', claude: 'claude', desktop: 'Xvnc' };

const INSTALL_MS = 15 * 60_000;
/** How long a sign-in waits for you. */
export const SIGN_IN_MS = 15 * 60_000;
const KEEP_RUNS = 10;

export class SettingUp {
  private readonly runs = new Map<string, SetupRun>();
  /** The sign-in running now, by run (Claude's code goes into it). */
  private readonly live = new Map<string, Live>();
  private readonly stopped = new Set<string>();

  constructor(private readonly deps: SetupDeps) {}

  /** What your app asked → the run as it is now. */
  async ask(a: SetupAsk): Promise<SetupRun> {
    if (a.desktop) return this.startDesktop();
    if (a.start) return this.start();
    const run = a.id ? this.runs.get(a.id) : undefined;
    if (!run) throw new Error(`${this.deps.name()} isn’t setting up anything now`);
    if (a.paste) return this.paste(run.id, a.paste);
    if (a.stop) return this.stop(run.id);
    return run;
  }

  /** Start Set Up (or the one going on). */
  async start(): Promise<SetupRun> {
    const going = [...this.runs.values()].find((r) => r.state === 'running' || r.state === 'waiting');
    if (going) return going;
    const [gh, claude] = await Promise.all([this.deps.ghState().catch((): ItemState => 'missing'), this.deps.claudeState().catch((): ItemState => 'missing')]);
    const steps = setupSteps({ gh, claude });
    const run: SetupRun = { id: randomUUID(), computer: this.deps.name(), state: steps.length ? 'running' : 'done', steps, at: this.now() };
    this.set(run);
    if (steps.length) void this.go(run.id).catch((err: unknown) => this.failActive(run.id, err instanceof Error ? err.message : String(err)));
    return run;
  }

  /** Set Up for a desktop only (asked for from Start Desktop): its packages, the system's own way. */
  async startDesktop(): Promise<SetupRun> {
    const going = [...this.runs.values()].find((r) => r.state === 'running' || r.state === 'waiting');
    if (going) return going;
    const steps = setupSteps({ desktop: this.deps.desktopState?.() ?? 'missing' });
    const run: SetupRun = { id: randomUUID(), computer: this.deps.name(), state: steps.length ? 'running' : 'done', steps, at: this.now() };
    this.set(run);
    if (steps.length) void this.go(run.id).catch((err: unknown) => this.failActive(run.id, err instanceof Error ? err.message : String(err)));
    return run;
  }

  status(id: string): SetupRun | undefined {
    return this.runs.get(id);
  }

  /** Claude's code, pasted on the device in front of you, goes into its sign-in here. */
  paste(id: string, code: string): SetupRun {
    const run = this.runs.get(id)!;
    const step = run.steps.find((s) => s.state === 'waiting' && s.signIn?.paste);
    const live = this.live.get(id);
    if (!step || !live) return run;
    live.write(`${cleanCode(code)}\n`);
    return this.step(id, step.id, { state: 'active', detail: 'Checking the code…', signIn: undefined });
  }

  /** Stop: the sign-in running is ended, and the rest isn't done. */
  stop(id: string): SetupRun {
    this.stopped.add(id);
    this.live.get(id)?.kill();
    const run = this.runs.get(id)!;
    if (run.state === 'done' || run.state === 'failed') return run;
    const steps = run.steps.map(({ signIn: _link, ...s }) => (s.state === 'done' ? s : { ...s, state: 'skipped' as const, detail: 'Stopped' }));
    return this.set({ ...run, steps, state: 'failed' });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private set(run: SetupRun): SetupRun {
    this.runs.delete(run.id);
    this.runs.set(run.id, run);
    while (this.runs.size > KEEP_RUNS) this.runs.delete(this.runs.keys().next().value!);
    return run;
  }

  private step(id: string, step: string, patch: Parameters<typeof withSetupStep>[2]): SetupRun {
    return this.set(withSetupStep(this.runs.get(id)!, step, patch));
  }

  private fail(id: string, step: string, error: string): void {
    if (this.stopped.has(id)) return;
    const run = this.step(id, step, { state: 'failed', error, signIn: undefined });
    this.set({ ...run, state: 'failed' });
  }

  private failActive(id: string, error: string): void {
    const active = this.runs.get(id)?.steps.find((s) => s.state === 'active' || s.state === 'waiting');
    if (active) this.fail(id, active.id, error);
  }

  /** Each step in turn; the first that fails ends it. */
  private async go(id: string): Promise<void> {
    let sys: SetupSystem | undefined;
    for (const step of this.runs.get(id)!.steps) {
      if (this.stopped.has(id)) return;
      const ok = step.kind === 'install' ? await this.install(id, step, (sys ??= this.system())) : await this.signIn(id, step);
      if (!ok) return;
    }
    if (!this.stopped.has(id)) this.set({ ...this.runs.get(id)!, state: 'done' });
  }

  private system(): SetupSystem {
    const linuxPackages = this.deps.platform === 'linux' ? PACKAGE_MANAGERS.find(([program]) => this.deps.find(program))?.[1] : undefined;
    return { platform: this.deps.platform, brew: Boolean(this.deps.find('brew')), winget: Boolean(this.deps.find('winget')), ...(linuxPackages ? { linuxPackages } : {}), ...(this.deps.root?.() ? { root: true } : {}) };
  }

  private async install(id: string, step: SetupStep, sys: SetupSystem): Promise<boolean> {
    const computer = this.deps.name();
    const way = installWay(step.item, sys, computer);
    if ('why' in way) {
      this.fail(id, step.id, way.why);
      return false;
    }
    this.step(id, step.id, { state: 'active', detail: `${way.words}…` });
    const done = await this.deps.run(way.command, INSTALL_MS).catch((err: unknown) => ({ code: 1, out: err instanceof Error ? err.message : String(err) }));
    if (done.code !== 0) {
      this.fail(id, step.id, installTrouble(way, done.out, computer));
      return false;
    }
    const at = this.deps.find(PROGRAM_OF[step.item]);
    if (!at) {
      this.fail(id, step.id, `${way.words} installed, but Beluga can’t find it on ${computer}: restart Beluga there, then Set Up again`);
      return false;
    }
    this.deps.changed(at);
    this.step(id, step.id, { state: 'done', detail: way.words });
    return true;
  }

  /** A sign-in: its link (and gh's code) go to you; it ends when the tool says it's done. */
  private signIn(id: string, step: SetupStep): Promise<boolean> {
    const computer = this.deps.name();
    const bin = this.deps.find(PROGRAM_OF[step.item]);
    if (!bin) {
      this.fail(id, step.id, `${step.item === 'gh' ? 'gh' : 'Claude Code'} isn’t on ${computer}`);
      return Promise.resolve(false);
    }
    this.step(id, step.id, { state: 'active', detail: 'Asking for a sign-in link…' });
    // Never a browser here: the link is opened on the device in front of you.
    const noBrowser = this.deps.platform === 'windows' ? 'cmd /c rem' : 'true';
    const { args, env } =
      step.item === 'gh'
        ? { args: ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'], env: { GH_BROWSER: noBrowser } }
        : { args: ['auth', 'login', '--claudeai'], env: this.deps.platform === 'windows' ? ({} as Record<string, string>) : { BROWSER: noBrowser } };
    const live = this.deps.spawn(bin, args, env);
    this.live.set(id, live);
    let out = '';
    let said = false;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        live.kill();
        this.fail(id, step.id, `Nobody finished signing ${step.item === 'gh' ? 'gh' : 'Claude'} in on ${computer}: Set Up again when you’re ready`);
      }, SIGN_IN_MS);
      timer.unref?.();
      live.onOut((text) => {
        out = `${out}${text}`.slice(-20_000);
        if (said) return;
        const signIn = step.item === 'gh' ? ghDeviceCode(out) : claudeSignInLink(out);
        if (!signIn) return;
        said = true;
        this.step(id, step.id, { state: 'waiting', detail: signIn.code ? 'Enter the code on GitHub’s page' : 'Sign in, then paste the code it shows', signIn });
      });
      live.onExit(async (code) => {
        clearTimeout(timer);
        this.live.delete(id);
        if (this.stopped.has(id) || this.runs.get(id)?.state === 'failed') return resolve(false);
        if (code !== 0) {
          this.fail(id, step.id, signInTrouble(step.item, out, computer));
          return resolve(false);
        }
        // git uses gh's sign-in too (gh only sets that up itself when it can ask).
        if (step.item === 'gh') await this.deps.run({ file: bin, args: ['auth', 'setup-git'] }, 30_000).catch(() => undefined);
        this.deps.changed();
        this.step(id, step.id, { state: 'done', detail: 'Signed in', signIn: undefined });
        resolve(true);
      });
    });
  }
}

// ---- this computer, for real

const isExe = (file: string): boolean => {
  try {
    accessSync(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Folders an installer puts programs in that a running Beluga's PATH may not have yet. */
function extraDirs(home: string): string[] {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const programs = process.env.ProgramFiles ?? 'C:\\Program Files';
    return [path.join(local, 'Microsoft', 'WinGet', 'Links'), path.join(local, 'Microsoft', 'WindowsApps'), path.join(programs, 'GitHub CLI'), path.join(home, '.local', 'bin'), path.join(local, 'Programs', 'claude-code')];
  }
  return [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin', path.join(home, '.claude', 'local')];
}

/** A program on the PATH or where its installer puts it. */
export function findProgram(name: string, home = os.homedir(), pathVar = process.env.PATH ?? ''): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd'] : [''];
  const dirs = [...pathVar.split(path.delimiter).filter(Boolean), ...extraDirs(home)];
  for (const dir of dirs) for (const ext of exts) if (isExe(path.join(dir, name + ext))) return path.join(dir, name + ext);
  return undefined;
}

/** A program's folder on this Beluga's PATH (an install just now isn't on it), so everything it runs finds the program. */
function onPath(file: string): void {
  const dir = path.dirname(file);
  const dirs = (process.env.PATH ?? '').split(path.delimiter);
  if (!dirs.includes(dir)) process.env.PATH = [dir, ...dirs.filter(Boolean)].join(path.delimiter);
}

function live(file: string, args: readonly string[], env: Readonly<Record<string, string>>): Live {
  const child = spawn(file, [...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const outs: Array<(text: string) => void> = [];
  const exits: Array<(code: number | null) => void> = [];
  let ended: { code: number | null } | undefined;
  const say = (b: Buffer): void => {
    for (const l of outs) l(b.toString('utf8'));
  };
  child.stdout?.on('data', say);
  child.stderr?.on('data', say);
  const end = (code: number | null): void => {
    if (ended) return;
    ended = { code };
    for (const l of exits) l(code);
  };
  child.on('error', () => end(-1));
  child.on('close', (code) => end(code));
  return {
    onOut: (l) => void outs.push(l),
    onExit: (l) => (ended ? l(ended.code) : void exits.push(l)),
    write: (text) => void child.stdin?.write(text),
    kill: () => void child.kill(),
  };
}

const platformHere = (): ReadyPlatform => (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux');

/** This computer's own programs and shell. */
export function realSetupDeps(name: () => string, home = os.homedir()): SetupDeps {
  const sh = hostReadyDeps(home).sh;
  const find: SetupDeps['find'] = (program) => (program === 'claude' ? (claudeBinary() ?? findProgram('claude', home)) : findProgram(program, home));
  return {
    name,
    platform: platformHere(),
    find,
    ghState: async () => {
      const at = find('gh');
      if (!at) return 'missing';
      onPath(at);
      const s = await ghStatus();
      return s === 'signed_in' ? 'ready' : s === 'missing' ? 'missing' : 'signed_out';
    },
    desktopState: () => (missingPrograms((p) => Boolean(findProgram(p, home))).length ? 'missing' : 'ready'),
    root: () => process.getuid?.() === 0,
    claudeState: async () => (find('claude') ? ((await claudeStatus()).state === 'ready' ? 'ready' : 'signed_out') : 'missing'),
    run: (command, timeoutMs) =>
      'sh' in command
        ? sh(command.sh, { timeoutMs })
        : new Promise((resolve) => {
            const file = command.file === 'winget' || command.file === 'brew' ? (find(command.file) ?? command.file) : command.file;
            execFile(file, [...command.args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
              const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
              resolve({ code, out: `${stdout}${stderr}`.slice(-20_000) });
            });
          }),
    spawn: live,
    changed: (installed) => {
      if (installed) onPath(installed);
      forgetSignIns();
    },
  };
}

const kept = new WeakMap<object, SettingUp>();

/** This daemon's Set Up (made on first use). */
export function settingUpOf(owner: object, name: () => string): SettingUp {
  let s = kept.get(owner);
  if (!s) kept.set(owner, (s = new SettingUp(realSetupDeps(name))));
  return s;
}

export type { SetupItem };
