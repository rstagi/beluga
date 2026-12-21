import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isolationLine } from '../packages/mac/src/factory/page/mailbox-words.js';
import { runAsAsker } from '../src/core/client-context.js';
import { DropCore } from '../src/factory/drop/core.js';
import { inProcessDrop } from '../src/factory/drop/port.js';
import type { FactoryHost } from '../src/factory/host.js';
import { FactoryHere, factoryHost } from '../src/factory/service.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL, sha256Hex } from '../src/net/mailbox/handler.js';
import { makePass } from '../src/net/mesh/drop-pass.js';
import { meshKeys, signText } from '../src/net/mesh/keys.js';
import { waitFor } from './helpers.js';

/** BLG-1577: the drop's switches and numbers, through the API the app and the phone call. */

const dirs: string[] = [];
const tmp = (name: string): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), `beluga-night-drop-${name}-`));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const hex = (): string => randomBytes(32).toString('hex');
const FID = 'f'.repeat(64);
const DAY = 86_400_000;
const put = async (from: Identity, to: string, id: string) => {
  const sealed = `{"sealed":"${id}"}`;
  return { id, from: from.peerId, key: from.publicKey, sealed, sig: signText(from, MAIL_LABEL, `put:${to}:${id}:${await sha256Hex(sealed)}`) };
};

/** A factory with an admin and Mia, its drop in-process (a plain process: the weaker isolation). */
async function factory() {
  const admin = generateIdentity();
  const mia = generateIdentity();
  const core = new DropCore(tmp('mail'));
  let address = hex();
  const here = new FactoryHere({
    home: tmp('home'),
    about: () => ({ id: FID, name: 'build-box' }) as never,
    node: async () => {
      throw new Error('no network here');
    },
    version: 'test',
    cutOff: () => undefined,
    state: () => ({ projects: [], approvals: [], askers: {} }) as never,
    dropPort: () =>
      inProcessDrop(
        core,
        () => address,
        async () => (address = hex()),
      ),
  });
  for (const [i, p] of [admin, mia].entries()) here.members.join((await meshKeys(p)).card, i === 0 ? 'admin' : 'mia', i === 0 ? 'admin' : 'member');
  const host = factoryHost(here, undefined);
  const as = <T>(who: Identity, fn: () => T): T => runAsAsker({ kind: 'member', id: who.peerId, name: who === admin ? 'admin' : 'mia' } as never, fn);
  const call = (who: Identity, method: Parameters<FactoryHost['call']>[0], args: readonly unknown[]) => as(who, () => host.call(method, args));
  const view = (who: Identity) => as(who, () => here.view());
  return { here, core, admin, mia, call, view, address: () => address };
}

describe('the mailbox for outside friends, from the app', () => {
  it('an admin turns it on and off for everyone and gives it a new address; a member can’t', async () => {
    const f = await factory();
    await expect(f.call(f.mia, 'factory.drop.set', [FID, true])).rejects.toThrow(/Only an admin/);
    await f.call(f.admin, 'factory.drop.set', [FID, true]);
    expect(f.view(f.mia).drop).toMatchObject({ on: true, address: f.address(), mine: false, isolation: 'process' });
    const before = f.address();
    await expect(f.call(f.mia, 'factory.drop.newAddress', [FID])).rejects.toThrow(/Only an admin/);
    const next = await f.call(f.admin, 'factory.drop.newAddress', [FID]);
    expect(next).not.toBe(before);
    expect(f.view(f.admin).drop?.address).toBe(next);
    await f.call(f.admin, 'factory.drop.set', [FID, false]);
    expect(f.view(f.mia).drop).toMatchObject({ on: false });
    expect(f.view(f.mia).drop?.address).toBeUndefined();
  });

  it('a member turns their box on and off; off on their Mac takes what is there first, then the factory deletes the box', async () => {
    const f = await factory();
    await f.call(f.admin, 'factory.drop.set', [FID, true]);
    await f.call(f.mia, 'factory.drop.mine', [FID, true]);
    const friend = generateIdentity();
    const addr = hex();
    const pass = makePass(f.mia, { friend: friend.peerId, addr, drop: f.address(), until: Date.now() + DAY });
    expect((await f.core.friendPut(pass, addr, f.mia.peerId, await put(friend, f.mia.peerId, 'mail-f0000'))).status).toBe(200);
    // Mia's own reply in the drop: the counts are read again.
    expect((await f.here.drop.call(f.mia.peerId, '', friend.peerId, await put(f.mia, friend.peerId, 'mail-m0000'))).status).toBe(200);
    await waitFor(() => f.view(f.mia).drop?.use?.items === 2);

    // On Mia's Mac: her factory is a membership; off checks her mail first, then goes to the factory.
    const order: string[] = [];
    const mine = {
      factories: () => [{ cert: { device: FID }, name: 'build-box' }],
      callFactory: async (_device: string, method: string, args: readonly unknown[]) => {
        order.push(`factory:${method}:${String(args[1])}`);
        return f.call(f.mia, method as never, args);
      },
      refreshFactories: async () => undefined,
      factoryViewList: () => [],
    };
    const mac = factoryHost(undefined, mine as never, { checkMail: async () => void order.push('checkMail') });
    await mac.call('factory.drop.mine', [FID, false]);
    expect(order).toEqual(['checkMail', 'factory:factory.drop.mine:false']);
    expect(f.view(f.mia).drop).toMatchObject({ mine: false });
    expect(f.view(f.mia).drop?.use).toBeUndefined();
    expect(f.here.drop.usage(f.mia.peerId)).toBeUndefined();
    // On: nothing to take first.
    order.length = 0;
    await mac.call('factory.drop.mine', [FID, true]);
    expect(order).toEqual(['factory:factory.drop.mine:true']);
  });

  it('says the isolation is weaker as a plain process; admins see one total, a member only their own box', async () => {
    const f = await factory();
    expect(isolationLine(f.view(f.mia).drop)).toMatch(/plain process.*less strongly/);
    expect(isolationLine({ on: true, mine: false, isolation: 'systemd' })).toBeUndefined();
    await f.call(f.admin, 'factory.drop.set', [FID, true]);
    await f.call(f.mia, 'factory.drop.mine', [FID, true]);
    const friend = generateIdentity();
    const addr = hex();
    const pass = makePass(f.mia, { friend: friend.peerId, addr, drop: f.address(), until: Date.now() + DAY });
    for (let i = 0; i < 2; i++) await f.core.friendPut(pass, addr, f.mia.peerId, await put(friend, f.mia.peerId, `mail-f${i}000`));
    await f.here.drop.call(f.mia.peerId, '', friend.peerId, await put(f.mia, friend.peerId, 'mail-m0000'));
    await waitFor(() => f.view(f.admin).mail?.items === 3);
    const admin = f.view(f.admin);
    expect(admin.mail?.items).toBe(3);
    expect(admin.drop?.use).toBeUndefined();
    const mia = f.view(f.mia);
    expect(mia.mail).toBeUndefined();
    expect(mia.drop?.use?.items).toBe(3);
  });
});
