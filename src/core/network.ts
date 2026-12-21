import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BootstrapNode } from 'hyperdht';
import type { Identity } from '../net/crypto.js';
import { DEFAULT_MAILBOX_URL, type MailboxOptions } from '../net/mesh/mailbox.js';
import { Mesh } from '../net/mesh/mesh.js';
import { loadSettings, saveSettings } from './settings.js';
import { type PendingMove, takeInMoves } from '../machines/identity-park.js';
import { parkPreFix } from '../machines/identity-prefix.js';
import { Settings } from '../shared/settings-schema.js';
import type { Timing } from '../net/mesh/links.js';
import type { Store } from './store.js';
import { belugaEnv } from './beluga-env.js';
import { installedVersion } from './version.js';
import { localMentions } from './team/mentions.js';
import { dropLeaseLeftovers, netStart } from '../machines/net-start.js';
import { hasScreen } from '../machines/join.js';
import type { Lease } from '../machines/lease.js';
import { blackbox } from './blackbox/recorder.js';
import { handleOf } from '../shared/own-name.js';
import type { NetworkSummary } from '../net/mesh/views.js';
import { writeHolder } from './stale-daemons.js';

/**
 * The Beluga network as a core service: starts your Mac's mesh node (src/net/mesh) next to
 * today's rooms, mirrors what it knows into the shared state for screens, and answers the
 * `network.*` API. Off unless turned on (settings `network: true`, or BELUGA_NETWORK=1), and only
 * one Beluga process per computer runs it (a lock file), so it can't disturb rooms.
 *
 * Every computer of your account runs it, each as itself (BLG-1486, machines/net-start.ts): the
 * account's key, this computer's own address. Nothing moves between them.
 */

const OFF = 'The Beluga network is off. Turn it on with "network": true in ~/.beluga/settings.json (or start with BELUGA_NETWORK=1).';

export const networkEnabled = (settings: { readonly network?: boolean }): boolean => belugaEnv('NETWORK') === '1' || (settings.network === true && belugaEnv('NETWORK') !== '0');

export interface NetworkService {
  readonly mesh: Mesh;
  stop(): Promise<void>;
}

export interface NetworkOptions {
  readonly store: Store;
  readonly identity: Identity;
  readonly name: string;
  /** Where the network keeps its files (normally ~/.beluga). */
  readonly dir: string;
  readonly bootstrap?: readonly BootstrapNode[];
  readonly host?: string;
  readonly timing?: Partial<Timing>;
  /** The mailbox (default: settings `mailbox`, BELUGA_MAILBOX, or Beluga's own). */
  readonly mailbox?: MailboxOptions;
  /** This computer as one of your account's (net-start.ts); left out: one made from the identity (tests). */
  readonly device?: { readonly seed: Uint8Array; readonly dev?: string; readonly app?: boolean };
  /** False: don't offer to keep the account's old address open yet (an older Beluga of yours may hold it). */
  readonly door?: boolean;
}

/** Which mailbox frames go to when a friend isn't online with you (BLG-272); undefined: none. */
export function mailboxOptions(settings: { readonly mailbox?: string; readonly mailboxAfterMin?: number }): MailboxOptions | undefined {
  const env = belugaEnv('MAILBOX');
  const url = env !== undefined && env !== '' ? env : (settings.mailbox ?? DEFAULT_MAILBOX_URL);
  if (!url || url === 'off' || url === '0' || !/^https?:\/\//.test(url)) return undefined;
  return { url, ...(settings.mailboxAfterMin !== undefined ? { afterMs: settings.mailboxAfterMin * 60_000 } : {}) };
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Only one process per home may be this computer on the network at a time (two would fight over one address). */
const held = new Set<string>();

function lock(dir: string): () => void {
  const file = path.join(dir, 'network.lock');
  if (held.has(file)) throw new Error('This Beluga is already on the network');
  let holder: number | undefined;
  let exists = false;
  try {
    const text = readFileSync(file, 'utf8');
    exists = true;
    holder = Number(text.trim()) || undefined;
  } catch {
    holder = undefined;
  }
  if (holder && holder !== process.pid && isAlive(holder)) throw new Error(`Another Beluga (process ${holder}) is already on the network`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A stale lock (its process is gone) is replaced; two starting at once can't both win ('wx').
  if (exists) rmSync(file, { force: true });
  try {
    writeFileSync(file, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
  } catch {
    throw new Error('Another Beluga is starting on the network');
  }
  // Which version is on the network, for a newer Beluga that starts while this one still runs (BLG-1503).
  writeHolder(dir, process.pid, installedVersion());
  held.add(file);
  return () => {
    held.delete(file);
    try {
      if (readFileSync(file, 'utf8').trim() === String(process.pid)) rmSync(file, { force: true });
    } catch {
      // Already gone.
    }
  };
}

/** Start the network and keep the store's `network` in step with it. */
export async function startNetwork(opts: NetworkOptions): Promise<NetworkService> {
  const unlock = lock(opts.dir);
  let mesh: Mesh;
  let moves: PendingMove[] = [];
  try {
    const mailbox = opts.mailbox ?? mailboxOptions(loadSettings());
    // Joined before moves existed (BLG-1480): an old identity still on disk is parked now, as a join would have.
    try {
      const parked = parkPreFix(opts.dir, opts.identity.peerId);
      if (parked.length) blackbox.record('log', `moves: ${parked.length} older identity of this computer found; its friends are told it moved`);
    } catch (err) {
      blackbox.record('error', `moves: couldn't look for an older identity: ${err instanceof Error ? err.message : String(err)}`);
    }
    // An old identity of this computer's that moved to this one (BLG-1477): its friends come along.
    moves = takeInMoves(opts.dir, opts.identity.peerId, { add: (levels) => keepTrust(opts.dir, levels) });
    mesh = await Mesh.start({ identity: opts.identity, name: opts.name, dir: opts.dir, app: installedVersion(), ...(opts.bootstrap ? { bootstrap: opts.bootstrap } : {}), ...(opts.host ? { host: opts.host } : {}), ...(opts.timing ? { timing: opts.timing } : {}), ...(mailbox ? { mailbox } : {}), ...(opts.device ? { device: opts.device } : {}), ...(opts.door === false ? { door: false } : {}) });
  } catch (err) {
    unlock();
    throw err;
  }
  for (const m of moves) void mesh.announceMove(m.identity, m.friends, m.delivered).catch((err: unknown) => blackbox.record('error', `moves: couldn't tell the old identity's friends: ${err instanceof Error ? err.message : String(err)}`));
  const { store } = opts;
  // Many changes arrive together (a sync batch): one summary per turn of the event loop.
  let queued = false;
  const push = (): void => {
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      if (!stopped) store.dispatch({ type: 'net_summary', summary: mesh.summary() });
    });
  };
  // A conversation a screen shows is read as messages arrive; a direct one on a screen in front is Seen,
  // unless you turned that off (BLG-798). Only screens count: a computer without the app has none.
  const readShown = (): void => {
    const { attention, prefs } = store.getState();
    for (const c of attention.shown) if (c.startsWith('dm:') || c.startsWith('group:')) mesh.markRead(c);
    if (prefs.readReceipts !== false && attention.front) for (const c of attention.visible) mesh.markSeen(c);
  };
  let stopped = false;
  mesh.on('change', push);
  // A team task a message names, by this Mac's own key (core/team/mentions.ts).
  const local = <M extends { readonly text: string }>(m: M): M => {
    const text = localMentions(m.text, store.getState().board.issues);
    return text === m.text ? m : { ...m, text };
  };
  mesh.on('message', (message) => {
    store.dispatch({ type: 'net_message', message: local(message) });
    if (store.getState().attention.shown.includes(message.conversation)) readShown();
  });
  mesh.on('unsent', (conversation, id) => store.dispatch({ type: 'net_unsent', conversation, id }));
  mesh.on('cleared', (conversation) => store.dispatch({ type: 'net_cleared', conversation }));
  mesh.on('reacted', (conversation, id, reactions) => store.dispatch({ type: 'net_reacted', conversation, id, reactions }));
  // Renamed on another computer of yours (BLG-1483): this one keeps the name too, for rooms and its next start.
  mesh.on('renamed', (shown) => {
    const name = handleOf(shown);
    if (!name) return;
    try {
      saveSettings({ name, displayName: shown }, path.join(opts.dir, 'settings.json'));
    } catch (err) {
      blackbox.record('error', `network: couldn't keep the name from your other computer: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  // Read on another computer of yours (BLG-1483): its notices here are read too.
  mesh.on('read', (conversation) => {
    if (store.getState().inbox.some((n) => !n.read && n.channel === conversation)) store.dispatch({ type: 'notice_read', channel: conversation });
  });
  const offAction = store.onAction((action) => {
    if (action.type === 'attention') readShown();
  });
  store.dispatch({ type: 'net_messages', messages: Object.fromEntries(Object.entries(mesh.recent()).map(([c, list]) => [c, list.map((m) => local(m))])) });
  store.dispatch({ type: 'net_summary', summary: mesh.summary() });
  readShown();
  const service: NetworkService = {
    mesh,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      offAction();
      await mesh.close();
      unlock();
      store.dispatch({ type: 'net_off' });
    },
  };
  return service;
}

const services = new WeakMap<object, NetworkService>();
/** Why this session's network isn't running when it was asked to (this computer stays off it, or it was forgotten). */
const offWhy = new WeakMap<object, string>();

/** Make the network reachable from the API handlers of this session. */
type NetworkWatcher = (service: NetworkService | undefined) => void;
const watchers = new WeakMap<object, Set<NetworkWatcher>>();

export function attachNetwork(session: object, service: NetworkService): void {
  services.set(session, service);
  offWhy.delete(session);
  for (const fn of watchers.get(session) ?? []) fn(service);
}

export function detachNetwork(session: object): void {
  if (!services.delete(session)) return;
  for (const fn of watchers.get(session) ?? []) fn(undefined);
}

/** Quitting: mail what still waits for friends while every outbox is still running (BLG-272). */
export async function leaveNetwork(session: object): Promise<void> {
  await services.get(session)?.mesh.leaving();
}

/** Hear this session's network come up and go down (now, and on every change). The gateway sends tasks over it. */
export function watchNetwork(session: object, fn: NetworkWatcher): () => void {
  const set = watchers.get(session) ?? new Set<NetworkWatcher>();
  watchers.set(session, set);
  set.add(fn);
  fn(services.get(session));
  return () => void set.delete(fn);
}

/** The network of this session, or a clear error when it's off (or this computer stays off it, and why). */
export function networkOf(session: object): Mesh {
  const service = services.get(session);
  if (!service) throw new Error(offWhy.get(session) ?? OFF);
  return service.mesh;
}

/** This session's network as screens see it, while it runs here. */
export const networkSummaryOf = (session: object): NetworkSummary | undefined => services.get(session)?.mesh.summary();

export const networkStatus = (session: object): { enabled: boolean; peerId?: string; address?: string; why?: string } => {
  const mesh = services.get(session)?.mesh;
  if (mesh) return { enabled: true, peerId: mesh.peerId, address: mesh.address };
  const why = offWhy.get(session);
  return why ? { enabled: false, why } : { enabled: false };
};

export interface NetworkHost {
  readonly session: object;
  readonly store: Store;
  /** identity.json as this run reads it (read through: a sign-in swaps it); the network runs with the account's key (net-start.ts). */
  readonly identity: Identity;
  readonly name: string;
  /** Where the network keeps its files (normally ~/.beluga). */
  readonly dir: string;
  /** Demo mode: a simulated network (bob and mia) instead of the real one. */
  readonly demo: boolean;
  readonly warn: (text: string) => void;
  /**
   * The lease an older Beluga of yours renews while it holds your account's old address (machines/lease.ts,
   * read with the account's key). While one is fresh this computer doesn't keep that address open itself.
   */
  readonly readLease?: (identity: Identity) => Promise<Lease | undefined>;
}

/** A started (or starting) network: whether it came up, and how to stop it. */
interface Launch {
  /** The service once it's up; undefined if it didn't start (the error says why). */
  readonly ready: Promise<NetworkService | undefined>;
  readonly error: () => string | undefined;
  readonly stop: () => Promise<void>;
}

/** Asked before this session's network starts (a copied folder is held offline until you choose, machines/copy-check.ts). */
type NetworkGate = () => Promise<string | undefined>;
const gates = new WeakMap<object, NetworkGate>();
export const gateNetwork = (session: object, gate: NetworkGate): void => void gates.set(session, gate);

/** The gate, once whatever registers it in the same start has (the companion starts after the network switch). */
const gated = (session: object): Promise<string | undefined> => new Promise<void>((resolve) => setImmediate(resolve)).then(() => gates.get(session)?.());

/** A lease of an older Beluga counts this long after it was written (machines/lease.ts TAKEOVER_MS). */
const LEASE_FRESH_MS = 45_000;
/** How often the lease is read again: soon while an older Beluga holds it, rarely once nobody does. */
const LEASE_HELD_MS = 2 * 60_000;
const LEASE_FREE_MS = 10 * 60_000;

/**
 * The account's old address (the door, mesh duties) is kept open by one computer of yours for
 * friends on an older Beluga. An older Beluga of yours that still runs the lease listens there
 * itself: while its lease is fresh, no new computer offers the door, so the two never answer at one
 * address. Once nobody renews it (that computer updated, or is gone), the door is offered again.
 */
function watchOldHolder(mesh: Mesh, identity: Identity, read: (identity: Identity) => Promise<Lease | undefined>, warn: (line: string) => void): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let held: boolean | undefined;
  const round = async (): Promise<void> => {
    const lease = await read(identity).catch(() => undefined);
    if (stopped) return;
    const fresh = lease !== undefined && Date.now() - lease.at < LEASE_FRESH_MS;
    if (fresh !== held) {
      held = fresh;
      mesh.duties.offer('door', !fresh && !mesh.revoked);
      if (fresh) warn(`network: ${lease.name} runs an older Beluga that still keeps your account's old address; this computer leaves it to it until it updates`);
    }
    timer = setTimeout(() => void round(), fresh ? LEASE_HELD_MS : LEASE_FREE_MS);
    timer.unref?.();
  };
  void round();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function launch(host: NetworkHost, gone: () => void = () => undefined): Launch {
  let stopped = false;
  let error: string | undefined;
  let offRevoked = (): void => undefined;
  let offLease = (): void => undefined;
  const name = host.name.trim().slice(0, 64) || 'Beluga';
  // Only your account's key goes online, from every computer of yours as itself (BLG-1471, BLG-1486).
  let plan: ReturnType<typeof netStart> | undefined;
  try {
    plan = host.demo ? undefined : netStart(host.dir, { local: host.identity, screen: () => hasScreen(), standbyComputers: loadSettings(path.join(host.dir, 'settings.json')).standbyComputers ?? [] });
  } catch (err) {
    plan = { why: err instanceof Error ? err.message : String(err) };
  }
  const refused = plan && 'why' in plan ? plan.why : undefined;
  const allowed = host.demo ? Promise.resolve(undefined) : gated(host.session).then((why) => why ?? refused);
  const ready = allowed
    .then((why) => {
      if (why) return Promise.reject(new Error(why));
      if (host.demo) return import('./network-demo.js').then((m) => m.startDemoNetwork(host.store, name));
      const start = plan as Exclude<typeof plan, { why: string } | undefined>;
      return startNetwork({ store: host.store, identity: start.identity, name, dir: host.dir, device: start.device, ...(host.readLease ? { door: false } : {}) });
    })
    .then((service) => {
      if (stopped) {
        void service.stop();
        return undefined;
      }
      attachNetwork(host.session, service);
      if (!host.demo) {
        // From here on the network runs here with the account's key: the lease era's files are never read again.
        dropLeaseLeftovers(host.dir);
        const start = plan as Exclude<typeof plan, { why: string } | undefined>;
        if (host.readLease) offLease = watchOldHolder(service.mesh, start.identity, host.readLease, (line) => blackbox.record('log', line));
        // Another computer of yours forgot this one: it leaves the network, and says so.
        const revoked = (): void => {
          const words = 'Another computer of yours forgot this one, so it left your friends network. Add it again from one of your Macs or PCs to put it back.';
          host.warn(words);
          offWhy.set(host.session, words);
          gone();
          void stopService(service);
        };
        service.mesh.on('revoked', revoked);
        offRevoked = () => service.mesh.off('revoked', revoked);
        // Forgotten while it was off: it leaves at once.
        if (service.mesh.revoked) revoked();
      }
      return service;
    })
    .catch((err: unknown) => {
      error = err instanceof Error ? err.message : String(err);
      offWhy.set(host.session, error);
      // A computer that stays off on purpose says so where you look (Settings), not as a warning at every start.
      if (error !== refused) host.warn(`The Beluga network didn't start: ${error}`);
      return undefined;
    });
  let stopping: Promise<void> | undefined;
  const stopService = (service: NetworkService): Promise<void> =>
    (stopping ??= (async () => {
      offRevoked();
      offLease();
      // Before anything stops: what friends haven't taken goes to their mailboxes (BLG-272).
      await service.mesh.leaving();
      detachNetwork(host.session);
      await service.stop();
    })());
  return {
    ready,
    error: () => error,
    stop: async () => {
      stopped = true;
      const service = await ready;
      if (!service) return;
      await stopService(service);
    },
  };
}

/**
 * Bring the network up for a core when it's turned on (in the background: rooms and screens
 * don't wait for it). Returns how to stop it.
 */
export function launchNetwork(host: NetworkHost, settings: { readonly network?: boolean }): () => Promise<void> {
  if (!networkEnabled(settings)) return async () => undefined;
  return launch(host).stop;
}

/** Turning the network on and off while Beluga runs (Settings, the Mac app's "Turn On"). */
export interface NetworkSwitch {
  /** Start or stop it now; starting resolves once it's up (or fails with why it didn't). */
  set(on: boolean): Promise<void>;
  /** The name it starts with next time. */
  rename(name: string): void;
  stop(): Promise<void>;
}

const switches = new WeakMap<object, NetworkSwitch>();

/** Like launchNetwork, and the network can be turned on and off later (see `network.setEnabled`). */
export function networkSwitch(start: NetworkHost, settings: { readonly network?: boolean }): NetworkSwitch {
  let host = start;
  let current: Launch | undefined;
  // A network that left by itself (this computer was forgotten) is off: turning it on starts it afresh.
  const begin = (): Launch => {
    const started: Launch = launch(host, () => {
      if (current === started) current = undefined;
    });
    return started;
  };
  current = networkEnabled(settings) ? begin() : undefined;
  let turning: Promise<void> = Promise.resolve();
  const set = async (on: boolean): Promise<void> => {
    if (on && !current) {
      const started = begin();
      current = started;
      if (await started.ready) return;
      if (current === started) current = undefined;
      throw new Error(started.error() ?? "The Beluga network didn't start");
    }
    if (!on && current) {
      const running = current;
      current = undefined;
      await running.stop();
    }
  };
  const sw: NetworkSwitch = {
    // One change at a time: a quick on/off/on settles in order.
    set: (on) => {
      const next = turning.then(() => set(on));
      turning = next.catch(() => undefined);
      return next;
    },
    rename: (name) => {
      host = { ...host, name };
    },
    stop: async () => {
      switches.delete(host.session);
      await turning;
      const running = current;
      current = undefined;
      await running?.stop();
    },
  };
  switches.set(host.session, sw);
  return sw;
}

/** How to turn this session's network on and off, when its core can (only the daemon's). */
export const networkSwitchOf = (session: object): NetworkSwitch | undefined => switches.get(session);

/** Your trust levels from an identity that moved here (BLG-1477): for the people the new one has no level for. */
function keepTrust(dir: string, levels: Record<string, unknown>): void {
  const file = path.join(dir, 'settings.json');
  const people = { ...loadSettings(file).people };
  for (const [peerId, raw] of Object.entries(levels)) {
    const one = Settings.shape.people.safeParse({ [peerId]: raw });
    if (one.success && !people[peerId]) Object.assign(people, one.data);
  }
  saveSettings({ people }, file);
}
