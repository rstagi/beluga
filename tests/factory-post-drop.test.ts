import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import DHT from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { runAsAsker } from '../src/core/client-context.js';
import { DropCore } from '../src/factory/drop/core.js';
import { DropDoor, HELLO_MAX, STRIKES } from '../src/factory/drop/door.js';
import { inProcessDrop } from '../src/factory/drop/port.js';
import { DropSupervisor, dropSpawn } from '../src/factory/drop/supervisor.js';
import { factoryRoute } from '../src/factory/mailbox.js';
import { FactoryHere } from '../src/factory/service.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL, memoryMailboxes, sha256Hex } from '../src/net/mailbox/handler.js';
import { deviceKeyPair } from '../src/net/mesh/devices.js';
import { type DropPass, type DropView, dropRule, makePass, makeTakeBack, passId, signedPass } from '../src/net/mesh/drop-pass.js';
import { meshKeys, signText } from '../src/net/mesh/keys.js';
import { MAX_MAIL_FILE, MailFiles, type Piece, isPiece } from '../src/net/mesh/mail-files.js';
import { Mailbox } from '../src/net/mesh/mailbox.js';
import { type MessageSocket, fromStream } from '../src/net/transport.js';
import { type Crowd, crowd, befriend, settle } from './mesh/helpers.js';

/** BLG-1565: a member's box at the factory's drop, for friends who aren't members. */

const tmp = (name: string): string => mkdtempSync(path.join(os.tmpdir(), `beluga-drop-${name}-`));
const hex = (): string => randomBytes(32).toString('hex');
const DAY = 86_400_000;

/** Every file and folder under `dir`, with its path from there. */
function walk(dir: string, base = ''): string[] {
  let out: string[] = [];
  for (const n of readdirSync(dir)) {
    const rel = path.join(base, n);
    out.push(rel);
    if (statSync(path.join(dir, n)).isDirectory()) out = out.concat(walk(path.join(dir, n), rel));
  }
  return out;
}

/** Two ends of an in-memory link. */
function socketPair(): [MessageSocket & EventEmitter, MessageSocket & EventEmitter] {
  const make = () => {
    const s = new EventEmitter() as MessageSocket & EventEmitter & { other?: EventEmitter & { open: boolean }; open: boolean };
    s.open = true;
    Object.defineProperty(s, 'isOpen', { get: () => s.open });
    s.send = (text: string) => {
      if (s.open) setImmediate(() => s.other?.emit('message', text));
    };
    s.close = () => {
      if (!s.open) return;
      s.open = false;
      if (s.other) s.other.open = false;
      setImmediate(() => {
        s.emit('close');
        s.other?.emit('close');
      });
    };
    s.terminate = s.close;
    s.ping = () => undefined;
    return s;
  };
  const a = make();
  const b = make();
  a.other = b as never;
  b.other = a as never;
  return [a, b];
}

const put = async (from: Identity, to: string, id: string, sealed = `{"sealed":"${id}"}`) => ({ id, from: from.peerId, key: from.publicKey, sealed, sig: signText(from, MAIL_LABEL, `put:${to}:${id}:${await sha256Hex(sealed)}`) });
const take = (who: Identity) => {
  const at = Date.now();
  return { key: who.publicKey, at, sig: signText(who, MAIL_LABEL, `take:${who.peerId}:${at}`) };
};

describe('the rule', () => {
  const member = generateIdentity();
  const other = generateIdentity();
  const friend = generateIdentity();
  const outsider = generateIdentity();
  const drop = hex();
  const addr = hex();
  const now = Date.now();
  const view = (more: Partial<DropView> = {}): DropView => ({ on: true, address: drop, members: new Map([[member.peerId, member.publicKey], [other.peerId, other.publicKey]]), takenBack: new Set(), ...more });
  const pass = makePass(member, { friend: friend.peerId, addr, drop, until: now + DAY });

  it('lets a friend with a member’s pass put mail for that member and take that member’s mail, and nothing else', () => {
    expect(dropRule(pass, addr, { kind: 'put', to: member.peerId, from: friend.peerId }, view(), now)).toMatchObject({ ok: true, member: member.peerId });
    expect(dropRule(pass, addr, { kind: 'take', box: friend.peerId }, view(), now).ok).toBe(true);
    // For another outsider, or another member: refused.
    expect(dropRule(pass, addr, { kind: 'put', to: outsider.peerId, from: friend.peerId }, view(), now).ok).toBe(false);
    expect(dropRule(pass, addr, { kind: 'put', to: other.peerId, from: friend.peerId }, view(), now).ok).toBe(false);
    expect(dropRule(pass, addr, { kind: 'take', box: outsider.peerId }, view(), now).ok).toBe(false);
    // Mail between two outsiders, whatever passes they hold.
    const theirs = makePass(member, { friend: outsider.peerId, addr, drop, until: now + DAY });
    expect(dropRule(theirs, addr, { kind: 'put', to: friend.peerId, from: outsider.peerId }, view(), now).ok).toBe(false);
    // Someone else's mail with this pass.
    expect(dropRule(pass, addr, { kind: 'put', to: member.peerId, from: outsider.peerId }, view(), now).ok).toBe(false);
  });

  it('refuses a pass that ended, was taken back, is shown from another address key, or was changed', () => {
    const ended = makePass(member, { friend: friend.peerId, addr, drop, until: now - 1 });
    expect(dropRule(ended, addr, { kind: 'take', box: friend.peerId }, view(), now)).toMatchObject({ ok: false, why: 'That pass has ended' });
    const back = makeTakeBack(member, [passId(pass)]);
    expect(dropRule(pass, addr, { kind: 'take', box: friend.peerId }, view({ takenBack: new Set(back.ids) }), now)).toMatchObject({ ok: false, why: 'That pass was taken back' });
    expect(dropRule(pass, hex(), { kind: 'take', box: friend.peerId }, view(), now)).toMatchObject({ ok: false, why: 'That pass isn’t for this computer' });
    expect(signedPass({ ...pass, until: pass.until + DAY })).toBeUndefined();
    expect(signedPass({ ...pass, friend: outsider.peerId })).toBeUndefined();
    // The same signature spelled another way (no padding, or more after it) isn't taken: a take-back can't be dodged.
    expect(signedPass({ ...pass, sig: pass.sig.replace(/=+$/, '') })).toBeUndefined();
    expect(signedPass({ ...pass, sig: `${pass.sig}AAAA` })).toBeUndefined();
    expect(signedPass(pass)).toBeDefined();
    // A member whose box is off, or the admins' switch off.
    expect(dropRule(pass, addr, { kind: 'take', box: friend.peerId }, view({ members: new Map() }), now).ok).toBe(false);
    expect(dropRule(pass, addr, { kind: 'take', box: friend.peerId }, view({ on: false }), now).ok).toBe(false);
  });
});

/** A drop in-process on `dir`, a member, a friend with a pass, and a link opener. */
function doorWith(limits: Partial<DropCore['limits']> = {}) {
  const root = tmp('door');
  const dir = path.join(root, 'mail');
  const log: string[] = [];
  const member = generateIdentity();
  const friend = generateIdentity();
  const address = hex();
  const core = new DropCore(dir, { log: (l) => log.push(l) });
  core.limits = { ...core.limits, ...limits };
  core.view = { on: true, address, members: new Map([[member.peerId, member.publicKey]]), takenBack: new Set() };
  const door = new DropDoor(core, { firstMs: 200 });
  const addr = hex();
  const pass = makePass(member, { friend: friend.peerId, addr, drop: address, until: Date.now() + DAY });
  const open = (from = addr): { app: MessageSocket & EventEmitter; closed: Promise<void>; answers: Array<Record<string, unknown>> } => {
    const [app, drop] = socketPair();
    const answers: Array<Record<string, unknown>> = [];
    app.on('message', (t: string) => answers.push(JSON.parse(t) as Record<string, unknown>));
    const closed = new Promise<void>((r) => app.once('close', () => r()));
    door.accept(drop, from);
    return { app, closed, answers };
  };
  return { root, dir, log, member, friend, address, core, door, addr, pass, open };
}

const until = async (fn: () => boolean, ms = 3_000): Promise<void> => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('the door', () => {
  it('closes on a first frame that is too big, malformed or unsigned, before anything is kept, and shuts out repeated bad tries', async () => {
    const d = doorWith();
    const big = d.open(hex());
    big.app.send(JSON.stringify({ t: 'hello', pass: 'x'.repeat(HELLO_MAX) }));
    await big.closed;
    const bad = d.open(hex());
    bad.app.send('{not json');
    await bad.closed;
    const unsigned = d.open(hex());
    unsigned.app.send(JSON.stringify({ t: 'hello', pass: { ...d.pass, sig: Buffer.alloc(64).toString('base64') } }));
    await unsigned.closed;
    // A put before any hello is a bad first frame too.
    const early = d.open(hex());
    early.app.send(JSON.stringify({ t: 'put', n: 1, to: d.member.peerId, body: await put(d.friend, d.member.peerId, 'mail-early') }));
    await early.closed;
    expect(d.core.total().items).toBe(0);

    // Three bad tries from one address: it's shut out.
    const pest = hex();
    for (let i = 0; i < STRIKES; i++) {
      const c = d.open(pest);
      c.app.send('{}');
      await c.closed;
    }
    expect(d.door.refuses(pest)).toBe(true);
    // Saying nothing at all is a bad try too.
    const silent = d.open(hex());
    await silent.closed;
    expect(d.log.some((l) => l.includes('shut out'))).toBe(true);
  });

  it('holds its limits on links and bytes', async () => {
    const d = doorWith({ linksPerAddress: 2, links: 3, bytesPerSecond: 50_000 });
    const a = d.open();
    const b = d.open();
    expect(d.door.refuses(d.addr)).toBe(true);
    d.open(hex());
    expect(d.door.links).toBe(3);
    expect(d.door.refuses(hex())).toBe(true);
    a.app.send(JSON.stringify({ t: 'hello', pass: d.pass }));
    await until(() => a.answers.some((m) => m.t === 'welcome'));
    // More than this second's bytes: the link closes.
    b.app.send(JSON.stringify({ t: 'hello', pass: d.pass }));
    await until(() => b.answers.some((m) => m.t === 'welcome'));
    a.app.send(JSON.stringify({ t: 'put', n: 1, to: d.member.peerId, body: await put(d.friend, d.member.peerId, 'mail-big1', 'x'.repeat(60_000)) }));
    await a.closed;
  });

  it('a fuzz run of first frames, puts and takes never crashes it or writes outside its folder', async () => {
    const d = doorWith();
    const valid = JSON.stringify({ t: 'hello', pass: d.pass });
    const goodPut = JSON.stringify({ t: 'put', n: 1, to: d.member.peerId, body: await put(d.friend, d.member.peerId, 'mail-fuzz') });
    const mutate = (text: string): string => {
      const b = Buffer.from(text);
      for (let i = 0; i < 1 + Math.floor(Math.random() * 6); i++) b[Math.floor(Math.random() * b.length)] = Math.floor(Math.random() * 256);
      return b.toString('latin1');
    };
    let crashed = 0;
    const onError = () => crashed++;
    process.on('unhandledRejection', onError);
    try {
      for (let i = 0; i < 400; i++) {
        const c = d.open(hex());
        const first = i % 3 === 0 ? randomBytes(Math.floor(Math.random() * 600)).toString('latin1') : i % 3 === 1 ? mutate(valid) : valid;
        c.app.send(first);
        if (first === valid) for (let k = 0; k < 4; k++) c.app.send(k % 2 ? mutate(goodPut) : JSON.stringify({ t: ['put', 'take', 'done'][k % 3], n: k, to: randomBytes(8).toString('hex'), box: d.friend.peerId, body: { id: randomBytes(4).toString('hex'), junk: mutate(goodPut).slice(0, 200) } }));
        c.app.close();
      }
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      process.off('unhandledRejection', onError);
    }
    expect(crashed).toBe(0);
    // Only its mail folder, under the drop's own root, and every name in it a hash.
    expect(readdirSync(d.root)).toEqual(readdirSync(d.root).filter((n) => n === 'mail'));
    for (const rel of walk(d.root)) expect(rel.split(path.sep).every((part) => part === 'mail' || part === 'in' || part === 'out' || /^[0-9a-f]{32}$/.test(part) || /^\d{15}-[0-9a-f]{24}\.json$/.test(part))).toBe(true);
  });
});

describe('isolation', () => {
  it('starts the drop with its own folder only: sandboxed under systemd on Linux, a plain process elsewhere', () => {
    const home = tmp('factory-home');
    const folder = path.join(home, 'factory', 'drop');
    const self = { command: '/usr/bin/node', args: ['/opt/beluga/cli.js', 'factory', 'drop', folder] };
    // systemd is Linux-only, and its sandbox takes only POSIX paths: a Windows temp folder never gets it.
    if (process.platform !== 'win32') {
      const linux = dropSpawn({ platform: 'linux', folder, self, systemdRun: '/usr/bin/systemd-run', readOnly: ['/opt/beluga'] });
      expect(linux.isolation).toBe('systemd');
      const props = linux.args.filter((_, i) => linux.args[i - 1] === '-p');
      expect(props).toEqual(expect.arrayContaining(['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=tmpfs', `BindPaths=${folder}`, 'PrivateTmp=yes']));
      // Nothing of the factory's home is in its view but its own folder.
      expect(props.filter((p) => p.includes(home))).toEqual([`BindPaths=${folder}`]);
      expect(linux.env).toEqual({ PATH: expect.any(String), HOME: folder });
    }
    const mac = dropSpawn({ platform: 'darwin', folder, self });
    expect(mac).toMatchObject({ isolation: 'process', cwd: folder, env: { PATH: expect.any(String), HOME: folder } });
    expect(Object.keys(mac.env).sort()).toEqual(['HOME', 'PATH']);
  });

  it('runs as its own process at its own address, speaks no API method, and the factory’s own door lets no outside friend in', async () => {
    const net = await crowd();
    const folder = tmp('proc');
    const sup = new DropSupervisor({ folder, self: { command: process.execPath, args: ['--import', pathToFileURL(path.resolve('node_modules/tsx/dist/loader.mjs')).href, path.resolve('src/cli/factory-drop.ts'), folder] }, systemdRun: false, env: { BELUGA_DROP_BOOTSTRAP: JSON.stringify(net.testnet.bootstrap) } });
    const node = new DHT({ bootstrap: net.testnet.bootstrap, host: '127.0.0.1' });
    try {
      const address = await sup.start();
      expect(address).toMatch(/^[0-9a-f]{64}$/);
      expect(await sup.call({ op: 'total' })).toEqual({ items: 0, bytes: 0 });
      const member = generateIdentity();
      sup.setView({ t: 'view', on: true, members: [[member.peerId, member.publicKey]], takeBacks: [] });
      // The app's hello and an API call are not its protocol: the link closes.
      for (const first of [JSON.stringify({ t: 'hello', token: 'x', ipc: 1, kind: 'cli', version: '1', caps: [] }), JSON.stringify({ t: 'call', id: '1', method: 'factory.list', args: [] })]) {
        const stream = node.connect(Buffer.from(address, 'hex'), { keyPair: await deviceKeyPair(randomBytes(32)) });
        const socket = fromStream(stream, { maxBytes: 100_000 });
        socket.on('error', () => undefined);
        const heard: string[] = [];
        socket.on('message', (t: string) => heard.push(t));
        await new Promise<void>((resolve) => {
          socket.once('open', () => socket.send(first));
          socket.once('close', () => resolve());
        });
        expect(heard).toEqual([]);
      }
      // A new address on an admin's word: every outside friend is cut off at once.
      const again = (await sup.call<{ address: string }>({ op: 'rekey' })).address;
      expect(again).not.toBe(address);
    } finally {
      await sup.stop();
      await node.destroy();
      await net.close();
    }
    // The factory's own door: a friend who isn't a member, holding a valid pass, is no member's app.
    const { here } = await factoryWith();
    const outsider = generateIdentity();
    const addr = hex();
    const member = here.members.live()[0]!;
    expect(signedPass(makePass(generateIdentity(), { friend: outsider.peerId, addr, drop: hex(), until: Date.now() + DAY }))).toBeDefined();
    expect(here.port.admit(addr)).toBeUndefined();
    expect(member).toBeDefined();
  }, 60_000);
});

/** A factory with an admin (and `more` members); its drop runs in-process on `core` at `address`. */
async function factoryWith(more: readonly Identity[] = [], drop?: { readonly core: DropCore; readonly address: string }): Promise<{ here: FactoryHere; home: string; admin: Identity }> {
  const home = tmp('home');
  const admin = generateIdentity();
  const here = new FactoryHere({
    home,
    about: () => ({ id: 'f'.repeat(64), name: 'build-box' }) as never,
    node: async () => {
      throw new Error('no network here');
    },
    version: 'test',
    cutOff: () => undefined,
    state: () => ({ projects: [], approvals: [], askers: {} }) as never,
    ...(drop ? { dropPort: () => inProcessDrop(drop.core, () => drop.address) } : {}),
  });
  for (const [i, p] of [admin, ...more].entries()) here.members.join((await meshKeys(p)).card, `member${i}`, i === 0 ? 'admin' : 'member');
  return { here, home, admin };
}

describe('files', () => {
  it('go in pieces, go on after a drop, fail a changed piece, and stay home over the limit; a full box says why', async () => {
    const ata = generateIdentity();
    const out = generateIdentity();
    const [ka, ko] = await Promise.all([meshKeys(ata), meshKeys(out)]);
    const mb = memoryMailboxes();
    let failAt = 2;
    let pieces = 0;
    const flaky: typeof fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { sealed?: string };
      if (body.sealed && failAt-- === 0) throw new Error('the link dropped');
      if (body.sealed) pieces++;
      return mb.fetch(input, init);
    };
    const kept = new Map<string, Buffer>();
    const files = new MailFiles((_from, sha, bytes) => kept.set(sha, bytes));
    const sender = new Mailbox(ka, { url: 'https://m', fetch: flaky }, { cardOf: (p) => (p === out.peerId ? ko.card : undefined), deliver: () => undefined });
    const seen: Piece[] = [];
    const receiver = new Mailbox(ko, { url: 'https://m', fetch: mb.fetch }, { cardOf: (p) => (p === ata.peerId ? ka.card : undefined), deliver: (from, _t, p) => (isPiece(p) ? (seen.push(p), files.piece(from, p)) : undefined) });

    const photo = randomBytes(1_000_000);
    const first = await sender.postFile(out.peerId, photo);
    expect(first.ok).toBe(false);
    expect(sender.filesPartWay()).toBe(1);
    const second = await sender.postFile(out.peerId, photo);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    // Three pieces, each put once: the second try went on where the first stopped.
    expect(second.file.of).toBe(3);
    expect(pieces).toBe(3);
    await receiver.check();
    files.file(ata.peerId, second.file);
    expect(kept.get(second.file.sha)?.equals(photo)).toBe(true);

    // A changed piece fails: nothing is kept.
    const notes: string[] = [];
    const strict = new MailFiles((_f, sha, bytes) => kept.set(`x${sha}`, bytes), (l) => notes.push(l));
    const changed = seen.map((p, i) => (i === 1 ? { ...p, d: Buffer.from(Buffer.from(p.d, 'base64').map((b, j) => (j === 3 ? b ^ 1 : b))).toString('base64') } : p));
    strict.file(ata.peerId, second.file);
    for (const p of changed) strict.piece(ata.peerId, p);
    expect(kept.has(`x${second.file.sha}`)).toBe(false);
    expect(notes.length).toBe(1);

    // Over the limit: not mailed.
    const huge = await sender.postFile(out.peerId, Buffer.alloc(MAX_MAIL_FILE + 1));
    expect(huge).toMatchObject({ ok: false });

    // A full box refuses with why.
    const d = doorWith({ boxBytes: 100 });
    const full = await d.core.friendPut(d.pass, d.addr, d.member.peerId, await put(d.friend, d.member.peerId, 'mail-full', 'y'.repeat(200)));
    expect(full.status).toBe(507);
    expect(String(full.body.error)).toMatch(/full/);
  }, 60_000);
});

describe('what is kept and shown', () => {
  it('keeps no sender’s id or address in names or the log; admins see one total, a member only their own box', async () => {
    const mia = generateIdentity();
    const log: string[] = [];
    const dropRoot = tmp('kept');
    const core = new DropCore(path.join(dropRoot, 'mail'), { log: (l) => log.push(l) });
    const address = hex();
    const { here, admin } = await factoryWith([mia], { core, address });
    await here.setDropOn(true);
    await here.setKeepMail(true, mia.peerId);
    const friend = generateIdentity();
    const addr = hex();
    const pass = makePass(mia, { friend: friend.peerId, addr, drop: address, until: Date.now() + DAY });
    for (let i = 0; i < 3; i++) expect((await core.friendPut(pass, addr, mia.peerId, await put(friend, mia.peerId, `mail-f${i}000`))).status).toBe(200);
    expect((await here.drop.call(mia.peerId, '', friend.peerId, await put(mia, friend.peerId, 'mail-m0000'))).status).toBe(200);
    const fcard = await meshKeys(friend);
    const names = walk(dropRoot);
    expect(names.length).toBeGreaterThan(4);
    for (const n of [...names, ...log]) for (const s of [friend.peerId, mia.peerId, fcard.card.address, fcard.card.box, addr, friend.publicKey]) expect(n.includes(s)).toBe(false);

    // The admin (the factory's own terminal) sees one total for all mail and nothing per member.
    const adminView = here.view();
    expect(adminView.mail?.items).toBe(4);
    expect(adminView.drop?.use).toBeUndefined();
    expect(JSON.stringify(adminView.members)).not.toMatch(/items|bytes/);
    // Mia sees her own box's use; the admin as a member sees none of hers.
    const miaView = runAsAsker({ kind: 'member', id: mia.peerId, name: 'mia' } as never, () => here.view());
    expect(miaView.drop).toMatchObject({ mine: true, use: { items: 4 } });
    expect(miaView.mail).toBeUndefined();
    const adminAsMember = runAsAsker({ kind: 'member', id: admin.peerId, name: 'admin' } as never, () => here.view());
    expect(adminAsMember.drop?.use).toBeUndefined();
  });
});

describe('a member and a friend who isn’t one, never online together', () => {
  let net: Crowd | undefined;
  let node: DHT | undefined;
  afterEach(async () => {
    await node?.destroy();
    node = undefined;
    await net?.close();
    net = undefined;
  });

  it('a message with a photo waits in the member’s box, the reply waits too, and the admins’ switch turns it all off', async () => {
    net = await crowd();
    node = new DHT({ bootstrap: net.testnet.bootstrap, host: '127.0.0.1' });
    // The drop: its own key, its own listener on the network.
    const dropKeys = await deviceKeyPair(randomBytes(32));
    const address = dropKeys.publicKey.toString('hex');
    const core = new DropCore(tmp('drop-mail'));
    const door = new DropDoor(core);
    const server = node.createServer({ firewall: (remote: Buffer) => door.refuses(remote.toString('hex')) }, (stream) => door.accept(fromStream(stream, { maxBytes: 1_100_000, open: true }), stream.remotePublicKey.toString('hex')));
    await server.listen(dropKeys);

    const mailbox = { url: '', afterMs: 0, checkMs: 60_000 };
    const ata = await net.add('ata', { mailbox });
    const out = await net.add('out', { mailbox });
    const { here } = await factoryWith([ata.identity], { core, address });
    await here.setDropOn(true);
    await here.setKeepMail(true, ata.identity.peerId);
    const members = () => here.members.live().map((m) => m.peerId);
    const mine = () => here.drop.mine(ata.identity.peerId);
    const overLink = async () => {
      const [app, factory] = socketPair();
      factory.once('message', (first: string) => here.mail.serve(factory, ata.identity.peerId, first));
      return app;
    };
    const ataRoutes = () => [factoryRoute({ members, open: overLink }), factoryRoute({ members, open: overLink, drop: mine })];
    const wire = (p: typeof ata) => {
      if (p === ata) {
        p.mesh.setMailRoutes(ataRoutes);
        p.mesh.setDropHosts(() => [{ drop: address, on: mine(), members: members() }]);
      }
      const files = p === ata ? ataFiles : outFiles;
      p.mesh.setMailFiles({ read: async (sha) => files.get(sha), keep: (_f, sha, bytes) => void files.set(sha, bytes) });
    };
    const ataFiles = new Map<string, Buffer>();
    const outFiles = new Map<string, Buffer>();
    wire(ata);
    wire(out);
    await befriend(ata, out);
    // Out's Beluga got a pass to ata's box, over their link.
    await settle(() => out.mesh.dropPasses().length === 1);

    await out.stop();
    await settle(() => ata.friend(out.identity.peerId)?.online === false);
    const photo = randomBytes(500_000);
    const sha = (await import('node:crypto')).createHash('sha256').update(photo).digest('hex');
    ataFiles.set(sha, photo);
    ata.mesh.sendDm(out.identity.peerId, 'A photo from the beach', { files: [{ sha, name: 'beach.jpg', size: photo.length, image: true }] });
    await ata.mesh.leaving();
    expect(core.total().items).toBeGreaterThanOrEqual(3);
    await ata.stop();

    // Out comes back while ata is away: the message and the photo are there.
    await out.start();
    wire(out);
    await settle(() => out.seen.some((m) => m.text === 'A photo from the beach'));
    await settle(() => outFiles.get(sha)?.equals(photo));
    // Out answers; it waits in ata's box.
    out.mesh.sendDm(ata.identity.peerId, 'Lovely!');
    await out.mesh.leaving();
    await out.stop();
    await ata.start();
    wire(ata);
    await settle(() => ata.seen.some((m) => m.text === 'Lovely!'));

    // The admins' switch off: nothing of it is reachable.
    await here.setDropOn(false);
    await out.start();
    wire(out);
    expect(door.refuses(randomBytes(32).toString('hex'))).toBe(true);
    expect(await out.mesh.mail(ata.identity.peerId, 'dm', { t: 'dm', id: 'after-the-switch', text: 'hi', ts: Date.now() })).toBe(false);
    expect((await here.drop.call(ata.identity.peerId, '', out.identity.peerId, await put(ata.identity, out.identity.peerId, 'mail-off00'))).status).toBe(403);
    await server.close();
  }, 120_000);
});

describe('taking passes back', () => {
  it('a member’s signed list reaches the drop through the factory, and the pass stops at once', async () => {
    const mia = generateIdentity();
    const core = new DropCore(tmp('tb'));
    const address = hex();
    const { here } = await factoryWith([mia], { core, address });
    await here.setDropOn(true);
    await here.setKeepMail(true, mia.peerId);
    const friend = generateIdentity();
    const addr = hex();
    const pass: DropPass = makePass(mia, { friend: friend.peerId, addr, drop: address, until: Date.now() + DAY });
    expect(core.opens(pass, addr)).toBe(true);
    // A list dated in the future is refused (it would hide every later one).
    expect(here.drop.takeBack(mia.peerId, makeTakeBack(mia, ['0'.repeat(32)], Date.now() + 3_600_000))).toBe(false);
    // Someone else's list for mia is refused; hers is kept.
    expect(here.drop.takeBack(mia.peerId, makeTakeBack(generateIdentity(), [passId(pass)]))).toBe(false);
    expect(here.drop.takeBack(mia.peerId, makeTakeBack(mia, [passId(pass)]))).toBe(true);
    expect(core.opens(pass, addr)).toBe(false);
    // Removing mia deletes her box.
    await core.friendPut(makePass(mia, { friend: friend.peerId, addr, drop: address, until: Date.now() + 2 * DAY }), addr, mia.peerId, await put(friend, mia.peerId, 'mail-gone0'));
    here.remove(mia.peerId);
    await new Promise((r) => setTimeout(r, 50));
    expect(core.usage(mia.peerId).items).toBe(0);
    // Her take-backs stay: coming back doesn't bring the old pass back to life.
    here.members.join((await meshKeys(mia)).card, 'mia', 'member');
    await here.setKeepMail(true, mia.peerId);
    expect(core.opens(pass, addr)).toBe(false);
  });
});
