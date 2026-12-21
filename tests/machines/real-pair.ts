import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { DeviceBook } from '../../src/companion/devices.js';
import { CompanionHost } from '../../src/companion/host.js';
import { Store, initialState } from '../../src/core/store.js';
import { DaemonServer } from '../../src/daemon/server.js';
import { writeDaemonInfo } from '../../src/daemon/files.js';
import { IPC_VERSION } from '../../src/ipc/protocol.js';
import { Forwarder, attachForwarder } from '../../src/machines/forward.js';
import { Machines } from '../../src/machines/machines.js';
import { attachMachines } from '../../src/machines/registry.js';
import { generateIdentity } from '../../src/net/crypto.js';
import { waitFor } from '../helpers.js';

/**
 * A real computer and an app for the Docker-only tests (BLG-1531, BLG-1532): a headless Beluga
 * started from the `beluga` command, paired with the real `beluga pair --computer --json`, and an
 * app daemon in this process with its machines, forwarder and daemon.json.
 */

export const ROOT = path.resolve(import.meta.dirname, '../..');
const TOKEN = 'b'.repeat(32);

let testnet: Testnet | undefined;
let bootstrap = '';
export const cleanup: Array<() => Promise<void> | void> = [];

export async function startTestnet(): Promise<void> {
  testnet = await createTestnet(3);
  bootstrap = (testnet.bootstrap as Array<{ host: string; port: number }>).map((b) => `${b.host}:${b.port}`).join(',');
}
export const stopTestnet = async (): Promise<void> => void (await testnet?.destroy());
export async function runCleanup(): Promise<void> {
  for (const fn of cleanup.splice(0).reverse()) await fn();
}
/** The computer's Beluga runs with the user's real home, where sshd reads authorized_keys (tests/setup.ts moved $HOME). */
export function beluga(home: string, args: readonly string[]): ChildProcess {
  return spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'src/cli.ts'), ...args], {
    cwd: ROOT,
    env: { ...process.env, HOME: os.userInfo().homedir, BELUGA_HOME: home, BELUGA_DHT_BOOTSTRAP: bootstrap, FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export async function headless(name: string): Promise<{ home: string }> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-headless-'));
  writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ tunnel: 'p2p', computerName: name }));
  writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ roots: [] }));
  const proc = beluga(home, ['daemon', '--keep-alive', '--no-agent', '--tunnel', 'none', '--name', 'kay']);
  let log = '';
  proc.stdout!.on('data', (d: Buffer) => void (log += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => void (log += d.toString()));
  cleanup.push(async () => {
    proc.kill('SIGTERM');
    await new Promise((r) => (proc.exitCode !== null ? r(undefined) : proc.once('exit', r)));
    rmSync(home, { recursive: true, force: true });
  });
  await waitFor(() => existsSync(path.join(home, 'daemon.json')) || proc.exitCode !== null, 60_000);
  if (proc.exitCode !== null) throw new Error(`The headless Beluga stopped:\n${log}`);
  return { home };
}

export function pairThere(home: string): { lines: () => Array<Record<string, unknown>>; exited: Promise<number | null> } {
  const proc = beluga(home, ['pair', '--computer', '--json']);
  let out = '';
  proc.stdout!.on('data', (d: Buffer) => void (out += d.toString()));
  proc.stderr!.on('data', () => undefined);
  const exited = new Promise<number | null>((r) => proc.once('exit', (code) => r(code)));
  cleanup.push(() => void proc.kill('SIGTERM'));
  return { lines: () => out.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>), exited };
}

/** The app: a daemon with its machines, its forwarder and daemon.json, so `beluga ssh-proxy` finds it. */
export async function app() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-app-'));
  const identity = generateIdentity();
  const store = new Store(initialState('app room'));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0' });
  let host!: CompanionHost;
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    name: () => 'MacBook',
    version: '0.9.0',
    platform: 'macos',
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    adopt: (socket, hello) => server.adoptMachine(socket, hello),
    backoffMs: [300, 600],
    pollMs: 60_000,
    staggerMs: 0,
  });
  attachMachines(session, machines);
  const forwarder = new Forwarder({
    live: () => [],
    machineName: (id) => machines.book.get(id)?.name ?? 'Your computer',
    call: (id, method, args) => machines.door.call(id, method, args),
    openLink: (id) => machines.openLink(machines.book.get(id)!),
    publish: () => undefined,
  });
  attachForwarder(session, forwarder);
  server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
  host = new CompanionHost({ identity, store, devices, call: async () => ({ ok: true, value: undefined }), macName: () => 'MacBook', version: '0.9.0', thumbsDir: path.join(dir, 'thumbs'), uploadsDir: path.join(dir, 'uploads'), dht: { bootstrap: testnet!.bootstrap, host: '127.0.0.1' }, coalesceMs: 50, machines });
  const port = await server.listen();
  writeDaemonInfo({ pid: process.pid, port, token: TOKEN, version: '0.9.0', ipc: IPC_VERSION, room: 'app room', roomKey: 'host', startedAt: Date.now() }, path.join(dir, 'daemon.json'));
  cleanup.push(async () => {
    forwarder.stop();
    await machines.stop();
    await server.close();
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { machines, session, dir, forwarder };
}


/** Pair a fresh headless Beluga named `name` with a fresh app. */
export async function paired(name: string) {
  const box = await headless(name);
  const mac = await app();
  const pairing = pairThere(box.home);
  const opened = await waitFor(() => pairing.lines().find((l) => typeof l.link === 'string'), 60_000);
  await mac.machines.joinStart(opened.link as string);
  await waitFor(() => pairing.lines().find((l) => typeof l.fingerprint === 'string'), 20_000);
  const added = await mac.machines.joinApprove();
  if ((await pairing.exited) !== 0) throw new Error('beluga pair --computer failed');
  return { box, mac, added };
}
