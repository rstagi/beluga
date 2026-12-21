/// <reference path="../net/mesh/modules.d.ts" />
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type DHT from 'hyperdht';
import type { KeyPair, NoiseSocket } from 'hyperdht';
import { type DeviceKeys, hex, isDriven, kindOf, roleOf } from '../companion/device-crypto.js';
import { DialError, type NoiseStream, type OpenLan, type OpenRelay, dialMac, dialTailnet } from '../companion/dial.js';
import { nodeOpenLan, tailnetProblem } from './tailnet-dial.js';
import { type DeviceBook, deviceId } from '../companion/devices.js';
import type { DeviceCert, DeviceReach, PhoneComputer } from '../companion/protocol.js';
import type { RelayRoute } from '../companion/relay.js';
import type { Identity } from '../net/crypto.js';
import { type MessageSocket, fromStream } from '../net/transport.js';
import { MachineBook, type MachineRecord } from './book.js';
import { DeviceSet, type SetDeviceView } from './controllers.js';
import { loadDeviceKeys } from './device-key.js';
import { type ComputerOffer, joinComputer, nodeOpenRelay } from './enroll.js';
import { IPC_VERSION, encodeFrame, parseClientFrame } from '../ipc/protocol.js';
import { StateCache } from './cache.js';
import { FileCache } from './files.js';
import { readJson } from '../net/mesh/files.js';
import { FileCopies } from './copies.js';
import { MachineDoor } from './door.js';
import { MachineOutbox, OUTBOX_FILE } from './outbox.js';
import { isTunnelsHello, serveMemberModels } from './forward.js';
import { factoryRoute, isMailHello, mailOverLink } from '../factory/mailbox.js';
import type { DropHost } from '../net/mesh/drop-client.js';
import type { TakeBack } from '../net/mesh/drop-pass.js';
import type { MailRoute } from '../net/mesh/mailbox.js';
import type { RelayHost } from '../net/mesh/mesh.js';
import type { MachineIcon } from '../shared/settings-schema.js';
import { type ComputerUpdater, type Skew, type UpdateAnswer, type UpdateMode, leftBehind, skewOf, skewWords } from './versions.js';
import { type MachineInfo, MachineSync } from './info.js';
import type { AppUpdateBridge, AppUpdateReport } from './app-update.js';
import { type SetupAsk, type SetupRun, itemsWords, notReadyOf } from './setup-model.js';
import { WAKE_RETRY_MS, type WakeNic, wakeOnLan } from './wake.js';
import { PhonePushes, phoneComputers, runsOnWords } from './phones.js';
import { ComputerPairing, type ComputerPairingEnd, type ComputerPairingInfo, hasScreen, standbyOf } from './join.js';
import { type InviteArrival, InviteHost, type InviteInfo, useInvite } from './invite.js';
import { Nearby, type NearbyOptions, type NearbyView, newNearbyId, pictureChoices } from './nearby.js';
import { identityPem, saveIdentity } from '../net/crypto.js';
import { rmSync } from 'node:fs';
import { STANDBY_IDENTITY } from './identity-load.js';
import { type FactorySetUp, setUpFactoryOverSsh } from './ssh-factory.js';
import { type SshPairing, listSshHosts, openSshPairing } from './ssh-pair.js';
import type { SettingsSync, SettingsSyncView } from './sync.js';
import type { EnvSync } from './env-sync.js';
import type { RunOnDevice } from './run-on.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { introKeyPair, standbyIdentity } from './identity-load.js';
import type { AskedBy } from '../shared/asked-by.js';
import type { FactoryPort } from '../factory/port.js';
import { type JoinResult, joinFactory, parseJoinTicket } from '../factory/invites.js';
import { meshKeys } from '../net/mesh/keys.js';
import type { FactoryView } from '../shared/factory.js';
import { callOverLink } from '../factory/member-link.js';

/**
 * Your devices in the daemon (BLG-774): this install's device key, your device set, the computers
 * it drives (machines.json), joining a computer from the app and being joined as a computer, and
 * keeping the set the same on all of them.
 *
 * Keeping it the same: whenever the set changes here (a device joined, a phone went, something was
 * forgotten), this install dials every device of yours it knows an address for and they swap
 * `devset` frames; each merges what the other said (controllers.ts). The holder of your identity
 * signs the result and passes it on, so a forget made on any computer reaches the app and from there
 * every computer. Who can't be reached now is tried again every minute.
 *
 * Every sync also carries your account's list of computers on the friends network (BLG-1486), both
 * ways, while the network runs here: that is how a computer that just joined becomes known to the
 * others there, and how a forget here reaches the network too.
 */

const SYNC_RETRY_MS = 60_000;
const SYNC_TIMEOUT_MS = 15_000;
const MAX_SYNC_BYTES = 1024 * 1024;
/** A link carries the app protocol too: as much as a screen's socket does (daemon/server.ts MAX_FRAME_BYTES). */
const MAX_LINK_BYTES = 8 * 1024 * 1024;
/** How often the app asks each computer what it has free (BLG-778), and how long one unheard from still counts as online. */
const POLL_MS = 30_000;
/** A computer without the app you let on your network is given your account's key again this often (it keeps one copy). */
const KEY_AGAIN_MS = 10 * 60_000;
/** Adding a device found nearby, and its pairing can't be reached (it is not the CLI's code, so no `beluga pair` here). */
const NEARBY_NOT_ANSWERING = 'That device isn’t answering. Check I Already Use Beluga is still open on it, then try again.';
const ONLINE_GRACE = 2.5;
/** How long a computer just added is still looked for, not offline, before it first answers (BLG-1409). */
const JUST_ADDED_MS = 2 * 60_000;

export type MachinePlatform = 'macos' | 'linux' | 'windows';
export const platformHere = (p: NodeJS.Platform = process.platform): MachinePlatform => (p === 'darwin' ? 'macos' : p === 'win32' ? 'windows' : 'linux');

/** A computer as the app lists it: who it is, whether it answers, and what it has free (BLG-778). */
/** This computer in its own Your Computers row (BLG-1442): renamed there like any other. */
export interface HereLook {
  readonly id: string;
  readonly name: string;
  readonly icon?: MachineIcon;
}

export interface MachineView {
  readonly id: string;
  readonly name: string;
  /** Its icon as kept on it (BLG-780); `auto` or none: its kind's own. */
  readonly icon?: MachineIcon;
  readonly platform: DeviceCert['platform'];
  readonly version?: string;
  readonly pairedAt: number;
  readonly lastSeen?: number;
  /** It answered the last ask (online), didn't (offline), or hasn't been asked yet (unknown). */
  readonly status: 'online' | 'offline' | 'unknown';
  /** The link's round trip at the last ask (ms). */
  readonly rttMs?: number;
  /** What it said it has free, as of `info.at` (kept while it's offline). */
  readonly info?: MachineInfo;
  /** A computer without the app you let on your friends network too (Be Me While My Devices Sleep, BLG-1440/1486). */
  readonly standsIn?: true;
  /** It's another Mac or PC of yours with the app (a peer, BLG-1334), not a computer you only drive. */
  readonly peer?: true;
  /** It said it doesn't run work from your other devices now (Let My Other Devices Run Work Here is off, BLG-1338). */
  readonly closed?: true;
  /** Its app protocol against this app's (BLG-777): another one is listed read-only, said in words, with which side to update. */
  readonly skew: Skew;
  readonly readOnly?: boolean;
  readonly note?: string;
  readonly update?: 'computer' | 'app';
  /** What kind of computer it is and its cloud region, as it said (BLG-782). */
  readonly kind?: MachineInfo['kind'];
  readonly region?: string;
  readonly distro?: MachineInfo['distro'];
  readonly distroVersion?: string;
  /** Your secrets sync with it (you said Keep My Secrets in Sync for it, BLG-805). */
  readonly secrets?: boolean;
  /** The ssh host it was added over: Open in Editor opens its folders over Remote-SSH (BLG-794). */
  readonly ssh?: string;
}

interface Live {
  readonly at: number;
  readonly ok: boolean;
  readonly rttMs?: number;
  readonly info?: MachineInfo;
}

/** A factory member's phone, as the companion host runs it (BLG-1570). */
export interface PhoneMember {
  readonly asker: AskedBy;
  readonly refuses: (method: string, args: readonly unknown[]) => string | undefined;
  readonly hidden: () => ReadonlySet<string>;
}

export interface MachinesOptions {
  /** ~/.beluga: device-key.json, device-set.json and machines.json live here. */
  readonly dir: string;
  readonly identity: Identity;
  /** The phones this install paired: they're in the set too. */
  readonly devices: DeviceBook;
  readonly node: () => Promise<DHT>;
  /** This install's companion address (hex) and relay: where the others dial it. */
  readonly address: () => string;
  readonly relayUrl: () => string | undefined;
  readonly relay?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  readonly name: () => string;
  readonly version: string;
  readonly platform?: MachinePlatform;
  /** Cut a phone off on this install (its certificate and link go). */
  readonly removePhone: (id: string) => void;
  /** Something the host follows changed: run the node, publish the relay record. */
  readonly onChange?: () => void;
  readonly keys?: DeviceKeys;
  readonly openRelay?: OpenRelay;
  /** Opens TCP sockets (a locked factory's tailnet door, BLG-1582); tests stand it in. */
  readonly openLan?: OpenLan;
  /** Whether this computer is on a tailnet now (tests stand it in). */
  readonly onTailnet?: () => Promise<boolean>;
  readonly ttlMs?: number;
  /** Tests: never dial hyperdht (the relay only), as a network that can't would. */
  readonly refuseDirect?: boolean;
  readonly staggerMs?: number;
  readonly retryMs?: number;
  /** On a computer: what it has free, said to an app of yours that asks (info.ts). */
  readonly info?: () => Promise<MachineInfo>;
  /** Finding a new device on the local network (BLG-1398); tests pass a bus of their own. */
  readonly nearby?: NearbyOptions;
  /** How often the app asks its computers (30 s). */
  readonly pollMs?: number;
  /** Wake a sleeping computer from the same network (wake.ts wakeOnLan; tests pass their own). */
  readonly wake?: (nics: readonly WakeNic[]) => Promise<boolean>;
  /** The waits between asks after a wake (WAKE_RETRY_MS). */
  readonly wakeRetryMs?: readonly number[];
  /** The demo's computers, listed after any real ones (demo.ts, BLG-779). */
  readonly demo?: () => readonly MachineView[];
  /** Update It on one of the demo's devices. */
  readonly demoUpdate?: (id: string, mode: UpdateMode) => UpdateAnswer;
  /** This install runs the app (a Mac or PC you sit at): a pairing adds it as a peer (BLG-1336). Default: join.ts hasScreen. */
  readonly screen?: () => boolean;
  /** On a computer: an app of yours driving it, its hello read (the daemon server's adoptMachine, BLG-775). */
  /** `device`: who drives it, from the link's certificate: what it starts remembers who asked (BLG-1340). */
  readonly adopt?: (socket: MessageSocket, hello: string, device: AskedBy) => void;
  /** Waits between tries when a link to a computer drops. */
  readonly backoffMs?: readonly number[];
  /** The ssh program for Add Over SSH (BLG-781), and the home folder whose ssh config lists hosts. */
  readonly ssh?: string;
  readonly home?: string;
  /** How long to wait for the pictures a computer prints over SSH. */
  readonly sshFingerprintMs?: number;
  /** On a computer: Update It, waiting for its runs or asking first (versions.ts, BLG-777). */
  readonly updater?: ComputerUpdater;
  /** On a device with the app: its window runs the app's updater for Update It (app-update.ts, BLG-1433). */
  readonly appUpdate?: AppUpdateBridge;
  /** On a computer: Set Up from your app or phone (setup.ts, BLG-1408): installs and sign-ins, one run at a time. */
  readonly setUp?: (ask: SetupAsk) => Promise<SetupRun>;
  /** On a computer: keep a new name or icon your app gave it (its own settings, BLG-780). */
  readonly setLook?: (look: { readonly name?: string; readonly icon?: MachineIcon }) => void;
  /** This computer's icon as its own settings keep it (BLG-1442): said with its name on every sync. */
  readonly icon?: () => MachineIcon | undefined;
  /** On a computer: an app of yours opened a tunnels link (its dev servers, BLG-802; its shared ports, BLG-804). */
  readonly tunnels?: (socket: MessageSocket) => void;
  /** In the app: a screen of yours made a worktree on a computer (the .env ask, BLG-800). */
  readonly onWorktree?: (machineId: string, workspaceId: string) => void;
  /** Your settings, the same on every device of yours (sync.ts, BLG-805): they ride every sync. */
  readonly settings?: SettingsSync;
  /** Your projects' .env files, the same on your devices with the app (env-sync.ts, BLG-1418): they ride every sync. */
  readonly envSync?: EnvSync;
  /** Let a computer without the app on your friends network, or no longer (the synced standbyComputers): the settings follow. */
  readonly setStandby?: (ids: readonly string[]) => void;
  /**
   * This computer just got its copy of your account's key (`joined`: as a peer, or let on the network
   * as a computer without the app: the network is turned on), or lost it: the friends network starts
   * or stops to follow (BLG-1486).
   */
  readonly keyChanged?: (how: { readonly joined: boolean }) => void;
  /**
   * This computer is a factory (BLG-1522): its members' apps come in too, each by their own device
   * roster, and drive it as members. Never their account: no settings, secrets or stand-in here.
   */
  readonly factory?: FactoryPort;
  /** The factories you're in changed, as each last showed itself to you (BLG-1569). */
  readonly onFactories?: (views: readonly FactoryView[]) => void;
  /** Your name on a factory you join (your profile's); unset: this computer's name. */
  readonly youName?: () => string;
  readonly log?: (line: string) => void;
}

/** Your friends network on this computer while it runs (net/mesh/mesh.ts): what the device set hands it (BLG-1486). */
export interface MachinesNet {
  /** Your account's list of computers as signed here. */
  ownDeviceList(): unknown;
  /** One from another computer of yours (checked there). */
  takeOwnDevices(raw: unknown): boolean;
  /** Forget a computer by its device key: it's off your network everywhere that hears. */
  forgetDevice(dev: string): boolean;
  /** Which computer does one-runner work (net/mesh/duties.ts), by its address there; and the list says whose address is whose. */
  readonly duties?: { holder(duty: string): string | undefined };
}

interface Joining {
  readonly offer: Promise<ComputerOffer>;
  readonly done: Promise<MachineRecord>;
  decide?: (yes: boolean) => void;
}

export class Machines {
  readonly keys: DeviceKeys;
  readonly set: DeviceSet;
  readonly book: MachineBook;
  readonly pairing: ComputerPairing;
  private readonly nearby: Nearby;
  /** Screens of this app on your computers (/machine/<id>, BLG-775). */
  readonly door: MachineDoor;
  /** Messages waiting for a computer that's offline (BLG-1333). */
  readonly outbox: MachineOutbox;
  /** The computers' files your screens read, kept on this Mac (files.ts, BLG-791): cleared for a computer forgotten. */
  readonly files: FileCache;
  /** Local copies of the computers' files you used or that a chat posted (copies.ts, BLG-1417): cleared for a computer forgotten. */
  readonly copies: FileCopies;
  /** Each computer's last state on this Mac (cache.ts, BLG-792): cleared for a computer forgotten. */
  readonly states: StateCache;
  /** Push tokens of your set's phones paired elsewhere (BLG-850). */
  private readonly pushes: PhonePushes;
  /** Links open per device key, both ways (an app driving this computer, this app driving one): cut at once when it's forgotten. */
  private readonly links = new Map<string, Set<MessageSocket>>();
  private joining?: Joining;
  private readonly invite: InviteHost;
  /** The device that typed this app's invite code (BLG-1404), and how adding it goes. */
  private arrival?: { readonly name: string; readonly platform: MachinePlatform; offer?: ComputerOffer; problem?: string };
  /** A pairing opened over SSH, while it waits for your Join (BLG-781). */
  private ssh?: SshPairing;
  /** The host of the pairing opened over SSH, kept on the computer once it's added. */
  private sshHost?: string;
  private readonly offs: Array<() => void> = [];
  private readonly pending = new Set<string>();
  private retry?: NodeJS.Timeout;
  private poller?: NodeJS.Timeout;
  private readonly live = new Map<string, Live>();
  /** When each computer without the app you let on your network was last given your account's key (BLG-1486): again every few minutes. */
  private readonly keyGiven = new Map<string, number>();
  /** Your friends network here while it runs (companion/launch.ts sets it). */
  net?: MachinesNet;
  private stopped = false;
  readonly platform: MachinePlatform;

  constructor(private readonly opts: MachinesOptions) {
    this.keys = opts.keys ?? loadDeviceKeys(path.join(opts.dir, 'device-key.json'));
    this.set = new DeviceSet({ file: path.join(opts.dir, 'device-set.json'), keys: this.keys, identity: opts.identity, standby: (owner) => standbyIdentity(opts.dir, owner) });
    this.book = new MachineBook(path.join(opts.dir, 'machines.json'));
    this.pushes = new PhonePushes(path.join(opts.dir, 'phone-push.json'));
    this.platform = opts.platform ?? platformHere();
    this.files = new FileCache({ dir: path.join(opts.dir, 'cache', 'computer-files'), ...(opts.log ? { log: opts.log } : {}) });
    this.copies = new FileCopies({ dir: path.join(opts.dir, 'cache', 'computer-copies'), ...(opts.log ? { log: opts.log } : {}) });
    this.states = new StateCache({ dir: path.join(opts.dir, 'cache', 'computer-state'), ...(opts.log ? { log: opts.log } : {}) });
    this.outbox = new MachineOutbox(path.join(opts.dir, OUTBOX_FILE), { ...(opts.log ? { log: opts.log } : {}) });
    this.door = new MachineDoor(this, { files: this.files, states: this.states, outbox: this.outbox, ...(opts.backoffMs ? { backoffMs: opts.backoffMs } : {}), ...(opts.log ? { log: opts.log } : {}), ...(opts.onWorktree ? { onWorktree: opts.onWorktree } : {}) });
    this.nearby = new Nearby({ ...(opts.log ? { log: opts.log } : {}), ...opts.nearby });
    this.invite = new InviteHost({
      node: opts.node,
      ...(opts.relay ? { relay: opts.relay } : {}),
      ...(opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(opts.ttlMs ? { ttlMs: opts.ttlMs } : {}),
      onChange: () => this.changed(),
      onArrival: (a) => this.arrived(a),
      ...(opts.log ? { log: opts.log } : {}),
    });
    this.pairing = new ComputerPairing({
      node: opts.node,
      identity: opts.identity,
      set: this.set,
      keys: this.keys,
      address: opts.address,
      name: opts.name,
      platform: this.platform,
      version: opts.version,
      onChange: () => {
        // The pairing closed: it is no longer said to be here.
        if (!this.pairing.isOpen) this.nearby.announce(undefined);
        this.changed();
      },
      // The app that added it: where to reach it back with what's forgotten here.
      onJoined: (hello) => {
        if (hello.address) this.book.add({ cert: hello.app, address: hello.address, relays: hello.relay ? [hello.relay] : [], name: hello.name, pairedAt: Date.now(), lastSeen: Date.now() });
        this.opts.log?.(`machines: joined ${hello.name}'s devices`);
      },
      screen: opts.screen ?? (() => hasScreen()),
      // Joined as a peer: your identity is kept as this computer's copy, and it runs your network as one more of yours.
      onPeer: (standby, adder) => this.keepStandby(standby, adder),
      ...(opts.ttlMs ? { ttlMs: opts.ttlMs } : {}),
      ...(opts.relay ? { relay: opts.relay } : {}),
      relayUrl: opts.relayUrl,
      ...(opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    });
  }

  start(): void {
    this.offs.push(
      this.opts.devices.onChange(() => this.phonesChanged()),
      this.set.onChange(() => {
        this.followCerts();
        this.changed();
        this.syncAll();
      }),
    );
    // One of your devices from its first start (BLG-1349): an app that holds your identity is signed in its own
    // set, so a copy of this folder (Migration Assistant) knows the device it came from after Make It One of My Devices.
    if (this.appHere() && !this.set.self()) this.set.appCert(this.opts.name(), this.platform);
    this.phonesChanged();
    // A setting changed here (or taken from one device, for the others): every device of yours hears now.
    this.opts.settings?.start({
      self: () => ({ id: hex(this.keys.device.publicKey).slice(0, 16), name: this.opts.name() }),
      push: () => this.syncAll(),
      // Your devices with the app keep your variables in step with no ask (BLG-1418).
      secretsAlso: (id) => {
        const r = this.book.get(id);
        return Boolean(r && this.sameEnvWith(r.cert));
      },
    });
    this.opts.envSync?.start(() => ({ id: hex(this.keys.device.publicKey).slice(0, 16), name: this.opts.name() }));
    // What changed while this install was off reaches the others now.
    if (this.book.all().length) this.syncAll();
    // The app asks its computers what they have free, now and every 30 s.
    this.poller = setInterval(() => {
      void this.poll();
      // The factories you're in: what waits there for you (BLG-1569).
      if (this.factories().length) void this.refreshFactories().catch(() => undefined);
    }, this.opts.pollMs ?? POLL_MS);
    this.poller.unref();
    void this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.nearby.stop();
    void this.invite.cancel();
    for (const off of this.offs.splice(0)) off();
    this.opts.settings?.stop();
    clearTimeout(this.retry);
    clearInterval(this.poller);
    this.door.closeAll('Beluga is shutting down');
    await Promise.all([this.states.flush(), this.files.flush()]);
    for (const set of this.links.values()) for (const s of set) s.close(1001, 'Beluga is shutting down');
    this.joining?.decide?.(false);
    // An Add Over SSH still open: its `ssh … beluga pair --computer` ends with us, not when the pairing there expires.
    this.ssh?.stop();
    this.ssh = undefined;
    await this.pairing.cancel('Beluga on this computer is shutting down');
  }

  // ---- what the companion host asks (its firewall, its node)

  /**
   * A device of yours that may come in on the companion address: an app or a peer (to drive or to
   * sync), a computer (to sync), or a new device of yours introducing itself (BLG-1335).
   */
  admit(linkHex: string): DeviceCert | undefined {
    return this.set.admit(linkHex, ['app', 'peer', 'computer']) ?? this.introCert(linkHex) ?? this.opts.factory?.admit(linkHex)?.cert;
  }

  /** A factory's member coming in with an app of theirs (BLG-1522): never one of this install's own devices. */
  private memberOf(cert: DeviceCert): ReturnType<FactoryPort['admit']> {
    if (!this.opts.factory || cert.owner === this.set.owner().peerId) return undefined;
    const admitted = this.opts.factory.admit(cert.link);
    return admitted && admitted.cert.device === cert.device ? admitted : undefined;
  }

  /**
   * Whether `cert`'s device may drive this install (BLG-1334): this install does work for your
   * devices (a computer, or a peer), and the other one is an app or a peer of your set. A computer
   * never drives.
   */
  mayDrive(cert: DeviceCert): boolean {
    const self = this.set.self();
    const servesHere = Boolean(self && isDriven(self) && this.set.holds(self));
    return servesHere && roleOf(cert) === 'app' && this.set.holds(cert) && cert.device !== self?.device;
  }

  /** A phone of your set coming in on the companion address (BLG-809): it gets the phone's door and limits, never an app's. */
  phone(linkHex: string): DeviceCert | undefined {
    return this.set.admit(linkHex, ['phone']) ?? this.opts.factory?.phone?.(linkHex)?.cert;
  }

  /**
   * On a factory (BLG-1570): a member's phone, as whom its calls run and what it may do and see.
   * Undefined: a phone of this install's own set (or not on a factory).
   */
  member(cert: DeviceCert): PhoneMember | undefined {
    const f = this.opts.factory;
    if (!f?.phone || cert.owner === this.set.owner().peerId) return undefined;
    const admitted = f.phone(cert.link);
    if (!admitted || admitted.cert.device !== cert.device) return undefined;
    const { peerId, name } = admitted.member;
    return {
      asker: { kind: 'member', id: peerId, name },
      refuses: (method, args) => (f.refuses ? f.refuses(peerId, method, args) : 'This factory isn’t ready yet.'),
      hidden: () => f.hidden?.(peerId) ?? new Set<string>(),
    };
  }

  /** The phones of your set that still hold (a computer names them in its relay record). */
  phones(): readonly DeviceCert[] {
    return this.set.devices().filter((c) => roleOf(c) === 'phone');
  }

  /** Where to push to a phone of your set paired elsewhere (BLG-850): its token, kept while it's in your set. */
  keepPush(id: string, push: Parameters<PhonePushes['set']>[1]): void {
    if (this.phones().some((c) => deviceId(c) === id)) this.pushes.set(id, push);
  }

  pushOf(id: string): ReturnType<PhonePushes['get']> {
    return this.phones().some((c) => deviceId(c) === id) ? this.pushes.get(id) : undefined;
  }

  /** How Set Up goes on a computer, as this app follows it (setup-registry.ts sets it once one starts, BLG-1408). */
  setupLineOf?: (id: string) => string | undefined;

  /** Your computers as your phones dial them (BLG-809): the `computers` frame, with each one's Runs on line for `runtime` (BLG-810). */
  forPhones(runtime = 'claude'): PhoneComputer[] {
    // An older phone reaches your friends on the computer named alwaysOn while this one is away: the one that tells phones what friends say.
    const at = this.phoneFriendsOn();
    const views = new Map(this.list().map((m) => [m.id, m]));
    // The factories you're in too (BLG-1570), so your phone reaches them with this Mac off.
    const factories = new Set(this.factories().map((r) => deviceId(r.cert)));
    return phoneComputers([...this.computers(), ...this.factories()], {
      factories,
      ...(at ? { alwaysOn: at } : {}),
      standsIn: this.computers().map((r) => deviceId(r.cert)).filter((id) => this.standsIn(id)),
      words: (id) => {
        const m = views.get(id);
        return m ? runsOnWords(m, runtime) : undefined;
      },
      // Set Up (BLG-1408): what it would do there, and a run going there now.
      setup: (id) => {
        const notReady = itemsWords(notReadyOf(views.get(id)?.info).map((n) => n.item));
        const line = this.setupLineOf?.(id);
        return { ...(notReady ? { notReady } : {}), ...(line ? { setup: line } : {}) };
      },
      look: (id) => {
        const info = this.live.get(id)?.info;
        return info ? { ...(info.name ? { name: info.name } : {}), ...(info.icon ? { icon: info.icon } : {}), ...(info.kind ? { kind: info.kind } : {}), ...(info.distro ? { distro: info.distro } : {}) } : undefined;
      },
    });
  }

  /** Your computers may have changed for your phones: one joined, went, moved or was renamed. */
  onComputers(listener: () => void): () => void {
    const offs = [this.book.onChange(listener), this.set.onChange(listener)];
    return () => offs.forEach((off) => off());
  }

  /**
   * The node must run: a pairing is open, a join is under way, there are devices to keep in step, or
   * this is a Mac or PC with the app that holds your identity (a copy of it, made one of your devices,
   * dials it there first: BLG-1349).
   */
  wanted(): boolean {
    return this.relayWanted() || this.appHere();
  }

  /**
   * Something of your set may dial in through the relay: all of `wanted` but the app alone (#891).
   * A fresh install with nothing paired keeps its node, but opens no Cloudflare tunnel.
   */
  relayWanted(): boolean {
    // A factory always listens for its members' apps (BLG-1522).
    return this.opts.factory !== undefined || this.pairing.isOpen || this.invite.info() !== undefined || this.joining !== undefined || this.book.all().length > 0 || this.set.devices().some((c) => roleOf(c) !== 'phone' && c.device !== this.set.self()?.device);
  }

  /**
   * The computer of yours (not this one) that tells your phones what friends say (the `phones` duty,
   * companion/launch.ts), by device id: found by its address in your account's list of computers.
   */
  private phoneFriendsOn(): string | undefined {
    const addr = this.net?.duties?.holder(PHONES_DUTY);
    const list = this.net?.ownDeviceList() as { devices?: Array<{ addr?: unknown; dev?: unknown }> } | undefined;
    const dev = addr ? list?.devices?.find((e) => e.addr === addr)?.dev : undefined;
    const id = typeof dev === 'string' ? dev.slice(0, 16) : undefined;
    return id && id !== this.selfId() ? id : undefined;
  }

  /** An app with a screen that holds your identity, not the demo. */
  private appHere(): boolean {
    return !this.opts.demo && this.set.holdsIdentity && (this.opts.screen ?? hasScreen)();
  }

  /**
   * This install adds new devices of yours (BLG-1430): an app with a screen, not the demo, that holds your
   * identity or keeps its standby copy (any Mac or PC of yours with the app). Each signs in its own set
   * and the others take it, as two holders do (controllers.ts merge).
   */
  addsHere(): boolean {
    return !this.opts.demo && this.set.signs && (this.opts.screen ?? hasScreen)();
  }

  /** Why this install can't add a device (it keeps no copy of your account's key), in words, and what to do. */
  private cantAddWords(): string {
    return `${THIS_COMPUTER.charAt(0).toUpperCase()}${THIS_COMPUTER.slice(1)} doesn’t keep a copy of your account’s key, so it can’t sign a new device in. Add it from one of your Macs or PCs with the app.`;
  }

  keyPairs(): readonly KeyPair[] {
    return this.pairing.keyPairs();
  }

  /**
   * A device of yours came in: to keep the set in step (it says its `devset`, hears ours, and the
   * link closes), or, an app of yours, to drive this computer (its first frame is a hello, BLG-775).
   */
  accept(stream: NoiseSocket, cert: DeviceCert): void {
    const socket = fromStream(stream, { maxBytes: MAX_LINK_BYTES, open: true, compress: true });
    socket.on('error', () => undefined);
    const timer = setTimeout(() => socket.terminate(), SYNC_TIMEOUT_MS);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    if (this.memberOf(cert)) return this.acceptMember(socket, cert, timer);
    socket.once('message', async (text) => {
      const frame = parseSync(text);
      if (this.intros.has(cert)) {
        clearTimeout(timer);
        return this.introduced(socket, frame);
      }
      // An older Beluga's team-ups relay (BLG-1476): every computer runs its own team-ups now (BLG-1484).
      if (!frame && text.startsWith('{"t":"team-relay"')) {
        clearTimeout(timer);
        return socket.close(4001, 'No team-ups here');
      }
      if (!frame && isTunnelsHello(text)) {
        clearTimeout(timer);
        if (roleOf(cert) !== 'app' || !this.opts.tunnels) return socket.close(4001, 'No tunnels here');
        this.track(cert.device, socket);
        return this.opts.tunnels(socket);
      }
      if (!frame) {
        clearTimeout(timer);
        return this.drive(socket, text, cert);
      }
      this.book.update(deviceId(cert), { lastSeen: Date.now() });
      this.merged(this.set.merge(frame));
      // It may have been forgotten by what it just said (or before): it hears so and goes.
      if (!this.admit(cert.link)) return socket.close(4010, 'This device was forgotten');
      this.learn(cert, frame.reach);
      this.learnOthers(cert, frame.others);
      this.takeNetDevices(cert, frame.netDevices);
      this.takeMe(cert, frame.me);
      this.takeSettings(cert, frame);
      // After the settings: the same sync may be what lets this computer on your network.
      this.takeStandby(cert, frame.standby);
      await this.takeEnv(cert, frame);
      if (!socket.isOpen) return;
      // An app of yours asking what this computer has free hears it too (BLG-778).
      const wantsInfo = frame.want?.includes('info') && roleOf(cert) === 'app' && this.opts.info;
      const info = wantsInfo ? await this.opts.info!().catch((err: unknown) => void this.opts.log?.(`machines: couldn't say what's free: ${String(err)}`)) : undefined;
      if (!socket.isOpen) return;
      // Update It from an app of yours (BLG-777): it says what it does (now, once idle, or what runs).
      const updated = frame.want?.includes('update') && frame.update && roleOf(cert) === 'app' ? await this.updateHere(frame.update.mode) : undefined;
      // Set Up from an app of yours (BLG-1408): what it asked, answered with the run here, or why not in words.
      let setupError: string | undefined;
      const setupRun = frame.want?.includes('setup') && frame.setup && roleOf(cert) === 'app' && this.opts.setUp ? await this.opts.setUp(frame.setup).catch((err: unknown) => void (setupError = (err instanceof Error ? err.message : String(err)).slice(0, 500))) : undefined;
      // Renamed, or a new icon, from an app of yours: kept here, so every device shows it.
      const renamed = frame.look && roleOf(cert) === 'app' && (frame.look.name || frame.look.icon);
      if (renamed) this.opts.setLook?.(frame.look!);
      const fresh = frame.look && wantsInfo ? await this.opts.info!().catch(() => undefined) : info;
      if (!socket.isOpen) return;
      // It says it runs the app: an app of yours that added it as a computer makes it a peer (BLG-1409).
      // Its app updates from your other device (BLG-1433), and how that goes now.
      const said = fresh && this.screenHere() ? { ...fresh, screen: true as const, ...this.appUpdateFrame() } : fresh;
      const env = await this.envFor(cert);
      if (!socket.isOpen) return;
      const answer: MachineSync = { ...this.set.syncFrame(), ...this.reachFrame(), ...this.meFrame(), ...this.othersFor(cert), ...this.settingsFor(cert), ...this.netDevicesFor(cert), ...env, ...(said ? { info: said } : {}), ...(updated ? { updated } : {}), ...(setupRun ? { setupRun } : {}), ...(setupError ? { setupError } : {}) };
      socket.send(JSON.stringify(answer));
      socket.close(1000);
      // Renamed from another device of yours (BLG-1442): the rest of your devices hear it now, not at their next look.
      if (renamed) this.syncAll();
    });
  }

  /**
   * An app of yours drives this computer (BLG-775): its hello goes to the daemon's door as a screen
   * of kind `machine`. Another protocol is said in plain words, and which side to update.
   */
  private drive(socket: MessageSocket, text: string, cert: DeviceCert): void {
    const hello = parseClientFrame(text);
    if (hello?.t !== 'hello' || !this.mayDrive(cert)) return socket.close(4001, 'Expected the device set or a hello');
    // You said your other devices don't run work here (BLG-1338): said in words, and nothing more.
    if (!this.othersRunHere()) {
      socket.send(encodeFrame({ t: 'bye', reason: `${this.opts.name()} doesn’t run work from your other devices: turn on Let My Other Devices Run Work Here in its Settings.` }));
      return socket.close(4003, 'Not running work from other devices');
    }
    if (hello.ipc !== IPC_VERSION) {
      const name = this.opts.name();
      const older = hello.ipc > IPC_VERSION;
      const reason = older ? `${name} runs an older Beluga (${this.opts.version}) than your app: Update It runs \`beluga update\` there, then it connects.` : `${name} runs a newer Beluga (${this.opts.version}) than your app: update your app to drive it.`;
      socket.send(encodeFrame({ t: 'bye', reason, update: older ? 'computer' : 'app' }));
      return socket.close(4004, 'Another protocol');
    }
    if (!this.opts.adopt) return socket.close(1013, 'Beluga is starting');
    this.track(cert.device, socket);
    this.opts.adopt(socket, text, { kind: 'device', id: deviceId(cert), name: cert.name });
  }

  /**
   * A member's app on a factory (BLG-1522): its roster (a devset frame) is kept for the firewall and
   * answered with nothing of this computer's own set; a hello drives the factory as that member.
   */
  private acceptMember(socket: MessageSocket, cert: DeviceCert, timer: NodeJS.Timeout): void {
    socket.once('message', (text) => {
      clearTimeout(timer);
      const member = this.memberOf(cert);
      if (!member) return socket.close(4010, 'You are no longer a member of this factory');
      // A member's mail for another member, or their own mail taken (BLG-1561): a link of its own.
      if (isMailHello(text)) {
        if (!this.opts.factory!.mail) return socket.close(4001, 'No mail here');
        this.track(cert.device, socket);
        return this.opts.factory!.mail(socket, member.member.peerId, text);
      }
      // The factory's local models on the member's Mac (BLG-1626): only its own runners' ports open.
      if (isTunnelsHello(text)) {
        const ports = this.opts.factory!.modelPorts;
        if (!ports) return socket.close(4001, 'No models here');
        this.track(cert.device, socket);
        return void serveMemberModels(socket, () => ports(), this.opts.log ? { log: this.opts.log } : {});
      }
      const frame = parseSync(text);
      if (frame) {
        this.opts.factory!.takeRoster(member.member.peerId, frame.roster, frame.forgotten);
        if (!this.memberOf(cert)) return socket.close(4010, 'This device was forgotten');
        socket.send(JSON.stringify({ t: 'devset', forgotten: [] } satisfies MachineSync));
        return socket.close(1000);
      }
      const hello = parseClientFrame(text);
      if (hello?.t !== 'hello') return socket.close(4001, 'Expected the device set or a hello');
      if (hello.ipc !== IPC_VERSION) {
        const older = hello.ipc > IPC_VERSION;
        socket.send(encodeFrame({ t: 'bye', reason: older ? `${this.opts.name()} runs an older Beluga (${this.opts.version}) than your app: an admin runs \`beluga update\` there.` : `${this.opts.name()} runs a newer Beluga (${this.opts.version}) than your app: update your app to drive it.`, update: older ? 'computer' : 'app' }));
        return socket.close(4004, 'Another protocol');
      }
      if (!this.opts.adopt) return socket.close(1013, 'Beluga is starting');
      this.track(cert.device, socket);
      this.opts.adopt(socket, text, { kind: 'member', id: member.member.peerId, name: member.member.name });
    });
  }

  /** Keep a link under its device key while it's open (a forget closes it at once). */
  private track(device: string, socket: MessageSocket): void {
    const set = this.links.get(device) ?? new Set<MessageSocket>();
    set.add(socket);
    this.links.set(device, set);
    socket.once('close', () => {
      set.delete(socket);
      if (!set.size && this.links.get(device) === set) this.links.delete(device);
    });
  }

  /** Close every open link to or from a device: with `code`, or dropped at once without (as a lost network). */
  closeLinks(device: string, code?: number, reason?: string): void {
    for (const s of [...(this.links.get(device) ?? [])]) {
      if (code === undefined) s.terminate();
      else s.close(code, reason);
    }
  }

  /** A device this app may drive: a computer or a peer of yours (BLG-1334), signed in, not forgotten, not this install. */
  drives(r: MachineRecord): boolean {
    return isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== this.set.self()?.device && this.isApp();
  }

  /** This install is an app of yours: it holds your identity, or its own certificate in your set says it is one. */
  isApp(): boolean {
    if (this.set.holdsIdentity) return true;
    const self = this.set.self();
    return Boolean(self && roleOf(self) === 'app' && this.set.holds(self) && self.owner === this.set.owner().peerId);
  }

  /** A fresh end-to-end link to a device of yours (direct, LAN or relay, whichever opens first); `keyPair`: another than this install's link key. */
  async openLink(r: MachineRecord, keyPair: KeyPair = this.keys.link as KeyPair): Promise<MessageSocket> {
    if (r.kind === 'factory' && r.tailnet) return this.openTailnetLink(r, r.tailnet, keyPair);
    const node = this.opts.refuseDirect ? undefined : await this.opts.node();
    const dialed = await dialMac({
      ...(node ? { node } : {}),
      target: Buffer.from(r.address, 'hex'),
      keyPair,
      relays: r.relays,
      openRelay: this.opts.openRelay ?? nodeOpenRelay,
      timeoutMs: SYNC_TIMEOUT_MS,
      ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
      ...(this.opts.refuseDirect ? { noP2p: true } : {}),
    });
    if (dialed.relay && !r.relays.includes(dialed.relay)) this.book.update(deviceId(r.cert), { relays: [dialed.relay, ...r.relays].slice(0, 4) });
    const socket = fromStream(dialed.stream as unknown as Duplex, { maxBytes: MAX_LINK_BYTES, open: true, compress: true });
    socket.on('error', () => undefined);
    this.track(r.cert.device, socket);
    return socket;
  }

  /** A factory locked to its company's Tailscale: only its tailnet door; off the tailnet, say to turn Tailscale on. */
  private async openTailnetLink(r: MachineRecord, tailnet: string, keyPair: KeyPair): Promise<MessageSocket> {
    let stream: NoiseStream;
    try {
      stream = await dialTailnet(tailnet, this.opts.openLan ?? nodeOpenLan, keyPair, Buffer.from(r.address, 'hex'));
    } catch (err) {
      throw new Error(await tailnetProblem(r.name, err, this.opts.onTailnet));
    }
    const socket = fromStream(stream as unknown as Duplex, { maxBytes: MAX_LINK_BYTES, open: true, compress: true });
    socket.on('error', () => undefined);
    this.track(r.cert.device, socket);
    return socket;
  }

  // ---- the API (machine-handlers.ts)

  /**
   * On a computer: open a pairing for an app to join it. `nearby` (the welcome's I Already Use Beluga,
   * BLG-1398): also say so on the local network, and join only after Allow here (pairAllow).
   */
  async pairStart(how: { readonly nearby?: boolean } = {}): Promise<ComputerPairingInfo> {
    const info = await this.pairing.start({ confirm: how.nearby === true });
    if (how.nearby && !this.opts.demo) this.nearby.announce({ id: newNearbyId(), name: this.opts.name().slice(0, 64) || 'Computer', platform: this.platform, link: info.link });
    return info;
  }

  /** Allow here: the device of yours that found this one may add it. */
  pairAllow(): ComputerPairingInfo | undefined {
    this.pairing.allow();
    return this.pairing.info();
  }

  /** Not me: the device that found this one hears no. */
  pairDecline(): Promise<void> {
    return this.pairing.decline();
  }

  /** In the app: new devices nearby that wait to join (on every Mac or PC of yours that adds devices, BLG-1430). */
  nearbyList(): NearbyView[] {
    if (!this.addsHere() || this.pairing.isOpen) return [];
    return this.nearby.list();
  }

  /** Add one listed nearby: dial its pairing, as with its link, and offer three sets of pictures to pick from. */
  async nearbyAdd(id: string): Promise<ComputerOffer> {
    const link = this.nearby.linkOf(id);
    if (!link) throw new Error('That device isn’t nearby any more. Open I Already Use Beluga on it again.');
    try {
      const offer = await this.joinStart(link);
      return { ...offer, choices: pictureChoices(offer.fingerprint) };
    } catch (err) {
      if (!(err instanceof DialError)) throw err;
      // What was tried and what the DHT said, so the next "isn't answering" says why.
      const r = err.report;
      this.opts.log?.(`machines: couldn't reach a device nearby: ${r.tried.map((t) => `${t.way} ${t.outcome}`).join(', ') || 'nothing tried'}; dht ${r.dht}, found ${r.found}`);
      throw new Error(NEARBY_NOT_ANSWERING);
    }
  }

  pairStatus(): { open?: ComputerPairingInfo; last?: ComputerPairingEnd; owner: { peerId: string; self: boolean; adds: boolean; why?: string }; ownFriends?: number } {
    const open = this.pairing.info();
    const last = this.pairing.last();
    const owner = this.set.owner();
    // The demo has no screen check: there it adds whenever it signs.
    const adds = this.opts.demo ? this.set.signs : this.addsHere();
    // Friends of this computer's own identity (BLG-1477): joining warns that they follow you to the account.
    const friends = (readJson(path.join(this.opts.dir, 'friends.json')) as { friends?: unknown } | undefined)?.friends;
    const ownFriends = open && Array.isArray(friends) ? friends.length : 0;
    return { ...(open ? { open } : {}), ...(last ? { last } : {}), owner: { peerId: owner.peerId, self: this.set.holdsIdentity, adds, ...(adds ? {} : { why: this.cantAddWords() }) }, ...(ownFriends ? { ownFriends } : {}) };
  }

  pairCancel(): Promise<void> {
    return this.pairing.cancel();
  }

  /**
   * In the app: show a code for the new device to type (BLG-1404), the other way round from typing its
   * code here. When it is typed there, the new device's pairing is dialed as with its own code.
   */
  async inviteStart(): Promise<InviteInfo> {
    if (!this.set.signs) throw new Error(this.cantAddWords());
    this.arrival = undefined;
    return this.invite.start();
  }

  inviteStatus(): { open?: InviteInfo; arrived?: { name: string; platform: MachinePlatform; offer?: ComputerOffer; problem?: string } } {
    const open = this.invite.info();
    const a = this.arrival;
    return { ...(open ? { open } : {}), ...(a ? { arrived: { name: a.name, platform: a.platform, ...(a.offer ? { offer: a.offer } : {}), ...(a.problem ? { problem: a.problem } : {}) } } : {}) };
  }

  async inviteCancel(): Promise<void> {
    this.arrival = undefined;
    await this.invite.cancel();
  }

  private arrived(a: InviteArrival): void {
    const arrival: { name: string; platform: MachinePlatform; offer?: ComputerOffer; problem?: string } = { name: a.name, platform: a.platform };
    this.arrival = arrival;
    this.changed();
    void this.joinStart(a.link).then(
      (offer) => {
        if (this.arrival === arrival) arrival.offer = offer;
        this.changed();
      },
      (err: unknown) => {
        if (this.arrival === arrival) arrival.problem = err instanceof Error ? err.message : String(err);
        this.changed();
      },
    );
  }

  /** On the new device: type your app's code; this device's open pairing (I Already Use Beluga) goes to it. */
  async inviteUse(typed: string): Promise<void> {
    const open = this.pairing.info();
    if (!open?.confirm) throw new Error('Click I Already Use Beluga first, then type the code.');
    const node = this.opts.refuseDirect ? undefined : await this.opts.node();
    await useInvite({
      ...(node ? { node } : {}),
      typed,
      link: open.link,
      name: this.opts.name(),
      platform: this.platform,
      keyPair: this.keys.link,
      openRelay: this.opts.openRelay ?? nodeOpenRelay,
      ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
      ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
    });
  }

  /**
   * In the app: dial a computer's pairing (its link or code) and resolve with what it says about
   * itself and the four pictures, once it answers. Then joinApprove or joinCancel.
   */
  joinStart(ticket: string): Promise<ComputerOffer> {
    this.sshHost = undefined;
    if (this.joining) this.joining.decide?.(false);
    // Any Mac or PC of yours adds devices (BLG-1430): it signs with your identity, or its standby copy of it.
    const you = this.set.signer();
    if (!you) return Promise.reject(new Error(this.cantAddWords()));
    let offered!: (o: ComputerOffer) => void;
    let failed!: (err: unknown) => void;
    const offer = new Promise<ComputerOffer>((res, rej) => ((offered = res), (failed = rej)));
    const joining: Joining = { offer, done: Promise.resolve(undefined as never) };
    const app = this.set.appCert(this.opts.name(), this.platform);
    const relay = this.opts.relayUrl();
    let address: string | undefined;
    try {
      address = this.opts.address();
    } catch {
      address = undefined;
    }
    const decision = new Promise<boolean>((res) => (joining.decide = res));
    const done = (async () => {
      const node = this.opts.refuseDirect ? undefined : await this.opts.node();
      return joinComputer({
        ...(node ? { node } : {}),
        ticket,
        set: this.set,
        keys: this.keys,
        app,
        you,
        becomePeer: () => this.set.appCert(this.opts.name(), this.platform, { peer: true }),
        ...(address ? { address } : {}),
        ...(relay ? { relay } : {}),
        decide: (o) => (offered(o), decision),
        openRelay: this.opts.openRelay ?? nodeOpenRelay,
        ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
        ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
      });
    })().then(
      ({ record }) => {
        this.book.add(record);
        return record;
      },
      (err: unknown) => {
        failed(err);
        throw err;
      },
    );
    done.catch(() => undefined).finally(() => {
      if (this.joining === joining) {
        this.joining = undefined;
        this.changed();
      }
    });
    this.joining = Object.assign(joining, { done });
    this.changed();
    return offer;
  }

  /** You compared the pictures and said Join: the computer is signed in and kept. */
  async joinApprove(): Promise<MachineView> {
    const j = this.joining;
    if (!j?.decide) throw new Error('No computer is waiting to be added');
    await j.offer;
    j.decide(true);
    this.arrival = undefined;
    const record = await j.done;
    const host = this.sshHost;
    this.sshHost = undefined;
    if (!host) return this.view(record);
    this.book.update(deviceId(record.cert), { ssh: host });
    return this.view(this.book.get(deviceId(record.cert)) ?? record);
  }

  async joinCancel(): Promise<void> {
    this.arrival = undefined;
    const j = this.joining;
    if (j) {
      j.decide?.(false);
      await j.done.catch(() => undefined);
    }
    this.ssh?.stop();
    this.ssh = undefined;
  }

  /** The hosts your ssh config names, for Add Over SSH to offer. */
  sshHosts(): string[] {
    return listSshHosts(this.opts.home);
  }

  /**
   * Add Over SSH (BLG-781): Beluga installed and started on `host` when it isn't, a pairing opened
   * there, and joined from here; resolves with the computer's offer as joinStart does, once the
   * pictures it printed over SSH match the link's. Then joinApprove or joinCancel.
   */
  async sshPairStart(host: string): Promise<ComputerOffer> {
    this.ssh?.stop();
    const pairing = await openSshPairing(host, { ssh: this.opts.ssh ?? 'ssh', ...(this.opts.sshFingerprintMs ? { fingerprintWaitMs: this.opts.sshFingerprintMs } : {}), step: (t) => this.opts.log?.(`machines: ${t}`) });
    if (this.stopped) {
      pairing.stop();
      throw new Error('Beluga is shutting down');
    }
    this.ssh = pairing;
    void pairing.ended.then(() => {
      if (this.ssh === pairing) this.ssh = undefined;
    });
    let offer: ComputerOffer;
    try {
      offer = await this.joinStart(pairing.link);
      this.sshHost = host;
    } catch (err) {
      pairing.stop();
      throw err;
    }
    const there = await pairing.fingerprint();
    if (there !== undefined && there !== offer.fingerprint) {
      await this.joinCancel();
      throw new Error(`The pictures ${offer.name} printed over SSH aren’t the ones its link showed: nothing was added. Try again.`);
    }
    return { ...offer, ...(there ? { sshChecked: true } : {}) };
  }

  /**
   * Set Up a Factory over SSH (BLG-1566): Beluga installed on `host` when it isn't, `beluga factory
   * setup` run there, and the admin's invite back (Join as Admin joins it as any factory invite).
   */
  sshFactorySetup(host: string, name?: string): Promise<FactorySetUp> {
    return setUpFactoryOverSsh(host, name, { ssh: this.opts.ssh ?? 'ssh', step: (t) => this.opts.log?.(`machines: ${t}`) });
  }

  /** This install as Run New Work On reads it (run-on.ts): your app or one of your computers, its id, the computers it knows. */
  runOnDevice(): RunOnDevice {
    const self = this.set.self();
    return { role: self && roleOf(self) === 'computer' ? 'computer' : 'app', id: hex(this.keys.device.publicKey).slice(0, 16), computers: this.list().map((m) => m.id) };
  }

  /** What this install is called (its own name, as its computers know it). */
  hereName(): string {
    return this.opts.name();
  }

  /** The computers and peers this app drives (on a peer: every other peer and computer of yours it knows an address for). */
  list(): MachineView[] {
    return [...this.computers().map((r) => this.view(r)), ...(this.opts.demo?.() ?? [])];
  }

  private computers(): MachineRecord[] {
    const self = this.set.self()?.device;
    return this.book.all().filter((r) => r.kind !== 'factory' && isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== self);
  }

  /** The factories this app is a member of (BLG-1522). */
  factories(): MachineRecord[] {
    return this.book.all().filter((r) => r.kind === 'factory' && this.set.holds(r.cert));
  }

  /**
   * Join a factory with its invite (BLG-1522): this app's account proves its card on the invite's
   * connection and hands the factory its device roster (with this app in it), so the factory's
   * firewall lets this app in. Kept in the book as a factory: the door opens it as a computer.
   */
  async joinFactory(typed: string): Promise<JoinResult> {
    const signer = this.set.signer();
    if (!signer) throw new Error('Join a factory from a Mac or PC of yours with the app.');
    this.set.appCert(this.opts.name(), this.platform);
    const keys = await meshKeys(signer);
    const node = this.opts.refuseDirect ? undefined : await this.opts.node();
    const roster = this.set.roster();
    const result = await joinFactory({
      ...(node ? { node } : {}),
      keys,
      name: this.youName(),
      ...(roster ? { roster } : {}),
      typed,
      openRelay: this.opts.openRelay ?? nodeOpenRelay,
      ...(this.opts.openLan ? { openLan: this.opts.openLan } : {}),
      ...(this.opts.onTailnet ? { onTailnet: this.opts.onTailnet } : {}),
      ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
    });
    if (result.kind === 'joined') {
      const f = result.factory;
      // An invite from a locked factory names its tailnet door: the app dials only there (BLG-1582).
      const ticket = parseJoinTicket(typed);
      const tailnet = ticket?.via === 'link' ? ticket.tailnet : undefined;
      this.book.add({ cert: f.cert, address: f.address, relays: f.relays, name: f.name, pairedAt: Date.now(), kind: 'factory', role: result.role, ...(tailnet ? { tailnet } : {}) });
      this.opts.onChange?.();
      await this.refreshFactories().catch(() => undefined);
    }
    return result;
  }

  private ownCert?: DeviceCert;

  /**
   * On a factory: who it is to a joiner (BLG-1522), with a computer certificate its own identity signs
   * for its own keys. It never holds a member's account, so this install signs it.
   */
  factoryAbout(): { readonly id: string; readonly name: string; readonly cert: DeviceCert; readonly address: string; readonly relays: string[] } {
    const name = this.opts.name().slice(0, 64) || 'Factory';
    if (!this.ownCert || this.ownCert.name !== name) {
      const { keys } = this;
      this.ownCert = this.set.issue({ device: hex(keys.device.publicKey), link: hex(keys.link.publicKey), box: hex(keys.box.publicKey), name, platform: this.platform, role: 'computer' });
    }
    const relay = this.opts.relayUrl();
    return { id: this.ownCert.device, name, cert: this.ownCert, address: this.opts.address(), relays: relay ? [relay] : [] };
  }

  private readonly factoryViews = new Map<string, FactoryView>();

  /** One call on a factory you're in, as you (a link of its own, closed after). */
  async callFactory(id: string, method: string, args: readonly unknown[]): Promise<unknown> {
    const r = this.book.get(id);
    if (!r || r.kind !== 'factory') throw new Error('You aren’t in that factory');
    return callOverLink(await this.openLink(r), this.opts.version, method, args);
  }

  /**
   * The factories you're in, as ways to friends' mailboxes (BLG-1561): mail for a friend who is a
   * member of one with you goes there, over a link of its own; your own mail is taken from each.
   */
  factoryMailRoutes(): MailRoute[] {
    return this.factories().flatMap((r) => {
      const id = deviceId(r.cert);
      const members = (): string[] => (this.factoryViews.get(id)?.members ?? []).map((m) => m.peerId);
      const open = async (): Promise<MessageSocket> => {
        const record = this.book.get(id);
        if (!record || record.kind !== 'factory') throw new Error('You aren’t in that factory');
        return this.openLink(record);
      };
      // And your box at its drop, for friends who aren't members (BLG-1565), while it's on.
      return [factoryRoute({ members, open }), factoryRoute({ members, open, drop: () => this.factoryViews.get(id)?.drop?.mine === true })];
    });
  }

  /** The factories whose drop keeps your mail for outside friends (BLG-1565): friends get passes to it. */
  factoryDropHosts(): DropHost[] {
    return this.factoryViewList().flatMap((v) => (v.drop?.address ? [{ drop: v.drop.address, on: v.drop.on && v.drop.mine, members: v.members.map((m) => m.peerId) }] : []));
  }

  /** Passes you took back: each factory you're in hands the list to its drop. */
  async sendTakeBack(list: TakeBack): Promise<void> {
    await Promise.all(
      this.factories().map(async (r) => {
        try {
          await mailOverLink(await this.openLink(r), '', list.member, { list }, 20_000, 'takeback');
        } catch {
          // The factory couldn't be reached: the passes end by themselves, and the list goes with the next one.
        }
      }),
    );
  }

  /** The factories you're in that relay links between their members (BLG-1562), as they last showed themselves. */
  factoryRelays(): RelayHost[] {
    // Locked to its company's Tailscale (BLG-1586): its relay answers only at its tailnet door.
    return this.factoryViewList().flatMap((v) => (v.relay ? [{ address: v.relay, name: v.name, members: v.members.map((m) => m.peerId), ...(v.lock && v.lock.state !== 'none' && v.lock.address ? { tailnet: v.lock.address } : {}) }] : []));
  }

  /** Each factory you're in as it shows itself to you now (one that doesn't answer keeps its last view, offline). */
  async refreshFactories(): Promise<readonly FactoryView[]> {
    const records = this.factories();
    await Promise.all(
      records.map(async (r) => {
        const id = deviceId(r.cert);
        try {
          const list = (await this.callFactory(id, 'factory.list', [])) as readonly FactoryView[];
          const view = list.find((v) => v.id === r.cert.device);
          if (view) this.factoryViews.set(id, view);
          // Locked to its company's Tailscale (BLG-1582): from now on the app dials only its tailnet door.
          const tailnet = view?.lock && view.lock.state !== 'none' ? (view.lock.address ?? r.tailnet) : undefined;
          this.book.update(id, { lastSeen: Date.now(), ...(view ? { name: view.name.slice(0, 64), version: view.version, tailnet } : {}) });
        } catch (err) {
          const last = this.factoryViews.get(id);
          if (last) this.factoryViews.set(id, { ...last, online: false });
          this.opts.log?.(`factory: couldn't reach ${r.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
    const live = new Set(records.map((r) => deviceId(r.cert)));
    for (const id of [...this.factoryViews.keys()]) if (!live.has(id)) this.factoryViews.delete(id);
    const views = this.factoryViewList();
    this.opts.onFactories?.(views);
    return views;
  }

  /** The views kept of the factories you're in. */
  factoryViewList(): FactoryView[] {
    return this.factories().flatMap((r) => this.factoryViews.get(deviceId(r.cert)) ?? []);
  }

  /** Your name as a factory shows it: this account's, else this computer's. */
  private youName(): string {
    return this.opts.youName?.() ?? this.opts.name();
  }

  /** Leave a factory here: it's gone from this app (the factory forgets the member when an admin removes them). */
  forgetFactory(id: string): void {
    const r = this.book.get(id);
    if (!r || r.kind !== 'factory') throw new Error('You aren’t in that factory');
    this.book.drop(new Set([r.cert.device]));
    this.factoryViews.delete(id);
    this.opts.onFactories?.(this.factoryViewList());
    this.opts.onChange?.();
  }

  /** Ask every computer what it has free (and swap sets on the way); one that doesn't answer is offline. */
  /** Update It, here on the computer. */
  private updateHere(mode: UpdateMode): Promise<UpdateAnswer> {
    if (!this.opts.updater) return Promise.resolve({ state: 'unsupported', running: [], message: `${this.opts.name()} can't update itself from your app: run \`beluga update\` there.` });
    return this.opts.updater.request(mode);
  }

  /**
   * Update It on one of your computers (BLG-777): `ask` says what runs there and updates only if
   * nothing does; `when-idle` updates once nothing runs; `now` stops what runs. It works across
   * protocol versions (the set's link, not the app protocol).
   */
  /**
   * Rename a computer or pick its icon (BLG-780): sent to it and kept there, so every device of
   * yours shows the same; this app shows it at once.
   */
  async look(id: string, look: { name?: string; icon?: MachineIcon }): Promise<MachineView | HereLook> {
    if (id === 'here' || id === this.here().id) return this.lookHere(look);
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const sent = Date.now();
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['info'], look } satisfies MachineSync));
    if (!answer) throw new Error(`${r.name} didn't answer: try again when it's online`);
    if (answer.info) this.live.set(id, { at: Date.now(), ok: true, rttMs: Date.now() - sent, info: answer.info });
    this.keepLook(id, answer.info);
    // Your phones and the renamed computer's other devices hear the new name now (BLG-1442).
    this.changed();
    return this.view(this.book.get(id)!);
  }

  /** This computer as Your Computers shows it in its own row (BLG-1442): its id, name and icon. */
  here(): HereLook {
    const icon = this.opts.icon?.();
    return { id: this.selfId(), name: this.opts.name(), ...(icon ? { icon } : {}) };
  }

  private selfId(): string {
    const self = this.set.self();
    return self ? deviceId(self) : 'here';
  }

  /**
   * Rename this computer, or pick its icon, from its own app or your phone (BLG-1442): kept in its own
   * settings like a rename from another device, then said to every device of yours at once.
   */
  private lookHere(look: { name?: string; icon?: MachineIcon }): HereLook {
    if (!this.opts.setLook) throw new Error('This computer can’t be renamed from here');
    if (look.name || look.icon) {
      this.opts.setLook(look);
      this.changed();
      this.syncAll();
    }
    return this.here();
  }

  /** What a device of yours says it's called now (BLG-1442): its list row follows at once. */
  private takeMe(cert: DeviceCert, me: MachineSync['me']): void {
    if (!me || !this.set.holds(cert)) return;
    const id = deviceId(cert);
    const r = this.book.get(id);
    if (!r) return;
    const live = this.live.get(id);
    const sameIcon = (icon?: string): boolean => !me.icon || me.icon === icon;
    if (me.name === r.name && sameIcon(r.icon) && (!live?.info || (live.info.name === me.name && sameIcon(live.info.icon)))) return;
    this.book.update(id, { name: me.name, ...(me.icon ? { icon: me.icon } : {}) });
    if (live?.info) this.live.set(id, { ...live, info: { ...live.info, name: me.name, ...(me.icon ? { icon: me.icon } : {}) } });
    this.changed();
  }

  /** This computer's name and icon for the sync frame (BLG-1442). */
  private meFrame(): Pick<MachineSync, 'me'> {
    const name = this.opts.name().trim().slice(0, 64);
    if (!name) return {};
    const icon = this.opts.icon?.();
    return { me: { name, ...(icon ? { icon } : {}) } };
  }

  /** What a computer says it's called and looks like, kept here for when it's offline. */
  private keepLook(id: string, info: MachineInfo | undefined): void {
    const r = this.book.get(id);
    if (!r || !info) return;
    if ((info.name && info.name !== r.name) || (info.icon && info.icon !== r.icon)) this.book.update(id, { ...(info.name ? { name: info.name } : {}), ...(info.icon ? { icon: info.icon } : {}) });
    // How to wake it (BLG-1332), kept for when it sleeps; an older computer says nothing and keeps what was.
    if (info.nics?.length && JSON.stringify(info.nics) !== JSON.stringify(r.wake)) this.book.update(id, { wake: info.nics });
  }

  /**
   * Set Up on one of your computers (BLG-1408): start it, ask how it's going, paste Claude's code,
   * or stop. Over the set's link, so it works with no screen open there (from the phone too).
   */
  async setUp(id: string, ask: SetupAsk): Promise<SetupRun> {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['setup'], setup: ask } satisfies MachineSync));
    if (!answer) throw new Error(`${r.name} didn’t answer: try again when it’s online`);
    if (answer.setupError) throw new Error(answer.setupError);
    if (!answer.setupRun) throw new Error(`${r.name} can’t set itself up from here yet: update Beluga there first`);
    return answer.setupRun;
  }

  async update(id: string, mode: UpdateMode): Promise<UpdateAnswer> {
    // The demo's devices play it out (demo-scene.ts, BLG-1433).
    if (this.opts.demoUpdate && this.opts.demo?.().some((m) => m.id === id)) return this.opts.demoUpdate(id, mode);
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['update'], update: { mode } } satisfies MachineSync));
    if (!answer?.updated) throw new Error(`${r.name} didn't answer the update (it may run a Beluga from before Update It: run \`beluga update\` there)`);
    return answer.updated;
  }

  /** On a device with the app: its window says how the update your other device asked for goes (BLG-1433). */
  appUpdateReport(report: AppUpdateReport): void {
    if (!this.opts.appUpdate) throw new Error('This Beluga updates with `beluga update`, not its window');
    this.opts.appUpdate.report(report);
  }

  /** The computers an app update to protocol `ipc` would leave unable to connect, for the update sheet to offer to update first. */
  leftBehind(ipc: number): Array<Pick<MachineView, 'id' | 'name' | 'version'>> {
    return leftBehind(ipc, this.list().map((m) => ({ id: m.id, name: m.name, ...(m.version ? { version: m.version } : {}), ...(m.info?.ipc !== undefined ? { ipc: m.info.ipc } : {}) }))).map(({ id, name, version }) => ({ id, name, ...(version ? { version } : {}) }));
  }

  async poll(): Promise<void> {
    if (this.stopped || !this.isApp()) return;
    await Promise.all(
      this.computers().map(async (r) => {
        const id = deviceId(r.cert);
        const ok = await this.syncWith(r, true).catch(() => false);
        if (!ok) this.live.set(id, { ...this.live.get(id), at: Date.now(), ok: false, rttMs: undefined });
      }),
    );
  }

  /** Whether a computer of yours answers right now (a sync, BLG-799). */
  async reach(id: string): Promise<boolean> {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) return false;
    if (await this.syncWith(r, true).catch(() => false)) return true;
    // Asleep (BLG-1332): on the same network it's woken with a magic packet, then asked again while it comes up.
    const wake = this.opts.wake ?? wakeOnLan;
    if (!r.wake?.length || !(await wake(r.wake).catch(() => false))) return false;
    this.opts.log?.(`machines: woke ${r.name} on this network; asking it again`);
    for (const ms of this.opts.wakeRetryMs ?? WAKE_RETRY_MS) {
      await new Promise((done) => setTimeout(done, ms));
      if (this.stopped) return false;
      if (await this.syncWith(r, true).catch(() => false)) return true;
    }
    return false;
  }

  /** Every device of your set this install knows (`beluga computers`: who may drive it). */
  devicesInSet(): SetDeviceView[] {
    return this.set.views();
  }

  /** Forget a device of yours, from here: it's cut off here at once and on the others as the sync reaches them (on your friends network too). */
  forget(id: string): { forgotten: string } {
    const cert = this.set.devices().find((c) => deviceId(c) === id);
    if (!cert) throw new Error('No device of yours has that id');
    this.set.forget(cert.device);
    this.merged([cert]);
    if (this.standsIn(id)) this.opts.setStandby?.(this.standbys().filter((x) => x !== id));
    this.opts.settings?.forget(id);
    this.opts.envSync?.forget(id);
    this.outbox.drop(id);
    return { forgotten: cert.name };
  }

  // ---- keeping the set in step

  /** Devices cut off here: phones lose their link and certificate, computers leave the book. */
  private merged(cut: readonly DeviceCert[]): void {
    if (!cut.length) return;
    // A phone paired here loses its certificate; one of your set linked here (BLG-809) loses its link.
    for (const c of cut) if (roleOf(c) === 'phone') this.opts.removePhone(deviceId(c));
    this.pushes.keepOnly(new Set(this.phones().map((c) => deviceId(c))));
    // Every link to or from it closes now: a screen driving this computer, this app's screens on it.
    for (const c of cut) this.closeLinks(c.device, 4010, 'This device was forgotten');
    // Off your friends network too: every computer of yours and every friend that hears stops talking to it (BLG-1486).
    for (const c of cut) if (roleOf(c) !== 'phone') this.net?.forgetDevice(c.device);
    // Its files kept here go with it.
    for (const c of cut) void this.files.clear(deviceId(c));
    for (const c of cut) void this.states.clear(deviceId(c));
    for (const c of cut) void this.copies.clear(deviceId(c)).catch(() => undefined);
    this.book.drop(new Set(cut.map((c) => c.device)));
  }

  /** This Mac's phones changed: the set follows (the holder signs it again) and the others hear. */
  private phonesChanged(): void {
    this.set.setPhones(this.opts.devices.all().map((r) => r.cert));
  }

  /** The set or a pairing changed: the host re-checks its node, and the others hear of the set. */
  private changed(): void {
    if (this.stopped) return;
    this.opts.onChange?.();
  }

  /** Tell every device of yours with an address what this install knows now. */
  syncAll(): void {
    if (this.stopped) return;
    for (const r of this.book.all()) this.pending.add(deviceId(r.cert));
    void this.flush();
  }

  private flushing?: Promise<void>;

  /** One round of syncs at a time; what's asked meanwhile goes in the next. */
  private flush(): Promise<void> {
    if (this.flushing) return this.flushing.then(() => (this.pending.size ? this.flush() : undefined));
    this.flushing = this.round().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async round(): Promise<void> {
    const due = [...this.pending];
    this.pending.clear();
    const failed: string[] = [];
    await Promise.all(
      due.map(async (id) => {
        const r = this.book.get(id);
        if (!r || !this.set.holds(r.cert)) return;
        const ok = await this.syncWith(r).catch((err: unknown) => {
          this.opts.log?.(`machines: couldn't reach ${r.name} to sync: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        });
        if (!ok) failed.push(id);
      }),
    );
    if (!failed.length || this.stopped) return;
    for (const id of failed) this.pending.add(id);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.flush(), this.opts.retryMs ?? SYNC_RETRY_MS);
    this.retry.unref();
  }

  /** Dial one device of yours, swap device sets, merge its answer; `info`: ask a computer what it has free too. */
  async syncWith(r: MachineRecord, info = false): Promise<boolean> {
    if (r.kind === 'factory') return this.syncFactory(r);
    // It doesn't know this install yet: the first sync introduces it, with your identity's key.
    const intro = r.introduce ? this.intro() : undefined;
    const socket = await this.openLink(r, intro?.pair);
    const env = await this.envFor(r.cert);
    // A computer without the app you let on your network gets your account's key, once a run (BLG-1486).
    const key = info ? this.keyFor(r.cert) : undefined;
    const ask: MachineSync = { ...this.set.syncFrame(), ...this.reachFrame(), ...this.meFrame(), ...this.othersFor(r.cert), ...this.settingsFor(r.cert), ...this.netDevicesFor(r.cert), ...env, ...(info ? { want: ['info' as const] } : {}), ...(key ? { standby: key } : {}) };
    const sent = Date.now();
    const answer = await exchange(socket, JSON.stringify(ask));
    if (!answer) return false;
    if (key) this.keyGiven.set(deviceId(r.cert), Date.now());
    if (info) this.live.set(deviceId(r.cert), { at: Date.now(), ok: true, rttMs: Date.now() - sent, ...(answer.info ? { info: answer.info } : {}) });
    this.keepLook(deviceId(r.cert), answer.info);
    this.takeMe(r.cert, answer.me);
    this.book.update(deviceId(r.cert), { lastSeen: Date.now() });
    this.merged(this.set.merge(answer));
    if (r.introduce && this.book.get(deviceId(r.cert))) this.book.update(deviceId(r.cert), { introduce: undefined });
    this.learn(r.cert, answer.reach);
    this.learnOthers(r.cert, answer.others);
    this.takeNetDevices(r.cert, answer.netDevices);
    if (this.set.holds(r.cert)) {
      this.takeSettings(r.cert, answer);
      await this.takeEnv(r.cert, answer);
    }
    if (answer.info?.screen) await this.promote(deviceId(r.cert));
    return true;
  }

  /** A factory hears only this account's device roster and forgets (BLG-1522): never settings, secrets or keys. */
  private async syncFactory(r: MachineRecord): Promise<boolean> {
    const socket = await this.openLink(r);
    const frame = this.set.syncFrame();
    const answer = await exchange(socket, JSON.stringify({ t: 'devset', ...(frame.roster ? { roster: frame.roster } : {}), forgotten: frame.forgotten } satisfies MachineSync));
    if (!answer) return false;
    this.book.update(deviceId(r.cert), { lastSeen: Date.now() });
    // What waits there for you (knocks, requests) comes with its view.
    void this.refreshFactories().catch(() => undefined);
    return true;
  }

  // ---- a computer that has the app becomes a peer (BLG-1409)

  private readonly promoting = new Set<string>();

  /**
   * A computer of yours said it runs the app (a PC that joined before Beluga knew its app was there):
   * this app, which holds your identity, signs it again as a peer and hands it your identity as its
   * standby copy, as a pairing with the app does. From then on each lists and drives the other.
   */
  private async promote(id: string): Promise<void> {
    const r = this.book.get(id);
    if (!r || kindOf(r.cert) !== 'computer' || !this.set.holds(r.cert) || !this.appHere() || this.promoting.has(id)) return;
    this.promoting.add(id);
    try {
      this.set.appCert(this.opts.name(), this.platform, { peer: true });
      const cert = this.set.issue({ device: r.cert.device, link: r.cert.link, box: r.cert.box, name: r.name.slice(0, 64), platform: r.cert.platform, role: 'app' }, { peer: true });
      this.set.add(cert);
      this.opts.log?.(`machines: ${r.name} has the app; it's one of your devices now, not a computer you only drive`);
      const socket = await this.openLink(this.book.get(id) ?? r);
      const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), ...this.reachFrame(), standby: identityPem(this.opts.identity) } satisfies MachineSync));
      if (answer) this.merged(this.set.merge(answer));
    } catch (err) {
      this.opts.log?.(`machines: couldn't make ${r.name} one of your devices yet: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.promoting.delete(id);
    }
  }

  /**
   * On a device made a peer (by a pairing, or later by promote): your identity kept as this computer's
   * copy, and your network starts here as one more computer of yours (BLG-1486).
   */
  private keepStandby(standby: Identity, from: DeviceCert): void {
    saveIdentity(path.join(this.opts.dir, STANDBY_IDENTITY), standby);
    this.opts.log?.(`machines: joined as one of your devices with the app, through ${from.name}; your friends network runs here too`);
    this.opts.keyChanged?.({ joined: true });
  }

  /**
   * Your identity from an app of yours: kept once this install is a peer (it made it one), or a computer
   * without the app you let on your network (BLG-1486). A copy already kept stays as it is.
   */
  private takeStandby(from: DeviceCert, pem: string | undefined): void {
    if (!pem || roleOf(from) !== 'app' || !this.set.holds(from) || this.set.holdsIdentity) return;
    const self = this.set.self();
    const allowedComputer = self !== undefined && kindOf(self) === 'computer' && this.set.holds(self) && this.standsIn(deviceId(self));
    if (!this.set.isPeer && !allowedComputer) return;
    const owner = this.set.owner().peerId;
    if (standbyIdentity(this.opts.dir, owner)) return;
    const standby = standbyOf(pem, owner);
    if (!standby) return;
    if (allowedComputer) {
      saveIdentity(path.join(this.opts.dir, STANDBY_IDENTITY), standby);
      this.opts.log?.(`machines: ${from.name} let this computer on your friends network`);
      // On for good: your network runs here from now on, also after a restart.
      this.opts.keyChanged?.({ joined: true });
      return;
    }
    const adder = this.set.devices().find((c) => c.device === from.device) ?? from;
    this.keepStandby(standby, adder);
  }

  /** Your account's key for `cert`'s computer, when it is one without the app you let on your network and hasn't had it from here lately. */
  private keyFor(cert: DeviceCert): string | undefined {
    const id = deviceId(cert);
    if (kindOf(cert) !== 'computer' || !this.set.holds(cert) || !this.standsIn(id) || Date.now() - (this.keyGiven.get(id) ?? Number.NEGATIVE_INFINITY) < KEY_AGAIN_MS) return undefined;
    const signer = this.set.signer();
    return signer ? identityPem(signer) : undefined;
  }

  /**
   * Let a computer without the app on your friends network as one more of your computers, always on
   * (Be Me While My Devices Sleep), or no longer: a synced setting, so every device of yours agrees. It
   * gets your account's key at the next ask; turned off, it drops its copy and leaves the network by
   * itself when the setting reaches it.
   */
  allowStandIn(id: string, allow: boolean): MachineView {
    const r = this.book.get(id);
    // A factory is its own person (BLG-1522): it never takes your account's key.
    if (r?.kind === 'factory') throw new Error('A factory never holds your account: it stays its own person on the network');
    if (!r || !this.drives(r) || kindOf(r.cert) !== 'computer') throw new Error('Only a computer of yours without the app can be one of your computers on the network');
    if (!this.opts.setStandby) throw new Error('This Beluga can’t change that');
    const others = this.standbys().filter((x) => x !== id);
    this.opts.setStandby(allow ? [...others, id] : others);
    this.keyGiven.delete(id);
    this.syncAll();
    if (allow) void this.poll().catch(() => undefined);
    return this.view(r);
  }

  /**
   * On a computer without the app: the synced setting no longer lets it on your network, so its copy of
   * your account's key goes (its network stops: keyChanged). Never on a Mac or PC with the app.
   */
  dropKeyIfNotAllowed(): void {
    const self = this.set.self();
    if (!self || kindOf(self) !== 'computer' || this.standsIn(deviceId(self))) return;
    const file = path.join(this.opts.dir, STANDBY_IDENTITY);
    if (!standbyIdentity(this.opts.dir, this.set.owner().peerId)) return;
    rmSync(file, { force: true });
    this.opts.log?.('machines: this computer is no longer on your friends network; its copy of your key is gone');
    this.opts.keyChanged?.({ joined: false });
  }

  /** Your account's list of computers on the network for `cert`'s device: never a phone. */
  private netDevicesFor(cert: DeviceCert): Pick<MachineSync, 'netDevices'> {
    if (!this.net || roleOf(cert) === 'phone' || !this.set.holds(cert)) return {};
    const list = this.net.ownDeviceList();
    return list ? { netDevices: list } : {};
  }

  /** A list another device of yours sent: your network here takes it (it checks it's your account's). */
  private takeNetDevices(from: DeviceCert, raw: unknown): void {
    if (raw === undefined || !this.net || roleOf(from) === 'phone' || !this.set.holds(from)) return;
    try {
      this.net.takeOwnDevices(raw);
    } catch (err) {
      this.opts.log?.(`machines: couldn't take ${from.name}'s list of your computers: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Update It for this device with the app (BLG-1433): it can, and how it goes now. */
  private appUpdateFrame(): Pick<MachineInfo, 'updatesApp' | 'appUpdate'> {
    if (!this.opts.appUpdate) return {};
    const now = this.opts.appUpdate.progress();
    return { updatesApp: true, ...(now ? { appUpdate: now } : {}) };
  }

  /** This install runs the app (a Mac or PC you sit at). */
  private screenHere(): boolean {
    return !this.opts.demo && (this.opts.screen ?? hasScreen)();
  }

  // ---- peers finding each other (BLG-1335)

  /** Let My Other Devices Run Work Here (BLG-1338): this device's own setting, on unless you turned it off. */
  othersRunHere(): boolean {
    return this.opts.settings?.current().othersRunHere !== false;
  }

  /** What a peer says of where it's dialed, on every sync (a computer or a plain app says nothing). */
  private reachFrame(): { reach?: DeviceReach } {
    if (!this.set.isPeer) return {};
    let address: string;
    try {
      address = this.opts.address();
    } catch {
      return {};
    }
    const relay = this.opts.relayUrl();
    return { reach: { address, relays: relay ? [relay] : [], device: this.set.self()!.device, ...(this.othersRunHere() ? {} : { closed: true as const }) } };
  }

  /** The computers without the app you let on your network (the synced standbyComputers, BLG-1440/1486). */
  private standbys(): string[] {
    const list = this.opts.settings?.current().standbyComputers;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  }

  private standsIn(id: string): boolean {
    return this.standbys().includes(id);
  }

  /** Peers that said they don't run your other devices' work now (BLG-1338). */
  private readonly closed = new Set<string>();

  /** Links that came in on the introduction key (their stand-in certificates). */
  private readonly intros = new WeakSet<DeviceCert>();
  private introKeys?: { readonly peerId: string; readonly pair: KeyPair; readonly hex: string; readonly cert: DeviceCert };

  /** Your identity's introduction key, while this install has your identity (held, or its standby copy). */
  private intro(): { readonly pair: KeyPair; readonly hex: string; readonly cert: DeviceCert } | undefined {
    const owner = this.set.owner();
    const you = this.set.holdsIdentity ? this.opts.identity : standbyIdentity(this.opts.dir, owner.peerId);
    if (!you) return undefined;
    if (this.introKeys?.peerId !== you.peerId) {
      const pair = introKeyPair(you) as KeyPair;
      const h = pair.publicKey.toString('hex');
      // What accept() is handed for such a link: nobody's certificate, only a marker.
      const cert: DeviceCert = { v: 1, owner: owner.peerId, ownerKey: owner.key, device: h, link: h, box: h, name: 'A new device of yours', platform: 'macos', role: 'app', issuedAt: 0, sig: '' };
      this.intros.add(cert);
      this.introKeys = { peerId: you.peerId, pair, hex: h, cert };
    }
    return this.introKeys;
  }

  private introCert(linkHex: string): DeviceCert | undefined {
    const intro = this.intro();
    return intro && intro.hex === linkHex ? intro.cert : undefined;
  }

  /**
   * A new device of yours introduced itself: the set it signed (your identity's), and which device it
   * is and where it's dialed. It's kept and answered; from now on it dials with its own key.
   */
  private introduced(socket: MessageSocket, frame: MachineSync | undefined): void {
    const device = frame?.reach?.device;
    if (!frame || !device) return socket.close(4001, 'Expected the device set');
    this.merged(this.set.merge(frame));
    const them = this.set.devices().find((c) => c.device === device && kindOf(c) === 'peer');
    if (!them) return socket.close(4010, 'That device isn’t one of yours');
    this.learn(them, frame.reach);
    this.book.update(deviceId(them), { lastSeen: Date.now() });
    // A copy that just became one of your computers: each network learns the other's address now (BLG-1486).
    this.takeNetDevices(them, frame.netDevices);
    socket.send(JSON.stringify({ ...this.set.syncFrame(), ...this.reachFrame(), ...this.netDevicesFor(them) } satisfies MachineSync));
    socket.close(1000);
  }

  /** A peer of yours said where it's dialed: it's kept (or its address brought up to date), so it's listed and driven. */
  private learn(from: DeviceCert, reach: DeviceReach | undefined): void {
    if (!reach) return;
    const cert = this.set.devices().find((c) => c.device === from.device);
    if (!cert || kindOf(cert) !== 'peer' || cert.device === this.set.self()?.device) return;
    const id = deviceId(cert);
    if (reach.closed) this.closed.add(id);
    else this.closed.delete(id);
    const known = this.book.get(id);
    if (!known) {
      this.book.add({ cert, address: reach.address, relays: reach.relays, name: cert.name, pairedAt: Date.now(), lastSeen: Date.now() });
      this.opts.log?.(`machines: ${cert.name} is a device of yours with the app; listed`);
      return;
    }
    if (known.address !== reach.address || known.relays.join() !== reach.relays.join()) this.book.update(id, { address: reach.address, relays: reach.relays });
  }

  /** Where this install dials your other computers and peers, for `to`'s device (never to a phone, never `to` itself). */
  private othersFor(to: DeviceCert): Pick<MachineSync, 'others'> {
    if (roleOf(to) === 'phone' || !this.isApp()) return {};
    const others = this.book
      .all()
      .filter((r) => isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== to.device)
      .slice(0, 32)
      .map((r) => ({ device: r.cert.device, address: r.address, relays: r.relays.slice(0, 4) }));
    return others.length ? { others } : {};
  }

  /**
   * Your devices another one of yours dials (BLG-1430): one of your set this install doesn't know an address
   * for yet is kept, so a device added from any Mac or PC of yours is listed on all of them. Known ones keep
   * the address they said themselves.
   */
  private learnOthers(from: DeviceCert, others: MachineSync['others']): void {
    if (!others?.length || !this.isApp() || !this.set.holds(from) || roleOf(from) === 'phone') return;
    const self = this.set.self()?.device;
    for (const o of others) {
      const cert = this.set.devices().find((c) => c.device === o.device);
      if (!cert || !isDriven(cert) || cert.device === self || this.book.get(deviceId(cert))) continue;
      this.book.add({ cert, address: o.address, relays: o.relays, name: cert.name, pairedAt: Date.now() });
      this.opts.log?.(`machines: ${cert.name} is a device of yours ${from.name} knows; listed`);
    }
  }

  /** A device was signed again (an app became a peer): the book keeps its newest certificate. */
  private followCerts(): void {
    for (const r of this.book.all()) {
      const cert = this.set.devices().find((c) => c.device === r.cert.device && c.issuedAt > r.cert.issuedAt);
      if (cert) this.book.add({ ...r, cert });
    }
  }

  // ---- your settings on every device (BLG-805)

  /** Your settings as this install tells `cert`'s device (with your secrets only where they sync). */
  private settingsFor(cert: DeviceCert): Pick<MachineSync, 'settings'> {
    const sync = this.opts.settings;
    if (!sync || roleOf(cert) === 'phone') return {};
    return { settings: sync.frame({ id: deviceId(cert) }, this.set.holdsIdentity) };
  }

  private takeSettings(cert: DeviceCert, frame: MachineSync): void {
    if (frame.settings === undefined || roleOf(cert) === 'phone') return;
    this.opts.settings?.merge({ id: deviceId(cert), name: cert.name, role: roleOf(cert) }, frame.settings, this.set.holdsIdentity);
  }

  /** Your Devices Keep the Same .env Files and Variables (BLG-1418): on unless you turned it off (synced). */
  keepsSameEnv(): boolean {
    return this.opts.settings?.current().sameEnvOnDevices !== false;
  }

  /**
   * Whether `cert`'s device keeps the same .env files and variables as this one, with no ask: both are
   * devices of yours with the app (an app or a peer, never a headless computer or a phone), and it's on.
   */
  sameEnvWith(cert: DeviceCert): boolean {
    const kind = kindOf(cert);
    return this.keepsSameEnv() && this.isApp() && (kind === 'app' || kind === 'peer') && this.set.holds(cert) && cert.device !== this.set.self()?.device;
  }

  /** Your env files as this install tells `cert`'s device (only one with the app). */
  private async envFor(cert: DeviceCert): Promise<Pick<MachineSync, 'envFiles'>> {
    const env = this.opts.envSync;
    if (!env || !this.sameEnvWith(cert)) return {};
    const frame = await env.frame({ id: deviceId(cert) }).catch((err: unknown) => void this.opts.log?.(`env-sync: couldn't look at your env files: ${err instanceof Error ? err.message : String(err)}`));
    return frame ? { envFiles: frame } : {};
  }

  private async takeEnv(cert: DeviceCert, frame: MachineSync): Promise<void> {
    const env = this.opts.envSync;
    if (!env || frame.envFiles === undefined || !this.sameEnvWith(cert)) return;
    await env.merge({ id: deviceId(cert), name: cert.name }, frame.envFiles).catch((err: unknown) => void this.opts.log?.(`env-sync: couldn't take env files from ${cert.name}: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** Keep My Secrets in Sync With a computer (the one ask for it, in Settings), or stop; it hears at once. */
  keepSecrets(id: string, on: boolean): MachineView {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    if (!this.opts.settings) throw new Error('Settings don’t sync on this Beluga');
    this.opts.settings.setSecretsWith(id, on);
    this.syncAll();
    return this.view(r);
  }

  /** How your settings sync: how many, and the conflicts to say. */
  settingsSync(): SettingsSyncView {
    return this.opts.settings?.view() ?? { synced: 0, conflicts: [] };
  }

  clearSettingsConflicts(): void {
    this.opts.settings?.clearConflicts();
  }

  private view(r: MachineRecord): MachineView {
    const live = this.live.get(deviceId(r.cert));
    // Online while its last answer is recent; an ask that failed says offline at once.
    const grace = (this.opts.pollMs ?? POLL_MS) * ONLINE_GRACE;
    const fresh = live?.ok && Date.now() - live.at < grace;
    // Just added and never answered an ask yet (its first one can be slow): still being looked for, never offline (BLG-1409).
    const justAdded = !live?.info && Date.now() - r.pairedAt < Math.max(grace, JUST_ADDED_MS);
    const status = !live ? 'unknown' : fresh ? 'online' : justAdded ? 'unknown' : 'offline';
    const skew = skewOf(IPC_VERSION, live?.info?.ipc);
    // A device with the app whose app updates from here (BLG-1433) has Update It like a server.
    const words = skewWords(r.name, live?.info?.version ?? r.version, skew, kindOf(r.cert) === 'peer' && !live?.info?.updatesApp);
    return {
      id: deviceId(r.cert),
      name: live?.info?.name ?? r.name,
      ...((live?.info?.icon ?? r.icon) ? { icon: (live?.info?.icon ?? r.icon) as MachineIcon } : {}),
      platform: r.cert.platform,
      ...(kindOf(r.cert) === 'peer' ? { peer: true as const } : {}),
      ...(this.closed.has(deviceId(r.cert)) ? { closed: true as const } : {}),
      ...(r.version ? { version: r.version } : {}),
      pairedAt: r.pairedAt,
      ...(r.lastSeen !== undefined ? { lastSeen: r.lastSeen } : {}),
      status,
      ...(status === 'online' && live?.rttMs !== undefined ? { rttMs: live.rttMs } : {}),
      ...(live?.info ? { info: live.info } : {}),
      ...(live?.info?.kind ? { kind: live.info.kind } : {}),
      ...(live?.info?.region ? { region: live.info.region } : {}),
      ...(live?.info?.distro ? { distro: live.info.distro, ...(live.info.distroVersion ? { distroVersion: live.info.distroVersion } : {}) } : {}),
      skew,
      ...(words ? { readOnly: true, note: words.text, update: words.update } : {}),
      ...(this.opts.settings?.secretsOn(deviceId(r.cert)) ? { secrets: true } : {}),
      ...(r.ssh ? { ssh: r.ssh } : {}),
      ...(this.standsIn(deviceId(r.cert)) ? { standsIn: true as const } : {}),
    };
  }
}

/** The duty of telling your phones what friends say (companion/launch.ts): one computer of yours does it. */
export const PHONES_DUTY = 'phones';

const parseSync = (text: string): MachineSync | undefined => {
  try {
    const parsed = MachineSync.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Send one frame and wait for the one answer (or the close). */
function exchange(socket: MessageSocket, frame: string): Promise<MachineSync | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => (socket.terminate(), resolve(undefined)), SYNC_TIMEOUT_MS);
    socket.once('message', (text) => {
      clearTimeout(timer);
      resolve(parseSync(text));
      socket.close(1000);
    });
    socket.once('close', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    socket.send(frame);
  });
}
