import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hex } from '../src/companion/device-crypto.js';
import { loadDeviceKeys } from '../src/machines/device-key.js';
import { IDENTITY_FILE, STANDBY_IDENTITY } from '../src/machines/identity-load.js';
import { dropLeaseLeftovers, netStart } from '../src/machines/net-start.js';
import { type Identity, generateIdentity, saveIdentity } from '../src/net/crypto.js';

/** Every computer of an account runs the friends network itself (BLG-1486): which key, which computer, from the files of before. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const you = generateIdentity();

/** A ~/.beluga of one of your computers: its device set pins your account, and says what this computer is. */
function home(role: 'app' | 'computer', files: { identity?: Identity; standby?: Identity }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-net-start-'));
  dirs.push(dir);
  const self = { device: 'ab'.repeat(32), role, ...(role === 'app' ? { peer: true } : {}) };
  writeFileSync(path.join(dir, 'device-set.json'), JSON.stringify({ v: 1, owner: { peerId: you.peerId, key: you.publicKey }, self, forgotten: [] }));
  if (files.identity) saveIdentity(path.join(dir, IDENTITY_FILE), files.identity);
  if (files.standby) saveIdentity(path.join(dir, STANDBY_IDENTITY), files.standby);
  return dir;
}

const start = (dir: string, local: Identity, standbyComputers: readonly string[] = []) => netStart(dir, { local, screen: () => true, standbyComputers });
const deviceOf = (dir: string): string => hex(loadDeviceKeys(path.join(dir, 'device-key.json')).device.publicKey);

describe('going on the network as one of your computers', () => {
  it('starts with the account key on the computer that held it and on one that only keeps a copy, never with a key of its own', () => {
    // The computer that held your network before: identity.json is the account's.
    const holder = home('app', { identity: you });
    const a = start(holder, you);
    expect('why' in a ? a.why : a.identity.peerId).toBe(you.peerId);
    if ('why' in a) return;
    expect(a.device).toMatchObject({ dev: deviceOf(holder), app: true });

    // A computer that wasn't the holder: identity.json is a stand-in key of its own, the account's copy beside it.
    const standIn = generateIdentity();
    const peer = home('app', { identity: standIn, standby: you });
    const b = start(peer, standIn);
    expect('why' in b ? b.why : b.identity.peerId).toBe(you.peerId);
    if ('why' in b) return;
    // Its own address: another device seed.
    expect(b.device.dev).not.toBe(a.device.dev);

    // Only the stand-in key: it stays off rather than going online as someone new.
    const bare = home('app', { identity: standIn });
    expect(start(bare, standIn)).toMatchObject({ why: expect.any(String) });
  });

  it('puts a computer without the app on only when you let it, behind your computers with the app', () => {
    const own = generateIdentity();
    const box = home('computer', { identity: own, standby: you });
    expect(start(box, own)).toMatchObject({ why: expect.any(String) });
    const allowed = start(box, own, [deviceOf(box).slice(0, 16)]);
    expect('why' in allowed ? allowed.why : allowed.device.app).toBe(false);
    expect('why' in allowed ? undefined : allowed.identity.peerId).toBe(you.peerId);
  });

  it('clears what only the lease and handovers used, and never a key', () => {
    const dir = home('app', { identity: generateIdentity(), standby: you });
    writeFileSync(path.join(dir, 'always-on.json'), JSON.stringify({ v: 1, at: 'here', since: 1 }));
    writeFileSync(path.join(dir, 'standin-settings.json'), '{}');
    mkdirSync(path.join(dir, 'always-on-standby', 'stage'), { recursive: true });
    dropLeaseLeftovers(dir);
    expect(existsSync(path.join(dir, 'always-on.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'standin-settings.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'always-on-standby'))).toBe(false);
    expect(existsSync(path.join(dir, IDENTITY_FILE))).toBe(true);
    expect(existsSync(path.join(dir, STANDBY_IDENTITY))).toBe(true);
  });
});
