import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TeamBoardSync } from '../src/core/team/board-sync.js';
import { type FactoryMailbox, factoryRoute } from '../src/factory/mailbox.js';
import { FactoryHere } from '../src/factory/service.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';
import { MAIL_LABEL, sha256Hex } from '../src/net/mailbox/handler.js';
import { readJson } from '../src/net/mesh/files.js';
import { meshKeys, signText } from '../src/net/mesh/keys.js';
import type { MailRoute } from '../src/net/mesh/mailbox.js';
import type { MessageSocket } from '../src/net/transport.js';
import { type Crowd, befriend, crowd, settle } from './mesh/helpers.js';
import { type PartsFor, type TeamMac, personOf, teamMac } from './team/helpers.js';

/** BLG-1561: the factory keeps sealed mail for its members, and only for them. */

const tmp = (name: string): string => mkdtempSync(path.join(os.tmpdir(), `beluga-factory-mail-${name}-`));

/** Every file and folder name under `dir`. */
function names(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    out.push(n);
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) out.push(...names(p));
  }
  return out;
}

/** Two ends of an in-memory link (a member's app and the factory). */
function socketPair(): [MessageSocket, MessageSocket] {
  const make = (): MessageSocket & { other?: MessageSocket & EventEmitter; open: boolean } => {
    const s = new EventEmitter() as MessageSocket & EventEmitter & { other?: MessageSocket & EventEmitter; open: boolean };
    s.open = true;
    Object.defineProperty(s, 'isOpen', { get: () => s.open });
    s.send = (text: string) => {
      if (!s.open) return;
      setImmediate(() => s.other?.emit('message', text));
    };
    s.close = () => {
      if (!s.open) return;
      s.open = false;
      const o = s.other as unknown as { open: boolean } | undefined;
      if (o) o.open = false;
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

/** A member's way to the factory: each request on a fresh link of theirs, which the factory serves as theirs. */
const routeTo = (mail: FactoryMailbox, me: string, members: () => readonly string[]): MailRoute =>
  factoryRoute({
    members,
    open: async () => {
      const [app, factory] = socketPair();
      factory.once('message', (first) => mail.serve(factory, me, first));
      return app;
    },
  });

async function factoryWith(...people: Identity[]): Promise<{ here: FactoryHere; home: string; log: string[] }> {
  const home = tmp('home');
  const log: string[] = [];
  const here = new FactoryHere({
    home,
    about: () => ({ id: 'f'.repeat(64), name: 'build-box' }) as never,
    node: async () => {
      throw new Error('no network here');
    },
    version: 'test',
    cutOff: () => undefined,
    state: () => ({ projects: [], approvals: [], askers: {} }) as never,
    log: (line) => log.push(line),
  });
  for (const [i, p] of people.entries()) here.members.join((await meshKeys(p)).card, `member${i}`, i === 0 ? 'admin' : 'member');
  return { here, home, log };
}

const put = async (from: Identity, to: string, id: string, sealed = `{"sealed":"${id}"}`) => ({ id, from: from.peerId, key: from.publicKey, sealed, sig: signText(from, MAIL_LABEL, `put:${to}:${id}:${await sha256Hex(sealed)}`) });
const take = (who: Identity, box = who.peerId) => {
  const at = Date.now();
  return { key: who.publicKey, at, sig: signText(who, MAIL_LABEL, `take:${box}:${at}`) };
};
const done = (who: Identity, ids: string[]) => {
  const at = Date.now();
  return { key: who.publicKey, at, ids, sig: signText(who, MAIL_LABEL, `done:${who.peerId}:${at}:${ids.join(',')}`) };
};

describe('the factory’s mailbox', () => {
  it('keeps mail from a member for a member, and refuses everyone else', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const out = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    const mail = here.mail;

    // A non-member can't leave mail, nor can a member leave mail for someone who isn't one.
    expect((await mail.handle(out.peerId, '', kay.peerId, await put(out, kay.peerId, 'mail-out1'))).status).toBe(403);
    expect((await mail.handle(ata.peerId, '', out.peerId, await put(ata, out.peerId, 'mail-out2'))).status).toBe(403);
    // A member can't leave mail signed as someone else, and a bad signature is refused.
    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(out, kay.peerId, 'mail-out3'))).status).toBe(403);
    const forged = { ...(await put(ata, kay.peerId, 'mail-bad1')), sealed: '{"changed":1}' };
    expect((await mail.handle(ata.peerId, '', kay.peerId, forged)).status).toBe(403);
    expect(mail.total().items).toBe(0);

    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0001'))).status).toBe(200);
    // The same mail twice is kept once.
    expect((await mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0001'))).body.kept).toBe(true);
    expect(mail.total()).toEqual({ items: 1, bytes: '{"sealed":"mail-0001"}'.length });

    // Only kay takes or clears kay's mail: not ata over ata's link, not ata with kay's box named.
    expect((await mail.handle(ata.peerId, 'take', kay.peerId, take(ata, kay.peerId))).status).toBe(403);
    expect((await mail.handle(kay.peerId, 'take', kay.peerId, take(ata, kay.peerId))).status).toBe(403);
    expect((await mail.handle(ata.peerId, 'done', kay.peerId, done(ata, ['mail-0001']))).status).toBe(403);
    expect(mail.total().items).toBe(1);
    const got = await mail.handle(kay.peerId, 'take', kay.peerId, take(kay));
    expect((got.body.mail as Array<{ id: string }>).map((m) => m.id)).toEqual(['mail-0001']);
    expect((await mail.handle(kay.peerId, 'done', kay.peerId, done(kay, ['mail-0001']))).status).toBe(200);
    expect(mail.total().items).toBe(0);
  });

  it('deletes a removed member’s mail', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    await here.mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, 'mail-0002'));
    await here.mail.handle(kay.peerId, '', ata.peerId, await put(kay, ata.peerId, 'mail-0003'));
    expect(here.mail.total().items).toBe(2);
    // The factory's own terminal (an admin) removes kay: kay's box is gone, ata's stays.
    here.remove(kay.peerId);
    expect(here.mail.total().items).toBe(1);
    expect((await here.mail.handle(kay.peerId, 'take', kay.peerId, take(kay))).status).toBe(403);
    expect(((await here.mail.handle(ata.peerId, 'take', ata.peerId, take(ata))).body.mail as unknown[]).length).toBe(1);
  });

  it('keeps no sender’s id or address in its names or its log, and shows admins one total only', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const lin = generateIdentity();
    const { here, home, log } = await factoryWith(ata, kay, lin);
    const cards = await Promise.all([ata, kay, lin].map(async (p) => (await meshKeys(p)).card));
    for (let i = 0; i < 3; i++) await here.mail.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, `mail-a${i}000`));
    await here.mail.handle(lin.peerId, '', kay.peerId, await put(lin, kay.peerId, 'mail-l0000'));
    await here.mail.handle(kay.peerId, '', lin.peerId, await put(kay, lin.peerId, 'mail-k0000'));
    await here.mail.handle(ata.peerId, '', 'x'.repeat(32), await put(ata, 'x'.repeat(32), 'mail-x0000'));

    const kept = names(path.join(home, 'factory', 'mail'));
    expect(kept.length).toBeGreaterThan(5);
    const secrets = cards.flatMap((c) => [c.peerId, c.address, c.box, c.publicKey]);
    for (const n of [...kept, ...log]) for (const s of secrets) expect(n.includes(s)).toBe(false);
    // Neither the mail ids.
    for (const n of kept) expect(n).not.toMatch(/mail-/);
    expect(log.length).toBeGreaterThan(0);

    // An admin's view: one total for all mail, nothing about mail on any member.
    const view = here.view();
    expect(view.mail).toEqual({ items: 5, bytes: here.mail.total().bytes });
    for (const m of view.members) expect(Object.keys(m).some((k) => /mail|box/i.test(k))).toBe(false);
    const text = JSON.stringify(view);
    for (const peer of [ata, kay, lin]) expect(text).not.toContain(`${peer.peerId}","items`);
  });

  it('caps a box: its oldest mail goes first', async () => {
    const ata = generateIdentity();
    const kay = generateIdentity();
    const { here } = await factoryWith(ata, kay);
    const capped = new (here.mail.constructor as typeof FactoryMailbox)({ dir: tmp('cap'), isMember: () => true, boxMaxBytes: 100 });
    for (let i = 0; i < 5; i++) await capped.handle(ata.peerId, '', kay.peerId, await put(ata, kay.peerId, `mail-c${i}000`, `{"s":"${'x'.repeat(30)}${i}"}`));
    const got = await capped.handle(kay.peerId, 'take', kay.peerId, take(kay));
    expect((got.body.mail as Array<{ id: string }>).map((m) => m.id)).toEqual(['mail-c3000', 'mail-c4000']);
  });
});

describe('members never online together, through the factory', () => {
  let net: Crowd | undefined;
  const macs: TeamMac[] = [];
  afterEach(async () => {
    for (const m of macs.splice(0)) await m.close();
    await net?.close();
    net = undefined;
  });

  const withSync: PartsFor = ({ team, board, dir }) => [new TeamBoardSync(team, { board, live: () => false, dir })];

  it('a message and a board change from ata reach kay after both were off, once, and the factory reads neither', async () => {
    net = await crowd();
    let factory: Awaited<ReturnType<typeof factoryWith>> | undefined;
    const members = () => factory?.here.members.live().map((m) => m.peerId) ?? [];
    const route = (me: () => string): MailRoute => ({ name: 'factory', serves: (to) => members().includes(to), call: (box, action, body) => routeTo(factory!.here.mail, me(), members).call(box, action, body) });
    // No HTTP mailbox: the factory is the only one, reached over each member's own link to it.
    const mailbox = { url: '', afterMs: 0, checkMs: 60_000 };
    const ata = await teamMac(net, 'ata', [{ id: 'pa', name: 'api', repo: 'acme/api' }], withSync, { mailbox, mailRoutes: () => [route(() => ata.id)] });
    const kay = await teamMac(net, 'kay', [{ id: 'pk', name: 'api', repo: 'acme/api' }], withSync, { mailbox, mailRoutes: () => [route(() => kay.id)] });
    macs.push(ata, kay);
    factory = await factoryWith(ata.person.identity, kay.person.identity);
    const { here, home } = factory;
    const t = ata.board.create({ projectId: 'pa', title: 'Shared' }, personOf(ata));
    await befriend(ata.person, kay.person);
    await settle(() => ata.store.getState().team.offers.find((o) => o.peerId === kay.id) && kay.store.getState().team.offers.find((o) => o.peerId === ata.id));
    ata.team.answer(kay.id, 'pa', true);
    await settle(() => kay.store.getState().team.offers.find((o) => o.peerId === ata.id && o.state === 'invited'));
    kay.team.answer(ata.id, 'pk', true);
    await settle(() => kay.board.get(t.id));

    // Kay goes off; ata writes and changes the task; ata quits (what waits goes to the factory), then kay comes back.
    await kay.stop();
    await settle(() => ata.person.friend(kay.id)?.online === false);
    const sent = ata.person.mesh.sendDm(kay.id, 'Left for you at the factory');
    ata.board.update(t.id, { title: 'Changed while kay was away' }, personOf(ata));
    ata.team.courier.flush();
    await ata.person.mesh.leaving();
    expect(here.mail.total().items).toBeGreaterThanOrEqual(2);
    // What the factory keeps is sealed: neither the text nor the title is in it.
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? walk(path.join(dir, n)) : [readFileSync(path.join(dir, n), 'utf8')]));
    const kept = walk(path.join(home, 'factory', 'mail'));
    expect(kept.length).toBeGreaterThanOrEqual(2);
    for (const text of kept) {
      expect(text).not.toContain('Left for you at the factory');
      expect(text).not.toContain('Changed while kay was away');
    }
    await ata.stop();

    await kay.start();
    await settle(() => kay.board.get(t.id)?.title === 'Changed while kay was away');
    await settle(() => kay.person.seen.some((m) => m.id === sent.id));
    // Kay's receipts wait at the factory for ata; ata comes back, takes them, and links to kay too.
    await ata.start();
    await settle(() => !ata.team.courier.pending(kay.id, (m) => m.k === 'ops'));
    await settle(() => ata.person.friend(kay.id)?.online);
    // Kay's receipt for the message came by the factory too: it's off ata's outbox.
    const outbox = () => (readJson(path.join(ata.person.dir, 'outbox.json')) as Array<{ id: string }> | undefined) ?? [];
    await settle(() => !outbox().some((o) => o.id === sent.id));
    // The same message again by the factory, now that the two are linked: kay has it once.
    expect(await ata.person.mesh.mail(kay.id, 'dm', { t: 'dm', id: sent.id, text: sent.text, ts: sent.ts })).toBe(true);
    await kay.person.mesh.checkMail();
    await new Promise((r) => setTimeout(r, 500));
    expect(kay.person.seen.filter((m) => m.id === sent.id).length).toBe(1);
    expect(kay.person.seen.filter((m) => m.text === 'Left for you at the factory').length).toBe(1);
  }, 120_000);
});
