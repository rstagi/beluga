import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { AccountEngine } from '../src/account/engine.js';
import { readAccountFile } from '../src/account/file.js';
import { enrolHere, thisDeviceKey } from '../src/account/lease-read.js';
import { placeSignedIn } from '../src/account/second-device.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { type SwappableIdentity, swappableIdentity } from '../src/core/identity.js';
import { type DesktopNote, Notifier } from '../src/core/notify.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { DaemonServer } from '../src/daemon/server.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { AskerPresence } from '../src/machines/asker-presence.js';
import { checkCopy, copyViewOf, startUnlessCopied } from '../src/machines/copy-check.js';
import { makeItMine } from '../src/machines/copy-choice.js';
import { IDENTITY_FILE, STANDBY_IDENTITY, identitiesAtStart } from '../src/machines/identity-load.js';
import { netStart } from '../src/machines/net-start.js';
import { readWhere, writeWhere } from '../src/machines/where.js';
import { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import { generateIdentity, saveIdentity } from '../src/net/crypto.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import { TerminalManager } from '../src/terminal/pty-host.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/**
 * The whole story of one you on every device (BLG-1349), with real installs in one process: each a
 * daemon server, companion host and device set over a local DHT, and a small git project of its own.
 *
 *  1. The Studio has your identity and friends. Its ~/.beluga is copied whole to the Air (Migration
 *     Assistant): the Air's hardware differs, so it is held offline.
 *  2. Make It One of My Devices: the Air gets its own key and address, and the two list each other.
 *  3. Each starts a worktree on the other; each host says who asked.
 *  4. Asked work rings on the asker: an approval in the Air's worktree reaches the Studio's screen.
 *  5. Every one of them goes on your friends network with the account's key, each at its own address
 *     (BLG-1486), and the Air says where it is dialed (where.ts).
 *  6. The Studio saves an account file, signs out (parked) and signs in (restored): nothing lost.
 *  7. A third install, the iMac, signs in with the file, finds the Air from where it said it is, and
 *     becomes one more computer of yours.
 */

let testnet: Testnet;
const cleanup: Array<() => Promise<void> | void> = [];
beforeAll(async () => {
  testnet = await createTestnet(3);
}, 30_000);
afterAll(async () => {
  await testnet.destroy();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const TOKEN = 't'.repeat(32);
const MARK_STUDIO = 'a'.repeat(32);
const MARK_AIR = 'b'.repeat(32);
const MARK_IMAC = 'c'.repeat(32);
const SCRYPT = { N: 1024, r: 8, p: 1 };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

function tmp(): string {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-one-you-')));
  cleanup.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** A small project of its own, and the worktree controller over it: the device's, kept across sign out and in. */
async function projectIn(base: string): Promise<{ store: Store; ctl: WorkspaceController }> {
  const repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const store = new Store(initialState('room'));
  const ctl = new WorkspaceController({
    manager: new WorkspaceManager(wsStore),
    store,
    shares: new ShareService([]),
    selfId: () => 'me',
    toast: () => undefined,
    intend: () => undefined,
    askClaude: () => undefined,
    claudeHome: path.join(base, 'claude'),
    moveToTrash: async () => undefined,
  });
  await ctl.refresh();
  return { store, ctl };
}

interface Device {
  readonly name: string;
  readonly base: string;
  readonly dir: string;
  readonly project: { store: Store; ctl: WorkspaceController };
}

/** A computer with a Beluga folder (`dir`) and a project; nothing of Beluga runs yet. */
async function device(name: string): Promise<Device> {
  const base = tmp();
  const dir = path.join(base, 'beluga');
  mkdirSync(dir);
  return { name, base, dir, project: await projectIn(base) };
}

/** Beluga running on `d`, as the daemon starts it: the identity it finds in its folder, the network parts around it. */
async function run(d: Device) {
  const { name, dir } = d;
  const { store, ctl } = d.project;
  const you: SwappableIdentity = swappableIdentity(identitiesAtStart(dir, () => undefined).local);
  store.dispatch({ type: 'identity', selfId: you.current().peerId, isHost: true });
  const seedFile = path.join(dir, 'companion-seed.json');
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const terminals = new TerminalManager();
  const session = { store, workspaces: ctl, nameTask: async () => undefined, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0', terminals });
  let host!: CompanionHost;
  const machines = new Machines({
    dir,
    identity: you.identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
    name: () => name,
    version: '0.9.0',
    platform: 'macos',
    screen: () => true,
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    adopt: (socket, hello, dev) => server.adoptMachine(socket, hello, dev),
    backoffMs: [100, 200, 400],
    retryMs: 300,
    pollMs: 60_000,
    staggerMs: 0,
  });
  attachMachines(session, machines);
  server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
  host = new CompanionHost({
    identity: you.identity,
    seedFile,
    store,
    devices,
    call: async () => ({ ok: true, value: undefined }),
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
  });
  // Notices, and which askers are around (daemon/main.ts wires them the same way).
  const desktop: DesktopNote[] = [];
  const notifier = new Notifier({ store, burstMs: 0, desktop: (n) => void desktop.push(n), toDevice: (dev, n) => server.notifyDevice(dev, [n]), hereName: () => name });
  const askers = new AskerPresence({ store });
  server.clients.onChange(() => askers.linkedNow(server.clients.list().flatMap((c) => (c.kind === 'machine' && c.device ? [c.device.id] : []))));
  const port = await server.listen();
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    askers.stop();
    await machines.stop();
    await server.close();
    await host.stop();
    terminals.closeAll();
  };
  cleanup.push(stop);
  await host.start();
  machines.start();
  return { name, dir, store, you, machines, server, host, desktop, notifier, port, stop };
}
type Running = Awaited<ReturnType<typeof run>>;

const idOf = (i: Running): string => deviceId(i.machines.set.self()!);
const askerOf = (i: Running): AskedBy => ({ kind: 'device', id: idOf(i), name: i.name });
const projectOf = (i: Running): string => i.store.getState().projects.find((p) => p.root)!.id;
const worktreeIn = (i: Running, id: string) => i.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
const names = (i: Running): string[] => i.machines.list().map((m) => m.name).sort();

/** Wait for an async check (helpers.ts waitFor takes a sync one). */
async function until(check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error('until timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** `from` sees `to` online (its poll reached it), as the app shows it before you drive it. */
async function online(from: Running, to: Running): Promise<void> {
  await until(async () => {
    if (from.machines.list().find((m) => m.name === to.name)?.status === 'online') return true;
    await from.machines.poll();
    return false;
  }, 30_000);
}

/** A screen of `from` on `to`, as the Mac app opens /machine/<id>; `rang` gets the notices that ring on it. */
async function screenOn(from: Running, to: Running, rang: unknown[] = []): Promise<SocketClient> {
  await online(from, to);
  const screen = await SocketClient.connect({
    url: `ws://127.0.0.1:${from.port}/machine/${idOf(to)}`,
    token: TOKEN,
    kind: 'test',
    version: '0.9.0',
    caps: { notify: (...note: unknown[]) => void rang.push(...note) } as never,
    connect: (url) => new WebSocket(url) as never,
    timeoutMs: 20_000,
  });
  cleanup.push(() => screen.close());
  return screen;
}

/** A worktree started on `to` from a screen of `from`, as the Runs on row does; the host lists it as asked by `from`. */
async function startOn(screen: SocketClient, from: Running, to: Running, text: string): Promise<string> {
  // The screen opens at once; its link to `to` comes up just after (the door says so, and Beluga keeps trying).
  let id: string | undefined;
  await until(async () => {
    try {
      id = (await screen.call('workspaces.startWorktree', projectOf(to), text, { quiet: true })) as string | undefined;
      return true;
    } catch (err) {
      if (!/can’t be reached right now/.test(String(err))) throw err;
      return false;
    }
  }, 20_000);
  expect(id).toBeTruthy();
  await waitFor(() => worktreeIn(to, id!)?.kind === 'worktree' && !worktreeIn(to, id!)?.pending, 30_000);
  expect(worktreeIn(to, id!)?.askedBy).toEqual(askerOf(from));
  expect(worktreeIn(from, id!)).toBeUndefined();
  return id!;
}

/** What of the account is on disk: the files a sign out parks and a sign in brings back. */
function accountFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [IDENTITY_FILE, STANDBY_IDENTITY, 'device-key.json', 'device-set.json', 'machines.json', 'always-on.json', 'friends.json']) {
    const file = path.join(dir, name);
    if (existsSync(file)) out[name] = readFileSync(file, 'utf8');
  }
  return out;
}

/** Every computer of yours is on your friends network as itself (BLG-1486): the account's key, an address of its own. */
function everyOneIsYou(peerId: string, running: readonly Running[]): void {
  const devs = running.map((r) => {
    const start = netStart(r.dir, { local: r.you.current(), screen: () => true, standbyComputers: [] });
    if ('why' in start) throw new Error(`${r.name} stays off the network: ${start.why}`);
    expect(start.identity.peerId).toBe(peerId);
    expect(start.device.app).toBe(true);
    return start.device.dev;
  });
  expect(new Set(devs).size).toBe(running.length);
}

describe('one you on every device: the whole story', () => {
  it('copy, Make It One of My Devices, each drives the other, asked work rings on the asker, every one is you on the network, sign out and in, a third device signs in', async () => {
    const me = generateIdentity();

    // ---- The Studio: your identity, your friends, its hardware written down.
    const studioBox = await device('Studio');
    saveIdentity(path.join(studioBox.dir, IDENTITY_FILE), me);
    writeFileSync(path.join(studioBox.dir, 'friends.json'), JSON.stringify({ friends: ['mia'] }));
    mkdirSync(path.join(studioBox.dir, 'dms'));
    writeFileSync(path.join(studioBox.dir, 'dms', 'mia.jsonl'), '{"text":"hi"}\n');
    expect(checkCopy(studioBox.dir, MARK_STUDIO).copied).toBe(false);
    let studio = await run(studioBox);
    // An app of yours from its first start: signed in its own set, and listening on its device link.
    expect(studio.machines.set.self()).toMatchObject({ name: 'Studio', platform: 'macos' });
    const studioAddress = studio.host.address();

    // ---- 1. Copied whole to the Air, whose hardware differs: held offline, nothing started.
    const airBox = await device('Air');
    cpSync(studioBox.dir, airBox.dir, { recursive: true });
    const airSession = {};
    let airOnline = 0;
    const said: string[] = [];
    const gate: Array<string | undefined> = [];
    const check = startUnlessCopied({ session: airSession, dir: airBox.dir, mark: MARK_AIR, from: 'Studio', gate: (why) => void gate.push(why), online: () => void airOnline++, say: (w) => void said.push(w) });
    expect(check.copied).toBe(true);
    expect(airOnline).toBe(0);
    expect(gate.at(-1)).toMatch(/copied from Studio/);
    expect(copyViewOf(airSession)).toMatchObject({ copied: true, from: 'Studio' });

    // ---- 2. Make It One of My Devices: its own key and address, your account's identity kept.
    const chosen = await makeItMine(airSession, airBox.dir, { name: 'Air', platform: 'macos', mark: MARK_AIR });
    expect(chosen).toMatchObject({ copied: false, next: { name: 'Studio' } });
    expect(airOnline).toBe(1);
    expect(gate.at(-1)).toBeUndefined();
    const air = await run(airBox);
    expect(air.you.current().peerId).toBe(me.peerId);
    expect(air.host.address()).not.toBe(studioAddress);
    expect(idOf(air)).not.toBe(idOf(studio));
    // The Air's first sync reaches the Studio at its address, and each lists the other as a peer.
    await air.machines.poll();
    await waitFor(() => names(studio).includes('Air') && names(air).includes('Studio'), 30_000);
    expect(studio.machines.set.isPeer).toBe(true);
    expect(air.machines.set.isPeer).toBe(true);
    everyOneIsYou(me.peerId, [studio, air]);

    // ---- 3. Each drives the other: a worktree started on each from the other's screen.
    const rangOnStudio: unknown[] = [];
    const studioOnAir = await screenOn(studio, air, rangOnStudio);
    const onAir = await startOn(studioOnAir, studio, air, 'fix the login redirect');
    const airOnStudio = await screenOn(air, studio);
    await startOn(airOnStudio, air, studio, 'add a settings page');

    // ---- 4. Asked work rings on the asker: an approval in the Studio's worktree on the Air rings on the Studio's screen, not on the Air.
    await waitFor(() => air.store.getState().askers[idOf(studio)] === true, 10_000);
    air.notifier.notify({ kind: 'needsYou', tag: 'approval', ref: 'a-1', title: 'Allow a command?', body: 'npm test', channel: `ws:${onAir}` });
    await waitFor(() => rangOnStudio.length > 0, 15_000);
    expect(rangOnStudio[0]).toMatchObject({ title: 'Allow a command?', channel: `ws:${onAir}` });
    expect(air.desktop).toEqual([]);
    expect(air.store.getState().inbox.find((n) => n.channel === `ws:${onAir}`)).toMatchObject({ askedBy: askerOf(studio), runsOn: 'Air' });

    // ---- 5. Both are on your friends network as themselves; the Air says where it is dialed, as every Mac or PC of yours does.
    everyOneIsYou(me.peerId, [studio, air]);
    const dht = testnet.nodes[0]!;
    await writeWhere(dht, me, { holder: idOf(air), name: 'Air', at: Date.now(), address: air.host.address(), relays: [] });
    await until(async () => (await readWhere(dht, me))?.holder === idOf(air), 15_000);

    // ---- 6. The Studio saves an account file, signs out and signs in: parked, then as it was.
    const studioEngine = (): AccountEngine =>
      new AccountEngine({
        home: studioBox.dir,
        you: studio.you,
        name: () => 'Kayra',
        scrypt: SCRYPT,
        stopAccount: () => studio.stop(),
        startAccount: async () => {
          studio = await run(studioBox);
        },
      });
    const file = studioEngine().save();
    expect(readAccountFile(file).identity.peerId).toBe(me.peerId);
    const before = accountFiles(studioBox.dir);
    expect(Object.keys(before)).toEqual(expect.arrayContaining([IDENTITY_FILE, 'device-set.json', 'machines.json']));
    const out = await studioEngine().signOut();
    expect(out).toMatchObject({ signedIn: false });
    expect(out.accounts.map((a) => a.peerId)).toEqual([me.peerId]);
    // Parked: nothing of the account in place; this Mac's own device key stays, it is the device's.
    expect(Object.keys(accountFiles(studioBox.dir))).toEqual(['device-key.json']);
    const back = await studioEngine().signIn({ peerId: me.peerId });
    expect(back).toMatchObject({ signedIn: true, peerId: me.peerId });
    expect(accountFiles(studioBox.dir)).toEqual(before);
    // Back up, the Studio lists the Air as before, and drives it.
    expect(names(studio)).toContain('Air');
    await startOn(await screenOn(studio, air), studio, air, 'after signing in again');

    // ---- 7. The iMac signs in with the file: the account is live on your other computers, so it becomes one more, and finds the Air where it said.
    const imacBox = await device('iMac');
    const imacEngine = new AccountEngine({
      home: imacBox.dir,
      you: swappableIdentity(generateIdentity()),
      scrypt: SCRYPT,
      here: 'This Mac',
      stopAccount: async () => undefined,
      startAccount: async () => undefined,
      placeFromFile: (identity, roster) => placeSignedIn({ readLease: async () => undefined, readWhere: (id) => readWhere(dht, id), enrol: enrolHere(imacBox.dir, { name: 'iMac', platform: 'macos', mark: MARK_IMAC }), selfDevice: () => thisDeviceKey(imacBox.dir) }, identity, roster),
    });
    const signedIn = await imacEngine.signIn({ file });
    expect(signedIn).toMatchObject({ signedIn: true, peerId: me.peerId, placed: { kind: 'peer', holder: { name: 'Air' } } });
    const imac = await run(imacBox);
    expect(imac.you.current().peerId).toBe(me.peerId);
    expect(idOf(imac)).not.toBe(idOf(studio));
    expect(idOf(imac)).not.toBe(idOf(air));
    await imac.machines.poll();
    await waitFor(() => names(air).includes('iMac') && names(imac).includes('Air'), 30_000);
    expect(imac.machines.set.isPeer).toBe(true);
    await startOn(await screenOn(imac, air), imac, air, 'from the iMac');

    // Every one of them is you on the network, each at its own address.
    everyOneIsYou(me.peerId, [studio, air, imac]);
  }, 300_000);
});
