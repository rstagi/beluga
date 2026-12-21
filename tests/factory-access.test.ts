import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DomainState } from '../src/core/store.js';
import { AccessBook, NOT_HERE, NOT_YOURS, actionForMember, memberRefuses, stateForMember } from '../src/factory/access.js';
import { MEMBER_REFUSED } from '../src/factory/member-coverage.js';
import type { FactoryView } from '../src/shared/factory.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * Open, Claimed and Private on a factory (BLG-1523): each chat or worktree has its owner (the member
 * who asked for it); only its owner, whom they let in, or an admin changes it; a private one reaches
 * no other member; a knock the owner allows lets them in.
 */

const ALICE = 'aliceAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOB = 'bobBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const CAROL = 'carolCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const WA = 'wt-aaaaaaaa-aaa';
const WB = 'wt-bbbbbbbb-bbb';
const PLAN = 'plan-of-alice';

const ws = (id: string, owner: string, name: string) => ({ id, name, kind: 'chat', askedBy: { kind: 'member', id: owner, name } });
const stateWith = (...workspaces: ReturnType<typeof ws>[]): DomainState =>
  ({ projects: [{ id: 'p1', name: 'app', workspaces }], plans: { enabled: true, style: '', plans: [{ id: PLAN, home: `ws:${WA}` }] } }) as unknown as DomainState;

const dirs: string[] = [];
const book = (): AccessBook => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-access-'));
  dirs.push(d);
  return new AccessBook(path.join(d, 'access.json'));
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const check = (state: DomainState, b: AccessBook, peer: string, method: string, args: unknown[], admin = false) => memberRefuses(state, b, { method, args, peer, admin });

describe('who may do what on a factory', () => {
  it('a member can’t stop or archive another member’s item; its owner and an admin can', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'), ws(WB, BOB, 'Bob’s chat'));
    const b = book();
    expect(check(state, b, BOB, 'workspaces.archive', [WA])).toBe(NOT_YOURS);
    expect(check(state, b, BOB, 'session.stopAgent', [`ws:${WA}`])).toBe(NOT_YOURS);
    expect(check(state, b, BOB, 'host.stopRun', [`ws:${WA}`])).toBe(NOT_YOURS);
    expect(check(state, b, ALICE, 'workspaces.archive', [WA])).toBeUndefined();
    expect(check(state, b, BOB, 'workspaces.archive', [WB])).toBeUndefined();
    expect(check(state, b, CAROL, 'workspaces.archive', [WA], true)).toBeUndefined();
    // Open: any member may post to it and read it.
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'hello'])).toBeUndefined();
    // Admins only, and never through a factory.
    expect(check(state, b, BOB, 'session.setPrefs', [{}])).toMatch(/admin/);
    expect(check(state, b, BOB, 'session.setPrefs', [{}], true)).toBeUndefined();
    expect(check(state, b, BOB, 'machines.pair.start', [])).toBe(MEMBER_REFUSED);
    // Only the owner changes its access.
    expect(() => b.set(state, BOB, false, { kind: 'chat', id: WA }, 'open')).toThrow(/owner/);
  });

  it('a private item is in no other member’s snapshot or actions, nor can they reach it', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'), ws(WB, BOB, 'Bob’s chat'));
    const b = book();
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'private');
    const hidden = b.hiddenFrom(state, BOB);
    expect([...hidden].sort()).toEqual([PLAN, WA].sort());
    expect(b.hiddenFrom(state, ALICE).size).toBe(0);

    const seen = stateForMember(state, hidden);
    expect(seen.projects[0]!.workspaces.map((w) => w.id)).toEqual([WB]);
    expect((seen as unknown as { plans: { plans: unknown[] } }).plans.plans).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain(WA);
    // Actions: the projects without it; any other action naming it doesn't go.
    const projects = actionForMember({ type: 'projects', projects: state.projects } as never, hidden);
    expect(JSON.stringify(projects)).not.toContain(WA);
    expect(actionForMember({ type: 'system', text: `done in ws:${WA}`, id: 'x', ts: 1 } as never, hidden)).toBeUndefined();
    expect(actionForMember({ type: 'system', text: 'elsewhere', id: 'y', ts: 1 } as never, hidden)).toBeDefined();
    // Not even reading or posting.
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'hi'])).toBe(NOT_HERE);
    expect(check(state, b, BOB, 'inbox.read', [`ws:${WA}`])).toBe(NOT_HERE);
    // Whom Alice lets in sees it.
    b.set(state, ALICE, false, { kind: 'chat', id: WA }, 'private', [CAROL]);
    expect(b.hiddenFrom(state, CAROL).has(WA)).toBe(false);
  });

  it('after the owner allows a knock, that member can message a claimed item', () => {
    const state = stateWith(ws(WA, ALICE, 'Alice’s chat'));
    const b = book();
    b.claim(state, ALICE, false, { kind: 'chat', id: WA });
    // Claimed: Bob watches it, but can't post to it.
    expect(b.hiddenFrom(state, BOB).has(WA)).toBe(false);
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'may I?'])).toBe(NOT_YOURS);
    // Bob can't claim it from her, nor answer his own knock.
    expect(() => b.claim(state, BOB, false, { kind: 'chat', id: WA })).toThrow(/knock/);
    b.knock(state, BOB, 'Bob', { kind: 'chat', id: WA });
    expect(b.knocks(state, ALICE, false)).toEqual([{ item: { kind: 'chat', id: WA }, from: BOB, at: expect.any(Number) }]);
    expect(b.knocks(state, BOB, false)).toEqual([]);
    expect(() => b.answer(state, BOB, false, { kind: 'chat', id: WA }, BOB, true)).toThrow(/owner/);

    b.answer(state, ALICE, false, { kind: 'chat', id: WA }, BOB, true);
    expect(check(state, b, BOB, 'session.submit', [`ws:${WA}`, 'thanks'])).toBeUndefined();
    expect(b.knocks(state, ALICE, false)).toEqual([]);
    // Released: open to all again.
    b.release(state, ALICE, false, { kind: 'chat', id: WA });
    expect(check(state, b, CAROL, 'session.submit', [`ws:${WA}`, 'hi'])).toBeUndefined();
  });
});

const net = useFactoryNet();

describe('a factory on a test network', () => {
  it('one account’s open chat shows live in the other’s app, with the first as owner; a private one doesn’t', async () => {
    const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
    // Each member's calls reach the factory as that member.
    const asAlice = ((await screenA.call('factory.list')) as FactoryView[])[0]!;
    const asBob = ((await screenB.call('factory.list')) as FactoryView[])[0]!;
    expect(asAlice.you.role).toBe('admin');
    expect(asBob.you.role).toBe('member');
    // Each is told their own peer id there (BLG-1625): the app's Mine goes by it.
    expect(asAlice.you.peerId).toBe(alice.identity.peerId);
    expect(asBob.you.peerId).toBe(bob.identity.peerId);

    // Alice's chat on the factory (made as her: the link's asker) shows live in Bob's app.
    const chat = { ...ws(WA, alice.identity.peerId, 'Alice'), name: 'Fix the login', path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [chat] }] } as never);
    const inBob = () => bob && screenB.store.getDomain().projects[0]?.workspaces.find((w) => w.id === WA);
    await waitFor(() => inBob() !== undefined, 10_000);
    expect(inBob()!.askedBy).toEqual({ kind: 'member', id: alice.identity.peerId, name: 'Alice' });
    const listed = ((await screenB.call('factory.list')) as FactoryView[])[0]!;
    expect(listed.items).toEqual([expect.objectContaining({ item: { kind: 'chat', id: WA }, title: 'Fix the login', owned: { owner: alice.identity.peerId, access: 'open', letIn: [] } })]);

    // Bob can't archive it.
    await expect(screenB.call('workspaces.archive', WA)).rejects.toThrow(/another member/);

    // Alice makes it private: it leaves Bob's app, and stays out as it changes.
    // The factory answers with it as it is now, so her app shows it at once (BLG-1630), not on its next view.
    await expect(screenA.call('factory.access.set', fid, { kind: 'chat', id: WA }, 'private')).resolves.toMatchObject({ owner: alice.identity.peerId, access: 'private' });
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [{ ...chat, name: 'Fix the login (2)' }] }] } as never);
    await waitFor(() => screenA.store.getDomain().projects[0]?.workspaces[0]?.name === 'Fix the login (2)', 10_000);
    await waitFor(() => inBob() === undefined, 10_000);
    expect(((await screenB.call('factory.list')) as FactoryView[])[0]!.items).toEqual([]);
    await expect(screenB.call('factory.knock', fid, { kind: 'chat', id: WA })).rejects.toThrow(/isn’t on this factory/);
  }, 120_000);
});
