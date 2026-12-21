import { type Candidate, pickComputer } from '../shared/placement.js';
import { githubSlug, sameRepo } from '../shared/repo-key.js';
import type { FactoryView } from '../shared/factory.js';
import type { MachineView } from './machines.js';
import { whyNot } from './words.js';

/**
 * Where new work runs (BLG-780, Settings › Your Computers › Run New Work On): this computer, one of
 * yours by name, or Best Available: the least busy of your computers that is online, on this app's
 * version and has the work's agent signed in, when it's less busy than this one. A computer that
 * isn't ready means this one, said in words, so new work always has somewhere to go.
 *
 * Ready is judged for the work's own runtime (BLG-1325): a computer with only Codex signed in takes
 * Codex work. Claude is only the default when the caller doesn't say.
 */

export type Placement = { readonly where: 'here'; readonly why: string } | { readonly where: 'computer'; readonly id: string; readonly name: string; readonly why: string };

/** Why a computer can't take `runtime`'s work now, in the words of the Runs on menu (none: it can). */
const notReady = (m: MachineView, runtime: string, now = Date.now()): string | undefined => {
  if (m.status !== 'online') return 'offline';
  if (m.readOnly) return 'on another version';
  return whyNot(m, runtime, now);
};

/** A computer that can take new work on `runtime` now. */
export const ready = (m: MachineView, runtime = 'claude', now = Date.now()): boolean => notReady(m, runtime, now) === undefined;

/** How busy a computer is: its load per core, and a little for each agent it runs. */
const busyness = (m: MachineView): number => (m.info?.loadPerCore ?? 1) + (m.info?.agentsRunning ?? 0) * 0.1;

/** The factory a computer is (its id starts the factory's), if it is one you're in (BLG-1530). */
export const factoryOf = (m: Pick<MachineView, 'id'>, factories: readonly Pick<FactoryView, 'id' | 'queue' | 'limits'>[] = []): Pick<FactoryView, 'id' | 'queue' | 'limits'> | undefined => factories.find((f) => f.id.startsWith(m.id));

export function placeNewWork(runOn: string, machines: readonly MachineView[], here: { readonly name: string; readonly loadPerCore?: number }, opts: { readonly runtime?: string; readonly origin?: string; readonly factories?: readonly Pick<FactoryView, 'id' | 'queue' | 'limits'>[] } = {}): Placement {
  if (runOn === 'here') return { where: 'here', why: `New work runs on ${here.name}.` };
  if (runOn === 'best') {
    // Best Available (BLG-789): the computer with the most room, and what decided it.
    const picked = pickComputer(machines.map((m) => candidateOf(m, opts.runtime, opts.origin, Date.now(), factoryOf(m, opts.factories))));
    const best = picked.id ? machines.find((m) => m.id === picked.id) : undefined;
    if (!best) return { where: 'here', why: `None of your computers is ready, so new work runs on ${here.name}.` };
    if (here.loadPerCore !== undefined && here.loadPerCore <= busyness(best)) return { where: 'here', why: `${here.name} is the least busy right now.` };
    return { where: 'computer', id: best.id, name: best.name, why: picked.why };
  }
  const chosen = machines.find((m) => m.id === runOn);
  if (!chosen) return { where: 'here', why: `That computer is gone from your devices, so new work runs on ${here.name}.` };
  // A factory you're in (BLG-1530) runs with what you pick there (Runs With), not this computer's agents: only offline holds it.
  const why = factoryOf(chosen, opts.factories) ? (chosen.status === 'online' ? undefined : 'offline') : notReady(chosen, opts.runtime ?? 'claude');
  if (why) return { where: 'here', why: `${chosen.name} isn’t ready (${why}), so new work runs on ${here.name} for now.` };
  return { where: 'computer', id: chosen.id, name: chosen.name, why: `New work runs on ${chosen.name}.` };
}

/**
 * A computer as Best Available weighs it (src/shared/placement.ts) for a task on `runtime` in the
 * project at `origin` (none: any project). A factory (BLG-1530) counts everyone's runs there and its
 * queue: it is picked only when work would start there soon.
 */
export function candidateOf(m: MachineView, runtime = 'claude', origin?: string, now = Date.now(), factory?: Pick<FactoryView, 'queue' | 'limits'>): Candidate {
  const i = m.info;
  const r = i?.runtimes.find((x) => x.id === runtime);
  const limited = [r?.usage?.fiveHour, r?.usage?.week].some((u) => u && u.pct >= 100 && (u.resetsAt === undefined || u.resetsAt > now));
  const hasProject = !origin || Boolean(i?.projects.some((p) => p.origin && sameRepo(p.origin, origin)));
  // GitHub over https needs its sign-in there; anything else, its git is trusted to reach it (a clone says if not).
  // A Plastic project is made there by cm, so only where cm is installed.
  const canClone = !origin || (origin.startsWith('plastic:') ? i?.cm === true : !(githubSlug(origin) && /^https?:/.test(origin) && i?.gh !== 'signed_in'));
  return {
    id: m.id,
    name: m.name,
    online: m.status === 'online',
    ...(m.readOnly ? { readOnly: true } : {}),
    hasProject,
    canClone,
    runtime: !r || r.state === 'missing' ? 'missing' : r.state === 'signed_out' ? 'signed_out' : limited ? 'limited' : 'ready',
    freeMemGB: i?.memory.freeGB ?? 0,
    loadPerCore: i?.loadPerCore ?? 1,
    ...(i?.disk ? { freeDiskGB: i.disk.freeGB } : {}),
    agentsRunning: Math.max(i?.agentsRunning ?? 0, factory ? running(factory) : 0),
    ...(m.rttMs !== undefined ? { rttMs: m.rttMs } : {}),
    ...(factory ? { queued: factory.queue.filter((q) => q.state === 'queued').length, full: running(factory) >= factory.limits.running } : {}),
  };
}

/** Everyone's runs on a factory now. */
const running = (f: Pick<FactoryView, 'queue'>): number => f.queue.filter((q) => q.state === 'running').length;
