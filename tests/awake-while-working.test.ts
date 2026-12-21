import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Awake } from '../src/companion/awake.js';
import { keepAwakeWhileWorking } from '../src/core/awake-while-working.js';
import { DEFAULT_PREFS, initialState, Store } from '../src/core/store.js';

function fakeSpawn() {
  const runs: Array<{ cmd: string; args: readonly string[]; killed: boolean }> = [];
  const spawn = (cmd: string, args: readonly string[]) => {
    const run = { cmd, args, killed: false };
    runs.push(run);
    const child = Object.assign(new EventEmitter(), {
      kill: () => {
        run.killed = true;
        child.emit('exit', null);
        return true;
      },
    });
    return child as never;
  };
  return { runs, spawn };
}

const run = (store: Store, requestId: string, event: 'started' | 'done', channel: string, owner = 'me'): void =>
  store.dispatch({ type: 'agent_event', owner, requestId, requester: owner, event, text: '', ts: 1, channel });

const meStore = (): Store => new Store({ ...initialState('room'), selfId: 'me' });

describe('the computer stays awake while an agent works (B2-105)', () => {
  it('is on by default', () => {
    expect(DEFAULT_PREFS.awakeWhileWorking).toBe(true);
  });

  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    it(`holds while any agent works and lets go when all are idle or Beluga stops (${platform})`, () => {
      const store = meStore();
      const f = fakeSpawn();
      const stop = keepAwakeWhileWorking(store, new Awake({ spawn: f.spawn, platform, why: 'An agent is working' }));
      expect(f.runs).toHaveLength(0);
      run(store, 'r1', 'started', 'ws:a');
      run(store, 'r2', 'started', 'ws:b');
      expect(f.runs).toHaveLength(1);
      run(store, 'r1', 'done', 'ws:a');
      expect(f.runs[0]!.killed).toBe(false);
      run(store, 'r2', 'done', 'ws:b');
      expect(f.runs[0]!.killed).toBe(true);
      run(store, 'r3', 'started', 'ws:a');
      expect(f.runs).toHaveLength(2);
      stop();
      expect(f.runs[1]!.killed).toBe(true);
    });
  }

  it('lets go when the setting is turned off, and holds again when it is turned on', () => {
    const store = meStore();
    const f = fakeSpawn();
    keepAwakeWhileWorking(store, new Awake({ spawn: f.spawn, platform: 'linux', why: 'An agent is working' }));
    run(store, 'r1', 'started', 'ws:a');
    expect(f.runs[0]!.args).toContain('--why=An agent is working');
    store.dispatch({ type: 'prefs', prefs: { awakeWhileWorking: false } });
    expect(f.runs[0]!.killed).toBe(true);
    run(store, 'r2', 'started', 'ws:b');
    expect(f.runs).toHaveLength(1);
    store.dispatch({ type: 'prefs', prefs: { awakeWhileWorking: true } });
    expect(f.runs).toHaveLength(2);
  });

  it("doesn't hold for a peer's agent, which works on their computer", () => {
    const store = meStore();
    const f = fakeSpawn();
    keepAwakeWhileWorking(store, new Awake({ spawn: f.spawn, platform: 'linux', why: 'An agent is working' }));
    run(store, 'p1', 'started', 'room', 'friend');
    expect(f.runs).toHaveLength(0);
    run(store, 'r1', 'started', 'room');
    expect(f.runs).toHaveLength(1);
    run(store, 'r1', 'done', 'room');
    expect(f.runs[0]!.killed).toBe(true);
  });
});
