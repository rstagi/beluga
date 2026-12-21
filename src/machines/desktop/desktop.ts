import { randomBytes } from 'node:crypto';
import {
  type DesktopPerson,
  type DesktopSession,
  type DesktopStatus,
  IDLE_MS,
  TAKE_MS,
  missingPrograms,
  pickSession,
  samePerson,
  vncPassword,
  xvncArgs,
} from './model.js';

/**
 * One desktop on this computer (BLG-1534), started when someone asks: Xvnc on a free display,
 * listening on 127.0.0.1 only, with passwords made new at each start, and the installed desktop
 * session in it. Everyone who may see it sees the same one; one person controls it at a time.
 * It stops after IDLE_MS without use, and when the daemon stops.
 */

/** A program running here. */
export interface Running {
  /** Resolves with Xvnc's display (":1") once it said it, or rejects when it exits first. */
  readonly display: Promise<string>;
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}

export interface DesktopDeps {
  /** Whether a program is installed here. */
  readonly has: (program: string) => boolean;
  /** A free port on 127.0.0.1. */
  readonly freePort: () => Promise<number>;
  /** Write the VNC password file (full, then view-only), 0600 → its path. */
  readonly writePasswords: (full: string, viewOnly: string) => Promise<string>;
  /** Start Xvnc with these arguments; it writes its display to fd 3. */
  readonly startXvnc: (args: readonly string[]) => Running;
  /** Start the desktop session on a display. */
  readonly startSession: (session: DesktopSession, display: string) => Running;
  /** Resolves once the VNC port answers. */
  readonly waitForPort: (port: number) => Promise<void>;
  /** The desktop came on (its display) or went off (undefined): agent runs here draw there. */
  readonly onDisplay: (display: string | undefined) => void;
  readonly random?: (n: number) => Uint8Array;
  readonly now?: () => number;
  readonly idleMs?: number;
  readonly takeMs?: number;
}

interface On {
  readonly xvnc: Running;
  readonly session?: Running;
  readonly port: number;
  readonly display: string;
  readonly sessionName: string;
  readonly full: string;
  readonly viewOnly: string;
  readonly startedBy: DesktopPerson;
  readonly since: number;
  /** Who clicks and types now; nobody while everyone only watches. */
  controller: DesktopPerson | undefined;
  asking?: { readonly by: DesktopPerson; readonly passesAt: number; readonly timer: ReturnType<typeof setTimeout> };
}

export class Desktop {
  private on: On | undefined;
  private starting: Promise<void> | undefined;
  private failed: string | undefined;
  private lastUsed = 0;
  private idleTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly deps: DesktopDeps) {}

  /** Start it (or the one running) → how it is for `by`. */
  async start(by: DesktopPerson): Promise<DesktopStatus> {
    this.touch();
    if (this.on) return this.status(by);
    const missing = missingPrograms(this.deps.has);
    if (missing.length) throw new Error(`This computer needs ${missing.join(', ')} for a desktop: Set Up the desktop first`);
    this.starting ??= this.boot(by).finally(() => (this.starting = undefined));
    await this.starting;
    return this.status(by);
  }

  /** Stop it: its session and Xvnc end, and nobody controls it. */
  stop(): DesktopStatus {
    const on = this.on;
    this.on = undefined;
    if (on) {
      if (on.asking) clearTimeout(on.asking.timer);
      on.session?.kill();
      on.xvnc.kill();
      this.deps.onDisplay(undefined);
    }
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    return { state: 'off' };
  }

  /** How it is, for `by`: the full password only while they control it. */
  status(by: DesktopPerson): DesktopStatus {
    const on = this.on;
    if (!on) {
      const missing = missingPrograms(this.deps.has);
      return { state: this.starting ? 'starting' : this.failed ? 'failed' : 'off', ...(this.failed ? { error: this.failed } : {}), ...(missing.length ? { missing } : {}) };
    }
    const control = samePerson(on.controller, by);
    return {
      state: 'on',
      port: on.port,
      password: control ? on.full : on.viewOnly,
      control,
      display: on.display,
      session: on.sessionName,
      startedBy: on.startedBy,
      ...(on.controller ? { controller: on.controller } : {}),
      ...(on.asking ? { asking: { by: on.asking.by, passesAt: on.asking.passesAt } } : {}),
      since: on.since,
    };
  }

  /** Take control (it passes after a moment while someone else has it), or give it back. */
  control(by: DesktopPerson, take: boolean): DesktopStatus {
    const on = this.on;
    if (!on) throw new Error('The desktop isn’t on: Start Desktop first');
    this.touch();
    if (!take) {
      if (on.asking && samePerson(on.asking.by, by)) this.clearAsk(on);
      else if (samePerson(on.controller, by)) {
        // View Only: whoever asked gets it now; else nobody controls it until someone takes it.
        const next = on.asking?.by;
        this.clearAsk(on);
        on.controller = next;
      }
      return this.status(by);
    }
    if (samePerson(on.controller, by) || (on.asking && samePerson(on.asking.by, by))) return this.status(by);
    this.clearAsk(on);
    if (!on.controller) {
      on.controller = by;
      return this.status(by);
    }
    const timer = setTimeout(() => {
      if (this.on !== on || !on.asking) return;
      on.controller = on.asking.by;
      on.asking = undefined;
    }, this.deps.takeMs ?? TAKE_MS);
    timer.unref?.();
    on.asking = { by, passesAt: this.now() + (this.deps.takeMs ?? TAKE_MS), timer };
    return this.status(by);
  }

  /** Someone used it (a viewer is connected, a status was asked): it isn't idle. */
  touch(): void {
    this.lastUsed = this.now();
  }

  /** The display agent runs here draw on, while it is on. */
  display(): string | undefined {
    return this.on?.display;
  }

  private clearAsk(on: On): void {
    if (on.asking) clearTimeout(on.asking.timer);
    on.asking = undefined;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async boot(by: DesktopPerson): Promise<void> {
    this.failed = undefined;
    const random = this.deps.random ?? ((n: number) => randomBytes(n));
    const full = vncPassword(random(8));
    let viewOnly = vncPassword(random(8));
    while (viewOnly === full) viewOnly = vncPassword(random(8));
    try {
      const [port, passwordFile] = await Promise.all([this.deps.freePort(), this.deps.writePasswords(full, viewOnly)]);
      const xvnc = this.deps.startXvnc(xvncArgs({ displayFd: 3, port, passwordFile }));
      let display: string;
      try {
        display = await xvnc.display;
        await this.deps.waitForPort(port);
      } catch (err) {
        xvnc.kill();
        throw err;
      }
      const chosen = pickSession(this.deps.has)!;
      const session = this.deps.startSession(chosen, display);
      const on: On = { xvnc, session, port, display, sessionName: chosen.name, full, viewOnly, startedBy: by, since: this.now(), controller: by };
      this.on = on;
      xvnc.onExit(() => {
        if (this.on !== on) return;
        this.failed = 'The desktop stopped on its own';
        this.stop();
      });
      this.deps.onDisplay(display);
      this.watchIdle();
    } catch (err) {
      this.failed = `The desktop didn’t start: ${err instanceof Error ? err.message : String(err)}`;
      throw new Error(this.failed);
    }
  }

  private watchIdle(): void {
    const idleMs = this.deps.idleMs ?? IDLE_MS;
    this.idleTimer = setInterval(() => {
      if (this.on && this.now() - this.lastUsed >= idleMs) this.stop();
    }, Math.min(60_000, idleMs));
    this.idleTimer.unref?.();
  }
}
