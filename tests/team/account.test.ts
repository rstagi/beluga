import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AccountSync } from '../../src/net/mesh/account-sync.js';
import { Board } from '../../src/core/board/board.js';
import { Store, initialState } from '../../src/core/store.js';
import { generateIdentity, saveIdentity } from '../../src/net/crypto.js';
import { TeamAccount } from '../../src/core/team/account.js';
import { TeamBoardSync } from '../../src/core/team/board-sync.js';
import { TeamBoards, type TeamMesh } from '../../src/core/team/service.js';
import type { OwnMessage } from '../../src/core/team/service-types.js';
import type { TeamMsg } from '../../src/core/team/protocol.js';
import type { Project } from '../../src/workspaces/types.js';
import { waitFor } from '../helpers.js';

/**
 * Team-ups on every computer of yours (BLG-1484): each runs its own team service, and your
 * account's team state (links, offers, the roster, each repository's board) stays the same on all
 * of them, with no hub.
 */

const YOU = 'y'.repeat(32);
const FRIEND = 'f'.repeat(32);
const FRIEND2 = 'g'.repeat(32);
const API = 'github.com/acme/api';
const WEB = 'github.com/acme/web';

/** Your computers, linked to each other as the test says (your own links: stores and messages). */
class Home {
  readonly computers = new Map<string, Computer>();
  private readonly links = new Set<string>();
  linked(a: string, b: string): boolean {
    return this.links.has([a, b].sort().join('|'));
  }
  link(a: Computer, b: Computer): void {
    this.links.add([a.deviceAddress, b.deviceAddress].sort().join('|'));
    a.account.peerUp(b.deviceAddress);
    b.account.peerUp(a.deviceAddress);
  }
  unlink(a: Computer, b: Computer): void {
    this.links.delete([a.deviceAddress, b.deviceAddress].sort().join('|'));
    a.account.peerDown(b.deviceAddress);
    b.account.peerDown(a.deviceAddress);
  }
}

/** A friend's Mac: its best link to you lands on one computer of yours (`lands`). */
class FriendMac extends EventEmitter implements TeamMesh {
  readonly peerId = FRIEND;
  lands: Computer | undefined;
  isFriend = (p: string): boolean => p === YOU;
  isLinked = (p: string): boolean => p === YOU && Boolean(this.lands);
  nameFor = (p: string): string => p.slice(0, 4);
  belugaOf = (): undefined => undefined;
  offer = (): void => undefined;
  sendTeam(_p: string, payload: unknown): boolean {
    const to = this.lands;
    if (!to) return false;
    setImmediate(() => to.emit('team', FRIEND, payload));
    return true;
  }
}

/** One computer of yours: friends are offline (what they'd get waits in the outbox), unless one is linked to it. */
class Computer extends EventEmitter implements TeamMesh {
  readonly peerId = YOU;
  readonly account: AccountSync;
  friend: FriendMac | undefined;
  constructor(
    readonly deviceAddress: string,
    private readonly home: Home,
  ) {
    super();
    home.computers.set(deviceAddress, this);
    this.account = new AccountSync({
      send: (peer, frame) =>
        setImmediate(() => {
          if (home.linked(deviceAddress, peer)) home.computers.get(peer)?.account.handle(deviceAddress, frame);
        }),
    });
  }
  isFriend = (p: string): boolean => p === FRIEND || p === FRIEND2;
  isLinked = (p: string): boolean => p === FRIEND && Boolean(this.friend);
  nameFor = (p: string): string => (p === YOU ? 'Kay' : p.slice(0, 4));
  belugaOf = (): undefined => undefined;
  offer = (): void => undefined;
  sendTeam(p: string, payload: unknown): boolean {
    const to = this.friend;
    if (p !== FRIEND || !to) return false;
    setImmediate(() => to.emit('team', YOU, payload));
    return true;
  }
  sendOwn(channel: string, payload: unknown, to?: string): number {
    const targets = [...this.home.computers.keys()].filter((a) => a !== this.deviceAddress && this.home.linked(this.deviceAddress, a) && (!to || a === to));
    for (const a of targets) setImmediate(() => this.home.computers.get(a)?.emit('own', { from: this.deviceAddress, channel, payload } satisfies OwnMessage));
    return targets.length;
  }
  ownDevices(): Array<{ address: string; self: boolean; linked: boolean }> {
    return [...this.home.computers.keys()].map((address) => ({ address, self: address === this.deviceAddress, linked: address === this.deviceAddress || this.home.linked(this.deviceAddress, address) }));
  }
}

function storeWith(projects: Array<{ id: string; name: string }>): Store {
  const store = new Store(initialState('test', 'ask'));
  store.dispatch({ type: 'projects', projects: projects.map((p) => ({ ...p, root: `/tmp/${p.name}`, base: 'origin/main', workspaces: [] }) as unknown as Project) });
  store.dispatch({ type: 'identity', selfId: YOU, isHost: false });
  return store;
}

const repoOf = (store: Store) => async (id: string) => {
  const name = store.getState().projects.find((p) => p.id === id)?.name;
  if (!name) return undefined;
  return { host: 'github.com', owner: 'acme', repo: name, url: `https://github.com/acme/${name}` };
};

const me = { kind: 'person' as const, id: YOU, name: 'Kay' };

describe('team-ups on every computer of yours (BLG-1484)', () => {
  it('two computers’ links, offers and roster merge to the same, whatever order and however often', () => {
    let t = 1_000;
    const host = () => ({ dir: null, now: () => (t += 1), changed: () => undefined, taken: () => undefined });
    const x = new TeamAccount(host());
    const y = new TeamAccount(host());
    // Each made its own changes while apart; some at the very same moment.
    x.putLink({ id: 'tl_one111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1 });
    const two = y.putLink({ id: 'tl_two222222', peerId: FRIEND2, repo: API, label: 'acme/api', theirProject: 'api', since: 2 });
    x.putLink({ ...two, theirProject: 'renamed' });
    y.dropLink('tl_two222222');
    x.putOffer({ peerId: FRIEND, repo: WEB, state: 'asked', at: 5, link: 'tl_web333333' });
    y.putOffer({ peerId: FRIEND, repo: WEB, state: 'found', at: 5, dismissed: true });
    x.putMember(API, { peerId: YOU, name: 'Kay', since: 1, on: true, at: 7 });
    y.putMember(API, { peerId: YOU, name: 'Kay on the laptop', since: 1, on: true, at: 7 });
    y.putMember(API, { peerId: FRIEND, name: 'Ata', since: 1, on: false, at: 9 });
    const everything = (a: TeamAccount): unknown[] => a.store().items([...a.store().versions().keys()]);
    const fromX = everything(x);
    const fromY = everything(y);
    x.take([...fromY].reverse());
    y.take(fromX);
    // Again, and in pieces: nothing changes.
    y.take(fromX.slice(0, 2));
    x.take(fromY);
    // A roster comes with a team-up both have: compared again once it's there (as the store does).
    x.take(everything(y));
    y.take(everything(x));
    expect([...x.store().versions()].sort()).toEqual([...y.store().versions()].sort());
    // A link left on one stays gone; the same moment's lines settle the same way on both.
    expect(x.links.has('tl_two222222')).toBe(false);
    expect(x.gone.has('tl_two222222')).toBe(true);
    expect(x.rosters.of(API)[YOU]?.name).toBe(y.rosters.of(API)[YOU]?.name);
    expect(x.rosters.of(API)[FRIEND]?.on).toBe(false);
    expect(x.offer(FRIEND, WEB)).toEqual(y.offer(FRIEND, WEB));
  });

  it('a hub-era teams.json: each computer keeps the team-ups of its own projects and learns the rest; a friend’s message finds the computer with the project', async () => {
    // Written by computer mA while it was the hub: its own project p1, and mB's project p2.
    const dirA = mkdtempSync(path.join(tmpdir(), 'team-a-'));
    writeFileSync(
      path.join(dirA, 'teams.json'),
      JSON.stringify({
        at: 'mA',
        links: [
          { id: 'tl_api111111', peerId: FRIEND, projectId: 'p1', machine: 'mA', theirProject: 'their-api', since: 1 },
          { id: 'tl_web222222', peerId: FRIEND, projectId: 'p2', machine: 'mB', theirProject: 'their-web', since: 2 },
        ],
        offers: [{ peerId: FRIEND2, projectId: 'mB:p2', state: 'asked', at: 3, link: 'tl_ask333333' }],
      }),
    );
    writeFileSync(
      path.join(dirA, 'team-roster.json'),
      JSON.stringify({
        rosters: {
          p1: [{ peerId: YOU, name: 'Kay', since: 1, on: true, at: 1 }, { peerId: FRIEND, name: 'Ata', since: 1, on: true, at: 1 }],
          'mB:p2': [{ peerId: YOU, name: 'Kay', since: 2, on: true, at: 2 }, { peerId: FRIEND, name: 'Ata', since: 2, on: true, at: 2 }, { peerId: 'h'.repeat(32), name: 'Lea', since: 4, on: true, at: 4 }],
        },
      }),
    );
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    const storeA = storeWith([{ id: 'p1', name: 'api' }]);
    const storeB = storeWith([{ id: 'p2', name: 'web' }]);
    const teamA = new TeamBoards({ store: storeA, mesh: a, dir: dirA, repoOf: repoOf(storeA), here: () => 'mA' });
    const teamB = new TeamBoards({ store: storeB, mesh: b, dir: mkdtempSync(path.join(tmpdir(), 'team-b-')), repoOf: repoOf(storeB), here: () => 'mB' });
    await teamA.start();
    await teamB.start();
    home.link(a, b);

    // Each computer works on its own project's team-up; the other's is the account's on both.
    await waitFor(() => teamB.allLinks().some((l) => l.id === 'tl_web222222' && l.projectId === 'p2' && l.repo === WEB));
    expect(teamA.allLinks()).toEqual([expect.objectContaining({ id: 'tl_api111111', projectId: 'p1', repo: API })]);
    // The roster and the invite on its way moved to the repository, and reached the computer that has it.
    await waitFor(() => storeB.getState().team.teams['p2']?.mates.some((m) => m.name === 'Lea'));
    await waitFor(() => storeB.getState().team.offers.some((o) => o.peerId === FRIEND2 && o.projectId === 'p2' && o.state === 'asked'));
    expect(storeA.getState().team.teams['p1']?.mates.map((m) => m.peerId)).toEqual([FRIEND]);
    // Written in this version's shape now.
    expect(JSON.parse(readFileSync(path.join(dirA, 'teams.json'), 'utf8')).v).toBe(2);

    // The friend's Mac reaches you on A, which hasn't the project: B takes the message, and it's acknowledged.
    await waitFor(() => teamA.account.links.get('tl_web222222')?.repo === WEB);
    const ata = new FriendMac();
    ata.lands = a;
    a.friend = ata;
    b.friend = ata;
    const storeF = storeWith([]);
    const friend = new TeamBoards({ store: storeF, mesh: ata, dir: null, repoOf: async () => undefined });
    const got = { a: [] as string[], b: [] as string[], friend: [] as string[] };
    const recorder = (into: string[]) => ({ receive: (_from: string, m: TeamMsg) => (m.k === 'context' ? (into.push(m.text), true) : false) });
    teamA.use(recorder(got.a));
    teamB.use(recorder(got.b));
    friend.use(recorder(got.friend));
    await friend.start();
    friend.send(YOU, { k: 'context', link: 'tl_web222222', text: 'from Ata', by: 'Ata', at: 1 });
    await waitFor(() => got.b.length && !friend.courier.pending(YOU, (m) => m.k === 'context'));
    // B's answer goes out from B; Ata's ack lands on A, and still clears B's outbox.
    teamB.send(FRIEND, { k: 'context', link: 'tl_web222222', text: 'from B', by: 'Kay', at: 2 });
    await waitFor(() => got.friend.length && !teamB.courier.pending(FRIEND, (m) => m.k === 'context'));
    expect(got).toEqual({ a: [], b: ['from Ata'], friend: ['from B'] });
    friend.stop();
    teamA.stop();
    teamB.stop();
  });

  it('one repository on two of your computers is one board: tasks both ways, you’re on a task while either is, and one of them settles a number clash', async () => {
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    const liveA = new Set<string>();
    const mac = async (c: Computer, projectId: string, live: Set<string>) => {
      const store = storeWith([{ id: projectId, name: 'api' }]);
      const board = new Board({ store, dir: null, projectName: () => 'api' });
      const team = new TeamBoards({ store, mesh: c, dir: null, repoOf: repoOf(store) });
      const sync = new TeamBoardSync(team, { board, live: (id) => live.has(id), dir: null });
      team.use(sync);
      await team.start();
      return { store, board, team, sync };
    };
    const ma = await mac(a, 'pa', liveA);
    const mb = await mac(b, 'pb', new Set());
    home.link(a, b);
    // A team-up made on a computer of yours arrives with the account's state.
    ma.team.account.take([{ k: 'l', l: { id: 'tl_api111111', peerId: FRIEND, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 } }]);
    await waitFor(() => ma.team.teamed('pa') && mb.team.teamed('pb'));

    const t1 = ma.board.create({ projectId: 'pa', title: 'Rate limits' }, me);
    await waitFor(() => mb.board.get(t1.id));
    const t2 = mb.board.create({ projectId: 'pb', title: 'Login bug' }, me);
    await waitFor(() => ma.board.get(t2.id));
    expect([mb.board.get(t1.id)!.number, ma.board.get(t2.id)!.number]).toEqual([1, 2]);

    // Working on it on A, and B changes the task: you're still on it, on both.
    liveA.add('ws-a');
    ma.board.linkWorktree(t1.id, 'ws-a', { name: 'rate-limits' }, me);
    const working = (m: typeof ma): unknown => m.sync.shared(t1.id)?.fields[`working.${YOU}`]?.v;
    await waitFor(() => working(mb) === true);
    mb.board.update(t1.id, { priority: 'high' }, me);
    await waitFor(() => ma.board.get(t1.id)?.priority === 'high');
    expect([working(ma), working(mb)]).toEqual([true, true]);

    // Apart, each makes a task with the same next number; together again, exactly one of them settles it.
    expect(ma.team.settlesNumbers('pa')).not.toBe(mb.team.settlesNumbers('pb'));
    home.unlink(a, b);
    const t3 = ma.board.create({ projectId: 'pa', title: 'Made on A' }, me);
    const t4 = mb.board.create({ projectId: 'pb', title: 'Made on B' }, me);
    expect(t3.number).toBe(t4.number);
    home.link(a, b);
    const numbers = (m: typeof ma): number[] => [t1, t2, t3, t4].map((t) => m.board.get(t.id)?.number ?? 0);
    await waitFor(() => numbers(ma).every((n) => n > 0) && new Set(numbers(ma)).size === 4 && numbers(ma).join() === numbers(mb).join());
    ma.team.stop();
    mb.team.stop();
  });
  it('an id another computer of yours had before it joined your account is never a teammate here either (BLG-1489)', async () => {
    // B was someone else's Mac (old) before it joined your account; A teamed up with that id back then.
    const dirB = mkdtempSync(path.join(tmpdir(), 'team-b-'));
    const old = generateIdentity();
    saveIdentity(path.join(dirB, 'identity-before-enrol.json'), old);
    const dirA = mkdtempSync(path.join(tmpdir(), 'team-a-'));
    const link = (id: string, peerId: string) => ({ id, peerId, repo: API, label: 'acme/api', theirProject: 'api', since: 1, rev: 1 });
    writeFileSync(path.join(dirA, 'teams.json'), JSON.stringify({ v: 2, links: [link('tl_fri111111', FRIEND), link('tl_old222222', old.peerId)], gone: [], offers: [], devices: {}, pins: {} }));
    const line = (peerId: string, name: string) => ({ peerId, name, since: 1, on: true, at: 1 });
    writeFileSync(path.join(dirA, 'team-roster.json'), JSON.stringify({ v: 2, rosters: { [API]: [line(YOU, 'Kay'), line(FRIEND, 'Ata'), line(old.peerId, 'Theo')] } }));
    const home = new Home();
    const a = new Computer('a'.repeat(64), home);
    const b = new Computer('b'.repeat(64), home);
    a.isFriend = (p) => p === FRIEND || p === old.peerId;
    const storeA = storeWith([{ id: 'p1', name: 'api' }]);
    const storeB = storeWith([{ id: 'p2', name: 'web' }]);
    const teamA = new TeamBoards({ store: storeA, mesh: a, dir: dirA, repoOf: repoOf(storeA) });
    const teamB = new TeamBoards({ store: storeB, mesh: b, dir: dirB, repoOf: repoOf(storeB) });
    await teamA.start();
    await teamB.start();
    const mates = () => storeA.getState().team.teams['p1']?.mates.map((m) => m.peerId).sort();
    await waitFor(() => mates()?.length === 2);
    expect(mates()).toEqual([FRIEND, old.peerId].sort());

    // Linked: B says its ids with its repositories, and A drops the old one from the team, its link and its roster.
    home.link(a, b);
    await waitFor(() => mates()?.length === 1);
    expect(mates()).toEqual([FRIEND]);
    expect(teamA.allLinks().map((l) => l.peerId)).toEqual([FRIEND]);
    expect(Object.keys(teamA.rosters.of(API)).sort()).toEqual([YOU, FRIEND].sort());
    teamA.stop();
    teamB.stop();
  });
});
