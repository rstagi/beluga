import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type { NoiseSocket } from 'hyperdht';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { EnvSync, type EnvFrame } from '../src/machines/env-sync.js';
import { Machines } from '../src/machines/machines.js';
import { SettingsSync, type SettingsSync as SettingsSyncT } from '../src/machines/sync.js';
import { generateIdentity } from '../src/net/crypto.js';
import { fromStream } from '../src/net/transport.js';

/** Your devices keep the same .env files and variables, with no ask (BLG-1418). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-env-sync-'));
  dirs.push(d);
  return d;
};

const SECRET = 'sk-live-do-not-log-me';

/** One device: its ~/.beluga, one project "shop" (no origin), and its EnvSync. */
function device(name: string, opts: { on?: () => boolean } = {}) {
  const home = tmp();
  const root = path.join(tmp(), 'shop');
  mkdirSync(root);
  const logs: string[] = [];
  const env = new EnvSync({
    file: path.join(home, 'env-sync.json'),
    replaced: path.join(home, 'env-replaced'),
    home,
    projects: () => [{ name: 'shop', root }],
    on: opts.on ?? (() => true),
    origin: async () => undefined,
    log: (l) => logs.push(l),
  });
  env.start(() => ({ id: name.toLowerCase(), name }));
  return { name, home, root, env, logs };
}
type Device = ReturnType<typeof device>;

/** `from` tells `to` what it has, and `to` answers (as one device-set sync does). */
async function sync(from: Device, to: Device): Promise<void> {
  const ask = await from.env.frame({ id: to.name.toLowerCase() });
  await to.env.merge({ id: from.name.toLowerCase(), name: from.name }, ask);
  const answer = await to.env.frame({ id: from.name.toLowerCase() });
  await from.env.merge({ id: to.name.toLowerCase(), name: to.name }, answer);
}

describe('env files between your devices with the app', () => {
  it('a .env made on one device appears on the other, 0600, and a change goes back the other way', async () => {
    const studio = device('Studio');
    const pc = device('PC');
    writeFileSync(path.join(studio.root, '.env'), `API_KEY=${SECRET}\n`);
    mkdirSync(path.join(studio.root, 'apps', 'web'), { recursive: true });
    writeFileSync(path.join(studio.root, 'apps', 'web', '.env.local'), 'PORT=3000\n');
    await sync(studio, pc);
    expect(readFileSync(path.join(pc.root, '.env'), 'utf8')).toBe(`API_KEY=${SECRET}\n`);
    expect(readFileSync(path.join(pc.root, 'apps', 'web', '.env.local'), 'utf8')).toBe('PORT=3000\n');
    // Windows has no POSIX file modes.
    if (process.platform !== 'win32') expect(statSync(path.join(pc.root, '.env')).mode & 0o777).toBe(0o600);

    // Changed on the PC: the Studio takes it, and keeps a copy of what it replaced.
    await new Promise((r) => setTimeout(r, 5));
    writeFileSync(path.join(pc.root, '.env'), 'API_KEY=rotated\n');
    await pc.env.refresh(true);
    await sync(pc, studio);
    expect(readFileSync(path.join(studio.root, '.env'), 'utf8')).toBe('API_KEY=rotated\n');
    const kept = readdirSync(path.join(studio.home, 'env-replaced'));
    expect(kept.some((f) => f.endsWith('-.env'))).toBe(true);

    // Values never reach a log, nor the list kept on disk.
    for (const d of [studio, pc]) {
      expect(d.logs.join('\n')).not.toContain(SECRET);
      expect(readFileSync(path.join(d.home, 'env-sync.json'), 'utf8')).not.toContain(SECRET);
    }
  });

  it('a .env removed on one device is removed on the other, and a file never seen there is not taken for a removal', async () => {
    const studio = device('Studio');
    const pc = device('PC');
    writeFileSync(path.join(studio.root, '.env'), 'A=1\n');
    writeFileSync(path.join(pc.root, '.env.test'), 'T=1\n');
    await sync(studio, pc);
    expect(existsSync(path.join(pc.root, '.env'))).toBe(true);
    expect(existsSync(path.join(studio.root, '.env.test'))).toBe(true);

    await new Promise((r) => setTimeout(r, 5));
    unlinkSync(path.join(studio.root, '.env'));
    await studio.env.refresh(true);
    await sync(studio, pc);
    expect(existsSync(path.join(pc.root, '.env'))).toBe(false);
    // And it stays gone: the PC doesn't send it back.
    await sync(pc, studio);
    expect(existsSync(path.join(studio.root, '.env'))).toBe(false);
    expect(existsSync(path.join(pc.root, '.env.test'))).toBe(true);
  });

  it('off: nothing is said and nothing is taken', async () => {
    const studio = device('Studio', { on: () => false });
    const pc = device('PC');
    writeFileSync(path.join(studio.root, '.env'), 'A=1\n');
    expect(await studio.env.frame({ id: 'pc' })).toBeUndefined();
    writeFileSync(path.join(pc.root, '.env'), 'B=2\n');
    expect(await studio.env.merge({ id: 'pc', name: 'PC' }, await pc.env.frame({ id: 'studio' }))).toBe(0);
    expect(readFileSync(path.join(studio.root, '.env'), 'utf8')).toBe('A=1\n');
  });
});

describe('what never goes', () => {
  it('keys, certificates, .ssh, .aws and links are never in a frame', async () => {
    const studio = device('Studio');
    writeFileSync(path.join(studio.root, '.env'), 'A=1\n');
    for (const d of ['.ssh', '.aws']) mkdirSync(path.join(studio.root, d));
    writeFileSync(path.join(studio.root, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
    writeFileSync(path.join(studio.root, '.aws', 'credentials'), 'aws_secret');
    writeFileSync(path.join(studio.root, 'server.pem'), 'CERT');
    const key = path.join(tmp(), 'id_rsa');
    writeFileSync(key, 'PRIVATE KEY');
    symlinkSync(key, path.join(studio.root, '.env.production'));
    const frame = (await studio.env.frame({ id: 'pc' })) as EnvFrame;
    expect(frame.files.map((f) => f.path)).toEqual(['.env']);
    expect(JSON.stringify(frame)).not.toContain(Buffer.from('PRIVATE KEY').toString('base64'));
  });

  it('a frame naming a key, a credential folder or a path out of the project writes nothing', async () => {
    const pc = device('PC');
    const data = Buffer.from('X=1\n').toString('base64');
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update('X=1\n').digest('hex').slice(0, 32);
    const bad = ['.ssh/id_rsa', '.aws/credentials', 'cert.pem', '../.env', '/etc/.env', '.beluga/.env', 'node/.config/.env'];
    const frame = { files: bad.map((p) => ({ project: 'name:shop', path: p, at: Date.now() + 1000, by: 'zz', name: 'Evil', hash, data })) };
    expect(await pc.env.merge({ id: 'studio', name: 'Studio' }, frame)).toBe(0);
    expect(readdirSync(pc.root)).toEqual([]);
    expect(existsSync(path.join(path.dirname(pc.root), '.env'))).toBe(false);
  });

  it('bytes that don’t match their hash, and a link where the file would go, are left alone', async () => {
    const pc = device('PC');
    const outside = path.join(tmp(), 'target');
    writeFileSync(outside, 'mine');
    symlinkSync(outside, path.join(pc.root, '.env'));
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update('X=1\n').digest('hex').slice(0, 32);
    const files = [
      { project: 'name:shop', path: '.env', at: Date.now() + 1000, by: 'zz', name: 'S', hash, data: Buffer.from('X=1\n').toString('base64') },
      { project: 'name:shop', path: '.env.local', at: Date.now() + 1000, by: 'zz', name: 'S', hash, data: Buffer.from('Y=2\n').toString('base64') },
    ];
    expect(await pc.env.merge({ id: 'studio', name: 'Studio' }, { files })).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('mine');
    expect(existsSync(path.join(pc.root, '.env.local'))).toBe(false);
  });
});

describe('your variables', () => {
  function settings(home: string, vars: Record<string, string>) {
    return new SettingsSync({
      file: path.join(home, 'settings-sync.json'),
      prefs: () => ({}),
      watch: () => () => undefined,
      apply: () => undefined,
      secrets: { read: () => vars, write: (k, v) => (v === undefined ? delete vars[k] : (vars[k] = v)), watch: () => () => undefined },
    });
  }

  it('sync with a device of yours with the app with no ask, and not with any other', () => {
    const vars: Record<string, string> = {};
    const sync = settings(tmp(), vars);
    sync.start({ self: () => ({ id: 'studio', name: 'Studio' }), push: () => undefined, secretsAlso: (id) => id === 'pc' });
    vars.OPENAI_KEY = SECRET;
    expect(sync.secretsOn('pc')).toBe(true);
    expect(sync.secretsOn('server')).toBe(false);
    expect(sync.frame({ id: 'pc' }, false).secrets?.OPENAI_KEY?.value).toBe(SECRET);
    expect(sync.frame({ id: 'server' }, false).secrets).toBeUndefined();
    sync.stop();
  });
});

/** Two peers of one set (as in machines-peer-settings.test.ts), each with its own EnvSync and project. */
function install(name: string, prefs: Record<string, unknown>) {
  const dir = tmp();
  const keys = deviceKeys(newSeed());
  const root = path.join(tmp(), 'shop');
  mkdirSync(root);
  const envSync = new EnvSync({ file: path.join(dir, 'env-sync.json'), home: dir, projects: () => [{ name: 'shop', root }], on: () => prefs.sameEnvOnDevices !== false, origin: async () => undefined });
  const settings = { current: () => prefs, start: () => undefined, stop: () => undefined, frame: () => ({}), merge: () => false, forget: () => undefined, secretsOn: () => false, view: () => ({ synced: 0, conflicts: [] }) } as unknown as SettingsSyncT;
  const machines = new Machines({
    dir,
    identity: generateIdentity(),
    keys,
    devices: new DeviceBook(path.join(dir, 'devices.json')),
    node: () => Promise.reject(new Error('no network in this test')),
    address: () => hex(keys.link.publicKey),
    relayUrl: () => undefined,
    name: () => name,
    version: '0.0.0-test',
    platform: 'macos',
    removePhone: () => undefined,
    settings,
    envSync,
  });
  envSync.start(() => ({ id: hex(keys.device.publicKey).slice(0, 16), name }));
  return { name, keys, machines, root, prefs };
}

function twoPeers(prefs: Record<string, unknown> = {}) {
  const studio = install('Studio', { ...prefs });
  studio.machines.set.appCert('Studio', 'macos', { peer: true });
  const pc = install('PC', { ...prefs });
  const k = pc.keys;
  const cert = studio.machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'PC', platform: 'windows', role: 'app' }, { peer: true });
  pc.machines.set.joined(cert, studio.machines.set.add(cert));
  const studioCert = studio.machines.set.self()!;
  studio.machines.book.add({ cert, address: cert.link, relays: [], name: 'PC', pairedAt: 1 });
  pc.machines.book.add({ cert: studioCert, address: studioCert.link, relays: [], name: 'Studio', pairedAt: 1 });
  return { studio, pc, cert };
}

function link(from: ReturnType<typeof install>, to: ReturnType<typeof install>) {
  const ab = new PassThrough();
  const ba = new PassThrough();
  const cert = to.machines.admit(hex(from.keys.link.publicKey))!;
  to.machines.accept(Duplex.from({ readable: ab, writable: ba } as never) as unknown as NoiseSocket, cert);
  const socket = fromStream(Duplex.from({ readable: ba, writable: ab } as never), { maxBytes: 8 * 1024 * 1024, open: true, compress: true });
  socket.on('error', () => undefined);
  return socket;
}

describe('over the device-set sync', () => {
  it('a .env on one peer reaches the other in one sync, with no ask; turned off, it doesn’t', async () => {
    const { studio, pc, cert } = twoPeers();
    expect(studio.machines.sameEnvWith(cert)).toBe(true);
    writeFileSync(path.join(studio.root, '.env'), `API_KEY=${SECRET}\n`);
    writeFileSync(path.join(pc.root, '.env.local'), 'PORT=1\n');
    (studio.machines as unknown as { openLink: Machines['openLink'] }).openLink = async () => link(studio, pc);
    expect(await studio.machines.syncWith(studio.machines.book.get(deviceId(cert))!)).toBe(true);
    expect(readFileSync(path.join(pc.root, '.env'), 'utf8')).toBe(`API_KEY=${SECRET}\n`);
    // The answer brings the PC's file back the same way.
    expect(readFileSync(path.join(studio.root, '.env.local'), 'utf8')).toBe('PORT=1\n');

    studio.prefs.sameEnvOnDevices = false;
    expect(studio.machines.sameEnvWith(cert)).toBe(false);
  });

  it('a headless computer keeps the ask', () => {
    const { studio } = twoPeers();
    const k = deviceKeys(newSeed());
    const computer = studio.machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'Box', platform: 'linux', role: 'computer' });
    studio.machines.set.add(computer);
    expect(studio.machines.sameEnvWith(computer)).toBe(false);
  });
});
