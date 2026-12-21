import { z } from 'zod';

/**
 * Update It for your other device with the app (BLG-1433). A server updates with `beluga update`;
 * a Mac or PC you sit at updates with the app's own updater (src-tauri/src/updater.rs), which only
 * its window can start. So Update It there reaches its daemon over your link as for a server
 * (versions.ts ComputerUpdater: it asks first when work runs there), the daemon asks its window
 * (the store's `appUpdateAsk`), the window runs the updater, and it says how it goes
 * (`machines.appUpdate.report`). Your device asking reads that in what the device says it has
 * free (`MachineInfo.appUpdate`) and shows it. Browser-safe: zod only.
 */

export const APP_UPDATE_PHASES = ['asked', 'checking', 'downloading', 'installing', 'current', 'error'] as const;
export type AppUpdatePhase = (typeof APP_UPDATE_PHASES)[number];

/** How the app's own update goes on that device, as its window says. */
export const AppUpdateProgress = z.object({
  // A phase this side doesn't know yet (a newer device) is left out, never the whole info.
  phase: z.enum(APP_UPDATE_PHASES).catch('checking'),
  /** The download, 0 to 1. */
  progress: z.number().min(0).max(1).optional(),
  /** The version it updates to, or the error in words. */
  version: z.string().max(40).optional(),
  error: z.string().max(300).optional(),
  at: z.number().int().min(0),
});
export type AppUpdateProgress = z.infer<typeof AppUpdateProgress>;

/** What the window reports (the daemon stamps `at`). */
export const AppUpdateReport = AppUpdateProgress.omit({ at: true }).strict();
export type AppUpdateReport = z.infer<typeof AppUpdateReport>;

/** Your device asked this one's app to update. */
export interface AppUpdateAsk {
  readonly at: number;
}

/** A report older than this is over (it updated, or it gave up): the device says nothing more. */
export const APP_UPDATE_STALE_MS = 15 * 60_000;

/** The words your device shows while the other one updates. `online`: it answers now. */
export function appUpdateWords(name: string, p: AppUpdateProgress | undefined, online: boolean): string | undefined {
  if (!p) return undefined;
  const to = p.version ? ` ${p.version}` : '';
  switch (p.phase) {
    case 'asked':
      return `Asking Beluga on ${name} to update…`;
    case 'checking':
      return `${name} is looking for the new Beluga…`;
    case 'downloading':
      return p.progress === undefined ? `${name} is downloading Beluga${to}…` : `${name} is downloading Beluga${to}: ${Math.round(p.progress * 100)}%`;
    case 'installing':
      return online ? `${name} is installing Beluga${to}…` : `${name} is restarting with Beluga${to}…`;
    case 'current':
      return `${name} found no newer Beluga to install. Open Beluga there and look in Settings › General › Updates.`;
    case 'error':
      return `${name} couldn’t update: ${p.error ?? 'its updater stopped'}`;
  }
}

/**
 * On a device with the app: keeps what its window said about the update, and the ask for it.
 * `ask` is how the window hears (the store); `screens` how many windows are open now.
 */
export class AppUpdateBridge {
  private last?: AppUpdateProgress;

  constructor(
    private readonly deps: {
      readonly ask: (ask: AppUpdateAsk | undefined) => void;
      readonly screens: () => number;
      readonly now?: () => number;
    },
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The update runner for ComputerUpdater: asks the window, or says why it can't. */
  readonly run = (): void => {
    if (this.deps.screens() < 1) throw new Error('Beluga’s window isn’t open there. Open Beluga there and try again');
    const at = this.now();
    this.last = { phase: 'asked', at };
    this.deps.ask({ at });
  };

  /** The window says how it goes; the ask is taken. */
  report(r: AppUpdateReport): void {
    this.last = { ...r, at: this.now() };
    this.deps.ask(undefined);
  }

  /** What it says now, while it's recent. */
  progress(): AppUpdateProgress | undefined {
    return this.last && this.now() - this.last.at < APP_UPDATE_STALE_MS ? this.last : undefined;
  }
}
