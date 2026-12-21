import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type { NoiseSocket } from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { copySheetWords } from '../packages/mac/src/machines/copy-sheet-model.js';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { chooseCopy, type ComputersLink, listComputers } from '../src/cli/computers.js';
import { checkCopy, copyViewOf, startUnlessCopied } from '../src/machines/copy-check.js';
import { makeItMine, startFresh } from '../src/machines/copy-choice.js';
import { IDENTITY_FILE, identitiesAtStart } from '../src/machines/identity-load.js';
import { Machines } from '../src/machines/machines.js';
import { type Identity, generateIdentity, loadIdentity, saveIdentity } from '../src/net/crypto.js';
import { fromStream } from '../src/net/transport.js';

/** A copied Beluga asks once: Make It One of My Devices, or Start Fresh (BLG-1339). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-copy-choice-'));
  dirs.push(d);
  return d;
};

const MARK_STUDIO = 'a'.repeat(32);
const MARK_AIR = 'b'.repeat(32);

function open(dir: string, name: string, address: string, identity: Identity): Machines {
  return new Machines({ dir, identity, devices: new DeviceBook(path.join(dir, 'devices.json')), node: () => Promise.reject(new Error('no network')), address: () => address, relayUrl: () => undefined, name: () => name, version: '0.0.0-test', platform: 'macos', removePhone: () => undefined });
}

/** Your Studio as it is: your identity, an app of your set with a computer, your friends, made on its own hardware. */
function studio() {
  const you = generateIdentity();
  const dir = tmp();
  saveIdentity(path.join(dir, IDENTITY_FILE), you);
  const machines = open(dir, 'Studio', 'a1'.repeat(32), you);
  machines.set.appCert('Studio', 'macos');
  const k = deviceKeys(newSeed());
  const box = machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'build-box', platform: 'linux', role: 'computer' });
  machines.set.add(box);
  machines.book.add({ cert: box, address: 'b2'.repeat(32), relays: [], name: 'build-box', pairedAt: 1 });
  writeFileSync(path.join(dir, 'friends.json'), JSON.stringify({ friends: ['mia'] }));
  mkdirSync(path.join(dir, 'dms'));
  writeFileSync(path.join(dir, 'dms', 'mia.jsonl'), '{"text":"hi"}\n');
  checkCopy(dir, MARK_STUDIO);
  return { you, dir, machines };
}

/** The copy on the Air, held offline at start as core.ts holds it. */
function heldCopy(from: string) {
  const dir = tmp();
  cpSync(from, dir, { recursive: true });
  const session = {};
  const said: string[] = [];
  let online = 0;
  let reloaded = 0;
  const held = startUnlessCopied({ session, dir, mark: MARK_AIR, from: 'Studio', gate: () => undefined, online: () => void online++, say: (w) => void said.push(w), reload: () => void reloaded++ }).copied;
  return { dir, session, said, held, online: () => online, reloaded: () => reloaded };
}

/** One sync from `from` into `to` (its firewall's admit, then accept), over memory. */
async function syncOnce(from: Machines, to: Machines, toId: string): Promise<void> {
  const ab = new PassThrough();
  const ba = new PassThrough();
  (from as unknown as { openLink: Machines['openLink'] }).openLink = async (_r, keyPair = from.keys.link as never) => {
    const cert = to.admit(Buffer.from(keyPair.publicKey).toString('hex'));
    if (!cert) throw new Error('refused');
    to.accept(Duplex.from({ readable: ab, writable: ba } as never) as unknown as NoiseSocket, cert);
    const socket = fromStream(Duplex.from({ readable: ba, writable: ab } as never), { maxBytes: 8 * 1024 * 1024, open: true, compress: true });
    socket.on('error', () => undefined);
    return socket;
  };
  expect(await from.syncWith(from.book.get(toId)!)).toBe(true);
}

describe('Make It One of My Devices', () => {
  it('ends with the copy and the Mac it came from listing each other', async () => {
    const s = studio();
    const copy = heldCopy(s.dir);
    expect(copy.held).toBe(true);
    expect(copyViewOf(copy.session)).toMatchObject({ copied: true, from: 'Studio' });
    expect(copy.online()).toBe(0);

    const done = await makeItMine(copy.session, copy.dir, { name: 'Air', platform: 'macos', mark: MARK_AIR });
    expect(done.copied).toBe(false);
    expect(done.next).toMatchObject({ name: 'Studio' });
    // No longer a copy: this hardware is written down, your identity is read again, and what was held starts.
    expect(copyViewOf(copy.session).copied).toBe(false);
    expect(checkCopy(copy.dir, MARK_AIR).copied).toBe(false);
    expect(copy.reloaded()).toBe(1);
    expect(copy.online()).toBe(1);

    // The copy's daemon starts with its own keys, and lists the Studio and the computer.
    const air = open(copy.dir, 'Air', 'c3'.repeat(32), identitiesAtStart(copy.dir, () => undefined).local);
    const studioId = deviceId(s.machines.set.self()!);
    expect(deviceId(air.set.self()!)).toBe(done.device);
    expect(done.device).not.toBe(studioId);
    expect(air.list().map((m) => m.name).sort()).toEqual(['Studio', 'build-box']);
    // One sync, and the Studio lists the Air.
    await syncOnce(air, s.machines, studioId);
    expect(s.machines.list().map((m) => m.name).sort()).toEqual(['Air', 'build-box']);
  });

  it('asks nothing of an install that isn’t a copy', async () => {
    const s = studio();
    expect(await makeItMine({}, s.dir, { name: 'Studio', platform: 'macos', mark: MARK_STUDIO })).toEqual({ copied: false });
  });
});

describe('Start Fresh', () => {
  it('keeps the copied account aside, not deleted, and starts as someone new', () => {
    const s = studio();
    const copy = heldCopy(s.dir);
    const done = startFresh(copy.session, copy.dir, { name: 'Air', platform: 'macos', mark: MARK_AIR, now: () => Date.UTC(2026, 11, 15, 12, 0, 0) });
    expect(done).toMatchObject({ copied: false, keptIn: path.join(copy.dir, 'copied-account-2026-12-15-12-00-00') });
    const kept = readdirSync(done.keptIn!);
    for (const name of [IDENTITY_FILE, 'device-key.json', 'device-set.json', 'machines.json', 'friends.json', 'dms']) expect(kept).toContain(name);
    expect(loadIdentity(path.join(done.keptIn!, IDENTITY_FILE)).peerId).toBe(s.you.peerId);
    // Someone new here: a new identity, none of the copied devices or friends.
    expect(loadIdentity(path.join(copy.dir, IDENTITY_FILE)).peerId).not.toBe(s.you.peerId);
    for (const name of ['device-set.json', 'machines.json', 'friends.json', 'dms']) expect(existsSync(path.join(copy.dir, name))).toBe(false);
    expect(checkCopy(copy.dir, MARK_AIR).copied).toBe(false);
    expect(copy.online()).toBe(1);
    expect(copy.reloaded()).toBe(1);
  });
});

describe('the sheet and the CLI say the same', () => {
  it('the sheet says where it was copied from, and what each choice does', () => {
    const w = copySheetWords({ from: 'Studio' }, 'This Mac');
    expect(w.title).toBe('This Beluga was copied from Studio');
    expect(w.what).toMatch(/never a second you/);
    expect(w.mine).toMatch(/its own key and address/);
    expect(w.fresh).toMatch(/kept aside in ~\/\.beluga, not deleted/);
    expect(copySheetWords({}, 'This Mac').title).toBe('This Beluga was copied from another computer');
  });

  it('`beluga computers` says it is a copy and offers the same two choices; each choice says what it did', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } as never;
    let copied = true;
    const link = {
      copy: async () => ({ copied, from: 'Studio' }),
      makeMine: async () => ((copied = false), { copied: false, device: 'abc', next: { id: '0123456789abcdef', name: 'Studio' } }),
      startFresh: async () => ((copied = false), { copied: false, keptIn: '/Users/k/.beluga/copied-account-x' }),
      list: async () => [],
      devices: async () => [],
    } as unknown as ComputersLink;
    expect(await listComputers(link, io)).toBe(0);
    const said = out.join('');
    expect(said).toMatch(/copied from Studio/);
    expect(said).toContain('beluga computers make-mine');
    expect(said).toContain('beluga computers start-fresh');
    expect(await chooseCopy(link, 'make-mine', io)).toBe(0);
    expect(out.at(-1)).toMatch(/Studio/);
    // Not a copy any more: nothing to choose.
    expect(await chooseCopy(link, 'start-fresh', io)).toBe(1);
    expect(err.at(-1)).toMatch(/isn’t a copy/);
  });
});
