import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import type { Subscriptions } from '../src/core/subscriptions.js';
import { FactoryAutoUpdate, UPDATING } from '../src/factory/auto-update.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { ProjectEnv } from '../src/factory/project-env.js';
import { FactoryRuns } from '../src/factory/runs-here.js';
import { FactorySetupHere } from '../src/factory/setup-here.js';
import { UPKEEP_DEFAULTS } from '../src/shared/factory.js';
import type { Project } from '../src/workspaces/types.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-rest-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const FID = 'f'.repeat(64);
const ADA = 'Ada_peer_id_0000000000';
const BO = 'Bo_peer_id_00000000000';
const DAY = 86_400_000;
const SECRET = 'sk_live_51HxVeryPrivateValue';

/** A factory daemon's Runs With and queue, with three items: two on the factory's key (Ada's, Bo's), one on Ada's own subscription. */
function factory() {
  let now = new Date(2026, 11, 18, 21, 0).getTime();
  const dir = path.join(tmp(), 'factory');
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'factory', isHost: true });
  const ws = (id: string, by: string) => ({ id, name: id, path: `/p/${id}`, kind: 'worktree', createdAt: 0, askedBy: { kind: 'member', id: by, name: by.slice(0, 3) } });
  store.dispatch({ type: 'projects', projects: [{ id: 'p-api', name: 'api', root: '/p', workspaces: [ws('wt-a00000000001', ADA), ws('wt-b00000000001', BO), ws('wt-a00000000002', ADA)] } as unknown as Project] });
  const subs = { attachFactory: () => undefined, add: async () => 'sub-00000000', remove: async () => undefined, env: () => ({}), check: async () => undefined } as unknown as Subscriptions;
  const yielded: Array<[string, string]> = [];
  const dropped: string[] = [];
  const host = { attachFactoryQueue: () => undefined, yieldRun: (c: string, why: string) => (yielded.push([c, why]), true), dropWaiting: (c: string) => (dropped.push(c), 1) };
  const env = new ProjectEnv(dir);
  const runs = new FactoryRuns({ store, subscriptions: subs, host, dir, name: () => 'build-box', command: () => undefined, spawn: () => ({}) as never, now: () => now, projectEnv: (id) => env.envFor(id) }).attach();
  runs.setRunsWith('wt-a00000000001', { kind: 'factory', id: 'key-0123abcd' });
  runs.setRunsWith('wt-b00000000001', { kind: 'factory', id: 'key-0123abcd' });
  runs.setRunsWith('wt-a00000000002', { kind: 'mine', agent: 'claude' });
  return { runs, store, dir, env, yielded, dropped, later: (ms: number) => void (now += ms) };
}

describe('the rest of upkeep', () => {
  it('past a member’s daily limit, their work on the factory’s key waits with why; others’ work and their own subscription go on; tomorrow it runs', async () => {
    const f = factory();
    await f.runs.call('factory.upkeep.set', [FID, { ...UPKEEP_DEFAULTS, spendPerDay: 5 }]);
    const q = f.runs.queue!;
    f.runs.usage('ws:wt-a00000000001', 3);
    expect(q.admit('ws:wt-a00000000001')).toEqual({ go: true });
    q.start('ws:wt-a00000000001')();
    // Over: the run going is asked to stop at the end of its step, then it waits.
    f.runs.usage('ws:wt-a00000000001', 2.5);
    expect(f.yielded).toEqual([['ws:wt-a00000000001', 'you reached today’s limit (5.00) on build-box’s key: it goes on tomorrow, or pick another Runs With']]);
    expect(q.admit('ws:wt-a00000000001')).toMatchObject({ go: false, why: 'Waiting: you reached today’s limit (5.00) on build-box’s key: it goes on tomorrow, or pick another Runs With' });
    expect(q.admit('ws:wt-b00000000001')).toEqual({ go: true });
    q.start('ws:wt-b00000000001');
    expect(q.admit('ws:wt-a00000000002')).toEqual({ go: true });
    q.start('ws:wt-a00000000002');
    // Usage on a subscription isn't counted.
    f.runs.usage('ws:wt-a00000000002', 100);
    expect(f.runs.spend.spent(ADA)).toBe(5.5);
    // The factory's next day: it goes on.
    f.later(DAY);
    expect(q.admit('ws:wt-a00000000001')).toEqual({ go: true });
  });

  it('an automatic update waits while anything runs, holds the queue while it goes in, and stays put when it can’t start', () => {
    const queue = new FactoryQueue({ name: 'build-box' });
    let running = 1;
    let ran = 0;
    let fail = false;
    const notices: string[] = [];
    let now = 0;
    const update = new FactoryAutoUpdate({
      enabled: () => true,
      running: () => running,
      hold: (why) => queue.hold({ kind: 'update' }, why),
      run: () => {
        if (fail) throw new Error('no network');
        ran += 1;
      },
      notify: (t) => void notices.push(t),
      now: () => now,
    });
    expect(update.tick()).toBe('waiting');
    expect(ran).toBe(0);
    expect(queue.admit('ws:x')).toEqual({ go: true });
    running = 0;
    expect(update.tick()).toBe('updating');
    expect(ran).toBe(1);
    expect(queue.admit('ws:y')).toMatchObject({ go: false, why: UPDATING });
    // Once a day at most.
    expect(update.tick()).toBe('notYet');
    // A day later it can't start: the queue goes on and the admins hear why.
    queue.hold({ kind: 'update' }, undefined);
    now += DAY;
    fail = true;
    expect(update.tick()).toBe('failed');
    expect(queue.admit('ws:y')).not.toMatchObject({ why: UPDATING });
    expect(notices).toEqual(['the automatic update didn’t start, so it stays on this version: no network']);
    // Off: never.
    expect(new FactoryAutoUpdate({ enabled: () => false, running: () => 0, hold: () => undefined, run: () => void (ran += 1), notify: () => undefined }).tick()).toBe('off');
  });

  it('a removed member’s running work stops at the end of its step and doesn’t go on', async () => {
    const f = factory();
    const q = f.runs.queue!;
    q.admit('ws:wt-b00000000001');
    q.start('ws:wt-b00000000001');
    q.admit('ws:wt-a00000000002');
    q.start('ws:wt-a00000000002');
    await f.runs.memberRemoved(BO);
    expect(f.yielded).toEqual([['ws:wt-b00000000001', 'Its owner left the factory: this run stops here']]);
    expect(f.dropped).toEqual(['ws:wt-b00000000001']);
  });

  it('keeps a project variable an admin set out of every prompt, answer, log and state snapshot; its runs get it', async () => {
    const f = factory();
    const logs: string[] = [];
    const setup = new FactorySetupHere({
      dir: f.dir,
      sh: async (c) => (logs.push(c), { code: 1, out: '' }),
      projects: () => [{ id: 'p-api', name: 'api', variables: f.env.names('p-api') }],
      setVariable: (p, k, v) => f.env.set(p, k, v),
      importEnv: (p, text) => f.env.importText(p, text),
      runners: () => [],
      signIns: () => [],
      who: () => ({ peer: ADA, name: 'Ada' }),
    });
    const answers = [setup.setVariable('p-api', 'STRIPE_KEY', SECRET), setup.importEnv('p-api', `# api\nDATABASE_URL="postgres://u:${SECRET}@db/api"\nexport REGION=eu\n`)];
    const status = await setup.status();
    const everywhere = [JSON.stringify(answers), JSON.stringify(status), JSON.stringify(f.store.getState()), logs.join('\n'), readFileSync(path.join(f.dir, 'setup-history.json'), 'utf8')].join('\n');
    expect(everywhere).not.toContain('VeryPrivate');
    expect(status.projects[0]!.variables).toEqual(['STRIPE_KEY', 'DATABASE_URL', 'REGION']);
    // Kept 0600 on the factory, and every run of the project gets it.
    const file = path.join(f.dir, 'project-env', 'p-api.env');
    // Windows has no POSIX file modes: 0600 is checked where it applies.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(f.runs.runEnv('ws:wt-a00000000001')).toMatchObject({ STRIPE_KEY: SECRET, DATABASE_URL: `postgres://u:${SECRET}@db/api`, REGION: 'eu' });
  });
});
