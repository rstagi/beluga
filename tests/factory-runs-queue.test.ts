import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { FactoryQueue, nextUp } from '../src/factory/queue.js';
import { type Judged, type Reading, cut, judge, newEndpointGate, newGate, stepEndpoint, stepGate } from '../src/factory/pressure.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub, startHub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { waitFor } from './helpers.js';

const T0 = 1_800_000_000_000;
const calm = (at: number): Judged => ({ at, level: 'calm' });
const tight = (at: number): Judged => ({ at, level: 'pressure', short: 'memory' });
/** A reading every 5 s from `from` to `to`. */
const every5 = (from: number, to: number, f: (at: number) => Judged): Judged[] => Array.from({ length: Math.floor((to - from) / 5000) + 1 }, (_, i) => f(from + i * 5000));

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-queue-')));
  dirs.push(d);
  return d;
};
let hub: Hub | undefined;
const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
  hub = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the rule that moves a limit', () => {
  it('raises it one at a time after calm spells, only while every slot is taken', () => {
    let g = newGate(4, T0);
    const w1 = every5(T0, T0 + 35_000, calm);
    g = stepGate(g, w1, T0 + 35_000, true);
    expect(g.limit).toBe(5);
    // At once again: no second step.
    expect(stepGate(g, w1, T0 + 36_000, true).limit).toBe(5);
    // Not busy: nothing would use one more.
    expect(stepGate(g, every5(T0, T0 + 70_000, calm), T0 + 70_000, false).limit).toBe(5);
    g = stepGate(g, every5(T0 + 35_000, T0 + 70_000, calm), T0 + 70_000, true);
    expect(g.limit).toBe(6);
    expect(g.history.map((h) => h.limit)).toEqual([4, 5, 6]);
  });

  it('pressure stops new starts and cuts it by a third; calm lets them start again', () => {
    let g = newGate(6, T0);
    g = stepGate(g, [calm(T0), tight(T0 + 5000), tight(T0 + 10_000)], T0 + 10_000, true);
    expect(g).toMatchObject({ limit: cut(6), holding: 'memory' });
    expect(cut(6)).toBe(4);
    expect(cut(1)).toBe(1);
    // Still tight a moment later: not cut again before the last cut takes effect.
    g = stepGate(g, [tight(T0 + 10_000), tight(T0 + 15_000)], T0 + 15_000, true);
    expect(g.limit).toBe(4);
    g = stepGate(g, [tight(T0 + 15_000), calm(T0 + 20_000), calm(T0 + 25_000)], T0 + 25_000, true);
    expect(g.holding).toBeUndefined();
    expect(g.limit).toBe(4);
  });

  it('one odd reading changes nothing', () => {
    const g = newGate(5, T0);
    const after = stepGate(g, [calm(T0), calm(T0 + 5000), tight(T0 + 10_000)], T0 + 10_000, true);
    expect(after).toEqual(g);
    expect(stepGate(after, [calm(T0), tight(T0 + 5000), calm(T0 + 10_000)], T0 + 10_000, true)).toEqual(g);
  });

  it('a pinned number holds; a ceiling is never passed', () => {
    const pinned = { ...newGate(3, T0), pinned: 3 };
    expect(stepGate(pinned, every5(T0, T0 + 60_000, calm), T0 + 60_000, true).limit).toBe(3);
    const ceiling = { ...newGate(5, T0), ceiling: 5 };
    expect(stepGate(ceiling, every5(T0, T0 + 60_000, calm), T0 + 60_000, true).limit).toBe(5);
  });

  it('reads which resource is short', () => {
    const r = (x: Partial<Reading>): Judged => judge({ at: T0, ...x });
    expect(r({ memory: 1, cpu: 5, io: 2, diskFree: 50e9 }).level).toBe('calm');
    expect(r({ memory: 15 })).toMatchObject({ level: 'pressure', short: 'memory' });
    expect(r({ memory: 60 })).toMatchObject({ level: 'severe', short: 'memory' });
    expect(r({ io: 50 })).toMatchObject({ short: 'io' });
    expect(r({ cpu: 80 })).toMatchObject({ short: 'cpu' });
    expect(r({ diskFree: 1e9 })).toMatchObject({ short: 'disk' });
  });

  it('holds a model server at the level where its total speed stopped rising', () => {
    let g = newEndpointGate(true, T0);
    expect(g.limit).toBe(4);
    expect(newEndpointGate(false, T0).limit).toBe(1);
    const samples = [
      { at: T0, running: 1, total: 20 },
      { at: T0 + 5000, running: 2, total: 38 },
      { at: T0 + 10_000, running: 3, total: 50 },
      { at: T0 + 15_000, running: 4, total: 51 },
    ];
    g = stepEndpoint(g, samples, T0 + 15_000);
    expect(g).toMatchObject({ plateau: 3, limit: 3 });
    // Calm and busy for a long while: it stays there.
    const more = [...samples, ...Array.from({ length: 12 }, (_, i) => ({ at: T0 + 20_000 + i * 5000, running: 3, total: 50 }))];
    expect(stepEndpoint(g, more, T0 + 80_000).limit).toBe(3);
    // Errors cut it.
    expect(stepEndpoint(g, [...more, { at: T0 + 81_000, running: 3, total: 10, errors: 2 }], T0 + 81_000).limit).toBe(2);
  });
});

describe('who goes next', () => {
  const A = 'ada';
  const B = 'bo';
  const owners: Record<string, string> = { a1: A, a2: A, a3: A, a4: A, b1: B };

  it('gives the next free slot to the member running the least, and every slot to one alone', () => {
    let now = T0;
    const dir = tmp();
    const q = new FactoryQueue({ name: 'build-box', dir, now: () => now, ownerOf: (k) => owners[k] });
    q.setLimits({ pinned: 2 });
    const endA1 = q.admit('a1').go ? q.start('a1') : undefined;
    now++;
    expect(q.admit('a2').go).toBe(true);
    q.start('a2');
    // A waits first, then B.
    now++;
    expect(q.admit('a3')).toMatchObject({ go: false, why: 'Waiting: build-box runs 2 at once now' });
    now++;
    expect(q.admit('b1').go).toBe(false);
    endA1!();
    // A's waited longer, but B runs none: B goes.
    expect(q.admit('a3')).toMatchObject({ go: false });
    expect(q.admit('b1').go).toBe(true);
    q.start('b1');
    expect(q.line().map((w) => w.key)).toEqual(['a3']);

    // Kept across a restart: the learned limit and who waits since when.
    q.setLimits({});
    const learned = q.gates().computer;
    const again = new FactoryQueue({ name: 'build-box', dir, now: () => now + 10_000, ownerOf: (k) => owners[k] });
    expect(again.gates().computer.limit).toBe(learned.limit);
    expect(again.gates().computer.history).toEqual(learned.history);
    again.wait('a4');
    again.wait('a3');
    expect(again.line().map((w) => w.key)).toEqual(['a3', 'a4']);
  });

  it('one member alone gets every slot', () => {
    const q = new FactoryQueue({ name: 'build-box', ownerOf: (k) => owners[k] });
    for (const k of ['a1', 'a2', 'a3', 'a4']) {
      expect(q.admit(k).go).toBe(true);
      q.start(k);
    }
    expect(nextUp([{ key: 'x', owner: A, at: 2 }, { key: 'y', owner: B, at: 3 }], { [A]: 1 })).toBe('y');
    expect(nextUp([{ key: 'x', owner: A, at: 2 }, { key: 'y', owner: B, at: 3 }], {})).toBe('x');
  });
});

/** A daemon (a real Session) whose agent's runs never end until stopped; each can be steered. */
async function daemon() {
  const keys = deriveKeys(generateSecret());
  hub = await startHub({ keys });
  const root = tmp();
  const store = new Store(initialState('test', 'ask'));
  const runs: AgentRunInput[] = [];
  const steered: string[] = [];
  const session = new Session({
    zoom: async () => ({ ok: true, message: '' }),
    copy: async () => undefined,
    client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'build-box', shares: [], agent: true }, reconnect: false }),
    store,
    shares: new ShareService([{ name: 'proj', root, writable: true }]),
    agentCwd: root,
    requestTimeoutMs: 2000,
    agentTimeoutMs: 20_000,
    downloadDir: path.join(root, 'downloads'),
    createAgent: () => ({
      run: async (input) => {
        runs.push(input);
        input.onSteer?.((followUp) => (steered.push(followUp.prompt), true));
        return new Promise<string>((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    }),
  });
  session.start();
  sessions.push(session);
  await waitFor(() => Boolean(store.getState().self));
  (session.host as unknown as { deps: { workspaces: unknown } }).deps.workspaces = { place: () => ({ cwd: root, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refresh: async () => undefined, inChannel: () => undefined, agentIn: () => undefined };
  const card = (channel: string) => store.getState().log.filter((l) => l.type === 'agent' && l.channel === channel).at(-1) as { status?: string; prompt?: string; slotWait?: { why?: string } } | undefined;
  return { session, store, runs, steered, root, card };
}

describe('a factory daemon under pressure', () => {
  it('starts many chats at once, holds the next with why while memory is tight, and starts it when calm', async () => {
    const { session, runs, root, card } = await daemon();
    let reading: Reading = { at: T0, memory: 0 };
    let now = T0;
    const queue = new FactoryQueue({ name: 'build-box', dir: path.join(root, 'factory'), now: () => now });
    queue.setLimits({ pinned: 6 });
    session.host.attachFactoryQueue(queue);
    const port = { read: () => reading };
    const tick = (r: Partial<Reading>): void => {
      now += 5000;
      reading = { at: now, ...r };
      queue.observe(port);
    };

    for (const c of ['a', 'b', 'c', 'd']) session.submit(`work ${c}`, { channel: `ws:${c}` });
    await waitFor(() => runs.length === 4);

    tick({ memory: 25 });
    tick({ memory: 25 });
    expect(queue.gates().computer.holding).toBe('memory');
    session.submit('work e', { channel: 'ws:e' });
    await waitFor(() => card('ws:e')?.slotWait?.why === 'Waiting: build-box is short of memory');
    expect(card('ws:e')?.status).toBe('queued');
    expect(runs).toHaveLength(4);

    tick({ memory: 0 });
    tick({ memory: 0 });
    await waitFor(() => runs.length === 5);
    expect(runs[4]!.prompt).toBe('work e');
    session.host.stopAgent();
  }, 20_000);

  it('under severe memory asks the newest run to stop at the end of its step, its work first in line, never killed', async () => {
    const { session, runs, steered, root, card } = await daemon();
    let now = T0;
    const queue = new FactoryQueue({ name: 'build-box', dir: path.join(root, 'factory'), now: () => now, yieldRun: (c, why) => session.host.yieldRun(c, why) });
    queue.setLimits({ pinned: 6 });
    session.host.attachFactoryQueue(queue);
    session.submit('older', { channel: 'ws:a' });
    await waitFor(() => runs.length === 1);
    now += 1000;
    session.submit('newer', { channel: 'ws:b' });
    await waitFor(() => runs.length === 2);
    const severe = { read: () => ({ at: (now += 5000), memFree: 0.01 }) };
    queue.observe(severe);
    expect(steered).toEqual([]);
    queue.observe(severe);
    // The newest one only, as a message it reads after its step; nothing aborted.
    await waitFor(() => steered.length === 1);
    expect(steered[0]).toMatch(/build-box is nearly out of memory.*Finish the step you are on/s);
    expect(runs.every((r) => !r.signal.aborted)).toBe(true);
    await waitFor(() => card('ws:b')?.status === 'queued');
    expect(card('ws:b')?.prompt).toMatch(/go on with the work you stopped/);
    // Once more at once: not another one yet.
    queue.observe(severe);
    expect(steered).toHaveLength(1);
    session.host.stopAgent();
  }, 20_000);
});
