import { Awake } from '../companion/awake.js';
import { busyChannels, type Store } from './store.js';

/**
 * The computer doesn't fall asleep while an agent works (B2-105), unless Settings turns it off
 * (`prefs.awakeWhileWorking`, on by default). The hold is the phone's (companion/awake.ts):
 * caffeinate -i, systemd-inhibit or SetThreadExecutionState, each ending with this process, so a
 * quit or a crash lets sleep back. The display still sleeps, and so does a closed laptop lid.
 */
export function keepAwakeWhileWorking(store: Store, awake: Awake = new Awake({ why: 'An agent is working' })): () => void {
  let seen: unknown;
  let on: boolean | undefined;
  let self: string | undefined;
  const follow = (): void => {
    const { log, prefs, selfId } = store.getState();
    if (log === seen && prefs.awakeWhileWorking === on && selfId === self) return;
    seen = log;
    on = prefs.awakeWhileWorking;
    self = selfId;
    // Only runs on this computer: a peer's run works on theirs, and its end never comes here if they drop.
    const mine = log.filter((l) => l.type === 'agent' && l.owner === selfId);
    awake.set('always', on !== false && busyChannels(mine).size > 0);
  };
  const off = store.subscribe(follow);
  follow();
  return () => {
    off();
    awake.release();
  };
}
