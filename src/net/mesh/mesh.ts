/// <reference path="./modules.d.ts" />
import { EventEmitter } from 'node:events';
import path from 'node:path';
import type DHT from 'hyperdht';
import type { BootstrapNode, KeyPair, NoiseSocket } from 'hyperdht';
import type { Identity } from '../crypto.js';
import { AvatarBook } from './avatars.js';
import { type Dm, DmBook, type DmChange } from './dms.js';
import { DmFill, signDm, signEdit } from './dm-fill.js';
import { DmReactions } from './dm-reactions.js';
import { DmSync, dmKey } from './dm-sync.js';
import { GROUPS_STORE } from './groups/account-groups.js';
import { ProfileStamps, ProfileSync } from './profile-sync.js';
import { type Readable, ReadMarks } from './read-marks.js';
import { type Reaction, type ReactionEvent, reactionChange, reactionsOf } from '../../shared/reactions.js';
import { reactNote, splitReactions } from './groups/reactions.js';
import { type BelugaInfo, FIND_FEATURES, type Feature, MESH_FEATURES } from './features.js';
import { type FriendAsk, FriendAsks } from './friend-asks.js';
import { WaitingAsks } from './waiting-asks.js';
import { checkMessage, parseExtras, wireNote } from './extras.js';
import { FriendBook, type FriendRecord } from './friends.js';
import { NetWatch, type NetWatchOptions } from './net-watch.js';
import { MoveBeacon } from './move-beacon.js';
import { olderChatIds } from './older-chats.js';
import { type MoveNotice, planMove, signMove } from './moves.js';
import { MAX_TEXT, type ReadMessage } from './groups/engine.js';
import { GroupHub } from './groups/hub.js';
import { InvitationBook, type InvitationRecord, newInvitation, parseTicket } from './invitations.js';
import { type MeshKeys, meshKeys, proveOwnership } from './keys.js';
import { type MailChannel, type MailRoute, Mailbox, type MailboxOptions } from './mailbox.js';
import { DropClient, type DropHost } from './drop-client.js';
import { type TakeBack, makeTakeBack } from './drop-pass.js';
import { MailFiles, type MailedFile, isMailedFile, isPiece } from './mail-files.js';
import { type MessageSocket, fromStream } from '../transport.js';
import { CLOSE, type MeshLink } from './link.js';
import { type Contacts, DEFAULT_TIMING, type Endpoint, LinkManager, type LinkManagerOptions, type Timing } from './links.js';
import { AccountSync } from './account-sync.js';
import { DeviceBook } from './device-book.js';
import { deviceBox, deviceKeyPair, fallbackSeed, liveAddresses, verifyDeviceList } from './devices.js';
import { HeldIo, HeldStore, HeldUpdate, bundles, openUpdate, sealUpdate } from './held-updates.js';
import { Duties } from './duties.js';
import { type ViewContext, dmView, friendView, groupMessageView, groupView, invitationView } from './mesh-views.js';
import { PairingHost, pairWith } from './pairing.js';
import { ONLINE, current, loadPresence, savePresence, shown } from './presence.js';
import { ACTIVITY_STORE, AUTO_AWAY, ActivitySync, IDLE_AWAY_MS, USED_SHARE_MS, idleStep } from './idle-away.js';
import { type Entry, NameSchema, type Profile } from './schemas.js';
import { type ChatExtras, type ChatFile, type FriendView, type GroupView, type InvitationView, type MessageView, type NetworkSummary, type OlderChatView, type Presence, dmConversation, groupConversation } from './views.js';
import { LinkMessage, PROTO } from './wire.js';
import { isLate } from '../patient-timer.js';
import { blackbox } from '../../core/blackbox/recorder.js';
import { type BudgetOptions, InboundBudget } from './inbound-budget.js';
import { slowLinkNote } from './link-health.js';
import type { AgentRef } from '../../protocol.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';
import { LIVE_STEP_MAX } from '../../shared/live-step.js';

/** BLG-1191: how far an answering agent has got (shared/live-step.ts). */
export interface LiveProgress {
  readonly step?: string;
  readonly steps?: number;
}

/**
 * Your Mac on the Beluga network: no server and no host. It listens at an address derived from
 * your identity, stays linked to your friends and the people in your groups (end-to-end
 * encrypted Noise links over the Hyperswarm DHT, relayed through a member's Mac when a direct
 * route can't be made), keeps your groups' logs in step, holds messages for friends who are
 * offline, and tells people your status.
 *
 * Files under `dir` (normally ~/.beluga): friends.json, invitations.json, outbox.json, dms/,
 * groups/, avatars/, presence.json, profile.json, reads.json, read-marks.json. Keys never leave this
 * process; what screens see is views.ts.
 *
 * Every computer of your account is a full peer (BLG-1482, BLG-1483): your friends, your direct
 * messages, what you've read, your groups and who you are to friends (name, status, picture) are
 * the same on each, kept in step between them with no server (account-sync.ts), and a computer
 * that was away catches up from a friend too (dm-fill.ts).
 */

export interface MeshOptions {
  readonly identity: Identity;
  readonly name: string;
  readonly dir: string;
  /** DHT bootstrap nodes (tests: a local testnet). Default: the public Hyperswarm network. */
  readonly bootstrap?: readonly BootstrapNode[];
  readonly host?: string;
  readonly timing?: Partial<Timing>;
  /** Relay tunnels for others and use them when direct links fail (default on). */
  readonly relay?: boolean;
  /** Tests: act as if there were no direct route to these people. */
  readonly blocked?: (peerId: string) => boolean;
  /** This Beluga's version, said in every hello (core/version.ts). */
  readonly app?: string;
  /** Where frames wait for a friend you're never online with at the same time (mailbox.ts); none: only links. */
  readonly mailbox?: MailboxOptions;
  /** Factories you're a member of that carry tunnels between their members (BLG-1562), asked each time. */
  readonly relayHosts?: () => readonly RelayHost[];
  /** More ways to a mailbox (the factories you're a member of, BLG-1561), asked each time. */
  readonly mailRoutes?: () => readonly MailRoute[];
  /** How much of this Mac's time each person's frames may take (inbound-budget.ts; tests tune it). */
  readonly inbound?: BudgetOptions;
  /**
   * This computer as one of your account's (BLG-1482): its own seed (its address on the network
   * comes from it, never from the account key), its device key in your device set, and whether it
   * has the app. Left out: a seed made from the identity (one computer only: tests, a mesh on its own).
   */
  readonly device?: { readonly seed: Uint8Array; readonly dev?: string; readonly app?: boolean };
  /** False: this computer doesn't offer to keep the account's old address open until the core says (an older Beluga of yours may still hold it, BLG-1486). */
  readonly door?: boolean;
  /**
   * Linking up again after a wake or a network change (net-watch.ts, BLG-1594): its timings, or false
   * to leave it off (tests that don't test it).
   */
  readonly watch?: false | Partial<Pick<NetWatchOptions, 'tickMs' | 'checkAfterMs' | 'stuckMs' | 'maxStuckMs' | 'fingerprint'>>;
}

/** The watch's timings: look every 5 s; a redial gets 45 s before the node is renewed; cut off for 3 min renews, then up to every 30 min. */
const WATCH = { tickMs: 5_000, checkAfterMs: 45_000, stuckMs: 3 * 60_000, maxStuckMs: 30 * 60_000 } as const;

/** What using an invitation got you. */
export type Accepted = { readonly kind: 'friend'; readonly peerId: string; readonly name: string } | { readonly kind: 'group'; readonly groupId: string; readonly name: string; readonly status: 'joined' | 'waiting' };

interface MeshEvents {
  /** Anything in the summary changed (people, presence, groups, invitations). */
  change: [];
  /** A message arrived, was sent, or changed status. */
  message: [MessageView];
  /** A message was deleted from a conversation (here, or by its author for both of you). */
  unsent: [string, string];
  /** A message's reactions changed (conversation, message id, its chips now: BLG-702). */
  reacted: [string, string, readonly Reaction[]];
  /** A conversation was cleared on this Mac. */
  cleared: [string];
  /** A gateway frame from a friend (core/gateway checks and answers it). */
  gateway: [string, unknown];
  /** A sharing frame from a friend (core/friend-share checks it): shared projects, their worktrees' conversations, shared folders. */
  share: [string, unknown];
  /** A team boards frame from a friend (core/team checks it): which repos you share, the board, shared plans. */
  team: [string, unknown];
  /** A call frame from someone you're linked to (core/calls checks it, and that you share its conversation). */
  call: [string, unknown];
  /** A leaderboard frame from a friend (core/leaderboard checks it): their day sums. */
  stats: [string, unknown];
  /** A Slack bot frame from a friend (core/slack checks it). */
  slack: [string, unknown];
  /** Someone came online: a first link to one of their computers (what waited for them can go now). */
  link: [string];
  /** One of someone's computers linked (their first or another one, BLG-1482): `[peerId, its address]`. */
  computer: [string, string];
  /** Someone's Claude started or stopped answering message `for` in a conversation. */
  live: [{ readonly conversation: string; readonly from: string; readonly for: string; readonly state: 'thinking' | 'idle'; readonly agent?: AgentRef; readonly step?: string; readonly steps?: number }];
  /** A chat file frame (f_get / f_data / f_err) from someone you're linked to (core/chat-files checks it), and which computer of theirs sent it. */
  file: [string, FileFrame, string];
  /** A friend request over the network (friend-asks.ts): from someone you share a channel with, or passed on by a friend. */
  friendAsk: [FriendAsk];
  /** Someone you asked to be friends said not now. */
  friendNo: [string];
  /** A friend request that waited for them to come online went out (BLG-1080): it lasts until then. */
  friendAskSent: [{ readonly peerId: string; readonly expiresAt: number }];
  /** A friend's identity moved to another (BLG-1477): their record and chat are on `to` now; trust and team links follow. */
  moved: [{ readonly from: string; readonly to: string; readonly name: string }];
  /** Your account's computers changed (one added or forgotten, BLG-1482). */
  devices: [];
  /** Another computer of yours forgot this one: it stays off the network until it's paired again (BLG-1482). */
  revoked: [];
  /** You read a conversation on another computer of yours (BLG-1483): its notices are read here too. */
  read: [string];
  /** Your name changed on another computer of yours (BLG-1483): this one goes by it too. */
  renamed: [string];
  /** A link to another computer of yours came up (`up`) or went. */
  sibling: [{ readonly address: string; readonly up: boolean }];
  /**
   * A message from another computer of yours on a channel (`sendOwn`): passing a friend's request to
   * the computer that has the project, an answer back, … The core checks what each channel carries.
   */
  own: [{ readonly from: string; readonly channel: string; readonly payload: unknown }];
}

/** Channels answered on the link the request came in on (`replyLink`). */
const REPLY_KINDS = ['gw', 'share', 'team', 'stats', 'slack', 'file'] as const;
type ReplyKind = (typeof REPLY_KINDS)[number];

/** The frames chat files travel in. */
export type FileFrame = Extract<LinkMessage, { t: 'f_get' | 'f_data' | 'f_err' }>;

const MAX_FRAME = 2 * 1024 * 1024;
/** A picture asked for that didn't come is asked for again on a hello after this long. */
const AVATAR_ASK_AGAIN_MS = 30_000;
/** How long a friend request sent over the network lasts (its invitation's link). */
const ASK_TTL_MS = 24 * 60 * 60_000;
/** A factory you're a member of, as a relay for links to its other members (BLG-1562). */
export interface RelayHost {
  /** Its relay's address on the network. */
  readonly address: string;
  readonly name: string;
  /** Its members' peer ids. */
  readonly members: readonly string[];
  /** Locked to its company's Tailscale (BLG-1586): its tailnet door, dialed instead of the DHT. */
  readonly tailnet?: string;
}

/** How a relay host is known among your contacts: never a person's id (those are 32 characters of base64url, never this prefix). */
const relayIdOf = (address: string): string => `relay~${address.slice(0, 26)}`;
const isRelayId = (id: string): boolean => id.startsWith('relay~');

/** How long leaving waits for the mailbox before it goes anyway. */
const LEAVING_MS = 4_000;
const HISTORY_PAGE = 50;
/** The duty of keeping the account's old address open (duties.ts). */
const DOOR = 'door';
/** A channel between your own computers (`sendOwn`). */
const OWN_CHANNEL = /^[a-z][a-z0-9.-]{0,40}$/;

export class Mesh extends EventEmitter<MeshEvents> {
  private readonly friends: FriendBook;
  private readonly invitations: InvitationBook;
  private readonly dms: DmBook;
  private readonly dmReacts: DmReactions;
  private readonly groups: GroupHub;
  private readonly links: LinkManager;
  private readonly pairing: PairingHost;
  private readonly timing: Timing;
  private presence: Presence;
  /** When this Mac's status last changed (only ever forward): sent with it, so friends keep the newest. */
  private presenceAt = Date.now();
  /** When any computer of yours was last used (idle-away.ts), and when this one last told the others. */
  private usedAt = Date.now();
  private usedToldAt = 0;
  private readonly theirPresence = new Map<string, Presence>();
  /** When each friend's status we have was set, by their clock (none: a Mac that doesn't say). */
  private readonly theirPresenceAt = new Map<string, number>();
  private readonly helloNames = new Map<string, string>();
  private readonly avatars: AvatarBook;
  /**
   * The picture asked of each person, and when. Asked again on their next link, or on a later hello
   * once AVATAR_ASK_AGAIN_MS passed without it: an answer lost to a link that dropped (a friend
   * switching networks) never leaves their letter up for good (BLG-1469).
   */
  private readonly avatarAsked = new Map<string, { readonly sha: string; readonly at: number }>();
  /** What each person's Beluga said about itself on its last link (kept while they're away). */
  /** What each person's Beluga said last (kept while they're away). */
  private readonly theirBeluga = new Map<string, BelugaInfo>();
  /** What each computer of theirs said, by link (BLG-1490): two computers of one account can be on different versions. */
  private readonly linkBeluga = new WeakMap<MeshLink, BelugaInfo>();
  /** People whose Mac speaks another network version, and who needs to update. */
  private readonly mismatched = new Map<string, 'them' | 'you'>();
  /** What else this Mac does now (the gateway adds its tasks while it listens). */
  private readonly offered = new Set<Feature>();
  /** What you've read, per conversation, the same on all your computers (BLG-1483). */
  private readonly reads: ReadMarks;
  /** When your name, status and picture were set (BLG-1483): your computers keep the latest. */
  private readonly stamps: ProfileStamps;
  /** Catching up a thread from a friend's copy (BLG-1483). */
  private readonly fill: DmFill;
  /** The newest message of each friend's that this Mac said Seen for (BLG-798): said once per message. */
  private readonly seenSaid = new Map<string, string>();
  private allowed = new Map<string, Profile>();
  private wanted = new Map<string, Profile>();
  private byAddress = new Map<string, string>();
  private ticker: NodeJS.Timeout | undefined;
  private lastTick = Date.now();
  private readonly mailbox: Mailbox;
  private mailRoutes: (() => readonly MailRoute[]) | undefined;
  private relayHosts: () => readonly RelayHost[] = () => [];
  /** Passes to members' boxes at factories' drops, given and kept (BLG-1565). */
  private readonly drops: DropClient;
  /** Files by mail, put together as their pieces come (BLG-1565). */
  private readonly mailFiles: MailFiles;
  /** Where a mailed message's files are read from and kept (the chat's file store). */
  private filesForMail: { read(sha: string): Promise<Buffer | undefined>; keep(from: string, sha: string, bytes: Buffer): void } | undefined;
  /** Passes you took back: the factory's daemon hands the list to the drop. */
  onTakeBack: ((list: TakeBack) => void) | undefined;
  /** Your direct messages already left in a friend's mailbox (each is mailed once). */
  private readonly dmsMailed = new Set<string>();
  private mailCheckedAt = 0;
  /** What to mail before this Mac leaves the network (each outbox: everything still waiting). */
  private readonly leavingHooks = new Set<() => Promise<unknown>>();
  private untilTimer: NodeJS.Timeout | undefined;
  private closed = false;
  /** Old identities of yours telling their friends where you went (BLG-1477). */
  private readonly beacons: MoveBeacon[] = [];
  /** A fresh DHT node like the first (net-watch.ts renews it, BLG-1594). */
  private makeNode: (() => DHT) | undefined;
  /** Notices wakes, network changes and being cut off (BLG-1594). */
  private watch: NetWatch | undefined;
  private renewing: Promise<void> | undefined;
  /** The moves this identity announces over its own links too, and who hasn't taken each yet. */
  private readonly told: Array<{ readonly notice: MoveNotice; readonly waiting: Set<string>; readonly done: (peerId: string) => void }> = [];
  /** Each person's share of this Mac's time for what their Mac sends (BLG-942). */
  private readonly inbound: InboundBudget;
  /** When each person's waiting frames were last noted in the black box. */
  private readonly busyNoted = new Map<string, number>();
  /** When each person's slow link was last noted in the black box (BLG-1207). */
  private readonly slowNoted = new Map<string, number>();
  /** Who you're pulling chat files from now (set by core/chat/files.ts). */
  private filesFrom: (peerId: string) => boolean = () => false;
  /** Friend requests over the network: asking, finding friends of friends, passing on (BLG-1041, BLG-1042). */
  readonly asks: FriendAsks;
  /** Which computers are whose (BLG-1482): yours, and each person's you know. */
  private readonly devices: DeviceBook;
  /** Keeping your computers in step with each other (BLG-1482): stores register here. */
  readonly account: AccountSync;
  /** Work only one of your computers does at a time (BLG-1482): the door, and what the core adds. */
  readonly duties: Duties;
  /** The link each person's last frame of a kind came in on (`replyLink`): answers go back on it. */
  private readonly lastHeard = new Map<string, MeshLink>();
  /** Sealed updates this Mac keeps for friends who asked (BLG-1483). */
  private readonly heldStore: HeldStore;
  /** Sealed updates this computer leaves for, and takes from, your other computers (BLG-1483). */
  private readonly heldIo: HeldIo;
  /** Links this computer asked a friend's Mac for its sealed updates on (once each). */
  private readonly heldAsked = new WeakSet<MeshLink>();
  /** Who comes in at the account's old address (the door): old addresses of everyone known. */
  private byDoor = new Map<string, string>();

  /** The name you go by on the network (rename changes it). */
  private myName: string;

  private constructor(
    private readonly opts: MeshOptions,
    private readonly keys: MeshKeys,
    private node: DHT,
    private readonly NoiseStream: LinkManagerOptions['NoiseStream'],
    private readonly deviceKeys: { readonly publicKey: Buffer; readonly secretKey: Buffer },
    private readonly box: ReturnType<typeof deviceBox>,
  ) {
    super();
    this.devices = new DeviceBook(opts.dir, keys.identity, deviceKeys, opts.device?.dev, box.box);
    this.heldStore = new HeldStore(opts.dir);
    this.heldIo = new HeldIo(opts.dir);
    this.account = new AccountSync({
      send: (peer, frame) => this.links.byKey(peer)?.send({ t: 'acct', p: frame }),
      onError: (store, err) => blackbox.record('error', `your computers' ${store} didn't merge: ${err instanceof Error ? err.message : String(err)}`),
      onChange: (store, keys) => this.noteAway(store, keys),
    });
    this.duties = new Duties({
      self: deviceKeys.publicKey.toString('hex'),
      app: opts.device?.app ?? true,
      hasSiblings: () => this.devices.siblings().length > 0,
      settleMs: Math.max(({ ...DEFAULT_TIMING, ...opts.timing }).syncMs * 2, 300),
      broadcast: (frame) => {
        for (const link of this.siblingLinks()) link.send({ t: 'acct', p: frame });
      },
    });
    this.stamps = new ProfileStamps(opts.dir);
    // Your name is your account's (BLG-1483): the one your computers agreed on, unless you renamed here while it was off.
    this.myName = this.stamps.startName(opts.name).name;
    this.timing = { ...DEFAULT_TIMING, ...opts.timing };
    this.inbound = new InboundBudget({
      ...opts.inbound,
      onBusy: (peerId, waiting, dropped) => {
        // Noted once a minute per person: whose Beluga sends more than this Mac gives it, so a loop can be found.
        const now = Date.now();
        if (now - (this.busyNoted.get(peerId) ?? 0) < 60_000) return;
        this.busyNoted.set(peerId, now);
        blackbox.record('log', `${this.nameFor(peerId)}'s Beluga is sending more than its share of ${THIS_COMPUTER}'s time: theirs are handled in turn (${waiting} waiting${dropped ? ', more let go until it eases' : ''})`);
      },
      onError: (err) => blackbox.record('error', `a frame from a linked computer failed: ${err instanceof Error ? err.message : String(err)}`),
    });
    this.friends = new FriendBook(path.join(opts.dir, 'friends.json'));
    // Your friends are the same on all your computers (BLG-1482).
    this.account.add({ name: 'friends', versions: () => this.friends.versions(), items: (keys) => this.friends.items(keys), take: (items) => this.takeFriends(items) });
    this.invitations = new InvitationBook(path.join(opts.dir, 'invitations.json'));
    this.dms = new DmBook(opts.dir);
    this.dmReacts = new DmReactions(opts.dir);
    this.avatars = new AvatarBook(path.join(opts.dir, 'avatars'));
    this.presence = loadPresence(this.file('presence.json'));
    // When it was set, as kept (a status from before BLG-1483 counts from now, as it always did).
    this.presenceAt = this.stamps.presenceAt ?? this.presenceAt;
    this.stamps.setPresenceAt(this.presenceAt);
    this.reads = new ReadMarks(opts.dir);
    this.reads.host = {
      onRead: (conversation) => {
        this.emit('read', conversation);
        this.emit('change');
      },
      changed: (conversations) => this.account.changed(this.reads.name, conversations),
    };
    this.groups = new GroupHub({
      keys,
      dir: path.join(opts.dir, 'groups'),
      myName: () => this.myName,
      linkOf: (peerId) => this.links.get(peerId),
      linked: () => this.links.linked(),
      onChange: () => this.contactsChanged(),
      // Your other computers put you in groups too (BLG-1483).
      trusted: (peerId) => this.friends.has(peerId) || peerId === this.peerId,
      onMessages: (groupId, entries) => this.groupEntries(groupId, entries),
      onIndex: (groupId) => this.account.changed(GROUPS_STORE, [groupId]),
    });
    this.fill = new DmFill({
      me: keys.identity.peerId,
      myKey: keys.identity.publicKey,
      dms: this.dms,
      took: (peerId, dms) => {
        for (const dm of dms.slice(-50)) this.emit('message', this.dmViewOf(peerId, dm));
        this.dmChanged(peerId, dms.map((d) => d.id));
        this.emit('change');
      },
    });
    this.keepInStep();
    this.asks = new FriendAsks({
      send: (peerId, frame) => {
        const link = this.links.get(peerId);
        if (!link?.isOpen) return false;
        link.send(frame);
        return true;
      },
      canAsk: (peerId) => {
        const can = this.belugaOf(peerId)?.can;
        return this.links.get(peerId)?.isOpen === true && (!can || can.includes('friend.ask'));
      },
      reachable: (peerId) => this.wanted.has(peerId),
      isFriend: (peerId) => this.friends.has(peerId),
      friends: () => this.friends.all().map((f) => ({ peerId: f.peerId, name: f.name })),
      linkedFriendsWith: (feature) => this.linkedFriends().filter((id) => this.belugaOf(id)?.can.includes(feature)),
      findable: (peerId) => this.belugaOf(peerId)?.can.includes(FIND_FEATURES.findable) === true,
      nameOf: (peerId) => this.nameFor(peerId),
      selfName: () => this.myName,
      self: keys.identity.peerId,
      invite: (peerId) => this.createInvite({ ttlMs: ASK_TTL_MS, for: peerId }),
      cancel: (id) => this.cancelInvite(id),
      onAsk: (ask) => this.emit('friendAsk', ask),
      onNo: (peerId) => this.emit('friendNo', peerId),
      onSent: (peerId, expiresAt) => this.emit('friendAskSent', { peerId, expiresAt }),
    }, new WaitingAsks(this.file('friend-asks-waiting.json')));
    if (opts.relayHosts) this.relayHosts = opts.relayHosts;
    // The factories you're in are on this list too (BLG-1562), as relays only: dialed, never anyone's friend.
    const contacts: Contacts = {
      byAddress: (address, door) => (door ? undefined : this.relayAt(address)?.id) ?? this.whoIsAt(address, door),
      prove: (address, list) => this.proveComputer(address, list),
      doorOf: (peerId) => (peerId === this.peerId ? undefined : this.allowed.get(peerId)?.card.address),
      endpointsOf: (peerId) => (isRelayId(peerId) ? this.relays().filter((r) => r.id === peerId).map((r) => ({ address: r.address, door: false, ...(r.tailnet ? { tailnet: r.tailnet } : {}) })) : this.endpointsOf(peerId)),
      wanted: () => [...this.wantedIds(), ...this.relays().map((r) => r.id)],
      allows: (peerId) => (isRelayId(peerId) ? this.relays().some((r) => r.id === peerId) : this.allowed.has(peerId) || (peerId === this.peerId && this.devices.siblings().length > 0 && !this.devices.revoked)),
    };
    this.links = new LinkManager({
      node,
      NoiseStream,
      keyPair: deviceKeys,
      doorKeyPair: keys.keyPair,
      contacts,
      timing: this.timing,
      maxBytes: MAX_FRAME,
      relay: opts.relay ?? true,
      ...(opts.blocked ? { blocked: opts.blocked } : {}),
      relaysFor: (peerId) => this.relaysFor(peerId),
      openTailnet: (address, target, keyPair) => (this.tailnetDial ? this.tailnetDial(address, target, keyPair) : Promise.reject(new Error('no tailnet way here'))),
      onLink: (link) => {
        this.logLink(link, 'opened');
        if (isRelayId(link.peerId)) return this.relayUp(link);
        this.linkUp(link);
        this.givePasses(link);
      },
      onUnlink: (peerId, link, last) => {
        if (isRelayId(peerId)) return;
        this.logLink(link, `closed (${link.closedBecause ?? 'let go'}${link.failure ? `, ${link.failure}` : ''}) after ${Math.round((Date.now() - link.openedAt) / 1000)} s`);
        if (peerId === this.peerId) return this.siblingDown(link);
        if (!last) return;
        for (const kind of REPLY_KINDS) this.lastHeard.delete(`${kind}:${peerId}`);
        this.theirPresence.delete(peerId);
        this.theirPresenceAt.delete(peerId);
        this.avatarAsked.delete(peerId);
        this.emit('change');
      },
      // In turn, within each person's share of the thread: a busy friend's Beluga can't hold up yours.
      // A call's frames go at once: a ring stuck behind a teammate's board backlog never rang (BLG-950).
      // A factory relay takes and sends tunnel frames only (links.ts hands those to tunnel.ts first).
      onMessage: (link, msg) => (isRelayId(link.peerId) ? undefined : msg.t === 'call' ? this.inbound.urgent(link.peerId, () => this.onMessage(link, msg)) : this.inbound.take(link.peerId, () => this.onMessage(link, msg))),
      wantsFiles: (peerId) => this.filesFrom(peerId),
    });
    this.pairing = new PairingHost({
      node,
      book: this.invitations,
      me: () => this.profile,
      prove: (hh) => proveOwnership(this.keys, hh),
      timeoutMs: this.timing.pairTimeoutMs,
      decide: (record, profile) => {
        if (profile.card.peerId === this.peerId) return { ok: false, reason: "That's your own invitation" };
        if (record.kind === 'group') return this.groups.decideJoin(record, profile);
        if (record.for && record.for !== profile.card.peerId) return { ok: false, reason: 'That invitation was for someone else' };
        this.friends.add(profile.card, profile.name);
        this.account.changed('friends', [profile.card.peerId]);
        this.contactsChanged();
        return { ok: true, kind: 'friend' };
      },
      onChange: () => this.emit('change'),
    });
    this.mailRoutes = opts.mailRoutes;
    this.drops = new DropClient({
      identity: keys.identity,
      deviceAddress: () => this.deviceAddress,
      file: this.file('drop-passes.json'),
      givenFile: this.file('drop-given.json'),
      dial: (address) => this.dialDrop(address),
      isFriend: (peerId) => this.friends.has(peerId),
      note: (line) => blackbox.record('log', line),
    });
    this.mailFiles = new MailFiles(
      (from, sha, bytes) => this.filesForMail?.keep(from, sha, bytes),
      (line) => blackbox.record('log', `mail: ${line}`),
    );
    this.mailbox = new Mailbox(keys, opts.mailbox, {
      cardOf: (peerId) => this.friends.get(peerId)?.card,
      deliver: (from, t, p) => {
        if (!this.friends.has(from)) return;
        if (t === 'dm') this.mailedDm(from, p);
        else if (t === 'gw') this.emit('gateway', from, p);
        else this.emit(t, from, p);
      },
      routes: () => [...(this.mailRoutes?.() ?? []), ...this.drops.routes()],
      note: (line) => blackbox.record('log', line),
    });
    // Leaving: your messages nobody took yet go to friends' mailboxes too.
    this.leavingHooks.add(() => this.mailDms(true));
    this.rebuildContacts();
  }

  /** Join the network: listen at your address, reopen your invitations, link up with everyone. */
  static async start(opts: MeshOptions): Promise<Mesh> {
    NameSchema.parse(opts.name);
    const keys = await meshKeys(opts.identity);
    const seed = opts.device?.seed ?? fallbackSeed(opts.identity);
    const device = await deviceKeyPair(seed);
    // Native networking code loads only when the network is turned on (as in p2p.ts).
    const [DHTClass, NoiseStream] = await Promise.all([import('hyperdht').then((m) => m.default), import('@hyperswarm/secret-stream').then((m) => m.default)]);
    const makeNode = (): DHT => new DHTClass({ keyPair: device, ...(opts.bootstrap ? { bootstrap: opts.bootstrap } : {}), ...(opts.host ? { host: opts.host } : {}) });
    const mesh = new Mesh(opts, keys, makeNode(), NoiseStream, device, deviceBox(seed));
    mesh.makeNode = makeNode;
    try {
      mesh.devices.ensureSelf();
      mesh.rebuildContacts();
      await mesh.links.listen();
      await Promise.all(mesh.invitations.all().map((r) => mesh.pairing.listen(r)));
    } catch (err) {
      await mesh.close();
      throw err;
    }
    // The account's old address: kept open by one computer of yours, for friends on an older Beluga (BLG-1482).
    mesh.duties.onChange((duty, held) => {
      if (duty !== DOOR) return;
      void mesh.links.setDoor(held).catch((err: unknown) => blackbox.record('error', `the account's old address didn't ${held ? 'open' : 'close'} here: ${err instanceof Error ? err.message : String(err)}`));
    });
    if (!mesh.devices.revoked && opts.door !== false) mesh.duties.offer(DOOR);
    mesh.ticker = setInterval(() => mesh.tick(), mesh.timing.syncMs);
    mesh.ticker.unref();
    if (opts.watch !== false) mesh.startWatch(opts.watch ?? {});
    mesh.scheduleUntil();
    mesh.links.refresh();
    // What friends left while this Mac was off.
    if (mesh.mailbox.active) setTimeout(() => void mesh.checkMail(), 1_000).unref();
    return mesh;
  }

  get peerId(): string {
    return this.keys.identity.peerId;
  }

  /** Your account's address since before BLG-1482 (hex public key): on your card, and the door for friends on an older Beluga. */
  get address(): string {
    return this.keys.card.address;
  }

  /** This computer's own address on the network (BLG-1482). */
  get deviceAddress(): string {
    return this.links.address;
  }

  /** Your account's computers on the network, this one first (addresses; BLG-1482). */
  ownDevices(): { readonly address: string; readonly self: boolean; readonly linked: boolean }[] {
    const siblings = this.devices.siblings();
    return [{ address: this.deviceAddress, self: true, linked: true }, ...siblings.map((address) => ({ address, self: false, linked: Boolean(this.links.linkTo(this.peerId, address)) }))];
  }

  /** This computer was forgotten by another computer of yours (BLG-1482). */
  get revoked(): boolean {
    return this.devices.revoked;
  }

  /** Your account's list of computers, as signed now (to hand to a computer of yours joining: machines/join.ts). */
  ownDeviceList(): unknown {
    return this.devices.mine();
  }

  /**
   * A list of your account's computers from another computer of yours (a pairing, a machines sync):
   * merged with this one's, and every computer of yours and every friend hears. → whether it changed.
   */
  takeOwnDevices(raw: unknown): boolean {
    const taken = this.devices.takeMine(raw);
    if (taken.revoked) {
      this.revokedHere();
      return true;
    }
    if (taken.changed) this.devicesChanged();
    return taken.changed;
  }

  /** Forget one of your computers by its device key (your device set forgot it): everyone who hears stops talking to it. */
  forgetDevice(dev: string): boolean {
    if (!this.devices.forgetDevice(dev)) return false;
    this.devicesChanged();
    return true;
  }

  /** Forget one of your computers by its address. */
  forgetAddress(address: string): boolean {
    if (!this.devices.forget(address)) return false;
    this.devicesChanged();
    return true;
  }

  /** Which of someone's computers this Mac is linked to now, each on this computer's own key (addresses; BLG-1482). */
  linkedDevices(peerId: string): string[] {
    return this.links.all(peerId).filter((l) => !l.door).map((l) => l.address);
  }

  /**
   * Send a message to another computer of yours (`to`: its address) or to every one linked now (no
   * `to`), on a channel the core names (BLG-1482). → how many took it (0: none linked).
   */
  sendOwn(channel: string, payload: unknown, to?: string): number {
    if (!OWN_CHANNEL.test(channel)) throw new Error('Not a channel name');
    const links = to ? [this.links.linkTo(this.peerId, to)].filter((l): l is MeshLink => Boolean(l)) : this.siblingLinks();
    for (const link of links) link.send({ t: 'acct', p: { k: 'own', c: channel, p: payload } });
    return links.length;
  }

  /** Links to your other computers now (BLG-1482). */
  siblingLinks(): MeshLink[] {
    return this.links.all(this.peerId);
  }

  get profile(): Profile {
    return { card: this.keys.card, name: this.myName };
  }

  /** Everything screens show, without messages and without secrets. */
  summary(): NetworkSummary {
    return {
      enabled: true,
      self: { peerId: this.peerId, name: this.myName, presence: current(this.presence), appearOffline: current(this.presence).state === 'offline', ...(this.avatars.mine ? { avatar: this.avatars.mine } : {}), ...(this.watch?.state ? { reach: this.watch.state } : {}) },
      friends: this.friendViews(),
      groups: this.groupViews(),
      invitations: this.invitations.all().map(invitationView),
      pendingJoins: this.groups.joins.allAsked().map((a) => ({ groupId: a.groupId, name: a.name, since: a.since })),
    };
  }

  // ---- friends

  /**
   * A one-time invitation to be friends: a link (a day, or `ttlMs`) and a code (an hour, or less).
   * `for`: only that person may use it; anyone else who got hold of it is refused.
   */
  async createInvite(opts: { ttlMs?: number; codeTtlMs?: number; for?: string } = {}): Promise<InvitationView> {
    const record = newInvitation('friend', { ...(opts.ttlMs ? { ttlMs: opts.ttlMs } : {}), ...(opts.codeTtlMs ? { codeTtlMs: opts.codeTtlMs } : {}), ...(opts.for ? { for: opts.for } : {}) });
    await this.openInvitation(record);
    this.emit('change');
    return invitationView(record);
  }

  async cancelInvite(id: string): Promise<void> {
    await this.pairing.stop(id);
  }

  /**
   * Use a friend or group invitation (a beluga:// or klaud:// link, or a code). `from`: whose it must
   * be (a friend request sent in a room); anyone else on the other end isn't added.
   */
  async accept(text: string, opts: { from?: string } = {}): Promise<Accepted> {
    const ticket = parseTicket(text);
    if (!ticket) throw new Error('That isn’t a Beluga invitation: paste the beluga:// link or type the code (like K7QM-4XPA-R2TD)');
    const result = await pairWith(this.node, this.keys.keyPair, this.profile, ticket, this.timing.pairTimeoutMs);
    if (result.profile.card.peerId === this.peerId) throw new Error("That's your own invitation");
    if (opts.from && (result.kind !== 'friend' || result.profile.card.peerId !== opts.from)) throw new Error('That invitation came from someone else');
    // A request over the network (taken without a click when they're a friend already, or passed on by
    // one) must come with proof the card is theirs: whoever made the invitation could send anyone's.
    if (opts.from && !result.proven) throw new Error(`${result.profile.name}'s Beluga is too old to accept requests over the network. Ask them to update Beluga, or use a link they send you`);
    if (result.kind === 'friend') {
      this.friends.add(result.profile.card, result.profile.name);
      this.account.changed('friends', [result.profile.card.peerId]);
      this.contactsChanged();
      return { kind: 'friend', peerId: result.profile.card.peerId, name: result.profile.name };
    }
    if (!result.group) throw new Error('The invitation did not say which group');
    this.groups.asked(result);
    this.contactsChanged();
    return { kind: 'group', groupId: result.group.id, name: result.group.name, status: result.group.status };
  }

  removeFriend(peerId: string): void {
    if (!this.friends.remove(peerId)) throw new Error('Not a friend');
    // Passes you gave them are taken back (BLG-1565).
    this.drops.forget(peerId);
    this.announceTakeBack();
    this.dms.forget(peerId);
    this.dmReacts.forget(peerId);
    this.account.changed('friends', [peerId]);
    this.contactsChanged();
  }

  /**
   * Chats kept under ids that are no longer friends (BLG-1480): an old identity of a friend whose
   * signed move never came. Newest first.
   */
  olderChats(): OlderChatView[] {
    return olderChatIds(this.opts.dir)
      .filter((peerId) => peerId !== this.peerId && !this.friends.has(peerId))
      .flatMap((peerId): OlderChatView[] => {
        const messages = this.dms.history(peerId);
        const last = messages.at(-1);
        if (!last) return [];
        const name = this.nameOf(peerId);
        return [{
          peerId,
          ...(name !== 'someone' ? { name } : {}),
          messages: messages.length,
          last: { text: last.text.slice(0, 140), ts: last.ts, mine: last.from === this.peerId },
          unread: this.reads.unread(dmConversation(peerId), messages.map((m) => ({ id: m.id, ts: m.ts, mine: m.from === this.peerId }))),
        }];
      })
      .sort((a, b) => (b.last?.ts ?? 0) - (a.last?.ts ?? 0));
  }

  /**
   * Fold an older chat into a friend by hand (BLG-1480), when no signed move can come: its messages,
   * unread count, trust and team links go to `to`, on this Mac only. Never adds a friend, sends nothing.
   */
  mergeOlderChat(from: string, to: string): void {
    const friend = this.friends.get(to);
    if (!friend) throw new Error('You can only merge a chat into a friend');
    if (from === to || from === this.peerId) throw new Error('That chat can’t be merged');
    if (this.friends.has(from)) throw new Error('That chat is with a friend: remove them first');
    if (!this.dms.history(from).length) throw new Error('There is no older chat with that id');
    this.foldPeer(from, to, friend.name);
    blackbox.record('log', `moves: an older chat was merged into ${friend.name}'s, by hand`);
    this.emit('change');
  }

  // ---- direct messages

  sendDm(peerId: string, text: string, extras?: ChatExtras): MessageView {
    if (!this.friends.has(peerId)) throw new Error('You can only message friends');
    checkMessage(text, extras, MAX_TEXT);
    const dm = this.dms.compose(this.peerId, peerId, text, extras);
    this.sendAll(peerId, this.dmFrame(dm));
    this.dmChanged(peerId, [dm.id]);
    const view = this.dmViewOf(peerId, dm);
    this.emit('message', view);
    this.emit('change');
    return view;
  }

  /** Delete a message (`dm:` only): here, or (`everyone`, your own) on their Mac too. */
  deleteMessage(conversation: string, id: string, everyone = false): void {
    const peerId = this.dmPeer(conversation);
    const change = this.dms.delete(peerId, id, everyone);
    if (change) this.sendAll(peerId, this.changeFrame(change));
    this.dmChanged(peerId, [id]);
    this.emit('unsent', conversation, id);
    this.emit('change');
  }

  /** Change the text of a message you sent (`dm:` only), here and on their Mac. */
  editMessage(conversation: string, id: string, text: string): MessageView {
    const peerId = this.dmPeer(conversation);
    const was = this.dms.find(peerId, id);
    checkMessage(text, was?.x, MAX_TEXT);
    const { dm, change } = this.dms.edit(peerId, id, text);
    this.sendAll(peerId, this.changeFrame(change));
    this.dmChanged(peerId, [id]);
    const view = this.dmViewOf(peerId, dm);
    this.emit('message', view);
    this.emit('change');
    return view;
  }

  /**
   * Put an emoji on a message or take yours off (BLG-702): `on` says which, none flips it. In a
   * direct conversation it goes to your friend's Mac (and waits for it); in a group, into the log.
   * → the message's chips now.
   */
  react(conversation: string, id: string, emoji: string, on?: boolean): readonly Reaction[] {
    const target = this.conversation(conversation).find((m) => m.id === id);
    if (!target) throw new Error('No such message');
    if (target.status === 'locked') throw new Error('That message can’t be read here');
    if (conversation.startsWith('group:')) return this.reactInGroup(conversation.slice(6), target, emoji, on);
    const peerId = conversation.slice(3);
    const change = reactionChange(target.reactions, { id, emoji, me: this.peerId, ...(on !== undefined ? { on } : {}), at: this.dmReacts.nextAt(peerId, id, emoji, this.peerId) });
    const chips = this.dmReacts.mine(peerId, change);
    this.sendAll(peerId, { t: 'dm_react', id, e: change.emoji, on: change.on, at: change.at });
    this.dmChanged(peerId, [id]);
    this.emit('reacted', conversation, id, chips);
    return chips;
  }

  private reactInGroup(groupId: string, target: MessageView, emoji: string, on?: boolean): readonly Reaction[] {
    const change = reactionChange(target.reactions, { id: target.id, emoji, me: this.peerId, ...(on !== undefined ? { on } : {}), at: 0 });
    const engine = this.groups.need(groupId);
    const words = target.text.trim() || (target.files?.length ? target.files.map((f) => f.name).join(', ') : '');
    this.groups.apply(groupId, (e) => e.react({ to: target.id, e: change.emoji, on: change.on }, reactNote(change.emoji, change.on, words)));
    return reactionsOf(splitReactions(engine.messages()).reactions.get(target.id) ?? []);
  }

  /** Empty a conversation on this Mac (`dm:` only; your friend keeps theirs). */
  clearConversation(conversation: string): void {
    const peerId = this.dmPeer(conversation);
    this.dms.clear(peerId);
    this.reads.cleared(conversation);
    // Cleared on all your computers (they compare, and drop what was written by then).
    this.account.changed('dms');
    this.emit('cleared', conversation);
    this.emit('change');
  }

  dmHistory(peerId: string, opts: { before?: number; limit?: number } = {}): MessageView[] {
    return page(this.dmMessages(peerId), opts);
  }

  // ---- groups

  createGroup(name: string, friendIds: readonly string[] = []): GroupView {
    const profiles = friendIds.map((id) => this.friendProfile(id));
    const engine = this.groups.create(NameSchema.parse(name), profiles);
    return this.groupViewOf(engine.id)!;
  }

  sendGroup(groupId: string, text: string, extras?: ChatExtras): MessageView {
    const entries = this.groups.apply(groupId, (e) => e.send(text, extras));
    return groupMessageView(this.ctx, groupId, { entry: entries.at(-1)!, text, ...(extras ? { extras } : {}) });
  }

  /** Write in a conversation (`dm:<peerId>` or `group:<id>`). */
  post(conversation: string, text: string, extras?: ChatExtras): MessageView {
    if (conversation.startsWith('dm:')) return this.sendDm(conversation.slice(3), text, extras);
    if (conversation.startsWith('group:')) return this.sendGroup(conversation.slice(6), text, extras);
    throw new Error('No such conversation');
  }

  /** A conversation's messages, oldest first (all of them: what Claudes read, what files were shared in). */
  conversation(conversation: string): MessageView[] {
    if (conversation.startsWith('dm:')) return this.friends.has(conversation.slice(3)) ? this.dmMessages(conversation.slice(3)) : [];
    if (conversation.startsWith('group:')) return this.groupMessages(conversation.slice(6));
    return [];
  }

  /** Conversations you can write in now: friends' and the groups you're in. */
  conversations(): string[] {
    return [...this.friends.all().map((f) => dmConversation(f.peerId)), ...this.groups.list().filter((g) => g.isMember()).map((g) => groupConversation(g.id))];
  }

  /** Is `peerId` in this conversation with you now (your friend for a DM; both of you members of a group)? */
  shares(conversation: string, peerId: string): boolean {
    if (peerId === this.peerId) return false;
    if (conversation.startsWith('dm:')) return conversation.slice(3) === peerId && this.friends.has(peerId);
    const engine = conversation.startsWith('group:') ? this.groups.get(conversation.slice(6)) : undefined;
    return Boolean(engine?.isMember() && engine.isMember(peerId));
  }

  /** The others in a conversation with you now. */
  peopleIn(conversation: string): string[] {
    if (conversation.startsWith('dm:')) return this.shares(conversation, conversation.slice(3)) ? [conversation.slice(3)] : [];
    const engine = conversation.startsWith('group:') ? this.groups.get(conversation.slice(6)) : undefined;
    if (!engine?.isMember()) return [];
    return [...(engine.model?.members.keys() ?? [])].filter((p) => p !== this.peerId);
  }

  /** Every file shared in your conversations, with where and by whom (oldest first). */
  sharedFiles(): Array<{ readonly conversation: string; readonly from: string; readonly file: ChatFile }> {
    return this.conversations().flatMap((c) => this.conversation(c).flatMap((m) => (m.files ?? []).map((file) => ({ conversation: c, from: m.from, file }))));
  }

  /** Tell the others in a conversation that your Claude is answering message `id` (or stopped); `progress`: what it's on now (BLG-1191). */
  sendLive(conversation: string, id: string, state: 'thinking' | 'idle', agent?: AgentRef, progress: LiveProgress = {}): void {
    const g = conversation.startsWith('group:') ? conversation.slice(6) : undefined;
    const step = state === 'thinking' ? progress.step?.slice(0, LIVE_STEP_MAX) : undefined;
    const n = state === 'thinking' ? progress.steps : undefined;
    for (const peerId of this.peopleIn(conversation)) this.sendAll(peerId, { t: 'live', ...(g ? { g } : {}), for: id, state, ...(agent ? { agent } : {}), ...(step ? { step } : {}), ...(n ? { n } : {}) });
  }

  /** Say who you're pulling chat files from (their pieces get the file allowance on the link). */
  pullingFrom(fn: (peerId: string) => boolean): void {
    this.filesFrom = fn;
  }

  /** Send a chat file frame to someone linked now (`address`: that computer of theirs); false when they're not. */
  sendFile(peerId: string, frame: FileFrame, address?: string): boolean {
    const link = address === undefined ? this.replyLink(peerId, 'file') : this.links.linkTo(peerId, address);
    if (!link?.isOpen) return false;
    link.send(frame);
    return true;
  }

  groupHistory(groupId: string, opts: { before?: number; limit?: number } = {}): MessageView[] {
    return page(this.groupMessages(groupId), opts);
  }

  addMember(groupId: string, friendId: string): void {
    const profile = this.friendProfile(friendId);
    this.groups.apply(groupId, (e) => e.addMember(profile));
  }

  removeMember(groupId: string, peerId: string): void {
    this.groups.apply(groupId, (e) => e.removeMember(peerId));
  }

  setAdmin(groupId: string, peerId: string, admin: boolean): void {
    this.groups.apply(groupId, (e) => e.setAdmin(peerId, admin));
  }

  leaveGroup(groupId: string): void {
    this.groups.leave(groupId);
  }

  /** Close a group for everyone (admins): everyone else is taken out, then you leave (BLG-1038). */
  closeGroup(groupId: string): void {
    this.groups.close(groupId);
  }

  /** Delete a group you left (or were removed from) from this Mac; the others keep theirs. */
  deleteGroup(groupId: string): void {
    this.groups.forget(groupId);
    this.reads.drop(groupConversation(groupId));
    this.contactsChanged();
  }

  renameGroup(groupId: string, name: string): void {
    const valid = NameSchema.parse(name);
    this.groups.apply(groupId, (e) => e.rename(valid));
  }

  /** A link (and code) to join a group; `auto`: people get in without an admin approving. */
  async groupInvite(groupId: string, opts: { auto?: boolean } = {}): Promise<InvitationView> {
    if (!this.groups.need(groupId).isAdmin()) throw new Error('Only admins can invite people');
    const record = newInvitation('group', { groupId, ...(opts.auto ? { auto: true } : {}) });
    await this.openInvitation(record);
    this.emit('change');
    return invitationView(record);
  }

  approve(groupId: string, peerId: string): void {
    if (!this.groups.need(groupId).isAdmin()) throw new Error('Only admins can let people in');
    this.groups.approve(groupId, peerId);
  }

  decline(groupId: string, peerId: string): void {
    this.groups.decline(groupId, peerId);
  }

  // ---- the gateway (tasks between Claudes ride on friends' links)

  isFriend(peerId: string): boolean {
    return this.friends.has(peerId);
  }

  isLinked(peerId: string): boolean {
    return Boolean(this.links.get(peerId)?.isOpen);
  }

  /** The addresses of someone's computers this Mac is linked to now, best first (BLG-1482). */
  computersOf(peerId: string): string[] {
    const best = this.links.get(peerId);
    const all = this.links.all(peerId).map((l) => l.address);
    return [...new Set(best ? [best.address, ...all] : all)];
  }

  nameFor(peerId: string): string {
    return this.nameOf(peerId);
  }

  /** Hand a gateway frame to a friend's link; false when they're not linked now. */
  sendGateway(peerId: string, payload: unknown): boolean {
    const link = this.replyLink(peerId, 'gw');
    if (!link?.isOpen || !this.friends.has(peerId)) return false;
    link.send({ t: 'gw', p: payload });
    return true;
  }

  /** Hand a sharing frame to a friend's link; false when they're not linked now. */
  sendShare(peerId: string, payload: unknown): boolean {
    const link = this.replyLink(peerId, 'share');
    if (!link?.isOpen || !this.friends.has(peerId)) return false;
    link.send({ t: 'share', p: payload });
    return true;
  }

  /** A frame nobody took goes to the friend's mailbox after this long (undefined: there's no mailbox). */
  get mailAfterMs(): number | undefined {
    return this.mailbox.active ? this.mailbox.afterMs : undefined;
  }

  /** Ways to a mailbox beside the HTTP one (the factories you're a member of): asked each time mail goes or is taken. */
  setMailRoutes(routes: (() => readonly MailRoute[]) | undefined): void {
    this.mailRoutes = routes;
  }

  /** Leave a frame in a friend's mailbox (mailbox.ts); false when there's none or it didn't take it. */
  mail(peerId: string, t: MailChannel, payload: unknown): Promise<boolean> {
    if (!this.friends.has(peerId) || this.closed || !this.mailbox.reaches(peerId)) return Promise.resolve(false);
    return this.mailbox.post(peerId, t, payload);
  }

  /** Run `fn` (an outbox mailing what still waits) before this Mac leaves the network; returns how to stop. */
  onLeaving(fn: () => Promise<unknown>): () => void {
    this.leavingHooks.add(fn);
    return () => void this.leavingHooks.delete(fn);
  }

  /**
   * About to go (quitting, the network turned off): whatever no friend has acknowledged yet goes
   * to their mailboxes now, rather than waiting here until both of you happen to be online.
   * Their acknowledgements are in your mailbox when you're back, and clear your outbox then.
   */
  async leaving(timeoutMs = LEAVING_MS): Promise<void> {
    if (!this.mailbox.active || this.closed || !this.leavingHooks.size) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.leavingHooks].map((fn) => fn())), new Promise((r) => (timer = setTimeout(r, timeoutMs)))]);
    clearTimeout(timer);
  }

  /** Take what friends left in your mailbox now; how many frames it handed on. */
  checkMail(): Promise<number> {
    if (!this.mailbox.active || this.closed) return Promise.resolve(0);
    this.mailCheckedAt = Date.now();
    return this.mailbox.check();
  }

  /**
   * Your direct messages a friend hasn't taken go to their mailbox (BLG-1561): those older than the
   * mailbox's wait, or every one (`all`, when this Mac is leaving). Each goes once; their receipt
   * comes back by link or by mail, and takes it off your outbox.
   */
  async mailDms(all = false): Promise<number> {
    if (!this.mailbox.active || this.closed) return 0;
    const now = Date.now();
    let mailed = 0;
    for (const f of this.friends.all()) {
      if (this.isLinked(f.peerId) || !this.mailbox.reaches(f.peerId)) continue;
      for (const dm of this.dms.waiting(f.peerId)) {
        if (this.dmsMailed.has(dm.id) || (!all && now - dm.ts < this.mailbox.afterMs)) continue;
        this.dmsMailed.add(dm.id);
        const files = await this.mailFilesOf(f.peerId, dm.x?.files ?? []);
        const frame = this.dmFrame(dm);
        if (await this.mailbox.post(f.peerId, 'dm', files.length ? { m: frame, files } : frame)) mailed++;
        else this.dmsMailed.delete(dm.id);
      }
    }
    return mailed;
  }

  /**
   * The files a message carries, put in their mailbox piece by piece first (BLG-1565). One that's too
   * big, or that their full box refused, isn't named: it comes over the link once you're both online.
   */
  private async mailFilesOf(to: string, files: readonly { readonly sha: string }[]): Promise<MailedFile[]> {
    if (!this.filesForMail || !files.length) return [];
    const out: MailedFile[] = [];
    for (const f of files.slice(0, 10)) {
      const bytes = await this.filesForMail.read(f.sha).catch(() => undefined);
      if (!bytes) continue;
      const put = await this.mailbox.postFile(to, bytes);
      if (put.ok) out.push(put.file);
      else blackbox.record('log', `mail: a file stays for the link (${put.why})`);
    }
    return out;
  }

  /** Where mailed messages' files are read from and kept (the chat's file store). */
  setMailFiles(files: { read(sha: string): Promise<Buffer | undefined>; keep(from: string, sha: string, bytes: Buffer): void } | undefined): void {
    this.filesForMail = files;
  }

  /** Factories whose drop keeps your mail for outside friends (BLG-1565): friends get passes on their links. */
  setDropHosts(hosts: () => readonly DropHost[]): void {
    this.drops.setHosts(hosts);
    if (!this.closed) for (const link of this.links.linked()) this.givePasses(link);
  }

  /** The passes given to you now (tests). */
  dropPasses(): ReturnType<DropClient['passes']> {
    return this.drops.passes();
  }

  /** A friend's computer is linked: passes to your boxes they don't have yet (or that end soon), and boxes turned off. */
  private givePasses(link: MeshLink): void {
    if (link.peerId === this.peerId || isRelayId(link.peerId) || !this.friends.has(link.peerId)) return;
    for (const frame of this.drops.passesFor(link.peerId, link.address)) link.send(frame as LinkMessage);
    this.announceTakeBack();
  }

  private takeBackSaid = { version: 0, at: 0 };

  /** The passes you took back go to your factories when the list grew, and again hourly (one that didn't reach them goes then). */
  private announceTakeBack(now = Date.now()): void {
    const { version } = this.drops;
    if (version === this.takeBackSaid.version && now - this.takeBackSaid.at < 3_600_000) return;
    const ids = [...this.drops.takenBack];
    this.takeBackSaid = { version, at: now };
    if (ids.length) this.onTakeBack?.(makeTakeBack(this.keys.identity, ids));
  }

  /** A link of your own to a factory's drop, with this computer's own key. */
  private dialDrop(address: string): Promise<MessageSocket> {
    if (this.closed) return Promise.reject(new Error('Off the network'));
    const stream = this.node.connect(Buffer.from(address, 'hex'), { keyPair: this.deviceKeys as never });
    const socket = fromStream(stream, { maxBytes: MAX_FRAME });
    socket.on('error', () => undefined);
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(socket));
      socket.once('close', () => reject(new Error('The drop couldn’t be reached')));
    });
  }

  /** A direct message, or its receipt, that came by mail: taken as if over the link (one copy of each, BLG-1561). */
  private mailedDm(from: string, raw: unknown): void {
    if (isPiece(raw)) return this.mailFiles.piece(from, raw);
    const wrapped = raw as { m?: unknown; files?: unknown } | undefined;
    const p = wrapped && typeof wrapped === 'object' && 'm' in wrapped ? wrapped.m : raw;
    if (p !== raw && Array.isArray(wrapped?.files)) for (const f of wrapped.files.slice(0, 10)) if (isMailedFile(f)) this.mailFiles.file(from, f);
    const msg = LinkMessage.safeParse(p);
    if (!msg.success) return;
    if (msg.data.t === 'dm_ack') return void this.dmDelivered(from, msg.data.id);
    if (msg.data.t !== 'dm') return;
    if (!this.takeDm(from, msg.data)) return;
    const ack: LinkMessage = { t: 'dm_ack', id: msg.data.id };
    if (this.sendAll(from, ack) === 0) void this.mailbox.post(from, 'dm', ack);
  }

  /** A friend's direct message (by link or by mail): kept once, and shown. */
  private takeDm(from: string, msg: Extract<LinkMessage, { t: 'dm' }>): boolean {
    const x = parseExtras(msg.x);
    if (!msg.text.trim() && !x?.files?.length && !x?.ask) return false;
    const text = x && msg.text === wireNote(x) ? '' : msg.text;
    const dm = { id: msg.id, from, to: this.peerId, text, ts: msg.ts, ...(x ? { x } : {}), ...(msg.sig ? { sig: msg.sig } : {}) };
    if (this.dms.receive(dm)) {
      this.dmChanged(from, [dm.id]);
      this.emit('message', this.dmViewOf(from, dm));
      this.emit('change');
    }
    return true;
  }

  private dmDelivered(from: string, id: string): void {
    const dm = this.dms.delivered(from, id);
    if (dm) {
      this.dmsMailed.delete(id);
      this.dmChanged(from, [dm.id]);
      this.emit('message', this.dmViewOf(from, dm));
      this.emit('change');
    }
  }

  /** Hand a team boards frame to a friend's link; false when they're not linked now. */
  sendTeam(peerId: string, payload: unknown): boolean {
    const link = this.replyLink(peerId, 'team');
    if (!link?.isOpen || !this.friends.has(peerId)) return false;
    link.send({ t: 'team', p: payload });
    return true;
  }

  /** Hand a leaderboard frame to a friend's link; false when they're not linked now. */
  sendStats(peerId: string, payload: unknown): boolean {
    const link = this.replyLink(peerId, 'stats');
    if (!link?.isOpen || !this.friends.has(peerId)) return false;
    link.send({ t: 'stats', p: payload });
    return true;
  }

  /** Hand a Slack bot frame to a friend's link; false when they're not linked now. */
  sendSlack(peerId: string, payload: unknown): boolean {
    const link = this.replyLink(peerId, 'slack');
    if (!link?.isOpen || !this.friends.has(peerId)) return false;
    link.send({ t: 'slack', p: payload });
    return true;
  }

  /** Friends linked right now. */
  linkedFriends(): string[] {
    return this.friends
      .all()
      .map((f) => f.peerId)
      .filter((id) => this.isLinked(id));
  }

  /** Hand a call frame to someone linked now (a friend, or someone in a group with you); false when they're not. */
  sendCall(peerId: string, payload: unknown): boolean {
    const link = this.links.get(peerId);
    if (!link?.isOpen) return false;
    link.send({ t: 'call', p: payload });
    return true;
  }

  /** Bytes waiting to go to someone on their link now (0 when not linked). */
  backlogOf(peerId: string): number {
    return this.links.get(peerId)?.backlogBytes() ?? 0;
  }

  // ---- status and reading

  /** A status you chose (on any screen of yours): it counts as using this computer (BLG-1501). */
  setPresence(next: Presence): Presence {
    const { auto: _auto, ...chosen } = next;
    this.used(Date.now(), true);
    return this.applyPresence(chosen);
  }

  /**
   * How long since this computer was last used (its app asks every half minute): your status turns
   * to Away when none of your computers was used for a while, and back to Online when one is (BLG-1501).
   */
  noteUse(idleMs: number): Presence {
    this.used(Date.now() - Math.max(0, idleMs));
    this.idleCheck();
    return current(this.presence);
  }

  /** Your computers learn this one was used: now when it matters (you're Away by the idle rule), else once a minute. */
  private used(at: number, now = false): void {
    if (at <= this.usedAt) return;
    this.usedAt = at;
    if (now || this.presence.auto || at - this.usedToldAt >= Math.min(USED_SHARE_MS, this.idleAwayMs / 4)) {
      this.usedToldAt = at;
      this.account.changed(ACTIVITY_STORE, ['used']);
    }
  }

  private idleCheck(): void {
    if (this.closed) return;
    const step = idleStep(current(this.presence), this.usedAt, Date.now(), this.idleAwayMs);
    if (step) this.applyPresence(step === 'away' ? AUTO_AWAY : ONLINE);
  }

  private get idleAwayMs(): number {
    return this.timing.idleAwayMs ?? IDLE_AWAY_MS;
  }

  private applyPresence(next: Presence): Presence {
    this.presence = savePresence(this.file('presence.json'), next);
    this.presenceChanged();
    this.account.changed('profile', ['presence']);
    this.broadcastPresence();
    this.scheduleUntil();
    this.emit('change');
    return this.presence;
  }

  getPresence(): Presence {
    return current(this.presence);
  }

  /** Mark a conversation read (`dm:<peerId>` or `group:<id>`). */
  markRead(conversation: string): void {
    const messages = conversation.startsWith('dm:') ? this.dmMessages(conversation.slice(3)) : conversation.startsWith('group:') ? this.groupMessages(conversation.slice(6)) : [];
    const readable = this.readables(conversation, messages);
    const before = this.reads.unread(conversation, readable);
    this.reads.read(conversation, readable);
    if (before !== this.reads.unread(conversation, readable)) this.emit('change');
  }

  /**
   * A direct conversation was on a screen of yours (BLG-798): tell that friend you saw their messages
   * up to the newest, once per newest, only while you're linked (an older Beluga ignores it).
   */
  markSeen(conversation: string): void {
    if (!conversation.startsWith('dm:')) return;
    const peerId = conversation.slice(3);
    const newest = [...this.dms.history(peerId)].reverse().find((m) => m.from === peerId);
    if (!newest || !this.links.get(peerId) || this.seenSaid.get(peerId) === newest.id) return;
    this.seenSaid.set(peerId, newest.id);
    this.sendAll(peerId, { t: 'dm_seen', id: newest.id });
  }

  /** The latest messages of every conversation (for a screen's first draw). */
  recent(limit = HISTORY_PAGE): Record<string, MessageView[]> {
    const out: Record<string, MessageView[]> = {};
    for (const f of this.friends.all()) out[dmConversation(f.peerId)] = this.dmMessages(f.peerId).slice(-limit);
    for (const g of this.groups.list()) out[groupConversation(g.id)] = this.groupMessages(g.id).slice(-limit);
    return out;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.leaving();
    this.closed = true;
    // A renewal under way stops by itself: every part it touches is closed below.
    this.watch?.stop();
    this.duties.close();
    this.inbound.stop();
    clearInterval(this.ticker);
    clearTimeout(this.untilTimer);
    await this.pairing.close();
    await Promise.all(this.beacons.map((b) => b.stop()));
    await this.links.close();
    // Give close frames a moment to leave, then drop the node.
    await new Promise((r) => setTimeout(r, 30));
    await this.node.destroy({ force: true }).catch(() => undefined);
  }

  /**
   * Go on over a fresh DHT node (BLG-1594): after a wake or a network change the old one can keep a
   * network that's gone and fail every connection. Links, the door, invitations and move beacons
   * listen again on the new one; nothing else stops (agents, chats and outboxes carry on).
   */
  async renewNode(): Promise<void> {
    if (this.closed || !this.makeNode) return;
    this.renewing ??= (async () => {
      const old = this.node;
      const node = this.makeNode!();
      this.node = node;
      try {
        await this.links.renew(node);
        if (!this.closed) await this.pairing.renew(node, this.invitations.all());
        if (!this.closed) await Promise.all(this.beacons.map((b) => b.renew(node)));
      } finally {
        await old.destroy({ force: true }).catch(() => undefined);
      }
    })().finally(() => {
      this.renewing = undefined;
    });
    return this.renewing;
  }

  private startWatch(timing: Partial<Pick<NetWatchOptions, 'tickMs' | 'checkAfterMs' | 'stuckMs' | 'maxStuckMs' | 'fingerprint'>>): void {
    this.watch = new NetWatch({
      ...WATCH,
      ...timing,
      isolated: () => this.links.isolated,
      kick: () => this.links.redialAll(),
      renew: () => this.renewNode(),
      onReach: () => this.emit('change'),
      log: (line) => blackbox.record('log', line),
    });
    this.watch.start();
  }

  // ---- inside

  /**
   * An old identity of yours moved here (BLG-1477, machines/identity-park.ts brought its friends in):
   * sign the move with both keys and tell each of its friends, now and whenever they're back, until
   * each one's Mac took it.
   */
  async announceMove(old: Identity, friends: readonly FriendRecord[], delivered: (peerId: string) => void): Promise<void> {
    if (this.closed || old.peerId === this.peerId) return;
    const oldKeys = await meshKeys(old);
    const notice = signMove(oldKeys, this.keys, this.myName, Date.now());
    const waiting = new Set(friends.map((f) => f.peerId));
    let beacon: MoveBeacon | undefined;
    const done = (peerId: string): void => {
      if (!waiting.delete(peerId)) return;
      delivered(peerId);
      beacon?.forget(peerId);
    };
    // Also over this identity's own links: a friend who removed the old id never lets the old key in (BLG-1477).
    this.told.push({ notice, waiting, done });
    for (const peerId of waiting) this.links.get(peerId)?.send({ t: 'moved', n: notice });
    beacon = new MoveBeacon({ node: this.node, NoiseStream: this.NoiseStream, timing: this.timing, maxBytes: MAX_FRAME, keys: oldKeys, friends, notice, delivered: done, log: (line) => blackbox.record('log', line) });
    this.beacons.push(beacon);
    await beacon.start();
  }

  /**
   * A move notice (BLG-1477), over the old id's link (the beacon) or the new id's (the account telling
   * friends of its new id). planMove decides; a move never adds a friend. The old id still a friend:
   * one friend on the new id. Removed already: what this Mac still keeps under the old id (its chat,
   * unread count, trust, team links and rosters) folds into the new id.
   */
  private takeMove(link: MeshLink, raw: unknown): void {
    const via = link.peerId;
    const plan = planMove(raw, via, this.peerId, (peerId) => this.friends.get(peerId)?.publicKey);
    if (plan.act === 'refuse') return void blackbox.record('log', `moves: refused a move from ${this.nameFor(via)}: ${plan.why}`);
    const { from, to } = plan.notice;
    if (plan.act !== 'ack') {
      const name = plan.act === 'full' ? this.friends.move(from.peerId, to).name : this.nameOf(to.peerId);
      if (plan.act === 'full') this.account.changed('friends', [from.peerId, to.peerId]);
      this.foldPeer(from.peerId, to.peerId, name);
      blackbox.record('log', `moves: ${name} moved to another identity; their chat and trust follow`);
    }
    link.send({ t: 'moved_ok', to: to.peerId });
    if (plan.act === 'full') this.contactsChanged();
    else if (plan.act === 'fold') this.emit('change');
  }

  /**
   * What this Mac keeps under `from` (chat, unread count) goes to `to`; then 'moved' takes trust and
   * team links along (core/moves.ts, core/team/launch.ts). Nothing is sent to anyone.
   */
  private foldPeer(from: string, to: string, name: string): void {
    this.dms.movePeer(from, to);
    this.reads.move(dmConversation(from), dmConversation(to));
    this.emit('moved', { from, to, name });
  }

  /** A friend's Mac took one of the moves this identity announces (over its own link). */
  private moveTaken(from: string, to: string): void {
    if (to !== this.peerId) return;
    for (const t of this.told) t.done(from);
  }

  private async openInvitation(record: InvitationRecord): Promise<void> {
    this.invitations.add(record);
    try {
      await this.pairing.listen(record);
    } catch (err) {
      this.invitations.remove(record.id);
      throw err;
    }
  }

  private get ctx(): ViewContext {
    return {
      me: this.peerId,
      link: (peerId) => this.links.get(peerId),
      presenceOf: (peerId) => this.theirPresence.get(peerId),
      belugaOf: (peerId) => this.belugaOf(peerId),
      updateOf: (peerId) => this.mismatched.get(peerId),
      nameOf: (peerId) => this.nameOf(peerId),
      avatarOf: (peerId) => this.avatarOf(peerId),
      holdsFor: (peerId) => this.holdsUpdatesFor(peerId),
      unread: (conversation, messages) => this.reads.unread(conversation, this.readables(conversation, messages)),
    };
  }

  /**
   * Messages as read marks see them (read-marks.ts): a group's in its log's order (the same on every
   * computer of yours), a direct chat's by when they were written.
   */
  private readables(conversation: string, messages: readonly MessageView[]): readonly Readable[] {
    if (!conversation.startsWith('group:')) return messages;
    const log = this.groups.get(conversation.slice(6))?.log;
    return messages.map((m) => ({ id: m.id, ts: log?.get(m.id)?.lamport ?? 0, mine: m.mine }));
  }

  private file(name: string): string {
    return path.join(this.opts.dir, name);
  }

  private nameOf(peerId: string): string {
    return this.friends.get(peerId)?.name ?? this.allowed.get(peerId)?.name ?? this.helloNames.get(peerId) ?? 'someone';
  }

  /** Someone's picture (yours too), once its bytes are here. */
  private avatarOf(peerId: string): string | undefined {
    const sha = peerId === this.peerId ? this.avatars.mine : this.avatars.theirs(peerId);
    return sha && this.avatars.has(sha) ? sha : undefined;
  }

  /** Whether to ask someone for the picture they said is theirs: missing here, and not asked lately. */
  private shouldAskAvatar(peerId: string, sha: string): boolean {
    if (this.avatars.has(sha)) return false;
    const asked = this.avatarAsked.get(peerId);
    return !asked || asked.sha !== sha || Date.now() - asked.at >= (this.timing.avatarAskAgainMs ?? AVATAR_ASK_AGAIN_MS);
  }

  /** Set your profile picture (undefined takes it away): everyone linked hears at once, and fetches it once. → its checksum. */
  setAvatar(bytes: Uint8Array | undefined): string | undefined {
    const sha = this.avatars.setMine(bytes);
    this.stamps.setAvatarAt(Math.max(Date.now(), this.stamps.avatarAt + 1));
    this.account.changed('profile', ['avatar']);
    if (!this.closed) for (const link of this.links.linked()) this.sendHello(link);
    this.emit('change');
    return sha;
  }

  /** A profile picture's bytes to show (yours, or one someone sent): → { mime, b64 }. */
  avatar(sha: string): { mime: string; b64: string } | undefined {
    const pic = this.avatars.read(sha);
    return pic ? { mime: pic.mime, b64: pic.bytes.toString('base64') } : undefined;
  }

  private friendProfile(peerId: string): Profile {
    const f = this.friends.get(peerId);
    if (!f) throw new Error('Add them as a friend first (or send them the group’s invite link)');
    return { card: f.card, name: f.name };
  }

  private dmPeer(conversation: string): string {
    if (conversation.startsWith('group:')) throw new Error('Messages in channels can’t be deleted or edited yet');
    const peerId = conversation.startsWith('dm:') ? conversation.slice(3) : '';
    if (!this.friends.has(peerId)) throw new Error('No such conversation');
    return peerId;
  }

  private dmMessages(peerId: string): MessageView[] {
    const status = this.dms.status(peerId);
    return this.dms.history(peerId).map((dm) => dmView(this.ctx, peerId, dm, status, this.dmReacts.of(peerId, dm.id)));
  }

  private dmViewOf(peerId: string, dm: Dm): MessageView {
    return dmView(this.ctx, peerId, dm, this.dms.status(peerId), this.dmReacts.of(peerId, dm.id));
  }

  private groupMessages(groupId: string): MessageView[] {
    const engine = this.groups.get(groupId);
    if (!engine) return [];
    const { messages, reactions } = splitReactions(engine.messages());
    return messages.map((m) => groupMessageView(this.ctx, groupId, m, reactionsOf(reactions.get(m.entry.id) ?? [])));
  }

  /** Group entries that came in (or that you wrote): messages as messages, reactions as their message's new chips. */
  private groupEntries(groupId: string, entries: readonly Entry[]): void {
    const engine = this.groups.get(groupId);
    const read: ReadMessage[] = engine ? entries.map((e) => engine.readMessage(e)) : entries.map((entry) => ({ entry }));
    const split = engine && read.some((m) => m.text !== undefined) ? splitReactions(engine.messages()).reactions : new Map<string, readonly ReactionEvent[]>();
    const chips = (id: string): Reaction[] => reactionsOf(split.get(id) ?? []);
    for (const m of read) {
      if (m.react) this.emit('reacted', groupConversation(groupId), m.react.to, chips(m.react.to));
      else this.emit('message', groupMessageView(this.ctx, groupId, m, chips(m.entry.id)));
    }
    this.emit('change');
  }

  private friendViews(): FriendView[] {
    return this.friends.all().map((f) => friendView(this.ctx, f, this.dmMessages(f.peerId)));
  }

  private groupViewOf(groupId: string): GroupView | undefined {
    const engine = this.groups.get(groupId);
    return engine ? groupView(this.ctx, engine, this.groupMessages(groupId), this.groups.joins.requestsFor(groupId)) : undefined;
  }

  /** A channel you're no longer in with nothing ever said in it isn't shown (BLG-1038: closed old main channels). */
  private groupViews(): GroupView[] {
    return this.groups.list().flatMap((g) => {
      const view = this.groupViewOf(g.id);
      return view && (view.active || view.last) ? [view] : [];
    });
  }

  private rebuildContacts(): void {
    const fromGroups = this.groups.people();
    const wanted = new Map<string, Profile>();
    const allowed = new Map<string, Profile>();
    const byAddress = new Map<string, string>();
    const byDoor = new Map<string, string>();
    const mine = new Set([this.deviceAddress, this.address]);
    // Your other computers come in on this computer's own address (BLG-1482), never at the door.
    if (!this.devices.revoked) for (const a of this.devices.siblings()) byAddress.set(a, this.peerId);
    // One address, one person: friends first, so a card or a list naming someone else's address can't take it over.
    const admit = (profile: Profile, want: boolean): void => {
      const { peerId, address } = profile.card;
      if (peerId === this.peerId || mine.has(address) || allowed.has(peerId)) return;
      if (byDoor.has(address) || byAddress.has(address)) return;
      byDoor.set(address, peerId);
      allowed.set(peerId, profile);
      if (want) wanted.set(peerId, profile);
      for (const a of this.devices.addressesOf(peerId) ?? []) if (!mine.has(a) && !byAddress.has(a) && !byDoor.has(a)) byAddress.set(a, peerId);
    };
    if (!this.devices.revoked) {
      for (const f of this.friends.all()) admit({ card: f.card, name: f.name }, true);
      for (const p of fromGroups.wanted.values()) admit(p, true);
      for (const p of fromGroups.allowed.values()) admit(p, false);
    }
    this.wanted = wanted;
    this.allowed = allowed;
    this.byAddress = byAddress;
    this.byDoor = byDoor;
  }

  /** Everyone to stay linked with: the people wanted, and your other computers. */
  private wantedIds(): string[] {
    const ids = [...this.wanted.keys()];
    if (!this.devices.revoked && this.devices.siblings().length) ids.push(this.peerId);
    return ids;
  }

  /**
   * Where to dial someone (BLG-1482): each of their computers when their Beluga said which; else
   * their account's old address, from the door (a Beluga from before it, or one not heard from yet).
   * Your own: each of your other computers.
   */
  private endpointsOf(peerId: string): Endpoint[] {
    if (peerId === this.peerId) return this.devices.revoked ? [] : this.devices.siblings().map((address) => ({ address, door: false }));
    const profile = this.allowed.get(peerId);
    if (!profile) return [];
    const devices = this.devices.addressesOf(peerId)?.filter((a) => this.byAddress.get(a) === peerId);
    if (devices?.length) return devices.map((address) => ({ address, door: false }));
    // Their computers aren't known yet. The computer of yours that keeps your door dials theirs from it;
    // the others dial it from their own key and prove whose they are (BLG-1490), so none waits on the door.
    return [{ address: profile.card.address, door: this.links.doorOpen }];
  }

  /**
   * Where to answer someone on a channel: the link their last frame on it came in on, while it's open
   * (a request from one computer of theirs is answered on that computer, not on whichever is best now),
   * else their best link.
   */
  private replyLink(peerId: string, kind: ReplyKind): MeshLink | undefined {
    const heard = this.lastHeard.get(`${kind}:${peerId}`);
    // A door link is only kept until a link on a computer's own address is up (links.ts): answers don't go on one that's leaving.
    const leaving = heard?.door === true && this.links.all(peerId).some((l) => !l.door);
    return heard?.isOpen && !leaving ? heard : this.links.get(peerId);
  }

  private heardOn(link: MeshLink, kind: ReplyKind): void {
    this.lastHeard.set(`${kind}:${link.peerId}`, link);
  }

  /** Send a frame to every computer of someone's this Mac is linked to now (they keep one copy). → how many took it. */
  private sendAll(peerId: string, frame: LinkMessage): number {
    const links = this.links.all(peerId);
    for (const link of links) link.send(frame);
    return links.length;
  }

  /**
   * A direct message of yours as it goes over the link, with your account's signature on what it
   * says (BLG-1483): your friend's Beluga keeps it, and hands the message back to a computer of yours
   * that missed it.
   */
  private dmFrame(dm: { id: string; from: string; to: string; text: string; ts: number; x?: ChatExtras }): LinkMessage {
    const sig = signDm(this.keys.identity, dm);
    return { t: 'dm', id: dm.id, text: dm.text.trim() ? dm.text : wireNote(dm.x) || dm.text, ts: dm.ts, ...(dm.x ? { x: dm.x } : {}), sig };
  }

  private changeFrame(c: DmChange): LinkMessage {
    return { t: 'dm_change', id: c.id, at: c.at, ...(c.text !== undefined ? { text: c.text, sig: signEdit(this.keys.identity, c.id, c.at, c.text) } : {}) };
  }

  /** Messages of a direct thread changed here: on to your other computers linked now (BLG-1483). */
  private dmChanged(peerId: string, ids: readonly string[]): void {
    if (ids.length) this.account.changed('dms', ids.map((id) => dmKey(peerId, id)));
  }

  /**
   * What your computers keep in step (BLG-1483), besides friends: direct messages, what you've
   * read, which groups you're in, and who you are to friends.
   */
  private keepInStep(): void {
    this.account.add(
      new DmSync(this.dms, this.dmReacts, {
        me: this.peerId,
        friends: () => this.friends.all().map((f) => f.peerId),
        isFriend: (peerId) => this.friends.has(peerId),
        message: (peerId, dm) => this.emit('message', this.dmViewOf(peerId, dm)),
        unsent: (peerId, id) => this.emit('unsent', dmConversation(peerId), id),
        reacted: (peerId, id) => this.emit('reacted', dmConversation(peerId), id, this.dmReacts.of(peerId, id)),
        changed: (keys) => {
          this.account.changed('dms', keys);
          this.emit('change');
        },
        goNow: (peerId, ids) => this.sendWaiting(peerId, (_at, id) => ids.has(id)),
      }),
    );
    this.account.add(this.reads);
    this.account.add({ name: GROUPS_STORE, versions: () => this.groups.indexVersions(), items: (ids) => this.groups.indexItems(ids), take: (items) => this.groups.takeIndex(items) });
    this.account.add(
      new ProfileSync({
        name: () => ({ name: this.myName, at: this.stamps.nameAt }),
        setName: (name, at) => {
          this.myName = name;
          this.stamps.setName(name, at);
          this.profileTaken('name');
          this.emit('renamed', name);
        },
        presence: () => ({ presence: this.presence, at: this.presenceAt }),
        setPresence: (presence, at) => {
          this.presence = savePresence(this.file('presence.json'), presence);
          this.presenceAt = at;
          this.stamps.setPresenceAt(at);
          this.scheduleUntil();
          this.profileTaken('presence');
        },
        avatar: () => ({ ...(this.avatars.mine ? { sha: this.avatars.mine } : {}), at: this.stamps.avatarAt }),
        avatarBytes: (sha) => this.avatars.read(sha)?.bytes,
        setAvatar: (bytes, at) => {
          try {
            this.avatars.setMine(bytes);
          } catch {
            return false;
          }
          this.stamps.setAvatarAt(at);
          this.profileTaken('avatar');
          return true;
        },
      }),
    );
    this.account.add(
      new ActivitySync({
        usedAt: () => this.usedAt,
        setUsedAt: (at) => {
          this.usedAt = at;
          // You're using another computer of yours: an Away the idle rule made goes back to Online.
          this.idleCheck();
        },
      }),
    );
  }

  /** Another computer of yours set your name, status or picture: friends linked here hear it, and your other computers. */
  private profileTaken(part: 'name' | 'presence' | 'avatar'): void {
    this.account.changed('profile', [part]);
    if (!this.closed) {
      if (part === 'presence') this.broadcastPresence();
      else for (const link of this.links.linked()) if (link.peerId !== this.peerId) this.sendHello(link);
    }
    this.emit('change');
  }

  // ---- sealed updates (BLG-1483, opt-in): a friend keeps them for a computer of yours that's off

  /** Keep sealed updates for this friend's computers while one of them is off (or stop): they hear at once. */
  holdUpdatesFor(peerId: string, on: boolean): void {
    if (on && !this.friends.has(peerId)) throw new Error('Only for a friend');
    if (!this.heldStore.setHoldFor(peerId, on) || this.closed) return;
    for (const link of this.links.all(peerId)) this.sendHello(link);
    this.emit('change');
  }

  /** This Mac keeps sealed updates for this friend's computers. */
  holdsUpdatesFor(peerId: string): boolean {
    return this.heldStore.holdsFor(peerId);
  }

  /** A store changed here: noted for each computer of yours that's away and can take sealed updates. */
  private noteAway(store: string, keys: readonly string[] | undefined): void {
    // When you last used a computer is no news to one that was off: not kept for it.
    if (!keys?.length || !this.heldIo || this.devices.revoked || store === ACTIVITY_STORE) return;
    const away = this.devices.siblings().filter((a) => !this.links.linkTo(this.peerId, a) && this.devices.boxOf(a));
    if (away.length) this.heldIo.note(store, keys, away);
  }

  /** What changed while computers of yours were away goes, sealed, to the friends linked now who keep it. */
  private sealForAway(): void {
    if (!this.heldIo.waiting().size) return;
    const holders = this.linkedFriends().filter((id) => this.belugaOf(id)?.can.includes('account.hold'));
    if (!holders.length) return;
    for (const [addr, stores] of [...this.heldIo.waiting()]) {
      const box = this.devices.boxOf(addr);
      this.heldIo.clear(addr);
      if (!box || this.links.linkTo(this.peerId, addr)) continue;
      for (const [store, keys] of stores) {
        for (const payload of bundles(store, this.account.itemsOf(store, [...keys]))) {
          const u = sealUpdate(this.peerId, this.deviceKeys, addr, box, this.heldIo.take(), payload);
          for (const id of holders) this.links.get(id)?.send({ t: 'held_put', u });
        }
      }
    }
  }

  private heldFrame(link: MeshLink, msg: Extract<LinkMessage, { t: 'held_put' | 'held_get' | 'held_data' }>): void {
    const from = link.peerId;
    if (msg.t === 'held_put') {
      const u = HeldUpdate.safeParse(msg.u);
      if (u.success) this.heldStore.put(from, u.data, this.devices.addressesOf(from) ?? []);
      return;
    }
    if (msg.t === 'held_get') {
      // Only the computer it's for, on its own link.
      if (!this.heldStore.holdsFor(from) || msg.a !== link.address) return;
      const list = this.heldStore.takeFor(from, msg.a);
      for (let i = 0; i < list.length; i += 4) link.send({ t: 'held_data', l: list.slice(i, i + 4) });
      return;
    }
    for (const raw of msg.l) {
      const u = HeldUpdate.safeParse(raw);
      if (!u.success) continue;
      const payload = openUpdate({ owner: this.peerId, me: this.deviceAddress, boxPrivate: this.box.privateKey, box: this.box.box, sibling: (a) => this.devices.siblings().includes(a) }, u.data);
      if (!payload || !this.heldIo.fresh(u.data.from, u.data.n)) continue;
      this.account.takeItems(payload.s, payload.items, `held:${u.data.from}`);
    }
  }

  /** Friends as another computer of yours has them (BLG-1482): one removed there is removed here, with its chat. */
  private takeFriends(items: readonly unknown[]): void {
    const taken = this.friends.take(items);
    for (const peerId of taken.removed) {
      this.dms.forget(peerId);
      this.dmReacts.forget(peerId);
    }
    const all = [...taken.added, ...taken.removed, ...taken.changed];
    if (!all.length) return;
    // On to your other computers linked here, at once.
    this.account.changed('friends', all);
    this.contactsChanged();
  }

  /** Your account's computers changed here: everyone linked hears the new list, and links follow it. */
  private devicesChanged(): void {
    const list = this.devices.mine();
    if (list) for (const link of this.links.linked()) link.send({ t: 'devs', l: list });
    this.contactsChanged();
    this.emit('devices');
  }

  private contactsChanged(): void {
    this.rebuildContacts();
    if (!this.closed) this.links.refresh();
    this.emit('change');
  }

  /** Tunnel candidates for someone: a factory you're both members of first, then people who share a group with them. */
  private relaysFor(peerId: string): string[] {
    const factories = this.relays()
      .filter((r) => r.members.includes(peerId))
      .map((r) => r.id);
    return [...factories, ...this.groupRelaysFor(peerId)];
  }

  /** The factories you're in that relay (BLG-1562): one each, by address, with someone other than you in it. */
  private relays(): Array<RelayHost & { readonly id: string }> {
    const seen = new Map<string, RelayHost & { readonly id: string }>();
    for (const r of this.relayHosts()) {
      if (!/^[0-9a-f]{64}$/.test(r.address) || r.address === this.deviceAddress || !r.members.some((m) => m !== this.peerId)) continue;
      seen.set(r.address, { ...r, id: relayIdOf(r.address) });
    }
    return [...seen.values()];
  }

  private relayAt(address: string): (RelayHost & { readonly id: string }) | undefined {
    return this.relays().find((r) => r.address === address);
  }

  /** Factories you're in that relay between members: asked each time links are refreshed. */
  /** How a factory's tailnet door is dialed from this computer (BLG-1586; set by the daemon, which has TCP and the dialer). */
  setTailnetDial(dial: (address: string, target: Buffer, keyPair: KeyPair) => Promise<NoiseSocket>): void {
    this.tailnetDial = dial;
  }
  private tailnetDial?: (address: string, target: Buffer, keyPair: KeyPair) => Promise<NoiseSocket>;

  setRelayHosts(hosts: () => readonly RelayHost[]): void {
    this.relayHosts = hosts;
    if (!this.closed) this.links.refresh();
  }

  /** A link to a factory's relay is up: it hears your account's list of computers (how it knows you're a member), nothing else. */
  private relayUp(link: MeshLink): void {
    const list = this.devices.mine();
    if (list) link.send({ t: 'devs', l: list });
  }

  /** People who share a group with someone. */
  private groupRelaysFor(peerId: string): string[] {
    return this.groups
      .list()
      .filter((g) => g.isMember(peerId))
      .flatMap((g) => [...(g.model?.members.keys() ?? [])])
      .filter((p) => p !== peerId && p !== this.peerId);
  }

  /**
   * Friend search settings (BLG-1042): `answer`, this Mac answers friends' searches and passes their
   * requests on; `findable`, friends of your friends may find you by name. Friends hear it at once.
   */
  setFinding(opts: { readonly answer: boolean; readonly findable: boolean }): void {
    this.asks.answering = opts.answer;
    this.offer([FIND_FEATURES.answer], opts.answer);
    this.offer([FIND_FEATURES.findable], opts.findable);
  }

  /** Say (again) that this Mac does these too, or no longer does: every linked friend hears it at once. */
  offer(features: readonly Feature[], on: boolean): void {
    for (const f of features) on ? this.offered.add(f) : this.offered.delete(f);
    if (this.closed) return;
    for (const link of this.links.linked()) this.sendHello(link);
  }

  /** What a person's Beluga said about itself (undefined for Macs from before that, or never linked). */
  belugaOf(peerId: string): BelugaInfo | undefined {
    // The computer links prefer (its own address over the old one), then any linked one, then the last heard.
    const best = this.links.get(peerId);
    const linked = best && this.linkBeluga.get(best);
    if (linked) return linked;
    for (const link of this.links.all(peerId)) {
      const info = this.linkBeluga.get(link);
      if (info) return info;
    }
    return this.theirBeluga.get(peerId);
  }

  /**
   * Who may come in from an address. A friend's computers may also come in at your door, and a
   * friend's old address on your own (this computer dialed it with its own key, BLG-1490); your
   * other computers only ever on your own address.
   */
  private whoIsAt(address: string, door: boolean): string | undefined {
    if (!door) return this.byAddress.get(address) ?? this.byDoor.get(address);
    const own = this.byAddress.get(address);
    return this.byDoor.get(address) ?? (own === this.peerId ? undefined : own);
  }

  /**
   * A computer this Mac has no address for sent its account's device list as it linked (BLG-1490):
   * a friend's new computer while an older one keeps their old address, or one this Mac never heard
   * of. Whose it is, when the list is theirs (their key signed it), names that address, and is kept.
   */
  private proveComputer(address: string, raw: unknown): string | undefined {
    const list = verifyDeviceList(raw);
    if (!list || list.owner === this.peerId || !liveAddresses(list).includes(address)) return undefined;
    const profile = this.allowed.get(list.owner);
    if (!profile || profile.card.publicKey !== list.key) return undefined;
    this.takeTheirList(list.owner, raw);
    if (this.byAddress.get(address) !== list.owner) return undefined;
    blackbox.record('log', `${this.nameFor(list.owner)}'s computer ${address.slice(0, 8)} showed its account's list: linked to it too`);
    return list.owner;
  }

  /** You go by another name now (BLG-1229): friends hear it at once, and their Beluga follows it. */
  rename(raw: string): void {
    const name = NameSchema.parse(raw);
    if (name === this.myName) return;
    this.myName = name;
    this.stamps.setName(name, Math.max(Date.now(), this.stamps.nameAt + 1), name);
    this.account.changed('profile', ['name']);
    if (!this.closed) for (const link of this.links.linked()) this.sendHello(link);
    this.emit('change');
  }

  /** What one computer of theirs said about its Beluga; the person's last-heard follows the link links prefer. */
  private heardBeluga(link: MeshLink, info: BelugaInfo | undefined): void {
    if (info) this.linkBeluga.set(link, info);
    else this.linkBeluga.delete(link);
    const best = this.links.get(link.peerId);
    if (best && best !== link && this.linkBeluga.has(best)) return;
    if (info) this.theirBeluga.set(link.peerId, info);
    else this.theirBeluga.delete(link.peerId);
  }

  /** A link opening or closing, in the blackbox (BLG-1491): a friend going on and off can be read back later. */
  private logLink(link: MeshLink, what: string): void {
    const who = link.peerId === this.peerId ? 'another computer of yours' : this.nameFor(link.peerId);
    // Which way it went (BLG-1604): a link that dies over Tailscale and not over the LAN says so here.
    const route = link.route ? ` over ${link.route === 'this computer' ? 'this computer' : `the ${link.route}`}` : '';
    const how = `${link.via}${route}${link.door ? ', at your old address' : ''}, ${link.outgoing ? 'dialed from here' : 'dialed by them'}`;
    blackbox.record('log', `link to ${who} ${what} (${how})`);
  }

  private sendHello(link: MeshLink): void {
    // Keeping sealed updates is said only to the friends this Mac keeps them for (BLG-1483).
    const hold: Feature[] = this.heldStore.holdsFor(link.peerId) ? ['account.hold'] : [];
    link.send({ t: 'hello', proto: PROTO, name: this.myName, presence: shown(this.presence), pat: this.presenceAt, app: this.opts.app ?? 'unknown', can: [...new Set([...MESH_FEATURES, ...this.offered, ...hold])], ...(this.avatars.mine ? { avatar: this.avatars.mine } : {}) });
  }

  private linkUp(link: MeshLink): void {
    if (link.peerId === this.peerId) return this.siblingUp(link);
    // Your computers (BLG-1482): a friend's Mac links to each one it knows of.
    const list = this.devices.mine();
    if (list) link.send({ t: 'devs', l: list });
    // A new link (a reconnect, a relay swapped for a direct one) asks for a picture still missing afresh:
    // only a person's first link, not a second computer of theirs coming up beside it.
    if (this.links.all(link.peerId).length === 1) this.avatarAsked.delete(link.peerId);
    this.sendHello(link);
    this.groups.linkUp(link);
    this.sendWaiting(link.peerId, () => true, [link]);
    for (const t of this.told) if (t.waiting.has(link.peerId)) link.send({ t: 'moved', n: t.notice });
    // What waits for a person goes when they come online (BLG-1482: their first computer, not each one; a frame for
    // all of them is sent on every link above).
    if (this.links.all(link.peerId).length === 1) this.emit('link', link.peerId);
    this.emit('computer', link.peerId, link.address);
    this.emit('change');
  }

  /** A link to another computer of yours came up: your device lists, duties and stores meet (BLG-1482). */
  private siblingUp(link: MeshLink): void {
    // Linked again: it compares for itself, nothing needs sealing for it.
    this.heldIo.clear(link.address);
    const list = this.devices.mine();
    if (list) link.send({ t: 'devs', l: list });
    // What you know of other people's computers, so this one links to them too.
    for (const [peerId, theirs] of this.devices.all()) link.send({ t: 'acct', p: { k: 'devs', of: peerId, l: theirs } });
    this.groups.linkUp(link);
    this.duties.linked(link.address);
    this.account.peerUp(link.key);
    this.emit('sibling', { address: link.address, up: true });
    this.emit('change');
  }

  private siblingDown(link: MeshLink): void {
    this.account.peerDown(link.key);
    this.duties.unlinked(link.address);
    this.emit('sibling', { address: link.address, up: false });
    this.emit('change');
  }

  /** A frame from another computer of yours: only what computers of one account say to each other. */
  private fromSibling(link: MeshLink, msg: LinkMessage): void {
    switch (msg.t) {
      case 'devs':
        return this.takeOwnList(link, msg.l);
      case 'acct': {
        const p = msg.p as { k?: unknown; of?: unknown; l?: unknown; c?: unknown; p?: unknown } | null;
        if (p && typeof p === 'object' && p.k === 'duty') return this.duties.heard(link.address, p);
        if (p && typeof p === 'object' && p.k === 'own') {
          if (typeof p.c === 'string' && OWN_CHANNEL.test(p.c)) this.emit('own', { from: link.address, channel: p.c, payload: p.p });
          return;
        }
        // Another computer of yours learned someone's computers: links here follow.
        // Kept even for someone this computer doesn't know yet (a friend your other computer just added): the list proves whose it is.
        if (p && typeof p === 'object' && p.k === 'devs' && typeof p.of === 'string') {
          if (this.devices.takeTheirs(p.of, this.allowed.get(p.of)?.card.publicKey, p.l)) this.contactsChanged();
          return;
        }
        return this.account.handle(link.key, msg.p);
      }
      default:
    }
  }

  /** Your account's list from another computer of yours. */
  private takeOwnList(link: MeshLink, raw: unknown): void {
    const taken = this.devices.takeMine(raw);
    if (taken.revoked) return this.revokedHere();
    if (taken.changed) this.devicesChanged();
    else if (taken.behind) {
      const list = this.devices.mine();
      if (list) link.send({ t: 'devs', l: list });
    }
  }

  /** Another computer of yours forgot this one: off the network until it's paired again. */
  private revokedHere(): void {
    blackbox.record('log', 'devices: another computer of yours forgot this one: it leaves the network until it is added again');
    this.duties.close();
    void this.links.setDoor(false);
    this.contactsChanged();
    this.emit('revoked');
  }

  /** A friend's (or a group member's) computers, from a link of theirs. */
  private takeTheirList(from: string, raw: unknown): void {
    const profile = this.allowed.get(from);
    if (!profile || !this.devices.takeTheirs(from, profile.card.publicKey, raw)) return;
    const list = this.devices.listOf(from);
    // Your other computers link to them too.
    if (list) for (const link of this.siblingLinks()) link.send({ t: 'acct', p: { k: 'devs', of: from, l: list } });
    this.contactsChanged();
  }

  private onMessage(link: MeshLink, msg: LinkMessage): void {
    if (this.groups.handle(link, msg)) return;
    if (link.peerId === this.peerId) return this.fromSibling(link, msg);
    const from = link.peerId;
    switch (msg.t) {
      case 'devs':
        this.takeTheirList(from, msg.l);
        return;
      case 'acct':
        return;
      case 'drop_pass':
        return this.drops.take(from, msg.p);
      case 'hello':
        if (Math.floor(msg.proto) !== PROTO) {
          // Said on their card rather than looking offline (they redial, and are told the same).
          this.mismatched.set(from, Math.floor(msg.proto) > PROTO ? 'you' : 'them');
          if (msg.app) this.heardBeluga(link, { version: msg.app, can: msg.can ?? [] });
          this.emit('change');
          link.close(CLOSE.version, 'different protocol version');
          return;
        }
        this.mismatched.delete(from);
        if (msg.app) this.heardBeluga(link, { version: msg.app, can: msg.can ?? [] });
        else this.heardBeluga(link, undefined);
        // The name they go by now: people in your groups show it, and a friend's record follows it (BLG-1229).
        this.helloNames.set(from, msg.name);
        if (this.friends.rename(from, msg.name)) {
          this.account.changed('friends', [from]);
          this.contactsChanged();
        }
        this.takePresence(from, msg.presence, msg.pat);
        this.avatars.announce(from, msg.avatar);
        // A friend request that waited for them goes now that their Mac said what it takes (BLG-1080).
        void this.asks.flush(from).catch((err: unknown) => blackbox.record('error', `a waiting friend request to ${this.nameFor(from)} didn't go: ${err instanceof Error ? err.message : String(err)}`));
        if (msg.avatar && this.shouldAskAvatar(from, msg.avatar)) {
          this.avatarAsked.set(from, { sha: msg.avatar, at: Date.now() });
          link.send({ t: 'av_get', sha: msg.avatar });
        }
        // The thread you share, compared once on this link: either side gets what it missed (BLG-1483).
        if (this.friends.has(from) && msg.can?.includes('dm.fill')) this.fill.start(link);
        // A friend who keeps sealed updates for you: what waits for this computer comes now.
        if (this.friends.has(from) && msg.can?.includes('account.hold') && !this.heldAsked.has(link)) {
          this.heldAsked.add(link);
          link.send({ t: 'held_get', a: this.deviceAddress });
        }
        this.emit('change');
        return;
      case 'av_get': {
        // Only your own picture, and only to people you're linked with (friends, people in your groups).
        const pic = msg.sha === this.avatars.mine ? this.avatars.read(msg.sha) : undefined;
        if (pic) link.send({ t: 'av_data', sha: msg.sha, d: pic.bytes.toString('base64') });
        return;
      }
      case 'av_data':
        if (this.avatars.receive(from, msg.sha, Buffer.from(msg.d, 'base64'))) this.emit('change');
        return;
      case 'presence':
        if (this.takePresence(from, msg.presence, msg.pat)) this.emit('change');
        return;
      case 'dm': {
        if (!this.friends.has(from) || !this.takeDm(from, msg)) return;
        link.send({ t: 'dm_ack', id: msg.id });
        return;
      }
      case 'dm_sum':
      case 'dm_have':
      case 'dm_fill':
        if (this.friends.has(from)) this.fill.handle(link, msg);
        return;
      case 'held_put':
      case 'held_get':
      case 'held_data':
        if (this.friends.has(from)) this.heldFrame(link, msg);
        return;
      case 'dm_change': {
        if (!this.friends.has(from)) return;
        const conversation = dmConversation(from);
        const now = this.dms.changed(from, { id: msg.id, at: msg.at, ...(msg.text !== undefined ? { text: msg.text } : {}), ...(msg.sig ? { sig: msg.sig } : {}) });
        if (now) this.emit('message', this.dmViewOf(from, now));
        else if (now === undefined) this.emit('unsent', conversation, msg.id);
        if (now !== null) {
          this.dmChanged(from, [msg.id]);
          this.emit('change');
        }
        link.send({ t: 'dm_change_ack', id: msg.id, at: msg.at });
        return;
      }
      case 'dm_change_ack':
        if (this.dms.changeDelivered(from, msg.id, msg.at)) this.dmChanged(from, [msg.id]);
        return;
      case 'dm_react': {
        if (!this.friends.has(from)) return;
        // Kept even before its message is here (it may come later, from the mailbox); the frame's emoji was checked (wire.ts).
        const changed = this.dmReacts.theirs(from, { id: msg.id, emoji: msg.e, by: from, on: msg.on, at: msg.at });
        if (changed) this.dmChanged(from, [msg.id]);
        if (changed && this.dms.find(from, msg.id)) this.emit('reacted', dmConversation(from), msg.id, this.dmReacts.of(from, msg.id));
        link.send({ t: 'dm_react_ack', id: msg.id, e: msg.e, at: msg.at });
        return;
      }
      case 'dm_react_ack':
        this.dmReacts.delivered(from, msg.id, msg.e, msg.at);
        return;
      case 'gw':
        if (!this.friends.has(from)) return;
        this.heardOn(link, 'gw');
        this.emit('gateway', from, msg.p);
        return;
      case 'share':
        if (!this.friends.has(from)) return;
        this.heardOn(link, 'share');
        this.emit('share', from, msg.p);
        return;
      case 'team':
        if (!this.friends.has(from)) return;
        this.heardOn(link, 'team');
        this.emit('team', from, msg.p);
        return;
      case 'call':
        this.emit('call', from, msg.p);
        return;
      case 'stats':
        if (!this.friends.has(from)) return;
        this.heardOn(link, 'stats');
        this.emit('stats', from, msg.p);
        return;
      case 'slack':
        if (!this.friends.has(from)) return;
        this.heardOn(link, 'slack');
        this.emit('slack', from, msg.p);
        return;
      case 'fr_ask':
      case 'fr_no':
      case 'fr_find':
      case 'fr_found':
      case 'fr_pass':
        this.asks.handle(from, msg);
        return;
      case 'live': {
        const conversation = msg.g ? groupConversation(msg.g) : dmConversation(from);
        if (this.shares(conversation, from)) this.emit('live', { conversation, from, for: msg.for, state: msg.state, ...(msg.agent ? { agent: msg.agent } : {}), ...(msg.step ? { step: msg.step } : {}), ...(msg.n ? { steps: msg.n } : {}) });
        return;
      }
      case 'f_get':
      case 'f_data':
      case 'f_err':
        this.heardOn(link, 'file');
        this.emit('file', from, msg, link.address);
        return;
      case 'moved':
        this.takeMove(link, msg.n);
        return;
      case 'moved_ok':
        this.moveTaken(from, msg.to);
        return;
      case 'dm_seen': {
        if (!this.friends.has(from)) return;
        const seen = this.dms.seenBy(from, msg.id);
        for (const dm of seen) this.emit('message', this.dmViewOf(from, dm));
        if (seen.length) {
          this.dmChanged(from, seen.map((d) => d.id));
          this.emit('change');
        }
        return;
      }
      case 'dm_ack':
        return this.dmDelivered(from, msg.id);
      default:
    }
  }

  private broadcastPresence(): void {
    const presence = shown(this.presence);
    for (const link of this.links.linked()) link.send({ t: 'presence', presence, pat: this.presenceAt });
  }

  /** This Mac's status changed: later than anything said before (two changes in one millisecond too). */
  private presenceChanged(): void {
    this.presenceAt = Math.max(Date.now(), this.presenceAt + 1);
    this.stamps.setPresenceAt(this.presenceAt);
  }

  /**
   * A friend's status, unless it's older than the one we have: two links to them carry no order
   * between them, so a hello sent on one before they changed it can arrive after the change did
   * on the other, and would leave the old status showing (BLG-728). → whether it was taken.
   */
  private takePresence(from: string, presence: Presence, at: number | undefined): boolean {
    const had = this.theirPresenceAt.get(from);
    if (at !== undefined && had !== undefined && at < had) return false;
    this.theirPresence.set(from, presence);
    if (at === undefined) this.theirPresenceAt.delete(from);
    else this.theirPresenceAt.set(from, at);
    return true;
  }

  /** A status with an end time goes back to online by itself. */
  private scheduleUntil(): void {
    clearTimeout(this.untilTimer);
    const until = this.presence.until;
    if (until === undefined || this.closed) return;
    this.untilTimer = setTimeout(() => {
      if (this.presence.until !== until) return;
      this.presence = savePresence(this.file('presence.json'), ONLINE);
      this.presenceChanged();
      this.account.changed('profile', ['presence']);
      this.broadcastPresence();
      this.emit('change');
    }, Math.max(0, until - Date.now()));
    this.untilTimer.unref();
  }

  private tick(): void {
    if (this.closed) return;
    const now = Date.now();
    // A tick much later than planned: the Mac slept. Friends may have left mail meanwhile.
    const woke = isLate(now - this.lastTick, this.timing.syncMs);
    this.lastTick = now;
    if (this.mailbox.active && (woke || (now - this.mailCheckedAt >= this.mailbox.checkMs && this.friends.all().some((f) => !this.isLinked(f.peerId))))) void this.checkMail();
    if (this.mailbox.active) void this.mailDms();
    this.groups.tick();
    this.duties.tick();
    this.account.tick();
    this.sealForAway();
    for (const dm of this.dms.expire()) {
      this.dmChanged(dm.to, [dm.id]);
      this.emit('message', this.dmViewOf(dm.to, dm));
    }
    this.noteSlowLinks(now);
    this.mailFiles.sweep(now);
    for (const link of this.links.linked()) this.givePasses(link);
    this.announceTakeBack(now);
    this.resendWaiting(now);
    this.links.refresh();
  }

  /**
   * What still waits for its receipt on a link that's up goes again (BLG-1207). It went when the link
   * came up, but a receipt can be lost (a link that closed right after, or one each side kept
   * differently), and it would wait until the next link, maybe for hours. The other side keeps one
   * copy of each and sends the receipt again.
   */
  private resendWaiting(now: number): void {
    // Waiting one sync (30 s) first: its receipt is normally back within a second.
    const after = this.timing.syncMs;
    for (const link of this.links.linked()) this.sendWaiting(link.peerId, (at) => now - at >= after, [link]);
  }

  /**
   * What waits for a friend's receipt (your messages, your edits and deletes, your reactions) that
   * `pick` chooses (by when it was written and its message id), on `links` (default: every open link
   * to them). Their Mac keeps one copy of each and answers each with a receipt.
   */
  private sendWaiting(peerId: string, pick: (at: number, id: string) => boolean, links: readonly MeshLink[] = this.links.all(peerId)): void {
    if (!links.length) return;
    const frames: LinkMessage[] = [
      ...this.dms.waiting(peerId).flatMap((dm) => (pick(dm.ts, dm.id) ? [this.dmFrame(dm)] : [])),
      ...this.dms.pendingChanges(peerId).flatMap((c) => (pick(c.at, c.id) ? [this.changeFrame(c)] : [])),
      ...this.dmReacts.waiting(peerId).flatMap((r): LinkMessage[] => (pick(r.at, r.id) ? [{ t: 'dm_react', id: r.id, e: r.e, on: r.on, at: r.at }] : [])),
    ];
    for (const link of links) for (const frame of frames) link.send(frame);
  }

  /**
   * A link that's online but slow (BLG-1207) goes in the black box, once a minute per person: what
   * waits to go to them, the round trip, how long their frames wait here, and what this Mac sent
   * them most. A ring or a message stuck behind that is why it arrives minutes late, or not at all.
   */
  private noteSlowLinks(now: number): void {
    for (const link of this.links.linked()) {
      const health = link.health();
      const waitedMs = this.inbound.oldestWaitMs(link.peerId);
      const note = slowLinkNote(this.nameFor(link.peerId), health, waitedMs, this.inbound.waitingFor(link.peerId));
      if (!note || now - (this.slowNoted.get(link.peerId) ?? 0) < 60_000) continue;
      this.slowNoted.set(link.peerId, now);
      blackbox.record('log', note);
    }
  }
}


/** A page of a conversation: the `limit` messages before `before` (default: the latest). */
function page(messages: readonly MessageView[], opts: { before?: number; limit?: number }): MessageView[] {
  const before = opts.before;
  const upTo = before === undefined ? messages.length : messages.findIndex((m) => m.ts >= before);
  const end = upTo < 0 ? messages.length : upTo;
  const limit = Math.min(Math.max(opts.limit ?? HISTORY_PAGE, 1), 500);
  return messages.slice(Math.max(0, end - limit), end);
}
