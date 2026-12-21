import type { BelugaInfo, Feature } from '../../net/mesh/features.js';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import type { GitHubRepo } from '../../workspaces/github.js';
import type { NoticeEvent } from '../notify.js';
import type { Action, Store } from '../store.js';
import type { TeamOffer, TeamState } from './model.js';
import type { TeamMsg } from './protocol.js';

/** The team service's shapes (service.ts). */

/** A message from another computer of yours (mesh.ts `own`). */
export interface OwnMessage {
  /** That computer's address. */
  readonly from: string;
  readonly channel: string;
  readonly payload: unknown;
}

/** What the service needs from the mesh node (net/mesh/mesh.ts). */
export interface TeamMesh {
  /** Your account's id: the same on every computer of yours (friends know you by it). */
  readonly peerId: string;
  isFriend(peerId: string): boolean;
  isLinked(peerId: string): boolean;
  nameFor(peerId: string): string;
  belugaOf(peerId: string): BelugaInfo | undefined;
  sendTeam(peerId: string, payload: unknown): boolean;
  /** Mail what still waits before this Mac leaves the network. */
  onLeaving?(fn: () => Promise<unknown>): () => void;
  /** Leave a frame in their mailbox (BLG-272; none: no mailbox). */
  mail?(peerId: string, t: 'team', payload: unknown): Promise<boolean>;
  /** How long a frame waits for their link before it's mailed (undefined: no mailbox). */
  readonly mailAfterMs?: number | undefined;
  offer(features: readonly Feature[], on: boolean): void;
  /** A one-time friend invitation only `for` can use (a friend request to a teammate, BLG-510). */
  createInvite?(opts: { ttlMs?: number; for?: string }): Promise<{ readonly id: string; readonly link: string; readonly expiresAt: number }>;
  // ---- your other computers (BLG-1482, BLG-1484). None: this computer is your only one (tests, the demo).
  /** This computer's own address among your computers. */
  readonly deviceAddress?: string;
  /** Keeping stores in step with your other computers (net/mesh/account-sync.ts). */
  readonly account?: { add(store: SyncStore): () => void; changed(name: string, keys?: readonly string[]): void };
  /** A message to another computer of yours (`to`: its address) or to every one linked now. → how many took it. */
  sendOwn?(channel: string, payload: unknown, to?: string): number;
  /** Your computers, this one first. */
  ownDevices?(): ReadonlyArray<{ readonly address: string; readonly self: boolean; readonly linked: boolean }>;
  on(event: 'team', fn: (from: string, payload: unknown) => void): unknown;
  on(event: 'link', fn: (peerId: string) => void): unknown;
  on(event: 'own', fn: (m: OwnMessage) => void): unknown;
  off(event: 'team', fn: (from: string, payload: unknown) => void): unknown;
  off(event: 'link', fn: (peerId: string) => void): unknown;
  off(event: 'own', fn: (m: OwnMessage) => void): unknown;
}

export interface TeamDeps {
  readonly store: Store;
  readonly mesh: TeamMesh;
  /** Where its files live (normally ~/.beluga); null: memory only (tests). */
  readonly dir: string | null;
  /** A project's GitHub repository, from its origin remote. */
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  /** A Plastic project's repository as a key and a name (none: not a Plastic project). */
  readonly plasticOf?: (projectId: string) => Promise<{ readonly key: string; readonly label: string } | undefined>;
  readonly notify?: (e: NoticeEvent) => void;
  readonly toast?: (text: string, level: 'info' | 'success' | 'warn' | 'error') => void;
  /** Someone on a team of yours asked to be friends (BLG-510): shown like a friend request from a room. */
  readonly onFriendAsk?: (ask: { readonly from: string; readonly name: string; readonly link: string; readonly expiresAt: number; readonly via: string }) => void;
  readonly now?: () => number;
  /**
   * This computer's id among your devices (machines/), as team files from before BLG-1484 named
   * computers: only to read those (team-files.ts). None yet: they wait until it's known.
   */
  readonly here?: () => string | undefined;
}

/** One pair of teammates on one project of this computer: the id both Macs use for it. */
export interface TeamLink {
  readonly id: string;
  readonly peerId: string;
  /** This computer's project with the team's repository. */
  readonly projectId: string;
  /** The repository's key (fingerprint.ts): the same on every computer of yours that has it. */
  readonly repo: string;
  /** Their project's name on their Mac (their Claude's requests name it). */
  readonly theirProject: string;
  readonly since: number;
}

export interface OfferRec {
  readonly peerId: string;
  readonly projectId: string;
  readonly state: TeamOffer['state'];
  readonly at: number;
  /** Asked (yours) or invited (theirs): the link id it would become. */
  readonly link?: string;
  readonly theirProject?: string;
  /** Not now: hidden until they ask. */
  readonly dismissed?: boolean;
  /** Who their invite said is on the team already. */
  readonly team?: readonly string[];
  /** Two friends already on one team, linked by themselves (never shown as an offer). */
  readonly auto?: boolean;
}

/**
 * Which of your computers takes a friend's message for a project (BLG-1484): this one, another one
 * (its address), or each of the others (only the one that knows what it's about acts on it).
 */
export type TeamRoute = 'here' | 'siblings' | { readonly to: string };

/** What other parts of team boards add to the state, and hear about links (board-sync.ts, plan-share.ts). */
export interface TeamPart {
  /** A link formed (or was there at start): catch up with that teammate. */
  joined?(link: TeamLink, fresh: boolean): void;
  /** A link went (someone left). */
  left?(link: TeamLink): void;
  /** A teammate's Mac came online. */
  linkUp?(peerId: string): void;
  /** A message this part handles; true when it took it. */
  receive?(from: string, m: TeamMsg): boolean;
  /** Which computer of yours should take this message (undefined: not this part's, or this one). */
  route?(from: string, m: TeamMsg, link: TeamLink): TeamRoute | undefined;
  /** The addresses of your other computers working on a task now (board-sync.ts). */
  workingOn?(issueId: string): readonly string[];
  /** Its share of the state screens see. */
  view?(): Partial<TeamState>;
  onAction?(action: Action): void;
  stop?(): void;
}
