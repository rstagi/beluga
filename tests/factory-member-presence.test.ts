import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { FactoryQueue } from '../src/factory/queue.js';
import { FactoryHere } from '../src/factory/service.js';
import { generateIdentity } from '../src/net/crypto.js';
import { meshKeys } from '../src/net/mesh/keys.js';

/** A factory's People rows: who is linked now, and how much of their work runs and waits. */

async function factoryWith(askers: Record<string, boolean>) {
  const people = [generateIdentity(), generateIdentity(), generateIdentity()];
  const here = new FactoryHere({
    home: mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-presence-')),
    about: () => ({ id: 'f'.repeat(64), name: 'build-box' }) as never,
    node: async () => {
      throw new Error('no network here');
    },
    version: 'test',
    cutOff: () => undefined,
    state: () => ({ projects: [], approvals: [], askers }) as never,
  });
  for (const [i, p] of people.entries()) here.members.join((await meshKeys(p)).card, `member${i}`, i === 0 ? 'admin' : 'member');
  return { here, ids: people.map((p) => p.peerId) };
}

describe('members’ presence in the factory’s view', () => {
  it('is online when linked now, and always for the member asking; heard lately is not online', async () => {
    const live: Record<string, boolean> = {};
    const { here, ids } = await factoryWith(live);
    const [a, b, c] = ids as [string, string, string];
    Object.assign(live, { [b]: true, [c]: false });
    const view = runAsAsker({ kind: 'member', id: a, name: 'a' }, () => here.view());
    expect(Object.fromEntries(view.members.map((m) => [m.peerId, m.online]))).toEqual({ [a]: true, [b]: true, [c]: false });
  });

  it('counts what each owner runs and what waits', () => {
    const owners: Record<string, string> = { 'ws:1': 'A', 'ws:2': 'A', 'ws:3': 'B', 'ws:4': 'A' };
    const q = new FactoryQueue({ name: 'build-box', ownerOf: (k) => owners[k] });
    q.setLimits({ pinned: 2 });
    q.start('ws:1');
    q.start('ws:3');
    q.admit('ws:2');
    q.admit('ws:4');
    expect(q.countsBy()).toEqual({ A: { running: 1, queued: 2 }, B: { running: 1, queued: 0 } });
  });
});
