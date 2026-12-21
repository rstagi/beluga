import { demoUpdate, oneYouNow } from '../machines/demo-scene.js';
import { slackOf } from '../core/slack/launch.js';
import { oneYouHere } from '../machines/one-you-phone.js';
import { EnvSend, attachEnvSend } from '../machines/env-send.js';
import { EnvSync } from '../machines/env-sync.js';
import { Forwarder, attachForwarder, serveTunnels } from '../machines/forward.js';
import { pruneSsh } from '../machines/ssh-access.js';
import { modelsHere, startModelsHere } from '../machines/models-here.js';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeCodeOf } from '../core/claude-code/launch.js';
import { belugaEnv } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';
import { loadSettings, saveSettings } from '../core/settings.js';
import { computerName, forgetComputerName } from '../core/computer-name.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import { installedVersion } from '../core/version.js';
import { dispatchCall } from '../daemon/dispatch.js';
import type { Identity } from '../net/crypto.js';
import { listScratch } from '../workspaces/scratch.js';
import { isSentPath } from '../shared/scratch-dir.js';
import { assistantOf } from '../core/assistant/registry.js';
import { ASSISTANT_CHANNEL, isAssistant, THIS_COMPUTER } from '../shared/assistant.js';
import { DeviceBook, deviceId } from './devices.js';
import { CompanionHost } from './host.js';
import { idleWhenWatched, macIdleMs } from './push.js';
import { attachCompanion, detachCompanion } from './registry.js';
import type { ConvOutput } from './views.js';
import type { NetworkSummary } from '../net/mesh/views.js';
import { needSentinel, sentinelOf } from '../core/sentinel/registry.js';
import { OwnWork, attachOwnWork } from '../machines/own-work.js';
import { WHERE_EVERY_MS, writeWhere } from '../machines/where.js';
import { hex } from './device-crypto.js';
import { demoMachines } from '../machines/demo.js';
import { attachFactoryHost, attachMemberPolicy, factoryExtensionOf } from '../factory/host.js';
import { boardOf } from '../core/board/registry.js';
import { lazyPort } from '../factory/port.js';
import { runnerPorts } from '../shared/factory-models.js';
import { FactoryHere, factoryHost, isFactory } from '../factory/service.js';
import { lockedNow } from '../factory/lock.js';
import type { RelayRoute } from './relay.js';
import { dialTailnet } from './dial.js';
import type { NoiseSocket } from 'hyperdht';
import { nodeOpenLan } from '../machines/tailnet-dial.js';
import { TaskHere } from '../factory/task-here.js';
import { watchFactoryNews } from '../factory/follow.js';
import { watchPickUps } from '../factory/pick-up.js';
import { pickUpHere } from '../factory/pick-up-here.js';
import { ShortLived } from '../factory/run-there.js';
import { sendAndRunThere } from '../factory/run-there-here.js';
import { localCaller } from '../machines/continue-on-agent.js';
import { readyThere } from '../machines/continue-there.js';
import { execHere } from '../machines/exec.js';
import { worktreeMover } from '../core/worktree-move.js';
import { LocalTaskLinks } from '../factory/task-link.js';
import { collectInfo, realInfoDeps } from '../machines/info.js';
import { settingUpOf } from '../machines/setup.js';
import type { SetupAsk } from '../machines/setup-model.js';
import { ComputerUpdater, psHere, updateRunner } from '../machines/versions.js';
import { AppUpdateBridge } from '../machines/app-update.js';
import { IPC_VERSION } from '../ipc/protocol.js';
import { Machines, PHONES_DUTY } from '../machines/machines.js';
import { SettingsSync } from '../machines/sync.js';
import { attachMachines, detachMachines, screenDoorOf } from '../machines/registry.js';
import { type SwappableIdentity, swappableIdentity } from '../core/identity.js';
import { networkEnabled, networkSwitchOf, watchNetwork } from '../core/network.js';
import { maybeStatsOf } from '../core/stats/counter.js';
import type { Mesh } from '../net/mesh/mesh.js';

/**
 * Start the phone companion for the daemon (the Mac app's Beluga): the device book in
 * ~/.beluga/devices.json and the CompanionHost (which runs a DHT node only while a phone is
 * paired or a pairing is open). The demo keeps its phones in a temporary folder.
 *
 * Outputs for the phone's views come from disk, so they're gathered here in the background (a
 * conversation's scratch folder, and what its sub-agents made, as the Mac's Outputs tab shows
 * them) for the conversations a phone has open plus the latest few, every few seconds while a
 * phone is linked; views read the cache, never the disk.
 */

const REFRESH_MS = 5_000;
/** Besides the ones on a phone's screen: the latest conversations, for Home's outputs strip. */
const RECENT = 8;

class OutputCache {
  private readonly cache = new Map<string, readonly ConvOutput[]>();
  private watched: readonly string[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly session: Session,
    private readonly store: Store,
    private readonly changed: () => void,
  ) {}

  // Your Mac's chats share its folder, so its outputs (BLG-102).
  get = (channel: string): readonly ConvOutput[] => this.cache.get(isAssistant(channel) ? ASSISTANT_CHANNEL : channel) ?? [];

  watch(channels: readonly string[], linked: boolean): void {
    this.watched = channels;
    if (linked && !this.timer) {
      this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
      this.timer.unref();
      void this.refresh();
    } else if (!linked && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    } else if (linked) void this.refresh();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private channels(): string[] {
    const state = this.store.getState();
    const last = new Map<string, number>();
    for (const l of state.log) if (l.channel.startsWith('ws:')) last.set(l.channel, Math.max(last.get(l.channel) ?? 0, l.ts));
    const recent = [...last.entries()].sort((a, b) => b[1] - a[1]).slice(0, RECENT).map(([c]) => c);
    // Your Mac always: Home's "Ask your Mac" counts what it sent you.
    return [...new Set([ASSISTANT_CHANNEL, ...this.watched, ...recent])];
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const state = this.store.getState();
      let moved = false;
      for (const channel of this.channels()) {
        if (channel === ASSISTANT_CHANNEL) {
          // Its scratch folder: the screenshots and files it sent you (core/assistant).
          const mine = (await assistantOf(this.session)?.outputs().catch(() => [])) ?? [];
          const all = mine.slice(0, 100);
          if (JSON.stringify(this.cache.get(channel)) !== JSON.stringify(all)) moved = true;
          this.cache.set(channel, all);
          continue;
        }
        const wsId = channel.slice(3);
        const ws = state.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId);
        if (!ws?.path) continue;
        // What you sent Claude (sent/) is yours, not one of its outputs.
        const scratch = (await listScratch(ws.path).catch(() => [])).filter((f) => !isSentPath(f.path)).map((f) => ({ path: path.join(ws.path, f.path), size: f.size, ts: f.mtime, cwd: ws.path }));
        const agents = this.agentOutputs(wsId, ws.path);
        const all = [...agents, ...scratch].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, 100);
        const before = this.cache.get(channel);
        if (JSON.stringify(before) !== JSON.stringify(all)) moved = true;
        this.cache.set(channel, all);
      }
      if (moved) this.changed();
    } finally {
      this.busy = false;
    }
  }

  /** What the sub-agents of this workspace's own Claude Code sessions made (claudeCode.outputs). */
  private agentOutputs(wsId: string, cwd: string): ConvOutput[] {
    let watcher: ReturnType<typeof claudeCodeOf>;
    try {
      watcher = claudeCodeOf(this.session);
    } catch {
      return [];
    }
    return this.store
      .getState()
      .claudeCode.sessions.filter((s) => s.workspaceId === wsId)
      .flatMap((s) =>
        s.agents.flatMap((a) =>
          watcher.outputs(s.id, a.id).outputs.map((o) => ({ path: o.path, size: o.size, ts: o.mtime, by: a.toolUseId ?? a.id, cwd })),
        ),
      );
  }
}

export interface CompanionLaunch {
  readonly session: Session;
  readonly store: Store;
  readonly identity: Identity;
  /** identity.json as this run reads it, swapped by a sign-in (core/identity.ts); `identity` reads through it. */
  readonly you?: SwappableIdentity;
  readonly demo: boolean;
  readonly log?: (line: string) => void;
  /** The daemon's terminals: a worktree's, shared with the phone. */
  readonly terminals?: import('../terminal/pty-host.js').TerminalManager;
}

/** The Mac's name as people know it (core/computer-name.ts). */
const macName = computerName;

/**
 * BELUGA_DHT_BOOTSTRAP="127.0.0.1:49737,…": the phones' network is a local testnet (tests that run
 * the daemon whole, such as `beluga pair` in a terminal); unset, the public one.
 */
export function dhtFromEnv(env: NodeJS.ProcessEnv = process.env): { dht?: { bootstrap: { host: string; port: number }[]; host: string } } {
  const raw = belugaEnv('DHT_BOOTSTRAP', env);
  if (!raw) return {};
  const bootstrap = raw.split(',').map((a) => /^\s*([\w.-]+):(\d+)\s*$/.exec(a)).filter((m): m is RegExpExecArray => Boolean(m)).map((m) => ({ host: m[1]!, port: Number(m[2]) }));
  return bootstrap.length ? { dht: { bootstrap, host: '127.0.0.1' } } : {};
}

/** The sentinels one of your computers runs for all: a schedule, or an event from outside (a Beluga event is each computer's own; a webhook's address is one computer's). */
const ONE_RUNNER: ReadonlySet<string> = new Set(['schedule', 'once', 'github', 'stripe', 'uptime', 'sentry', 'plastic']);

/** How often this computer says again what it has, to your other computers (only when it changed). */
const OWN_SAY_MS = 15_000;

/** Your other computers hear what this one has, and one-runner work is decided over it (machines/own-work.ts). → stop. */
function startOwnWork(session: Session, store: Store, mesh: Mesh, dev: string): () => void {
  // When someone last used this computer (to the minute): a Slack mention goes to the one used last (core/slack).
  let used: number | undefined;
  const look = (): void =>
    void macIdleMs().then((idle) => {
      used = idle === undefined ? undefined : Math.floor((Date.now() - idle) / 60_000) * 60_000;
    });
  look();
  const usedTimer = setInterval(look, OWN_SAY_MS * 4);
  usedTimer.unref();
  const own = new OwnWork({
    port: { self: mesh.deviceAddress, duties: mesh.duties, send: (channel, payload, to) => mesh.sendOwn(channel, payload, to) },
    here: () => ({
      dev,
      projects: store.getState().projects.map((p) => p.name).slice(0, 500),
      // One that runs on its own (a schedule, or an event it watches for), and can run here (BLG-1499).
      sentinels: (sentinelOf(session)?.list() ?? []).filter((x) => !x.paused && !x.away && ONE_RUNNER.has(x.trigger.kind)).map((x) => x.id).slice(0, 500),
      linked: mesh.summary().friends.map((f) => f.peerId).filter((id) => mesh.isLinked(id)),
      ...(used !== undefined ? { used } : {}),
    }),
    runOn: () => store.getState().prefs.runOn,
  });
  const heard = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => void own.heard(e.from, e.channel, e.payload);
  const sibling = (e: { readonly address: string; readonly up: boolean }): void => own.sibling(e.address, e.up);
  mesh.on('own', heard);
  mesh.on('sibling', sibling);
  for (const link of mesh.siblingLinks()) own.sibling(link.address, true);
  const timer = setInterval(() => own.announce(), OWN_SAY_MS);
  timer.unref();
  attachOwnWork(session, own);
  return () => {
    clearInterval(timer);
    clearInterval(usedTimer);
    mesh.off('own', heard);
    mesh.off('sibling', sibling);
    attachOwnWork(session, undefined);
  };
}

export function launchCompanion(opts: CompanionLaunch): () => Promise<void> {
  const dir = opts.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-companion-')) : belugaHome();
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const seedFile = path.join(dir, 'companion-seed.json');
  let host: CompanionHost | undefined;
  // Your device set and computers (BLG-774): they share the phones' node, relay and address.
  // Its name and icon as kept here (BLG-780): what every device of yours shows.
  const infoDeps = { ...realInfoDeps(() => opts.store.getState(), { version: installedVersion(), ipc: IPC_VERSION }), look: () => ({ name: macName(), ...(loadSettings().computerIcon ? { icon: loadSettings().computerIcon! } : {}) }) };
  // Update It from your app (BLG-777): `beluga update` here once nothing runs, or what runs is said.
  const run = opts.demo ? undefined : updateRunner();
  // A device with the app (BLG-1433): its window runs the app's own updater, asked through the store.
  const appUpdate = opts.demo || run ? undefined : new AppUpdateBridge({ ask: (ask) => opts.store.dispatch({ type: 'app_update_ask', ask }), screens: () => opts.session.attention.screens });
  const updater = new ComputerUpdater({
    state: () => opts.store.getState(),
    shells: () => (opts.terminals?.list() ?? []).filter((p) => p.running && p.pid !== undefined).map((p) => p.pid!),
    ps: psHere,
    ...(run ? { run } : appUpdate ? { run: appUpdate.run } : {}),
    name: macName,
    ...(opts.log ? { log: opts.log } : {}),
  });
  // .env files for worktrees made on your computers (BLG-800): asked with names, sent over the link.
  let envSend: EnvSend | undefined;
  // Your settings, the same on every device of yours (BLG-805); your own variables only with computers you said yes for.
  const settings = opts.demo
    ? undefined
    : new SettingsSync({
        file: path.join(dir, 'settings-sync.json'),
        prefs: () => opts.store.getState().prefs,
        watch: (listener) => opts.store.subscribe(listener),
        apply: (patch) => opts.session.setPrefs(patch as Parameters<Session['setPrefs']>[0]),
        secrets: { read: () => opts.session.env.globals(), write: (key, value) => opts.session.env.setOne(undefined, key, value), watch: (listener) => opts.session.env.watch(listener) },
        ...(opts.log ? { log: opts.log } : {}),
      });
  // Your projects' .env files, the same on your devices with the app (BLG-1418), while that's on.
  const envSync = opts.demo
    ? undefined
    : new EnvSync({
        file: path.join(dir, 'env-sync.json'),
        replaced: path.join(dir, 'env-replaced'),
        projects: () => opts.store.getState().projects,
        on: () => opts.store.getState().prefs.sameEnvOnDevices !== false,
        ...(opts.log ? { log: opts.log } : {}),
      });
  const you = opts.you ?? swappableIdentity(opts.identity);
  // Your friends network here (BLG-1486): every computer of yours runs it; this one hears it come and go.
  let mesh: Mesh | undefined;
  // This computer got or lost its copy of your account's key: the network starts again, with it or without.
  const restartNetwork = (joined: boolean): void => {
    const sw = networkSwitchOf(opts.session);
    if (!sw) return;
    // Joined as one more computer of yours: your network runs here too.
    if (joined && !networkEnabled(loadSettings())) saveSettings({ network: true });
    const on = networkEnabled(loadSettings());
    void sw
      .set(false)
      .then(() => (on ? sw.set(true) : undefined))
      .catch((err: unknown) => opts.log?.(`network: ${err instanceof Error ? err.message : String(err)}`));
  };
  // This computer is a factory (BLG-1522): its members' apps come in by their own rosters.
  let factory: FactoryHere | undefined;
  // Routes for the factory's tailnet door that came before the factory was made (BLG-1582).
  const doorRoutes: RelayRoute[] = [];
  let factoriesUp = new Set<string>();
  const machines: Machines = new Machines({
    dir,
    identity: you.identity,
    devices,
    node: () => host!.dhtNode(),
    address: () => host!.address(),
    relayUrl: () => host?.relayUrl(),
    relay: { add: (route) => host?.reach.server.add(route), remove: (key) => host?.reach.server.remove(key) },
    name: macName,
    version: installedVersion(),
    removePhone: (id) => void host?.removeDevice(id, 'This phone was forgotten on another of your devices'),
    onChange: () => host?.machinesChanged(),
    // What this computer has free, for an app of yours that asks (BLG-778).
    info: () => collectInfo(infoDeps),
    updater,
    ...(appUpdate ? { appUpdate } : {}),
    // Set Up from your app or phone (BLG-1408): gh and Claude Code installed here and signed in (not in the demo, whose computers play it out).
    ...(opts.demo ? {} : { setUp: (ask: SetupAsk) => settingUpOf(opts.session, macName).ask(ask) }),
    ...(settings ? { settings } : {}),
    ...(envSync ? { envSync } : {}),
    // Renamed or a new icon from your app: this computer's own settings, so every device agrees.
    setLook: (look) => {
      saveSettings({ ...(look.name ? { computerName: look.name } : {}), ...(look.icon ? { computerIcon: look.icon } : {}) });
      if (look.name) forgetComputerName();
    },
    icon: () => loadSettings().computerIcon,
    // Add Over SSH (BLG-781): your own ssh, keys and agent.
    ssh: belugaEnv('SSH') ?? 'ssh',
    // An app of yours driving this computer: a screen of the daemon's, of kind machine (BLG-775).
    adopt: (socket, hello, device) => {
      const door = screenDoorOf(opts.session);
      if (door) door.adoptMachine(socket, hello, device);
      else socket.close(1013, 'Beluga is starting');
    },
    // The demo's Mac mini and build-box (BLG-779), for the e2e tests and GIFs.
    ...(opts.demo ? { demo: () => demoMachines(opts.store.getState(), Date.now(), oneYouNow()), demoUpdate: (id: string) => demoUpdate(id) } : {}),
    // An app of yours forwarding this computer's dev servers to itself, or sharing its own ports here (BLG-802/804).
    tunnels: (socket) => void serveTunnels(socket, { name: macName, ...(opts.log ? { log: opts.log } : {}) }),
    // Be Me While My Devices Sleep: a synced setting, so every device of yours agrees (BLG-1440).
    setStandby: (ids) => opts.session.setPrefs({ standbyComputers: [...ids] }),
    keyChanged: ({ joined }) => restartNetwork(joined),
    // A member's models link opens only the factory's own local runners' ports (BLG-1626).
    ...(!opts.demo && isFactory(dir) ? { factory: { ...lazyPort(() => factory), modelPorts: () => new Set(runnerPorts(factoryExtensionOf(opts.session)?.runnerList?.() ?? []).map((p) => p.port)) } } : {}),
    youName: () => opts.store.getState().self?.name || macName(),
    // The factories you're in, as each last showed itself (their knocks and requests for NeedsYou, BLG-1569).
    onFactories: (factories) => {
      opts.store.dispatch({ type: 'factories', factories });
      // Their own local models on this Mac, on by default (BLG-1626).
      if (!opts.demo) {
        try {
          void modelsHere(opts.session).syncFactories();
        } catch (err) {
          opts.log?.(`models-here: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // A factory you're in came back within reach: take what waits for you there, and leave what waits for others (BLG-1561).
      const up = factories.filter((f) => f.online && !factoriesUp.has(f.id));
      factoriesUp = new Set(factories.filter((f) => f.online).map((f) => f.id));
      if (up.length && mesh) {
        void mesh.checkMail();
        void mesh.mailDms();
      }
    },
    onWorktree: (machineId, workspaceId) => void envSend?.offer(machineId, workspaceId).catch((err: unknown) => opts.log?.(`env-send: couldn't offer env files: ${err instanceof Error ? err.message : String(err)}`)),
    ...(opts.log ? { log: opts.log } : {}),
  });
  envSend = new EnvSend({
    file: path.join(dir, 'env-send.json'),
    projects: () => opts.store.getState().projects,
    machineName: (id) => machines.book.get(id)?.name ?? 'Your computer',
    call: (machineId, method, args) => machines.door.call(machineId, method, args),
    publish: (asks) => opts.store.dispatch({ type: 'env_sends', asks }),
    auto: (id) => {
      const record = machines.book.get(id);
      return Boolean(record && machines.sameEnvWith(record.cert));
    },
    ...(opts.log ? { log: opts.log } : {}),
  });
  attachEnvSend(opts.session, envSend);
  // Your computers' dev servers at localhost on this Mac, while a screen of yours drives them (BLG-802).
  const forwarder = new Forwarder({
    live: () => machines.door.live(),
    machineName: (id) => machines.book.get(id)?.name ?? 'Your computer',
    call: (machineId, method, args) => machines.door.call(machineId, method, args),
    openLink: (id) => {
      const record = machines.book.get(id);
      return record ? machines.openLink(record) : Promise.reject(new Error('That computer is gone from your devices'));
    },
    publish: (forwards) => opts.store.dispatch({ type: 'forwards', forwards }),
    publishShares: (shares, onComputers) => opts.store.dispatch({ type: 'port_shares', shares, onComputers }),
    ...(opts.log ? { log: opts.log } : {}),
  });
  if (!opts.demo) forwarder.start();
  attachForwarder(opts.session, forwarder);
  // A computer forgotten: its Host block and host keys leave ~/.ssh/beluga (BLG-1531).
  if (!opts.demo) {
    const prune = (): void => {
      try {
        pruneSsh({ home: os.homedir(), belugaDir: belugaHome(), platform: process.platform }, (id) => machines.book.get(id) !== undefined);
      } catch (err) {
        opts.log?.(`ssh: couldn't update ~/.ssh/beluga: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    machines.onComputers(prune);
    prune();
  }
  const outputs = new OutputCache(opts.session, opts.store, () => host?.refreshViews());
  host = new CompanionHost({
    identity: you.identity,
    seedFile,
    // A phone's certificate is signed by your account's key: any computer of yours that keeps it pairs one (BLG-1486).
    signer: () => (opts.demo ? you.identity : machines.set.signer()),
    cannotPair: () => (opts.demo || machines.set.signer() ? undefined : `${macName()} doesn’t keep a copy of your account’s key, so it can’t sign a phone in: pair the phone from one of your Macs or PCs with the app.`),
    store: opts.store,
    devices,
    call: (clientId, method, args) => dispatchCall(opts.session, clientId, method, args),
    macName,
    ...dhtFromEnv(),
    version: installedVersion(),
    thumbsDir: path.join(dir, 'companion', 'thumbs'),
    macrosFile: path.join(dir, 'phone-macros.json'),
    outputs: outputs.get,
    // Your stats' days, for an ACP agent's week on its usage card (none where the daemon keeps no stats).
    statsDays: () => maybeStatsOf(opts.session)?.snapshot().days,
    // One you on every device on Home (BLG-1352): never the account file, its passphrase or a path.
    oneYou: () => oneYouHere(opts.session, machines),
    // MCP Apps: a step whose tool has an app says so on the phone (the step book is read only for turns with MCP steps: views.ts).
    appSteps: (channel, itemId) => new Set(opts.session.host.stepsFor(channel, itemId).steps.filter((x) => x.hasApp).map((x) => x.title)),
    // A kept table's documents and storage objects, streamed to the phone from memory (BLG-386).
    documents: (d) => {
      const sn = needSentinel(opts.session);
      if (d.run !== undefined) return Promise.resolve(sn.runFileBytes(d.run, d.name));
      if (d.history !== undefined) {
        const out = sn.metricExport(d.sentinelId, d.history, 'csv');
        return Promise.resolve({ name: out.name, mime: out.mime, bytes: new TextEncoder().encode(out.text) });
      }
      return sn.documentBytes(d.sentinelId, d.metric, d.column, d.value);
    },
    watching: (channels, linked) => outputs.watch(channels, linked),
    idleMs: idleWhenWatched(() => opts.session.attention.screens),
    ...(opts.terminals ? { terminals: opts.terminals } : {}),
    // The relay through Cloudflare, unless it's the demo (nothing leaves the computer), and only
    // while Remote access isn't direct only (or the network only): read live, a change needs no restart (#891).
    relay: opts.demo ? 'off' : 'cloudflared',
    relayAllowed: () => !['p2p', 'none'].includes(opts.store.getState().prefs.tunnel),
    // The LAN way: phones on the same network dial this Mac's private addresses (a phone's hotspot,
    // where hyperdht won't). Not in the demo: nothing leaves the computer.
    lan: !opts.demo,
    ...(opts.log ? { log: opts.log } : {}),
    machines,
    // Every computer of yours hears what friends say: one of them tells your phones (BLG-850, BLG-1486).
    tellsFriends: () => mesh?.duties.holds(PHONES_DUTY) ?? true,
    // A factory locked to its company's Tailscale (BLG-1582): nothing outside the tailnet comes in.
    ...(!opts.demo && isFactory(dir)
      ? {
          // Before the factory is made, the lock as the device says it (closed unless it says none).
          outsideClosed: () => factory?.door.locked ?? lockedNow(path.join(dir, 'factory')),
          door: { add: (route: RelayRoute) => (factory ? factory.door.add(route) : doorRoutes.push(route)) },
        }
      : {}),
  });
  // Your friends network here (BLG-1486): your account's list of computers rides every sync with your other
  // devices, a forget here reaches the network, and one computer of yours tells your phones what friends say.
  // Work only one computer of yours does (own-work.ts): a scheduled sentinel kept on several, a friend's ask.
  let offOwn = (): void => undefined;
  const offNetwork = opts.demo
    ? () => undefined
    : watchNetwork(opts.session, (service) => {
        offOwn();
        mesh = service?.mesh;
        machines.net = mesh;
        if (!mesh) return;
        mesh.duties.offer(PHONES_DUTY);
        // Friends who are members of a factory with you: mail for them waits there too (BLG-1561).
        mesh.setMailRoutes(() => machines.factoryMailRoutes());
        // And members who can't connect directly link through it (BLG-1562).
        mesh.setRelayHosts(() => machines.factoryRelays());
        // A locked factory's relay is dialed at its tailnet door (BLG-1586).
        mesh.setTailnetDial((address, target, keyPair) => dialTailnet(address, nodeOpenLan, keyPair, target) as unknown as Promise<NoiseSocket>);
        // Friends who aren't members get passes to your box at a factory's drop, when you turned it on (BLG-1565).
        mesh.setDropHosts(() => machines.factoryDropHosts());
        mesh.onTakeBack = (list) => void machines.sendTakeBack(list);
        offOwn = startOwnWork(opts.session, opts.store, mesh, hex(machines.keys.device.publicKey));
        machines.syncAll();
        host?.machinesChanged();
      });
  // A computer without the app that you no longer let on your network drops its copy of your key (the synced setting reached it).
  let standbyWas = JSON.stringify(opts.store.getState().prefs.standbyComputers ?? []);
  const offStandby = opts.demo
    ? () => undefined
    : opts.store.subscribe(() => {
        const now = JSON.stringify(opts.store.getState().prefs.standbyComputers ?? []);
        if (now === standbyWas) return;
        standbyWas = now;
        machines.dropKeyIfNotAllowed();
        host?.machinesChanged();
      });
  // Where this computer is dialed, for a computer of yours that signs in with only your account file (where.ts).
  const sayWhere = async (): Promise<void> => {
    const signer = machines.set.signer();
    if (opts.demo || !signer || !machines.isApp() || !host) return;
    let address: string;
    try {
      address = host.address();
    } catch {
      return;
    }
    const relay = host.relayUrl();
    const node = await host.dhtNode();
    await writeWhere(node, signer, { holder: machines.runOnDevice().id, name: macName().slice(0, 64) || 'Computer', at: Date.now(), address, relays: relay ? [relay] : [] });
  };
  const whereTimer = opts.demo ? undefined : setInterval(() => void sayWhere().catch((err: unknown) => opts.log?.(`machines: couldn't say where this computer is dialed: ${String(err)}`)), WHERE_EVERY_MS);
  whereTimer?.unref();
  attachCompanion(opts.session, host);
  attachMachines(opts.session, machines);
  // Computers' models used here listen again, on the same ports when free (BLG-1532). Only now: they need
  // your computers attached, and a problem here logs, never stops the daemon.
  if (!opts.demo) startModelsHere(opts.session, belugaHome(), opts.log);
  if (!opts.demo && isFactory(dir)) {
    queueMicrotask(() => {
      for (const r of doorRoutes.splice(0)) factory?.door.add(r);
    });
    const session = opts.session;
    factory = new FactoryHere({
      home: dir,
      // Who made a sentinel here, for who may follow it (BLG-1539).
      sentinelOwner: (id) => {
        const by = sentinelOf(session)?.get(id)?.askedBy;
        return by?.kind === 'member' ? by.id : undefined;
      },
      // run_there (BLG-1538): a member's worktree landed as a short-lived one of theirs, run, removed.
      runThere: {
        ready: (project) => readyThere(localCaller(session), 'this factory', project, (ms) => new Promise((r) => setTimeout(r, ms))),
        land: (token, projectId, from) => (session.workspaces ? worktreeMover(opts.store, session.workspaces).landIn(token, projectId, from) : Promise.reject(new Error('This factory has no worktrees'))),
        pathOf: (id) => opts.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.path,
        exec: (cwd, command, timeoutSec) => execHere({ command, cwd, ...(timeoutSec ? { timeoutSec } : {}) }, { store: opts.store }),
        remove: async (id) => {
          if (!(await session.workspaces?.remove(id, { quiet: true }))) throw new Error('not removed yet');
        },
        shortLived: new ShortLived(path.join(dir, 'factory', 'run-there.json')),
      },
      about: () => machines.factoryAbout(),
      node: () => host!.dhtNode(),
      version: installedVersion(),
      cutOff: (device) => {
        machines.closeLinks(device, 4010, 'You are no longer a member of this factory');
        host?.closeDevice(device, 'You are no longer a member of this factory');
      },
      // Invites answer through the relay too, for a joiner whose network blocks the direct way (BLG-1570).
      relay: { add: (route) => host?.reach.server.add(route), remove: (key) => host?.reach.server.remove(key) },
      state: () => opts.store.getState(),
      // Claiming a board task assigns it on the factory's own board (BLG-1569).
      board: () => {
        const board = boardOf(opts.session)?.board;
        return board
          ? {
              assign: (issueId, to) => void board.update(issueId, { assignee: to ? { kind: 'person', ...to } : null }, { kind: 'person', id: to?.id ?? '', name: to?.name ?? macName() }),
              // A task done on a member's Mac moves as it does there (BLG-1537).
              setStatus: (issueId, status) => void board.update(issueId, { status }, { kind: 'person', id: '', name: macName() }),
            }
          : undefined;
      },
      ...(opts.log ? { log: opts.log } : {}),
      // Their sign-ins, GitHub token and queued work go at once (BLG-1542).
      onRemoved: (peer) => void factoryExtensionOf(opts.session)?.memberRemoved?.(peer).catch((err: unknown) => opts.log?.(`factory: forgetting a member: ${String(err)}`)),
    });
  }
  // run_there (BLG-1538): this worktree sent to a factory you're in, its command run there.
  const runThereFromHere = (fid: string, factoryName: string, wsId: string, command: string, o: { readonly keep?: boolean; readonly timeoutSec?: number }): Promise<unknown> => {
    const record = machines.factories().find((r) => r.cert.device === fid);
    if (!record) return Promise.reject(new Error('You aren’t in that factory any more.'));
    const remote = { call: (method: string, ...args: unknown[]) => machines.callFactory(deviceId(record.cert), method, args) };
    return sendAndRunThere({ local: localCaller(opts.session), remote, place: `${opts.store.getState().self?.name || 'A member'}’s ${macName()}`, factoryName }, fid, wsId, command, o);
  };
  // Do It on My Mac (BLG-1537): a factory's task done here, its state reported back as it moves.
  const taskHere = opts.demo
    ? undefined
    : new TaskHere({
        store: opts.store,
        links: new LocalTaskLinks(path.join(dir, 'factory', 'task-links.json')),
        callFactory: (fid, args) => {
          const record = machines.factories().find((r) => r.cert.device === fid);
          return record ? machines.callFactory(deviceId(record.cert), 'factory.task.doHere', args) : Promise.reject(new Error('You aren’t in that factory any more.'));
        },
        startWorktree: (projectId, prompt, name) => opts.session.workspaces?.startWorktree(projectId, prompt, (p, rule, project) => opts.session.nameTask(p, rule, project), { name }) ?? Promise.resolve(undefined),
        place: () => `${opts.store.getState().self?.name || 'A member'}’s ${macName()}`,
      });
  const offTaskHere = taskHere?.watch();
  let offSentinelNews: (() => void) | undefined;
  // The factories' sentinels you hear of (BLG-1539): each new result a notification here and on the phone.
  const offFactoryNews = opts.demo ? undefined : watchFactoryNews(opts.store, (n, f) => opts.session.notifier.notify({ kind: n.ok ? 'done' : 'problems', tag: 'sentinel', title: `${f}: ${n.title}`, body: n.body, key: `factory-news:${n.id}` }));
  // Ready to pick up (BLG-1617): your work a factory ran while you were away, a card here and on the phone.
  const offPickUps = opts.demo
    ? undefined
    : watchPickUps(opts.store, (p, f, need) => {
        if (opts.store.getState().dismissedNeeds?.includes(need)) return;
        opts.session.notifier.notify({ kind: 'needsYou', tag: 'ran', title: 'Ready to pick up', body: `“${p.title}” ran on ${f.name} while you were away. Bring it here to continue yourself.`, need, key: need });
      });
  const pickUp = pickUpHere({
    local: localCaller(opts.session),
    factory: (fid) => ({
      call: (method, ...args) => {
        const record = machines.factories().find((r) => r.cert.device === fid);
        return record ? machines.callFactory(deviceId(record.cert), method, args) : Promise.reject(new Error('You aren’t in that factory any more.'));
      },
    }),
    here: macName,
    open: (id) => {
      opts.session.workspaces?.ensureLoaded(id);
      void opts.session.showOnScreens({ type: 'navigate', view: { kind: 'workspace', id, tab: 'chat' } });
    },
    notify: (e) => opts.session.notifier.notify(e),
    refresh: () => void machines.refreshFactories().catch(() => undefined),
  });
  if (!opts.demo) attachFactoryHost(opts.session, factoryHost(factory, machines, { ...(taskHere ? { taskHere } : {}), pickUp, runThere: runThereFromHere, checkMail: async () => mesh?.checkMail(), teamSlack: () => slackOf(opts.session)?.teamTokens() }));
  if (factory) attachMemberPolicy(opts.session, factory.policy);
  void host
    .start()
    .then(() => {
      machines.start();
      void factory?.start().catch((err: unknown) => opts.log?.(`factory: its invites couldn't listen: ${String(err)}`));
      void factory?.sweepRunThere().catch((err: unknown) => opts.log?.(`factory: couldn't sweep run_there worktrees: ${String(err)}`));
      // A sentinel's run here reaches its owner and followers (BLG-1539).
      const ran = factory;
      if (ran) offSentinelNews = sentinelOf(opts.session)?.onRunEnd((sen, run) => ran.sentinelRan({ id: sen.id, name: sen.name, ...(sen.askedBy?.kind === 'member' ? { askedBy: sen.askedBy.id } : {}) }, run, Date.now()));
      void sayWhere().catch((err: unknown) => opts.log?.(`machines: couldn't say where this computer is dialed: ${String(err)}`));
    })
    .catch((err: unknown) => opts.log?.(`companion: could not start: ${String(err)}`));
  // A phone on this Mac's USB: set up by itself, or what to switch on said in Settings › Phone (BLG-190).
  if (!opts.demo) host.watchCable();
  return async () => {
    offTaskHere?.();
    offSentinelNews?.();
    offFactoryNews?.();
    offPickUps?.();
    clearInterval(whereTimer);
    offNetwork();
    offOwn();
    offStandby();
    machines.net = undefined;
    outputs.stop();
    forwarder.stop();
    detachCompanion(opts.session);
    detachMachines(opts.session);
    await factory?.stop();
    await machines.stop();
    await host?.stop();
    host = undefined;
  };
}
