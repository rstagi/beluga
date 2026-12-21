import { describe, expect, it } from 'vitest';
import { needsYou } from '../src/companion/needs-you.js';
import { type DesktopNote, Notifier } from '../src/core/notify.js';
import { Store, initialState } from '../src/core/store.js';
import { factoryCall } from '../src/factory/host.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * The people side of a factory (BLG-1569): knocks and join requests reach the owner or the admins as
 * NeedsYou items whose Allow lets the person in; a question in a member's item rings only that
 * member's devices, and admins see what waits once that member is away; claiming a board task
 * assigns it, and its work starts Claimed.
 */

const WA = 'wt-aaaaaaaa-aaa';
const WT = 'wt-tttttttt-ttt';

const workspace = (id: string, by: AskedBy | undefined, name: string, kind = 'chat') => ({ id, name, kind, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false, ...(by ? { askedBy: by } : {}) });
const project = (...workspaces: ReturnType<typeof workspace>[]) => ({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces }] }) as never;

const net = useFactoryNet();

describe('knocks and join requests as NeedsYou', () => {
  it('a knock reaches the owner’s app as Allow / Not Now, and Allow lets them in', async () => {
    const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
    const asAlice: AskedBy = { kind: 'member', id: alice.identity.peerId, name: 'Alice' };
    box.store.dispatch(project(workspace(WA, asAlice, 'Fix the login')));
    await screenA.call('factory.claim', fid, { kind: 'chat', id: WA });
    // Bob watches it, can't post to it, and knocks.
    await expect(screenB.call('session.submit', 'may I?', { channel: `ws:${WA}` })).rejects.toThrow(/another member/);
    await screenB.call('factory.knock', fid, { kind: 'chat', id: WA });

    // Alice's own Beluga learns it from the factory, and her NeedsYou has it.
    await alice.machines.refreshFactories();
    const need = needsYou(alice.store.getState()).find((n) => n.id.startsWith('factory-knock:'));
    expect(need).toMatchObject({ kind: 'request', title: 'Bob knocks on Fix the login', actions: [{ label: 'Allow', tone: 'main' }, { label: 'Not Now', tone: 'danger' }] });
    // Bob's app has nothing to answer.
    await bob.machines.refreshFactories();
    expect(needsYou(bob.store.getState()).filter((n) => n.id.startsWith('factory-'))).toEqual([]);

    // Allow, as the Mac or the phone calls it on Alice's own Beluga: it goes to the factory as her.
    const allow = need!.actions[0]!;
    await factoryCall(alice.session, allow.method as never, allow.args);
    expect(box.factory!.policy.refuses(bob.identity.peerId, 'session.submit', [`ws:${WA}`, 'thanks'])).toBeUndefined();
    await waitFor(() => !needsYou(alice.store.getState()).some((n) => n.id.startsWith('factory-knock:')), 10_000);
  }, 120_000);

  it('a request to join reaches the admins, and Allow makes them a member', async () => {
    const { box, alice } = await net.factoryWithTwo();
    const carol = await net.install('Carol');
    const request = await box.factory!.invite({ kind: 'request' });
    expect(await carol.machines.joinFactory(request.link)).toEqual({ kind: 'waiting', name: 'build-box' });
    expect(carol.machines.factories()).toEqual([]);

    await alice.machines.refreshFactories();
    const need = needsYou(alice.store.getState()).find((n) => n.id.startsWith('factory-join:'));
    expect(need).toMatchObject({ title: 'Carol asks to join build-box', actions: [{ label: 'Approve', method: 'factory.requests.approve' }, { label: 'Decline', method: 'factory.requests.decline' }] });
    await factoryCall(alice.session, need!.actions[0]!.method as never, need!.actions[0]!.args);
    expect(box.factory!.members.get(carol.identity.peerId)?.role).toBe('member');
    // The same link lets her in now.
    expect(await carol.machines.joinFactory(request.link)).toMatchObject({ kind: 'joined', role: 'member' });
  }, 120_000);
});

describe('questions go to the owner’s devices', () => {
  const ALICE: AskedBy = { kind: 'member', id: 'aliceAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Alice' };

  function factoryNotifier(askers: Record<string, boolean>) {
    const store = new Store(initialState('room'));
    store.dispatch(project(workspace(WA, ALICE, 'Fix the login')));
    store.dispatch({ type: 'askers', askers });
    const desktop: DesktopNote[] = [];
    const devices: string[] = [];
    const admins: string[] = [];
    const notifier = new Notifier({ store, burstMs: 0, desktop: (n) => void desktop.push(n), toDevice: (device) => (devices.push(device), true), toAdmins: (_by, n) => (admins.push(n.title), true) });
    notifier.notify({ kind: 'needsYou', tag: 'approval', ref: 'a1', title: 'Allow a command?', body: 'npm test', channel: `ws:${WA}` });
    return { desktop, devices, admins };
  }

  it('rings only the member who owns it while they’re around, and tells the admins once they’re away', async () => {
    const around = factoryNotifier({ [ALICE.id]: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(around).toEqual({ desktop: [], devices: [ALICE.id], admins: [] });
    const away = factoryNotifier({});
    await new Promise((r) => setTimeout(r, 20));
    expect(away).toEqual({ desktop: [], devices: [], admins: ['Waits for Alice: Allow a command?'] });
  });

  it('admins’ apps show what waits in a member’s item while they’re away', async () => {
    const { box, alice, bob } = await net.factoryWithTwo();
    const asAlice: AskedBy = { kind: 'member', id: alice.identity.peerId, name: 'Alice' };
    box.store.dispatch(project(workspace(WA, asAlice, 'Fix the login')));
    box.store.dispatch({ type: 'approval_add', approval: { id: 'ap1', kind: 'tool', title: 'Run npm test?', detail: 'npm test', channel: `ws:${WA}`, from: 'x', ts: 1 } } as never);
    box.factory!.members.setRole(alice.identity.peerId, bob.identity.peerId, 'admin');
    // Alice is around: nothing waits for the admins.
    box.store.dispatch({ type: 'askers', askers: { [alice.identity.peerId]: true } });
    expect(box.factory!.waiting()).toEqual([]);
    // Away past the set time (her id left `askers`): Bob, an admin, sees it.
    box.store.dispatch({ type: 'askers', askers: {} });
    await bob.machines.refreshFactories();
    expect(needsYou(bob.store.getState()).find((n) => n.id.startsWith('factory-waits:'))).toMatchObject({ title: 'Waits for Alice: Run npm test?' });
  }, 120_000);
});

describe('claiming a board task', () => {
  it('assigns it to the caller, and the worktree doing it starts Claimed', async () => {
    const assigned: Array<{ issue: string; to: string | undefined }> = [];
    const board = { assign: (issue: string, to: { id: string; name: string } | null) => void assigned.push({ issue, to: to?.name }) };
    const { box, bob, screenA, screenB, fid } = await net.factoryWithTwo({ board });
    box.store.dispatch(project(workspace(WT, undefined, 'BLG-1 work', 'worktree')));
    box.store.dispatch({ type: 'board_issue', issue: { id: 'i1', key: 'BLG-1', title: 'Make login fast', worktrees: [WT] } } as never);

    await screenB.call('factory.claim', fid, { kind: 'task', id: 'BLG-1' });
    expect(assigned).toEqual([{ issue: 'i1', to: 'Bob' }]);
    const seen = ((await screenA.call('factory.list')) as FactoryView[])[0]!.items.find((i) => i.item.id === WT);
    expect(seen?.owned).toEqual({ owner: bob.identity.peerId, access: 'claimed', letIn: [] });
    // Its work is Bob's now: he may stop its run; a task not on the board can't be released.
    expect(box.factory!.policy.refuses(bob.identity.peerId, 'host.stopRun', [`ws:${WT}`])).toBeUndefined();
    await expect(screenB.call('factory.release', fid, { kind: 'task', id: 'BLG-2' })).rejects.toThrow(/isn’t on this factory’s board/);
  }, 120_000);
});
