import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll } from 'vitest';
import WebSocket from 'ws';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { DaemonServer } from '../src/daemon/server.js';
import { dispatchCall } from '../src/daemon/dispatch.js';
import type { BoardPort } from '../src/factory/access.js';
import type { OpenRelay } from '../src/companion/dial.js';
import type { RelayTunnel } from '../src/companion/reach.js';
import { lazyPort } from '../src/factory/port.js';
import { attachFactoryHost, attachMemberPolicy } from '../src/factory/host.js';
import { FactoryHere, factoryHost, writeFactoryFile } from '../src/factory/service.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import { generateIdentity } from '../src/net/crypto.js';
import { TerminalManager } from '../src/terminal/pty-host.js';

/**
 * Factories on a local DHT (BLG-1522/1523): a headless factory and members' apps, each with its own
 * daemon server, as src/companion/launch.ts wires them. Call `useFactoryNet()` once in a test file.
 */

const TOKEN = 't'.repeat(32);

export function useFactoryNet() {
  let testnet: Testnet;
  const cleanup: Array<() => Promise<void> | void> = [];
  const dirs: string[] = [];
  beforeAll(async () => {
    testnet = await createTestnet(3);
  }, 30_000);
  afterAll(async () => {
    await testnet.destroy();
  });
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function install(name: string, opts: { factory?: boolean; board?: BoardPort; relay?: RelayTunnel; refuseDirect?: boolean; openRelay?: OpenRelay } = {}) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-net-'));
    dirs.push(dir);
    const identity = generateIdentity();
    const store = new Store(initialState(`${name}'s room`));
    store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
    const devices = new DeviceBook(path.join(dir, 'devices.json'));
    const terminals = new TerminalManager();
    const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
    const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0', terminals });
    let host!: CompanionHost;
    let factory: FactoryHere | undefined;
    const machines: Machines = new Machines({
      dir,
      identity,
      devices,
      node: () => host.dhtNode(),
      address: () => host.address(),
      relayUrl: () => host.relayUrl(),
      name: () => name,
      youName: () => name,
      onFactories: (factories) => store.dispatch({ type: 'factories', factories }),
      version: '0.9.0',
      platform: 'linux',
      removePhone: () => undefined,
      onChange: () => host.machinesChanged(),
      adopt: (socket, hello, device) => server.adoptMachine(socket, hello, device),
      backoffMs: [100, 200, 400],
      retryMs: 300,
      pollMs: 60_000,
      staggerMs: 0,
      ...(opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(opts.openRelay ? { openRelay: opts.openRelay } : {}),
      ...(opts.factory ? { factory: lazyPort(() => factory) } : {}),
    });
    attachMachines(session, machines);
    server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
    host = new CompanionHost({
      identity,
      store,
      devices,
      call: (clientId, method, args) => dispatchCall(session as never, clientId, method, args),
      macName: () => name,
      version: '0.9.0',
      thumbsDir: path.join(dir, 'thumbs'),
      uploadsDir: path.join(dir, 'uploads'),
      dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1', ...(opts.refuseDirect ? { refuseDirect: true } : {}) },
      ...(opts.relay ? { relay: opts.relay } : {}),
      coalesceMs: 50,
      machines,
    });
    if (opts.factory) {
      writeFactoryFile(dir, { v: 1, name, icon: 'server', createdAt: Date.now() });
      factory = new FactoryHere({
        home: dir,
        about: () => machines.factoryAbout(),
        node: () => host.dhtNode(),
        version: '0.9.0',
        state: () => store.getState(),
        ...(opts.board ? { board: () => opts.board } : {}),
        cutOff: (d) => {
          machines.closeLinks(d, 4010, 'You are no longer a member of this factory');
          host.closeDevice(d);
        },
        relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
      });
      attachMemberPolicy(session, factory.policy);
    }
    attachFactoryHost(session, factoryHost(factory, machines));
    const port = await server.listen();
    let stopped = false;
    /** This computer goes off. */
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      await factory?.stop();
      await machines.stop();
      await server.close();
      await host.stop();
      terminals.closeAll();
    };
    cleanup.push(stop);
    await host.start();
    machines.start();
    await factory?.start();
    return { name, dir, identity, host, machines, store, server, port, factory, session, stop };
  }

  async function screenOn(app: Install, id: string): Promise<SocketClient> {
    const client = await SocketClient.connect({ url: `ws://127.0.0.1:${app.port}/machine/${id}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
    cleanup.push(() => client.close());
    return client;
  }

  /** A factory and two accounts in it (Alice its admin, Bob a member), each app driving it. */
  async function factoryWithTwo(opts: { board?: BoardPort } = {}) {
    const box = await install('build-box', { factory: true, ...opts });
    const alice = await install('Alice');
    const bob = await install('Bob');
    await alice.machines.joinFactory((await box.factory!.invite()).link);
    await bob.machines.joinFactory((await box.factory!.invite()).code);
    const screenA = await screenOn(alice, alice.machines.factories()[0]!.cert.device.slice(0, 16));
    const screenB = await screenOn(bob, bob.machines.factories()[0]!.cert.device.slice(0, 16));
    return { box, alice, bob, screenA, screenB, fid: box.machines.factoryAbout().id };
  }

  type Install = Awaited<ReturnType<typeof install>>;
  return { install, screenOn, factoryWithTwo, bootstrap: () => testnet.bootstrap, cleanup: (fn: () => Promise<void> | void) => void cleanup.push(fn) };
}
