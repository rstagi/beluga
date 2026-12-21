import { describe, expect, it } from 'vitest';
import { type DesktopNote, Notifier } from '../src/core/notify.js';
import { Store, initialState } from '../src/core/store.js';
import { AskerPresence } from '../src/machines/asker-presence.js';
import { ringsElsewhere, withoutAskedElsewhere } from '../src/machines/attention.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import { waitFor } from './helpers.js';

/**
 * Questions and approvals go to the device that asked (BLG-1341): a notice about work another
 * device asked for rings on it while it's around, and only waits in the inbox here; with the asker
 * gone for the set time, this computer rings after all. The notice says who asked and where it runs.
 */

const MAC: AskedBy = { kind: 'device', id: '0123456789abcdef', name: 'MacBook' };

function setup(askers: Record<string, boolean>) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'app', root: '/code/app', base: 'main', workspaces: [{ id: 'asked', name: 'asked', kind: 'worktree', askedBy: MAC }, { id: 'mine', name: 'mine', kind: 'worktree' }] }] as never });
  store.dispatch({ type: 'askers', askers });
  const desktop: DesktopNote[] = [];
  const devices: Array<{ device: string; note: DesktopNote }> = [];
  const notifier = new Notifier({ store, burstMs: 0, desktop: (n) => void desktop.push(n), toDevice: (device, note) => (devices.push({ device, note }), true), hereName: () => 'mini' });
  const approval = (channel: string) => notifier.notify({ kind: 'needsYou', tag: 'approval', ref: `a-${channel}`, title: 'Allow a command?', body: 'npm test', channel });
  return { store, desktop, devices, approval };
}

describe('asked work rings on the asker', () => {
  it('an approval in asked work rings on the asker and not here; it still waits in the inbox, saying who asked and where it runs', async () => {
    const { store, desktop, devices, approval } = setup({ [MAC.id]: true });
    approval('ws:asked');
    await new Promise((r) => setTimeout(r, 20));
    expect(devices).toEqual([{ device: MAC.id, note: expect.objectContaining({ title: 'Allow a command?', channel: 'ws:asked', approval: 'a-ws:asked' }) }]);
    expect(desktop).toEqual([]);
    expect(store.getState().inbox[0]).toMatchObject({ channel: 'ws:asked', askedBy: MAC, runsOn: 'mini', read: false });
    // This computer's own work still rings here, and says nothing of an asker.
    approval('ws:mine');
    await waitFor(() => desktop.length === 1, 1000);
    expect(store.getState().inbox[0]).not.toHaveProperty('askedBy');
  });

  it('an asker heard lately but not linked can’t hear it: it rings here, and nothing is sent (BLG-1426)', async () => {
    const { desktop, devices, approval } = setup({ [MAC.id]: false });
    approval('ws:asked');
    await waitFor(() => desktop.length === 1, 1000);
    expect(devices).toEqual([]);
  });

  it('with the asker gone for the set time, this computer rings', async () => {
    const { desktop, devices, approval } = setup({});
    approval('ws:asked');
    await waitFor(() => desktop.length === 1, 1000);
    expect(devices).toEqual([]);
  });
});

describe('AskerPresence', () => {
  it('a device is around while linked and for the set time after; then it is gone', async () => {
    const store = new Store(initialState('room'));
    const presence = new AskerPresence({ store, goneMs: 60 });
    presence.linkedNow([MAC.id]);
    expect(store.getState().askers).toEqual({ [MAC.id]: true });
    presence.linkedNow([]);
    expect(store.getState().askers).toEqual({ [MAC.id]: false });
    await waitFor(() => Object.keys(store.getState().askers).length === 0, 1000);
    presence.stop();
  });
});

describe('this computer’s own counts', () => {
  it('leave out asked work while its asker is around, and keep it once it is gone', () => {
    const state = {
      projects: [{ workspaces: [{ id: 'asked', askedBy: MAC }, { id: 'mine' }] }],
      approvals: [{ channel: 'ws:asked' }, { channel: 'ws:mine' }],
      questions: [{ channel: 'ws:asked' }],
      inbox: [{ channel: 'ws:asked' }, { channel: undefined }],
    };
    const around = withoutAskedElsewhere({ ...state, askers: { [MAC.id]: true } });
    expect(around.projects[0]!.workspaces.map((w) => w.id)).toEqual(['mine']);
    expect(around.approvals).toEqual([{ channel: 'ws:mine' }]);
    expect(around.questions).toEqual([]);
    expect(around.inbox).toEqual([{ channel: undefined }]);
    const gone = { ...state, askers: {} };
    expect(withoutAskedElsewhere(gone)).toBe(gone);
    expect(ringsElsewhere(gone, 'ws:asked')).toBeUndefined();
  });
});
