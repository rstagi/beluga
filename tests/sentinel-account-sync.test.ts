import { describe, expect, it } from 'vitest';
import { SentinelSync } from '../src/core/sentinel/account-sync.js';
import { AccountSync } from '../src/net/mesh/account-sync.js';
import { project, setup } from './sentinel-fakes.js';

/** BLG-1499: your sentinels are the same on every computer of yours; each keeps its own runs. */

function computer(name: string, projects: ReturnType<typeof project>[], clock: { t: number }) {
  const c = setup({ now: () => clock.t });
  c.store.dispatch({ type: 'projects', projects });
  const sync = new SentinelSync(c.sentinels.syncPort(), null, () => clock.t);
  let account: AccountSync | undefined;
  c.sentinels.onChange((ch) => {
    if (ch.removed && !ch.remote) for (const id of ch.ids) sync.removed(id);
    account?.changed(sync.name, ch.remote ? undefined : ch.ids);
  });
  return { name, ...c, sync, attach: (a: AccountSync) => ((account = a), a.add(sync)) };
}

function pair(clock = { t: 1_000 }) {
  const cut = { on: false };
  const a = computer('a', [project('api', 'bob-api'), project('land', 'landing')], clock);
  const b = computer('b', [{ ...project('api-b', 'bob-api') }], clock);
  const nodes = new Map<string, AccountSync>();
  for (const c of [a, b]) {
    const sync = new AccountSync({ send: (to, frame) => void (!cut.on && queueMicrotask(() => nodes.get(to)?.handle(c.name, frame))) });
    c.attach(sync);
    nodes.set(c.name, sync);
  }
  const link = (): void => {
    nodes.get('a')!.peerUp('b');
    nodes.get('b')!.peerUp('a');
  };
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  };
  link();
  return { a, b, clock, cut, link, settled };
}

const daily = { kind: 'schedule', every: 'day', at: '08:00', missed: 'skip' } as const;

describe('sentinels kept in step between your computers', () => {
  it('a sentinel made on one is on the other, in the same project there, and turning it on goes back', async () => {
    const { a, b, clock, settled } = pair();
    const made = a.sentinels.create({ name: 'Morning check', projectId: 'api', trigger: daily, steps: [{ kind: 'notify', text: 'hi' }] } as never);
    await settled();
    const there = b.sentinels.get(made.id);
    expect(there?.name).toBe('Morning check');
    expect(there?.projectId).toBe('api-b');
    expect(there?.paused).toBe(true);
    clock.t += 10;
    b.sentinels.pause(made.id, false);
    await settled();
    expect(a.sentinels.get(made.id)?.paused).toBe(false);
    expect(a.sentinels.get(made.id)?.projectId).toBe('api');
  });

  it('a delete wins over a change made before it, also after the two were apart', async () => {
    const { a, b, clock, cut, link, settled } = pair();
    const made = a.sentinels.create({ name: 'Watcher', trigger: daily } as never);
    await settled();
    cut.on = true;
    clock.t += 10;
    a.sentinels.update(made.id, { name: 'Watcher 2' });
    clock.t += 10;
    b.sentinels.remove(made.id);
    cut.on = false;
    link();
    await settled();
    expect(a.sentinels.get(made.id)).toBeUndefined();
    expect(b.sentinels.get(made.id)).toBeUndefined();
  });

  it('the later change wins, and the latest scheduled slot is kept on both', async () => {
    const { a, b, clock, cut, link, settled } = pair();
    const made = a.sentinels.create({ name: 'Report', trigger: daily } as never);
    await settled();
    cut.on = true;
    clock.t += 10;
    a.sentinels.update(made.id, { name: 'Report A' });
    clock.t += 10;
    b.sentinels.update(made.id, { name: 'Report B' });
    clock.t += 10;
    a.sentinels.pause(made.id, false);
    const slotA = a.sentinels.get(made.id)!.lastScheduledAt!;
    cut.on = false;
    link();
    await settled();
    // A's turn-on came last: its name came with it.
    expect(b.sentinels.get(made.id)?.name).toBe('Report A');
    expect(b.sentinels.get(made.id)?.paused).toBe(false);
    expect(b.sentinels.get(made.id)?.lastScheduledAt).toBe(slotA);
    expect(a.sync.versions()).toEqual(b.sync.versions());
  });

  it('one whose project isn’t on that computer shows there but never runs there, until the project is added', async () => {
    const { a, b, settled } = pair();
    const made = a.sentinels.create({ name: 'Landing up', projectId: 'land', trigger: daily } as never);
    await settled();
    expect(b.sentinels.get(made.id)?.away?.name).toBe('landing');
    expect(() => b.sentinels.start(made.id, 'you')).toThrow(/isn’t on/);
    b.store.dispatch({ type: 'projects', projects: [project('api-b', 'bob-api'), project('land-b', 'landing')] });
    b.sentinels.tick();
    expect(b.sentinels.get(made.id)?.away).toBeUndefined();
    expect(b.sentinels.get(made.id)?.projectId).toBe('land-b');
  });

  it('a webhook sentinel stays on its computer', async () => {
    const { a, b, settled } = pair();
    const hook = a.sentinels.create({ name: 'Hook', trigger: { kind: 'webhook' } } as never);
    await settled();
    expect(b.sentinels.get(hook.id)).toBeUndefined();
  });
});
