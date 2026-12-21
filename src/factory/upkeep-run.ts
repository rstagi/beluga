import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Store } from '../core/store.js';
import { dailyBackup } from './backup.js';
import { runCleanup, type CleanupItem } from './cleanup.js';
import type { HealthLevel, HealthPorts } from './health.js';
import type { FactoryRuns } from './runs-here.js';
import { lockedNow } from './lock.js';
import { checkDevice, lockHealth, readDevice } from './lock-check.js';

/**
 * The factory's upkeep on its daemon (BLG-1542): what health.ts reads (the disk where Beluga keeps
 * its work, the model servers in use, the sign-ins) and holds (the queue), and once a day the
 * cleanup (cleanup.ts) and the backup (backup.ts) into the admin's folder.
 */

const PROBE_MS = 4_000;
const HOUR_MS = 3_600_000;

/** A model server answers when it gives any HTTP answer at all (a 404 too): it is up. */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
    return true;
  } catch {
    return false;
  }
}

export function healthPorts(runs: FactoryRuns, home: string, notify: (text: string, level: HealthLevel) => void): HealthPorts {
  return {
    disk: async () => {
      const st = await fs.statfs(home);
      return { freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize };
    },
    endpoints: () => runs.endpointsInUse(),
    probe: answers,
    signIns: () => runs.signInReadings(),
    hold: (scope, why) => runs.queue?.hold(scope, why),
    notify: (text, level) => notify(text, level),
    // The device lock (BLG-1583): read-only, the same check as `beluga factory lock check`.
    lock: async () => (lockedNow(path.join(home, 'factory')) ? lockHealth(checkDevice(await readDevice())) : undefined),
  };
}

type Run = (cwd: string, file: string, args: readonly string[], env: Readonly<Record<string, string>>) => Promise<{ code: number; out: string }>;

export interface DailyUpkeepDeps {
  readonly home: string;
  readonly dir: string;
  readonly store: Store;
  readonly workspaces?: { archive(id: string): Promise<boolean> };
  readonly notify: (text: string, level: HealthLevel) => void;
  readonly inTree: Run;
}

/** What git says of a worktree: changes not committed, commits on no remote (undefined: couldn't tell). */
async function gitOf(run: Run, cwd: string): Promise<CleanupItem['git']> {
  const status = await run(cwd, 'git', ['status', '--porcelain'], {});
  const ahead = await run(cwd, 'git', ['log', 'HEAD', '--not', '--remotes', '--oneline', '-1'], {});
  if (status.code !== 0 || ahead.code !== 0) return undefined;
  return { uncommitted: status.out.length > 0, unpushed: ahead.out.length > 0 };
}

/** Cleanup and the backup once a day (checked every hour). */
export function startDailyUpkeep(runs: FactoryRuns, deps: DailyUpkeepDeps): NodeJS.Timeout {
  let lastDay = '';
  const once = async (): Promise<void> => {
    const day = new Date().toISOString().slice(0, 10);
    if (day === lastDay) return;
    lastDay = day;
    const upkeep = runs.upkeep();
    if (upkeep.backupFolder) {
      try {
        dailyBackup(deps.dir, upkeep.backupFolder, path.join(deps.home, 'identity.json'));
      } catch (err) {
        deps.notify(`the daily backup to ${upkeep.backupFolder} failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
    const busy = new Set([...(runs.queue?.runs().running ?? []), ...(runs.queue?.line() ?? [])].map((r) => r.key));
    const archive = deps.workspaces?.archive.bind(deps.workspaces);
    if (!archive) return;
    await runCleanup(
      {
        items: async () => {
          const all = deps.store.getState().projects.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree' && !w.archived);
          return Promise.all(
            all.map(async (w): Promise<CleanupItem> => {
              const git = await gitOf(deps.inTree, w.path);
              return { id: w.id, owner: runs.ownerOf(`ws:${w.id}`) ?? '', name: w.name, lastAt: w.usage?.lastAt ?? w.createdAt, busy: busy.has(`ws:${w.id}`), ...(git ? { git } : {}) };
            }),
          );
        },
        archive,
        removeScratch: async () => undefined,
        tellOwner: (_owner, lines) => deps.notify(`kept for their owner (nothing lost): ${lines.join('; ')}`, 'ok'),
      },
      { afterDays: upkeep.cleanupDays, scratchDays: 7 },
    );
  };
  const timer = setInterval(() => void once().catch(() => undefined), HOUR_MS);
  timer.unref();
  return timer;
}
