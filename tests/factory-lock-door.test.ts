import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import DHT from 'hyperdht';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dialTailnet } from '../src/companion/dial.js';
import type { RelayRoute } from '../src/companion/relay.js';
import { FactoryDrop } from '../src/factory/drop/here.js';
import type { DropPort } from '../src/factory/drop/port.js';
import { JoinHost, inviteLink, parseJoinTicket } from '../src/factory/invites.js';
import type { LockState } from '../src/factory/lock.js';
import { GONE_NOTICE, HELD_BY_LOCK, LockDoor, MemberLogins, type TailnetPeer, type TailnetPort, inDomains, peerRefusal, readStatus, readWhois } from '../src/factory/lock-door.js';
import type { Admitted, MemberBook } from '../src/factory/members.js';
import { nodeOpenLan, tailnetProblem } from '../src/machines/tailnet-dial.js';
import { fromStream } from '../src/net/transport.js';
import type { Duplex } from 'node:stream';
import { INVITE_LINK_RE } from '../src/shared/factory.js';

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-door-'));
  dirs.push(d);
  return d;
};

const POLICY = { require: 'tailscale' as const, domains: ['company.com'], graceHours: 0 };
const LOCKED: LockState = { kind: 'locked', from: 'file', policy: POLICY };
const ok = (login: string): TailnetPeer => ({ login, tagged: false, sharedIn: false, expired: false });

describe('what Tailscale says (check 2)', () => {
  it('reads whois and status', () => {
    const user = readWhois(JSON.stringify({ Node: { Tags: [], Sharer: 0, KeyExpiry: '2099-01-01T00:00:00Z' }, UserProfile: { LoginName: 'Ada@Company.com' }, CurrentTailnet: { Name: 'company.com' } }), Date.parse('2026-12-19'));
    expect(user).toEqual({ login: 'ada@company.com', tagged: false, sharedIn: false, expired: false, tailnet: 'company.com' });
    expect(readWhois(JSON.stringify({ Node: { Tags: ['tag:server'] }, UserProfile: { LoginName: 'tagged-devices' } })).tagged).toBe(true);
    expect(readWhois(JSON.stringify({ Node: { Sharer: 42 }, UserProfile: { LoginName: 'eve@other.org' } })).sharedIn).toBe(true);
    expect(readWhois(JSON.stringify({ Node: { KeyExpiry: '2020-01-01T00:00:00Z' }, UserProfile: { LoginName: 'old@company.com' } }), Date.parse('2026-12-19')).expired).toBe(true);
    expect(readWhois(JSON.stringify({ Node: { KeyExpiry: '0001-01-01T00:00:00Z' }, UserProfile: { LoginName: 'a@company.com' } })).expired).toBe(false);
    const st = readStatus(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'build-box.tail1.ts.net.', TailscaleIPs: ['100.64.0.1', 'fd7a::1'] }, User: { '1': { LoginName: 'ada@company.com' }, '2': { LoginName: 'tagged-devices' } } }));
    expect(st.self).toEqual({ name: 'build-box.tail1.ts.net', ips: ['100.64.0.1', 'fd7a::1'] });
    expect([...st.logins]).toEqual(['ada@company.com']);
    expect(() => readStatus(JSON.stringify({ BackendState: 'Stopped' }))).toThrow(/isn’t connected/);
  });

  it('lets in only a user’s own, live device whose login is at the domain', () => {
    expect(peerRefusal(ok('ada@company.com'), POLICY)).toBeUndefined();
    expect(peerRefusal(ok('ada@eng.company.com'), POLICY)).toBeUndefined();
    expect(peerRefusal(undefined, POLICY)).toMatch(/not a device of this tailnet/);
    expect(peerRefusal(ok('eve@gmail.com'), POLICY)).toMatch(/isn’t a login at company\.com/);
    expect(peerRefusal(ok('eve@notcompany.com'), POLICY)).toMatch(/isn’t a login/);
    expect(peerRefusal({ ...ok('ada@company.com'), tagged: true }, POLICY)).toMatch(/tagged/);
    expect(peerRefusal({ ...ok('ada@company.com'), sharedIn: true }, POLICY)).toMatch(/shared in/);
    expect(peerRefusal({ ...ok('ada@company.com'), expired: true }, POLICY)).toMatch(/expired/);
    expect(peerRefusal({ ...ok('ada@company.com'), tailnet: 'other' }, { ...POLICY, tailnet: 'company.com' })).toMatch(/another tailnet/);
    expect(inDomains('x@company.com.evil.io', ['company.com'])).toBe(false);
  });
});

interface World {
  readonly door: LockDoor;
  readonly logins: MemberLogins;
  readonly whois: Map<string, TailnetPeer | undefined>;
  known: Set<string>;
  up: boolean;
  lock: LockState;
  readonly removed: string[];
  readonly cut: string[];
  readonly notices: Array<{ title: string; body: string }>;
}

/** A door with Tailscale, the member book and the cleanup stood in. Members: ada (link aa..), bob (link bb..). */
function world(members: Record<string, { peerId: string; name: string }> = { ['aa'.repeat(32)]: { peerId: 'ada', name: 'Ada' }, ['bb'.repeat(32)]: { peerId: 'bob', name: 'Bob' } }, self = { name: 'build-box.tail1.ts.net', ips: ['127.0.0.1'] }): World {
  const w = { whois: new Map<string, TailnetPeer | undefined>(), known: new Set<string>(), up: true, lock: LOCKED, removed: [] as string[], cut: [] as string[], notices: [] as Array<{ title: string; body: string }> } as unknown as World;
  const tailnet: TailnetPort = {
    self: async () => {
      if (!w.up) throw new Error('Tailscale is stopped');
      return self;
    },
    whois: async (addr) => {
      if (!w.up) throw new Error('Tailscale is stopped');
      return w.whois.get(addr);
    },
    logins: async () => {
      if (!w.up) throw new Error('Tailscale is stopped');
      return w.known;
    },
  };
  const live = new Set(Object.values(members).map((m) => m.peerId));
  const logins = new MemberLogins(path.join(tmp(), 'tailnet-logins.json'));
  const door = new LockDoor({
    lock: () => w.lock,
    tailnet,
    logins,
    member: (hex) => (members[hex] && live.has(members[hex]!.peerId) ? ({ member: members[hex], cert: {} } as unknown as Admitted) : undefined),
    liveMembers: () => Object.values(members).filter((m) => live.has(m.peerId)),
    remove: (peer) => {
      live.delete(peer);
      w.removed.push(peer);
    },
    cutOff: (peer) => w.cut.push(peer),
    tellAdmins: (title, body) => w.notices.push({ title, body }),
  });
  Object.assign(w, { door, logins });
  return w;
}

describe('the three checks (Tailscale stood in)', () => {
  it('check 2 at the address, check 3 for the member’s own login', async () => {
    const w = world();
    w.whois.set('100.64.0.5', ok('ada@company.com'));
    w.whois.set('100.64.0.6', ok('eve@gmail.com'));
    w.whois.set('100.64.0.7', { ...ok('bob@company.com'), tagged: true });
    expect(await w.door.vet('100.64.0.5')).toEqual({ ok: true, login: 'ada@company.com' });
    expect(await w.door.vet('100.64.0.6')).toMatchObject({ ok: false });
    expect(await w.door.vet('100.64.0.7')).toMatchObject({ ok: false, why: expect.stringMatching(/tagged/) });
    expect(await w.door.vet('203.0.113.9')).toMatchObject({ ok: false, why: expect.stringMatching(/not a device/) });

    w.logins.set('ada', 'ada@company.com', 1);
    expect(w.door.check(Buffer.from('aa'.repeat(32), 'hex'), 'ada@company.com')).toBeUndefined();
    // Ada's certificate from Carol's login: refused.
    expect(w.door.check(Buffer.from('aa'.repeat(32), 'hex'), 'carol@company.com')).toMatch(/isn’t theirs/);
    // Bob joined before the lock: his first link records his login, and the admins hear.
    expect(w.door.check(Buffer.from('bb'.repeat(32), 'hex'), 'bob@company.com')).toBeUndefined();
    expect(w.logins.get('bob')).toBe('bob@company.com');
    expect(w.notices[0]!.title).toMatch(/recorded/);
    // A join over the tailnet records the joiner's login; one with none is refused.
    expect(w.door.joined('cy', 'cy@company.com')).toBeUndefined();
    expect(w.logins.get('cy')).toBe('cy@company.com');
    expect(w.door.joined('dd', undefined)).toMatch(/join over the company’s Tailscale/);
  });

  it('lets nobody in when Tailscale is down, or when the lock file can’t be read', async () => {
    const w = world();
    w.whois.set('100.64.0.5', ok('ada@company.com'));
    w.up = false;
    expect(await w.door.vet('100.64.0.5')).toMatchObject({ ok: false, why: expect.stringMatching(/Tailscale can’t be asked/) });
    expect(w.door.tailscaleUp).toBe(false);
    await w.door.sync(0);
    expect(w.door.address).toBeUndefined(); // no door, and nothing else either
    w.up = true;
    w.lock = { kind: 'closed', problem: 'unreadable' };
    expect(await w.door.vet('100.64.0.5')).toMatchObject({ ok: false });
  });

  it('refuses a member whose login is gone at once, and removes them with the cleanup', async () => {
    const w = world();
    w.logins.set('ada', 'ada@company.com', 1);
    w.logins.set('bob', 'bob@company.com', 1);
    w.known = new Set(['ada@company.com', 'bob@company.com']);
    expect(await w.door.sweep()).toEqual([]);
    w.known = new Set(['ada@company.com']);
    expect(await w.door.sweep()).toEqual(['bob']);
    expect(w.cut).toEqual(['bob']);
    expect(w.removed).toEqual(['bob']);
    expect(w.notices.at(-1)!.body).toBe(GONE_NOTICE('Bob', 'bob@company.com'));
    expect(w.notices.at(-1)!.body).toMatch(/API keys.*variables.*Slack tokens.*GitHub sign-in/);

    // With a grace, they are refused at once and removed only when it ends.
    const g = world();
    g.lock = { kind: 'locked', from: 'file', policy: { ...POLICY, graceHours: 2 } };
    g.logins.set('bob', 'bob@company.com', 1);
    g.known = new Set();
    expect(await g.door.sweep()).toEqual([]);
    expect(g.cut).toEqual(['bob']);
    expect(g.door.gone('bob')).toBe(true);
    expect(g.door.check(Buffer.from('bb'.repeat(32), 'hex'), 'bob@company.com')).toMatch(/no longer in the company’s tailnet/);

    // Tailscale not answering removes nobody.
    const d = world();
    d.logins.set('bob', 'bob@company.com', 1);
    d.up = false;
    expect(await d.door.sweep()).toEqual([]);
    expect(d.removed).toEqual([]);
  });
});

describe('the tailnet door on a real socket', () => {
  /** The door on loopback (standing in for the Tailscale address), with the factory's key answering there. */
  async function open(w: World): Promise<{ factory: { publicKey: Buffer; secretKey: Buffer }; accepted: Duplex[] }> {
    const factory = DHT.keyPair();
    const accepted: Duplex[] = [];
    const route: RelayRoute = { keyPair: factory, firewall: (remote) => !w.door.check(remote, 'x') && !['aa'.repeat(32), 'bb'.repeat(32)].includes(remote.toString('hex')), accept: (s) => void accepted.push(s as unknown as Duplex) };
    w.door.add(route);
    await w.door.sync(0);
    closers.push(() => w.door.stop());
    return { factory, accepted };
  }
  /** A device key whose link hex is a member's, as the stand-in book names them. */
  const deviceAs = (seed: string): { publicKey: Buffer; secretKey: Buffer } => DHT.keyPair(Buffer.alloc(32, seed));

  it('opens only on the Tailscale address, and all three right gets in', async () => {
    const ada = deviceAs('a');
    const w = world({ [ada.publicKey.toString('hex')]: { peerId: 'ada', name: 'Ada' } });
    w.whois.set('127.0.0.1', ok('ada@company.com'));
    w.logins.set('ada', 'ada@company.com', 1);
    const { factory, accepted } = await open(w);
    expect(w.door.address).toMatch(/^build-box\.tail1\.ts\.net:\d+$/);
    const port = Number(w.door.address!.split(':')[1]);
    const stream = await dialTailnet(`127.0.0.1:${port}`, nodeOpenLan, ada, factory.publicKey, 5_000);
    expect(Buffer.from(stream.remotePublicKey!).equals(factory.publicKey)).toBe(true);
    await vi.waitFor(() => expect(accepted.length).toBe(1));
    stream.destroy();
    // The same port on another address of this machine: nothing listens there.
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (other) await expect(dialTailnet(`${other}:${port}`, nodeOpenLan, ada, factory.publicKey, 2_000)).rejects.toThrow();
  });

  it('refuses a login outside the domain before any handshake, and a member’s certificate from another login after', async () => {
    const ada = deviceAs('a');
    const w = world({ [ada.publicKey.toString('hex')]: { peerId: 'ada', name: 'Ada' } });
    w.logins.set('ada', 'ada@company.com', 1);
    const { factory, accepted } = await open(w);
    const port = Number(w.door.address!.split(':')[1]);
    w.whois.set('127.0.0.1', ok('eve@gmail.com'));
    await expect(dialTailnet(`127.0.0.1:${port}`, nodeOpenLan, ada, factory.publicKey, 3_000)).rejects.toThrow();
    // Ada's device, from Carol's Tailscale login: the handshake opens, then the door says no inside the link.
    w.whois.clear();
    (w.door as unknown as { cache: Map<string, unknown> }).cache.clear();
    w.whois.set('127.0.0.1', ok('carol@company.com'));
    const stream = await dialTailnet(`127.0.0.1:${port}`, nodeOpenLan, ada, factory.publicKey, 3_000);
    const socket = fromStream(stream as unknown as Duplex, { maxBytes: 4096, open: true });
    socket.on('error', () => undefined);
    const code = await new Promise<number>((resolve) => socket.once('close', (c: number) => resolve(c)));
    expect(code).toBe(4010);
    expect(accepted.length).toBe(0);
  });
});

describe('nothing open beside the door while locked', () => {
  it('the join relay and the DHT get nothing for an invite; the tailnet door gets it', async () => {
    const relay = { add: vi.fn(), remove: vi.fn() };
    const door = { add: vi.fn(), remove: vi.fn() };
    const createServer = vi.fn();
    const host = new JoinHost({
      node: async () => ({ createServer }) as never,
      invites: { live: () => [] } as never,
      about: () => ({}) as never,
      decide: () => ({ kind: 'wait' }),
      relay,
      door,
      outsideClosed: () => true,
    });
    await host.listen({ id: 'i1', token: 'a'.repeat(22), code: 'ABCDEFGH2345', kind: 'invite', role: 'member', expiresAt: Date.now() + 60_000 } as never);
    expect(createServer).not.toHaveBeenCalled();
    expect(relay.add).not.toHaveBeenCalled();
    expect(door.add).toHaveBeenCalledTimes(2);
    await host.close();
    expect(door.remove).toHaveBeenCalledTimes(2);
  });

  it('the mailbox for outside friends stays off, whatever its switch says', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'drop.json'), JSON.stringify({ v: 1, on: true, members: [], takeBacks: {} }));
    const start = vi.fn(async () => undefined);
    const port = (() => ({ start, stop: async () => undefined, call: async () => ({}), isolation: 'process', address: 'ab'.repeat(32) })) as unknown as () => DropPort;
    const drop = new FactoryDrop({ file: path.join(dir, 'drop.json'), folder: path.join(dir, 'drop'), members: { get: () => undefined, live: () => [] } as unknown as MemberBook, port, held: () => HELD_BY_LOCK });
    await drop.start();
    expect(start).not.toHaveBeenCalled();
    expect(drop.held).toBe(HELD_BY_LOCK);
  });

  it('a locked factory’s invite names its tailnet door, and the app keeps it', () => {
    const link = inviteLink('ab'.repeat(32), 'T'.repeat(22), undefined, 'build-box.tail1.ts.net:7643');
    expect(INVITE_LINK_RE.test(link)).toBe(true);
    expect(parseJoinTicket(link)).toMatchObject({ via: 'link', tailnet: 'build-box.tail1.ts.net:7643' });
    expect(parseJoinTicket(inviteLink('ab'.repeat(32), 'T'.repeat(22), 'wss://x.trycloudflare.com/companion'))).not.toHaveProperty('tailnet');
  });

  it('off the tailnet, the member’s app says to turn Tailscale on', async () => {
    expect(await tailnetProblem('build-box', new Error('ECONNREFUSED'), async () => false)).toBe('Turn Tailscale on to reach build-box.');
    expect(await tailnetProblem('build-box', new Error('timeout'), async () => true)).toMatch(/locked to your company’s Tailscale/);
  });
});
