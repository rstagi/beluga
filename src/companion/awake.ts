import { type ChildProcess, spawn } from 'node:child_process';
import type { KeepAwake } from '../shared/settings-schema.js';

/**
 * Keeping the Mac awake for your phone (docs/companion.md, "Keeping your Mac awake", BLG-127).
 * A sleeping Mac can't be woken over the internet (Wake-on-LAN needs the same network, and a dorm
 * or café Wi-Fi drops it), so instead it doesn't fall asleep while a phone is paired and you asked:
 * `caffeinate` holds the assertion, `-s` only on power (macOS drops it on battery by itself) or
 * `-i` always, and `-w` ties it to this process, so it never outlives Beluga. The display still
 * sleeps; closing a laptop's lid still sleeps it (macOS doesn't let an app stop that).
 *
 * Linux: `systemd-inhibit` blocks sleep for as long as its command runs, and the command is a
 * `tail --pid` that ends with this process. Windows: PowerShell asks SetThreadExecutionState for
 * the system to stay up, then waits for this process to end. Neither can tell power from battery
 * by itself, so "on power" holds it there too.
 *
 * One of your computers (a Mac mini your app sends work to) holds it too, phone or not: `awakeFor`.
 */

export type Spawn = (cmd: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'once'>;

/** How each system is kept awake: the command that holds it until it's stopped or this process ends. */
const HOLD: Partial<Record<NodeJS.Platform, (mode: Exclude<KeepAwake, 'off'>, pid: number, why: string) => readonly [string, readonly string[]]>> = {
  darwin: (mode, pid) => ['caffeinate', [mode === 'power' ? '-s' : '-i', '-w', String(pid)]],
  linux: (_mode, pid, why) => ['systemd-inhibit', ['--what=sleep:idle', '--who=Beluga', `--why=${why}`, '--mode=block', 'tail', `--pid=${pid}`, '-f', '/dev/null']],
  // 2147483649 is ES_CONTINUOUS | ES_SYSTEM_REQUIRED: PowerShell 5.1 reads 0x80000001 as a negative Int32, which a uint refuses.
  win32: (_mode, pid) => [
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -Name P -Namespace Beluga -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; [void][Beluga.P]::SetThreadExecutionState(2147483649); Wait-Process -Id ${pid}`],
  ],
};

/**
 * What to hold, and whether: as Settings › Phone says while a phone is paired; and on one of your
 * computers (BLG-1325) always, on power at least, since your app can't wake a computer that slept
 * and it would drop out from under work you send it. A laptop on battery still sleeps (`-s`).
 */
export function awakeFor(mode: KeepAwake, here: { readonly phones: boolean; readonly computer: boolean }): { mode: KeepAwake; wanted: boolean } {
  if (here.computer) return { mode: mode === 'off' ? 'power' : mode, wanted: true };
  return { mode, wanted: here.phones };
}

const defaultSpawn: Spawn = (cmd, args) => spawn(cmd, [...args], { windowsHide: true, stdio: 'ignore' });

export class Awake {
  private child?: Pick<ChildProcess, 'kill' | 'once'>;
  private holding?: Exclude<KeepAwake, 'off'>;

  constructor(
    private readonly opts: { readonly spawn?: Spawn; readonly platform?: NodeJS.Platform; readonly log?: (line: string) => void; readonly why?: string } = {},
  ) {}

  /** Hold (or let go of) the assertion: `mode` as set, `wanted` while a phone is paired. */
  set(mode: KeepAwake, wanted: boolean): void {
    const platform = this.opts.platform ?? process.platform;
    const how = HOLD[platform];
    const next = wanted && mode !== 'off' && how ? mode : undefined;
    if (next === this.holding) return;
    this.release();
    if (!next || !how) return;
    const [cmd, args] = how(next, process.pid, this.opts.why ?? 'Your phone or Beluga app reaches this computer');
    const child = (this.opts.spawn ?? defaultSpawn)(cmd, args);
    this.child = child;
    this.holding = next;
    child.once('error', (err: Error) => this.opts.log?.(`companion: could not keep this computer awake: ${err.message}`));
    child.once('exit', () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.holding = undefined;
    });
    this.opts.log?.(`companion: keeping this computer awake (${next === 'power' ? 'on power' : 'always'})`);
  }

  /** What's held now. */
  get mode(): KeepAwake {
    return this.holding ?? 'off';
  }

  release(): void {
    const child = this.child;
    this.child = undefined;
    this.holding = undefined;
    child?.kill();
  }
}
