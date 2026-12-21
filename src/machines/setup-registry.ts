import { companionOf } from '../companion/registry.js';
import { isDemoMachine } from './demo.js';
import { machinesOf, needMachines } from './registry.js';
import { SetupWatch, demoSetUp } from './setup-watch.js';
import { type SetupRun, setupLine } from './setup-model.js';

/**
 * Set Up on your computers as this app follows it (BLG-1408), one per session: asked over the
 * device link (the demo's computers play it out), the phone told each time a run moves on (its
 * computers' lines and Needs You), and a computer that's done asked again at once, so its row
 * says it's ready.
 */

const watches = new WeakMap<object, SetupWatch>();

export function setupWatchOf(s: object): SetupWatch {
  let w = watches.get(s);
  if (w) return w;
  const demo = demoSetUp();
  w = new SetupWatch({
    ask: (id, a) => (isDemoMachine(id) ? demo(id, a) : needMachines(s).setUp(id, a)),
    changed: (id, run) => {
      const phones = companionOf(s);
      phones?.refreshViews();
      phones?.machinesChanged();
      if (run.state === 'done' && !isDemoMachine(id)) void machinesOf(s)?.reach(id).catch(() => undefined);
    },
  });
  watches.set(s, w);
  const machines = machinesOf(s);
  const watch = w;
  if (machines) machines.setupLineOf = (id) => {
    const run = watch.status(id);
    return run && run.state !== 'done' ? setupLine(run) : undefined;
  };
  return w;
}

/** Each computer's Set Up this app follows (none until one started). */
export const setupRunsOf = (s: object): ReadonlyArray<{ readonly id: string; readonly run: SetupRun }> => watches.get(s)?.all() ?? [];
