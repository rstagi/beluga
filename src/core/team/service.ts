import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { type Feature, TEAM_FEATURES, cannotTake } from '../../net/mesh/features.js';
import { Courier } from '../friend-share/courier.js';
import type { Action } from '../store.js';
import { fingerprint, pairKey, repoKey, repoLabel } from './fingerprint.js';
import type { TeamState } from './model.js';
import { type TeamMsg, parseTeamFrame } from './protocol.js';
import { ownIds } from './own-ids.js';
import { type AcctLink, type AcctOffer, type RepoRec, type Taken, TeamAccount, rosterKey } from './account.js';
import { type ViewSource, teamView } from './team-view.js';
import { type Member, TeamRosters } from './roster.js';
import { TeamSiblings } from './siblings.js';
import { TeamComputers } from './computers.js';
import { COMPUTER_WORD } from '../../shared/assistant.js';

/**
 * Team boards (docs/tasks-and-plans.md, "Sharing with friends — phase 3"). Friends who each have
 * the same GitHub repository as a project on their own Mac can work on it as a team without
 * sharing the project: once both said yes, the two projects keep one board between them (tasks,
 * briefs, status, comments, who's on which issue), and plan drafts can be shared for review.
 * Chats and worktrees never travel (a conversation can be shared on purpose: friend-share).
 *
 * This part finds teammates and keeps who's in a team (BLG-221):
 * - On every link to a friend, each side sends fingerprints of its GitHub projects keyed for that
 *   pair (fingerprint.ts). A match is an offer on both Macs ("Ata also works on acme/api").
 * - Saying yes sends an invite; the team forms only when both said yes (an `accept`, or two
 *   invites crossing, which settle on the smaller link id). Either can leave; Not Now hides the
 *   offer until they ask.
 * - Teaming up is done in pairs, but a team is the group those pairs join (BLG-510): a friend of
 *   Ata's who teams up with Ata is on your team too. Every Mac keeps the group's roster
 *   (roster.ts, passed on over the links like the board), so anyone on the team sees everyone,
 *   any of them can invite a friend with the repository, and Leave Team leaves it for everyone.
 *   Changes reach everyone (board-sync.ts passes on what it hasn't seen).
 *
 * Every computer of yours runs this, on its own network node, and talks to teammates itself
 * (BLG-1484). A team-up is your account's and is per repository (account.ts keeps it in step
 * between your computers); each computer works on its own project with that repository. A friend's
 * frame for a project goes to a computer of yours that has it (siblings.ts).
 *
 * Files: `teams.json` (links, offers, each computer's repositories), `team-roster.json` (who's on
 * each team), `team-outbox.json` (what waits for a teammate's Mac, this computer's own).
 */

export type { OfferRec, TeamDeps, TeamLink, TeamMesh, TeamPart, TeamRoute } from './service-types.js';
import type { OwnMessage, TeamDeps, TeamLink, TeamPart, TeamRoute } from './service-types.js';

/** How long a friend request to a teammate lasts (as one from a room). */
const BEFRIEND_TTL_MS = 24 * 60 * 60_000;

const REPOS_GAP_MS = 5_000;
/** What any computer of yours answers: finding teammates, links and the roster. The rest goes to one that has the project. */
const ACCOUNT_KINDS: ReadonlySet<string> = new Set(['repos', 'invite', 'accept', 'decline', 'leave', 'removed', 'roster', 'befriend']);
/** What can be taken before this computer knows its repositories (by link, or what their Mac has). */
const NO_REPOS_NEEDED: ReadonlySet<string> = new Set(['repos', 'leave', 'removed', 'roster', 'befriend']);
/** A friend's requests: handled by one computer of yours, once. */
const REQUESTS: ReadonlySet<string> = new Set(['knock', 'env_ask', 'review']);
const newLink = (): string => `tl_${randomBytes(9).toString('base64url')}`;

export class TeamBoards {
  readonly courier: Courier<TeamMsg>;
  /** Your account's team-ups, the same on every computer of yours (account.ts). */
  readonly account: TeamAccount;
  /** Project id → its repository (key and label), as its remote says. This computer's. */
  private repos = new Map<string, RepoRec>();
  /** This computer's repositories are known (frames for projects wait until then). */
  private reposReady = false;
  private readonly reposSent = new Map<string, number>();
  private readonly parts: TeamPart[] = [];
  private readonly offs: Array<() => void> = [];
  private reposTimer: NodeJS.Timeout | undefined;
  /** Friend requests already passed on (each goes through a Mac once). */
  private readonly befriended = new Set<string>();
  /** The links the parts work on now (this computer's projects), as last told. */
  private here = new Map<string, TeamLink>();
  private partsTold = false;
  /** Offers already notified (by what they were). */
  private readonly noticed = new Set<string>();
  /** An ack just taken matched a frame of this computer's. */
  private ackHit = false;
  private readonly siblings: TeamSiblings;
  private readonly computers: TeamComputers;
  private stopped = false;
  readonly now: () => number;
  /** Who's on each team (BLG-510), by repository. */
  readonly rosters: TeamRosters;

  constructor(readonly deps: TeamDeps) {
    this.now = deps.now ?? Date.now;
    const { mesh } = deps;
    this.account = new TeamAccount({ dir: deps.dir, now: this.now, changed: (keys) => mesh.account?.changed('team', keys.length ? keys : undefined), taken: (t) => this.taken(t), isMine: (p) => p !== this.self && this.isMine(p) });
    this.rosters = this.account.rosters;
    this.computers = new TeamComputers(mesh, this.account.devices);
    this.siblings = new TeamSiblings(mesh, { frame: (from, p) => this.onFrame(from, p, true), ack: (from, p) => this.onAck(from, p, true) });
    this.courier = new Courier<TeamMsg>(
      { isLinked: (p) => mesh.isLinked(p), send: (p, payload) => mesh.sendTeam(p, payload), parse: parseTeamFrame, mail: (p, payload) => mesh.mail?.(p, 'team', payload) ?? Promise.resolve(false), mailAfterMs: () => mesh.mailAfterMs },
      deps.dir ? path.join(deps.dir, 'team-outbox.json') : undefined,
      // Who has which change shows on the tasks (BLG-273).
      () => {
        this.ackHit = true;
        this.publish();
      },
    );
    this.courier.onMailed = () => this.publish();
  }

  get self(): string {
    return this.deps.mesh.peerId;
  }

  /** This computer's address among your computers (none: it's your only one). */
  get device(): string | undefined {
    return this.deps.mesh.deviceAddress;
  }

  private local: ReadonlySet<string> | undefined;
  private own: ReadonlySet<string> | undefined;
  /** The ids that are me on this computer's disk (BLG-1478): what it tells your other computers. */
  private get localIds(): ReadonlySet<string> {
    this.local ??= ownIds(this.deps.dir, this.self);
    return this.local;
  }

  /** Every id of mine: now, the ones I was before on this computer (BLG-1478), and on your other computers (BLG-1489). */
  get mine(): ReadonlySet<string> {
    if (this.own) return this.own;
    const others = [...this.account.devices].filter(([address]) => address !== this.device && this.computers.isOwn(address)).flatMap(([, d]) => d.ids ?? []);
    this.own = new Set([...this.localIds, ...others]);
    return this.own;
  }

  /** Your other computers said their ids: anything about one of them here goes (BLG-1489). → whether there were new ones. */
  private ownIdsChanged(): boolean {
    const before = this.own ?? this.localIds;
    this.own = undefined;
    const now = this.mine;
    if ([...now].every((id) => before.has(id))) return false;
    this.rosters.dropOwn(now, this.self);
    return true;
  }

  /** One of my own ids: never a teammate, and a link to it is ignored. */
  isMine(peerId: string): boolean {
    return this.mine.has(peerId);
  }

  /** Add a part (before start). */
  use(part: TeamPart): void {
    this.parts.push(part);
  }

  /** The part of a kind (TeamAssign, TeamPlans…), for the API. */
  part<T extends TeamPart>(kind: abstract new (...args: never[]) => T): T {
    const found = this.parts.find((p): p is T => p instanceof kind);
    if (!found) throw new Error('That part of team boards isn’t running');
    return found;
  }

  async start(): Promise<void> {
    this.rosters.dropOwn(this.mine, this.self);
    const { mesh, store } = this.deps;
    const onTeam = (from: string, payload: unknown): void => this.onFrame(from, payload, false);
    const onLink = (peerId: string): void => this.linkUp(peerId);
    const onOwn = (m: OwnMessage): void => this.siblings.take(m);
    mesh.on('team', onTeam);
    mesh.on('link', onLink);
    mesh.on('own', onOwn);
    this.offs.push(() => {
      mesh.off('team', onTeam);
      mesh.off('link', onLink);
      mesh.off('own', onOwn);
    });
    this.offs.push(store.onAction((action) => this.onAction(action)));
    mesh.offer(TEAM_FEATURES, true);
    this.offs.push(() => mesh.offer(TEAM_FEATURES, false));
    if (mesh.onLeaving) this.offs.push(mesh.onLeaving(() => this.courier.mailAll()));
    if (mesh.account) this.offs.push(mesh.account.add(this.account.store()));
    this.courier.start();
    // Teams from before rosters: they start from your own links.
    for (const link of this.everyLink()) this.onRoster(link, link.since);
    this.publish();
    await this.refreshRepos();
    for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reposTimer);
    this.courier.stop();
    for (const off of this.offs.splice(0)) off();
    for (const p of this.parts) p.stop?.();
    this.deps.store.dispatch({ type: 'team_off' });
  }

  /**
   * A teammate's identity moved (BLG-1477, their old key signed it): their team links, offers and
   * roster lines go to the new id, so the team carries on with them as it was.
   */
  movePeer(from: string, to: string): void {
    if (from === to || this.isMine(to)) return;
    if (!this.account.movePeer(from, to)) return;
    this.syncParts();
    this.publish();
  }

  // ------------------------------------------------------------------ reading

  /** This computer's project carrying a repository's team: the one pinned, or the first with it. */
  projectFor(repo: string): string | undefined {
    const pinned = this.account.pins.get(repo);
    if (pinned && this.repos.get(pinned)?.key === repo) return pinned;
    return [...this.repos].filter(([, r]) => r.key === repo).map(([id]) => id).sort()[0];
  }

  /** The repository of a project here (its key). */
  repoOf(projectId: string): string | undefined {
    return this.repos.get(projectId)?.key;
  }

  /** A team-up as this computer's parts see it (none: its repository isn't here). */
  private toLocal(l: AcctLink): TeamLink | undefined {
    const projectId = l.repo ? this.projectFor(l.repo) : undefined;
    return projectId ? { id: l.id, peerId: l.peerId, projectId, repo: l.repo!, theirProject: l.theirProject, since: l.since } : undefined;
  }

  /** The links of this computer's projects, whether or not they're friends now. */
  private localLinks(): TeamLink[] {
    return this.account.live().flatMap((l) => (this.isMine(l.peerId) ? [] : (this.toLocal(l) ?? [])));
  }

  /** Every link (pair of teammates on a project) of this computer's projects: what the parts work on. */
  allLinks(): readonly TeamLink[] {
    return this.localLinks().filter((l) => this.deps.mesh.isFriend(l.peerId));
  }

  linkById(id: string): TeamLink | undefined {
    const l = this.account.links.get(id);
    const link = l && this.toLocal(l);
    return link && this.deps.mesh.isFriend(link.peerId) && !this.isMine(link.peerId) ? link : undefined;
  }

  /** Every team-up of your account's, whichever computers of yours have its repository. */
  private everyLink(): readonly AcctLink[] {
    return this.account.live().filter((l) => this.deps.mesh.isFriend(l.peerId) && !this.isMine(l.peerId));
  }

  /** The links of one team (a repository, or where a team-up from before was). */
  private linksIn(key: string): readonly AcctLink[] {
    return this.everyLink().filter((l) => rosterKey(l) === key);
  }

  /** The links of one project. */
  linksOf(projectId: string): readonly TeamLink[] {
    return this.allLinks().filter((l) => l.projectId === projectId);
  }

  /** Whether a project is worked on as a team. */
  teamed(projectId: string): boolean {
    return this.linksOf(projectId).length > 0;
  }

  nameOf(peerId: string): string {
    if (peerId === this.self) return this.selfName();
    // One on the team through others isn't a friend: the name the team knows them by.
    if (!this.deps.mesh.isFriend(peerId)) {
      for (const key of this.rosters.keys()) {
        const m = this.rosters.of(key)[peerId];
        if (m) return m.name;
      }
    }
    return this.deps.mesh.nameFor(peerId);
  }

  private selfName(): string {
    return this.deps.store.getState().network.self?.name ?? this.deps.mesh.nameFor(this.self);
  }

  /** Who's on a project's team (not me). */
  membersOf(projectId: string): Member[] {
    const repo = this.repoOf(projectId);
    return repo ? this.rosters.members(repo, this.mine) : [];
  }

  /** The names of who's on a project's team (not me). */
  teamNames(projectId: string): string[] {
    const repo = this.repoOf(projectId);
    return repo ? this.namesIn(repo) : [];
  }

  private namesIn(key: string): string[] {
    return this.rosters.members(key, this.mine).map((m) => (this.deps.mesh.isFriend(m.peerId) ? this.deps.mesh.nameFor(m.peerId) : m.name));
  }

  /** Why a teammate's Beluga can't take this (said the cannotTake way), or undefined. */
  cannot(peerId: string, feature: Feature): string | undefined {
    const { mesh } = this.deps;
    return cannotTake(mesh.nameFor(peerId), mesh.belugaOf(peerId), feature, mesh.isLinked(peerId));
  }

  /** A message for a teammate that must arrive (it waits for their Mac). */
  send(to: string, m: TeamMsg, key?: string): void {
    this.courier.send(to, m, { reliable: true, ...(key ? { key } : {}) });
  }

  // ------------------------------------------------------------------ your computers (BLG-1484)

  /**
   * Whether this computer speaks for your account on a repository (it has it, and of your computers
   * with it comes first by address). `linked`: among those linked now (who says an offer is new),
   * or all (who settles a task number clash, the same answer on every computer of yours).
   */
  decides(repo: string, linked: boolean): boolean {
    return Boolean(this.projectFor(repo)) && this.computers.first(repo, linked);
  }

  /** Whether this computer settles a task number clash on this project's team (board-sync.ts). */
  settlesNumbers(projectId: string): boolean {
    const repo = this.repoOf(projectId);
    return repo ? this.decides(repo, false) : false;
  }

  /** Your other computers working on a task now (board-sync.ts knows), by address. */
  workingOn(issueId: string): string[] {
    return [...new Set(this.parts.flatMap((p) => p.workingOn?.(issueId) ?? []))];
  }

  /** A computer of your account's now (a forgotten one isn't). */
  isOwnDevice(address: string): boolean {
    return this.computers.isOwn(address);
  }

  /** A linked computer of yours, by address. */
  linkedSibling(address: string): boolean {
    return this.computers.linked(address);
  }

  /** Every repository of your account's: this computer's, and what your other computers said. */
  private allRepos(): Map<string, string> {
    return this.computers.repos(this.repos.values());
  }

  private labelOf(repo: string): string {
    return this.allRepos().get(repo) ?? this.account.live().find((l) => l.repo === repo && l.label)?.label ?? repo;
  }

  /** This computer's id among your devices, as team files from before named computers. */
  private isHere(machine: string): boolean {
    return machine === '' || machine === this.deps.here?.();
  }

  /** Team-ups from before BLG-1484: this computer's own get their repository (account.ts `claim`). */
  private claim(): void {
    // Roster lines that moved go to your other computers with the next comparison.
    if (this.account.claim(this.repos, (machine) => this.isHere(machine))) this.deps.mesh.account?.changed('team');
  }

  /** Tell the parts which links are this computer's now: new ones joined (fresh after start), gone ones left. */
  private syncParts(): void {
    if (!this.reposReady || this.stopped) return;
    const now = new Map(this.localLinks().map((l) => [l.id, l]));
    for (const [id, l] of this.here) if (now.get(id)?.projectId !== l.projectId) for (const p of this.parts) p.left?.(l);
    const before = this.here;
    this.here = now;
    const fresh = this.partsTold;
    this.partsTold = true;
    for (const [id, l] of now) if (before.get(id)?.projectId !== l.projectId) for (const p of this.parts) p.joined?.(l, fresh);
  }

  /** Items from another computer of yours were merged (account.ts). */
  private taken(t: Taken): void {
    if (this.stopped) return;
    if (t.links) {
      this.claim();
      this.pruneRosters();
      this.syncParts();
    }
    // Another computer's old ids are mine too: its links and roster lines about them go here (BLG-1489).
    if (t.devices && this.ownIdsChanged()) this.syncParts();
    if (t.devices) for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
    if (t.theirs || t.devices || t.roster.length) this.findOffers();
    for (const o of t.offers) this.notice(o);
    this.publish();
  }

  /** Rosters of teams no longer on are forgotten. */
  private pruneRosters(): void {
    const on = new Set(this.account.live().map(rosterKey));
    for (const key of this.rosters.keys()) if (!on.has(key)) this.rosters.forget(key);
  }

  /** An offer is new (or newly theirs to answer): said once, by the computer of yours that speaks for its repository. */
  private notice(o: AcctOffer): void {
    if (!o.repo || o.dismissed || o.auto || o.moved || !this.deps.mesh.isFriend(o.peerId) || !this.decides(o.repo, true)) return;
    const projectId = this.projectFor(o.repo)!;
    const id = `${o.peerId}:${o.repo}:${o.state}:${o.link ?? ''}`;
    if (this.noticed.has(id)) return;
    this.noticed.add(id);
    const label = this.labelOf(o.repo);
    const name = this.nameOf(o.peerId);
    if (o.state === 'found') {
      this.deps.notify?.({ kind: 'people', tag: 'invited', title: `${name} also works on ${label}`, body: 'Team up to keep your tasks for it in step. Nothing is shared until you both say yes.', need: `team:${o.peerId}:${projectId}`, key: `team-offer:${o.peerId}:${projectId}` });
    } else if (o.state === 'invited' && o.link) {
      const others = (o.team ?? []).filter((n) => n !== name);
      this.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: others.length ? `${name} invited you to the ${label} team` : `${name} wants to team up on ${label}`, body: `Your tasks for it would stay in step. Chats stay on your own ${COMPUTER_WORD}.`, need: `team:${o.peerId}:${projectId}`, key: `team-invite:${o.link}` });
    }
  }

  // ------------------------------------------------------------------ teaming up

  /**
   * Team Up (yes) or Not Now (no) on an offer. Yes works without one too, for a friend whose Mac
   * has the repository (Team Up With ▸, Invite to Team ▸): Not Now never stops you asking later.
   */
  answer(peerId: string, projectId: string, yes: boolean): void {
    const repo = this.repos.get(projectId);
    const has = repo && this.theirsOf(peerId)?.has(fingerprint(pairKey(this.self, peerId), repo.key));
    const rec: Omit<AcctOffer, 'rev'> | undefined = (repo && this.account.offer(peerId, repo.key)) || (yes && repo && has ? { peerId, repo: repo.key, label: repo.label, state: 'found', at: this.now() } : undefined);
    if (!rec || !repo) throw new Error('That offer isn’t here any more');
    const print = fingerprint(pairKey(this.self, peerId), repo.key);
    if (!yes) {
      // Not now to their invite, or taking yours back: they hear it either way.
      if (rec.state === 'invited' || rec.state === 'asked') this.send(peerId, { k: 'decline', print });
      this.account.putOffer({ ...rec, state: 'found', dismissed: true, link: undefined });
      this.publish();
      return;
    }
    const { mesh } = this.deps;
    if (!mesh.isFriend(peerId)) throw new Error('Add them as a friend first');
    const why = this.cannot(peerId, 'team.board');
    if (why) throw new Error(why);
    const project = this.projectName(projectId);
    if (rec.state === 'invited' && rec.link) {
      this.send(peerId, { k: 'accept', print, link: rec.link, project });
      this.join(peerId, repo.key, rec.link, rec.theirProject ?? '');
      return;
    }
    const link = rec.state === 'asked' && rec.link ? rec.link : newLink();
    this.account.putOffer({ ...rec, label: repo.label, state: 'asked', link, at: this.now(), dismissed: false });
    this.publish();
    const team = this.namesIn(repo.key);
    this.send(peerId, { k: 'invite', print, link, project, ...(team.length ? { team: [this.selfName(), ...team].slice(0, 50) } : {}) });
    this.deps.toast?.(`Asked ${mesh.nameFor(peerId)} to team up on ${repo.label}`, 'success');
  }

  /** Leave a project's team (one teammate, or all of them). Your tasks stay on your board. */
  leave(projectId: string, peerId?: string): void {
    const repo = this.repoOf(projectId);
    if (!repo) return;
    const gone = this.leaveLinks(repo, peerId);
    if (!gone.length) return;
    const label = this.labelOf(repo);
    this.deps.toast?.(gone.length === 1 ? `You left the team with ${this.nameOf(gone[0]!.peerId)} on ${label}` : `You left the team on ${label}`, 'success');
  }

  /**
   * Take one teammate off a project's team, for everyone (BLG-1292). Anyone on the team can: the
   * roster says they're off, each teammate linked with them drops that link and tells them, and
   * they leave the team on their own Mac. Their tasks stay on their board; nothing else is undone.
   */
  remove(projectId: string, peerId: string): void {
    if (peerId === this.self) throw new Error('To take yourself off, use Leave Team');
    const repo = this.repoOf(projectId);
    if (!repo || !this.linksIn(repo).length) throw new Error('This project has no team');
    const was = this.rosters.of(repo)[peerId];
    const linked = this.linksIn(repo).find((l) => l.peerId === peerId);
    if (!was?.on && !linked) throw new Error('They aren’t on this project’s team');
    const name = this.nameOf(peerId);
    this.account.putMember(repo, { peerId, name: was?.name || name, since: was?.since ?? linked?.since ?? this.now(), on: false, at: Math.max(this.now(), (was?.at ?? 0) + 1), by: this.selfName().slice(0, 80) });
    this.shareRoster(repo, peerId);
    if (linked) this.cutOff(linked, this.selfName());
    this.deps.toast?.(`${name} is off the ${this.labelOf(repo)} team`, 'success');
  }

  /** Tell someone taken off the team so, and drop the link with them. */
  private cutOff(link: AcctLink, by: string): void {
    this.send(link.peerId, { k: 'removed', link: link.id, by: by.slice(0, 80) });
    this.drop(link);
  }

  /** Drop a team's links (one teammate's, or all) and tell them. → the links that went. */
  private leaveLinks(key: string, peerId?: string): readonly AcctLink[] {
    const gone = this.linksIn(key).filter((l) => !peerId || l.peerId === peerId);
    if (!gone.length) return gone;
    // All of them (or the last ones you had): you're off the team for everyone, not only off these links (BLG-510).
    const all = gone.length === this.linksIn(key).length;
    for (const link of gone) {
      this.send(link.peerId, { k: 'leave', link: link.id, ...(all ? { all: true as const } : {}) });
      this.drop(link);
    }
    // A teammate's link still on its way (asked, not yet accepted) goes too: its late accept gets a
    // leave back instead of putting you on the team you just left.
    if (all) this.withdrawAsked(key);
    return gone;
  }

  /**
   * Ask someone on a project's team who isn't your friend to be friends (BLG-510): a one-time
   * invitation only they can use, passed on by teammates until it reaches them. Nothing changes
   * unless they accept.
   */
  async befriend(projectId: string, peerId: string): Promise<{ name: string }> {
    const repo = this.repoOf(projectId) ?? '';
    const { mesh, store } = this.deps;
    const member = this.rosters.members(repo, this.mine).find((m) => m.peerId === peerId);
    if (!member) throw new Error('They aren’t on this project’s team');
    if (mesh.isFriend(peerId)) throw new Error(`${member.name} is already your friend`);
    if (!mesh.createInvite || !this.linksIn(repo).length) throw new Error('Turn on talking with friends first');
    const invite = await mesh.createInvite({ ttlMs: BEFRIEND_TTL_MS, for: peerId });
    const id = randomBytes(9).toString('base64url');
    this.befriended.add(id);
    for (const link of this.linksIn(repo)) this.send(link.peerId, { k: 'befriend', link: link.id, id, from: this.self, to: peerId, name: this.selfName().slice(0, 80), invite: invite.link, expiresAt: invite.expiresAt });
    store.dispatch({ type: 'net_offer', offer: { peerId, name: member.name.slice(0, 64), dir: 'out', at: this.now(), expiresAt: invite.expiresAt, via: this.labelOf(repo) } });
    return { name: member.name };
  }

  /** A friend request on its way through the team: theirs to keep, or passed on to the rest (once). */
  private onBefriend(link: AcctLink, m: Extract<TeamMsg, { k: 'befriend' }>): void {
    if (this.befriended.has(m.id) || m.expiresAt <= this.now()) return;
    this.befriended.add(m.id);
    if (this.befriended.size > 500) this.befriended.delete(this.befriended.values().next().value!);
    const key = rosterKey(link);
    const roster = this.rosters.of(key);
    if (m.to === this.self) {
      if (!roster[m.from]?.on) return;
      this.deps.onFriendAsk?.({ from: m.from, name: m.name, link: m.invite, expiresAt: m.expiresAt, via: link.repo ? this.labelOf(link.repo) : link.theirProject });
      return;
    }
    // Only between people on this team.
    if (!roster[m.from]?.on || !roster[m.to]?.on) return;
    for (const l of this.linksIn(key)) if (l.peerId !== link.peerId) this.send(l.peerId, { ...m, link: l.id });
  }

  /** `quiet`: two friends already on the team, linked by themselves (nothing new to tell). */
  private join(peerId: string, repo: string, id: string, theirProject: string, quiet = false): void {
    if (this.account.live().some((l) => l.peerId === peerId && l.repo === repo)) return;
    const label = this.labelOf(repo);
    const others = this.namesIn(repo).filter((n) => n !== this.nameOf(peerId));
    const link = this.account.putLink({ id, peerId, repo, label, theirProject: theirProject.slice(0, 200), since: this.now() });
    // The offer is done: it stays answered (not offered again by itself).
    const rec = this.account.offer(peerId, repo);
    if (rec) this.account.putOffer({ ...rec, state: 'found', dismissed: true, link: undefined, auto: undefined });
    this.onRoster(link, link.since);
    if (!quiet) this.deps.notify?.({ kind: 'people', tag: 'joined', title: others.length ? `${this.nameOf(peerId)} is on the ${label} team with you` : `You and ${this.nameOf(peerId)} are a team on ${label}`, body: `Your tasks for it stay in step from now on. Chats stay on your own ${COMPUTER_WORD}.`, key: `team:${id}` });
    this.syncParts();
    this.publish();
  }

  // ------------------------------------------------------------------ the roster (BLG-510)

  /** A link is there: me and them on the roster (if not already), and the group's roster to everyone. */
  private onRoster(link: AcctLink, at: number): void {
    const key = rosterKey(link);
    const { peerId } = link;
    const roster = this.rosters.of(key);
    const mine = roster[this.self];
    let changed = false;
    if (!mine?.on) changed = this.account.putMember(key, { peerId: this.self, name: this.selfName(), since: at, on: true, at: Math.max(at, (mine?.at ?? 0) + 1) }) || changed;
    else if (mine.name !== this.selfName()) changed = this.account.putMember(key, { ...mine, name: this.selfName(), at: Math.max(this.now(), mine.at + 1) }) || changed;
    const theirs = roster[peerId];
    if (!theirs?.on) changed = this.account.putMember(key, { peerId, name: this.deps.mesh.nameFor(peerId), since: at, on: true, at: Math.max(at, (theirs?.at ?? 0) + 1) }) || changed;
    if (changed) this.shareRoster(key);
    else this.sendRoster(link);
  }

  private sendRoster(link: AcctLink): void {
    const members = Object.values(this.rosters.of(rosterKey(link))).slice(0, 200);
    if (members.length) this.send(link.peerId, { k: 'roster', link: link.id, members }, `roster:${link.id}`);
  }

  /** The roster changed here: to every teammate linked to me (but who it came from). */
  private shareRoster(key: string, except?: string): void {
    for (const link of this.linksIn(key)) if (link.peerId !== except) this.sendRoster(link);
    this.publish();
  }

  private takeRoster(link: AcctLink, members: readonly Member[]): void {
    const key = rosterKey(link);
    const mineSince = this.rosters.of(key)[this.self]?.since ?? 0;
    const won = this.account.mergeMembers(key, members, this.mine);
    if (!won.length) return;
    // A friend of mine turned out to be on the team: link up with them (findOffers).
    if (won.some((m) => m.on && this.deps.mesh.isFriend(m.peerId))) queueMicrotask(() => this.findOffers());
    const label = link.repo ? this.labelOf(link.repo) : link.theirProject;
    for (const m of won) {
      // Who joined after you, through someone else (not the friend you teamed up with: you heard).
      if (!m.on || m.since <= mineSince || this.linksIn(key).some((l) => l.peerId === m.peerId)) continue;
      this.deps.notify?.({ kind: 'people', tag: 'joined', title: `${m.name} joined the ${label} team`, body: `${this.nameOf(link.peerId)} passed it on: their tasks for it stay in step with yours.`, key: `team-member:${key}:${m.peerId}:${m.since}` });
    }
    this.shareRoster(key, link.peerId);
    // Someone taken off the team (BLG-1292): my link with them goes too, and they hear it.
    for (const m of won) {
      const theirs = m.on ? undefined : this.linksIn(key).find((l) => l.peerId === m.peerId);
      if (theirs) this.cutOff(theirs, m.by || this.nameOf(link.peerId));
    }
  }

  /** Invites of mine to a team that wait for an answer: not offered again by themselves. */
  private withdrawAsked(repo: string): void {
    const asked = [...this.account.offers.values()].filter((o) => o.repo === repo && !o.moved && o.state === 'asked');
    for (const o of asked) this.account.putOffer({ peerId: o.peerId, repo, label: o.label, state: 'found', at: this.now(), dismissed: true });
    if (asked.length) this.publish();
  }

  private drop(link: AcctLink): void {
    this.account.dropLink(link.id);
    // Not offered again by itself: it waits until either of you asks.
    if (link.repo) this.account.putOffer({ peerId: link.peerId, repo: link.repo, label: link.label, state: 'found', at: this.now(), dismissed: true });
    // Off the team altogether: who was on it isn't yours to keep.
    if (!this.linksIn(rosterKey(link)).length) this.rosters.forget(rosterKey(link));
    this.syncParts();
    this.publish();
  }

  // ------------------------------------------------------------------ the link

  private linkedFriends(): string[] {
    const { mesh, store } = this.deps;
    return store
      .getState()
      .network.friends.map((f) => f.peerId)
      .filter((p) => mesh.isFriend(p) && mesh.isLinked(p));
  }

  private linkUp(peerId: string): void {
    if (!this.deps.mesh.isFriend(peerId)) return;
    this.sendRepos(peerId, true);
    // Who's on the team may have changed while we were apart.
    for (const link of this.everyLink()) if (link.peerId === peerId) this.sendRoster(link);
    this.courier.flush(peerId, true);
    for (const p of this.parts) p.linkUp?.(peerId);
  }

  /** Your account's repositories' fingerprints for this friend (every computer's: you're one to them). */
  private sendRepos(peerId: string, force = false): void {
    const last = this.reposSent.get(peerId) ?? 0;
    if (!force && this.now() - last < REPOS_GAP_MS) return;
    const key = pairKey(this.self, peerId);
    const prints = [...new Set([...this.allRepos().keys()].map((r) => fingerprint(key, r)))].slice(0, 500);
    if (this.deps.mesh.isLinked(peerId) && this.courier.send(peerId, { k: 'repos', prints }, { reliable: false })) this.reposSent.set(peerId, this.now());
  }

  private theirsOf(peerId: string): ReadonlySet<string> | undefined {
    const t = this.account.theirs.get(peerId);
    return t ? new Set(t.prints) : undefined;
  }

  /** The repository of yours (on any computer of yours) with this fingerprint for this friend. */
  private repoForPrint(peerId: string, print: string): string | undefined {
    const key = pairKey(this.self, peerId);
    return [...this.allRepos().keys()].find((r) => fingerprint(key, r) === print);
  }

  /** An acknowledgement: it clears this computer's outbox, or your other computer's that sent the frame. */
  private onAck(from: string, payload: unknown, passed: boolean): void {
    this.ackHit = false;
    this.courier.receive(from, payload);
    if (!this.ackHit && !passed) this.siblings.passAck(from, payload);
  }

  /** A friend's frame (`passed`: another computer of yours passed it here: handled here, whatever it is). */
  private onFrame(from: string, payload: unknown, passed: boolean): void {
    if (this.stopped || !this.deps.mesh.isFriend(from) || this.isMine(from)) return;
    const frame = parseTeamFrame(payload);
    if (!frame) return;
    if ('ack' in frame) return this.onAck(from, payload, passed);
    const { m } = frame;
    // Not yet knowing this computer's repositories, a frame that needs them can't be placed: it comes again (unacknowledged).
    if (!this.reposReady && !NO_REPOS_NEEDED.has(m.k)) return;
    if (!passed && !ACCOUNT_KINDS.has(m.k)) {
      const route = this.routeOf(from, m);
      // A computer of yours that can take it is away: it waits in their outbox.
      if (route === 'hold') return;
      if (route !== 'here' && this.siblings.forward(route, from, payload)) return;
    }
    const request = REQUESTS.has(m.k);
    // A request another computer of yours handled already (the friend sent it again): acknowledged, not handled again.
    if (request && this.siblings.handled(from, frame.f)) {
      this.courier.receive(from, payload);
      return;
    }
    const got = this.courier.receive(from, payload);
    if (!got) return;
    if (request) this.siblings.handle(from, got.id);
    this.dispatch(from, got.m);
  }

  /** Which computer of yours takes a friend's frame for a project. */
  private routeOf(from: string, m: TeamMsg): TeamRoute | 'hold' {
    const id = 'link' in m ? m.link : undefined;
    const acct = id ? this.account.links.get(id) : undefined;
    // Not a team-up of yours (any more): taken here, and let go as before.
    if (!acct || acct.peerId !== from) return 'here';
    const link = this.toLocal(acct);
    if (!link) {
      const to = acct.repo ? this.computers.holders(acct.repo, true)[0] : undefined;
      if (to) return { to };
      return this.heldElsewhere(acct) ? 'hold' : 'here';
    }
    for (const p of this.parts) {
      const r = p.route?.(from, m, link);
      if (r) return r;
    }
    return 'here';
  }

  /** A computer of yours that isn't linked now has this team-up's project (or, from before, may have it). */
  private heldElsewhere(l: AcctLink): boolean {
    if (!this.computers.others().length) return false;
    if (l.repo) return this.computers.holders(l.repo, false).length > 0;
    return Boolean(l.was && !this.isHere(l.was.machine));
  }

  private dispatch(from: string, m: TeamMsg): void {
    switch (m.k) {
      case 'repos':
        return this.onRepos(from, m.prints);
      case 'invite':
        return this.onInvite(from, m.print, m.link, m.project, m.team);
      case 'accept':
        return this.onAccept(from, m.print, m.link, m.project);
      case 'decline':
        return this.onDecline(from, m.print);
      case 'leave': {
        const link = this.account.links.get(m.link);
        if (!link || link.peerId !== from) return;
        const name = this.nameOf(from);
        const key = rosterKey(link);
        this.drop(link);
        // They left the whole team: off the roster for everyone still on it.
        if (m.all && this.linksIn(key).length) {
          const was = this.rosters.of(key)[from];
          if (this.account.putMember(key, { peerId: from, name, since: was?.since ?? link.since, on: false, at: Math.max(this.now(), (was?.at ?? 0) + 1) })) this.shareRoster(key);
        }
        this.deps.toast?.(`${name} left the team on ${link.repo ? this.labelOf(link.repo) : link.theirProject}`, 'info');
        return;
      }
      case 'removed': {
        const link = this.account.links.get(m.link);
        if (!link || link.peerId !== from) return;
        const label = link.repo ? this.labelOf(link.repo) : link.theirProject;
        // Off the whole team: the rest hear it from us too (a teammate on an older Beluga only knows "leave").
        this.leaveLinks(rosterKey(link));
        this.deps.notify?.({ kind: 'people', tag: 'left', title: `${m.by || this.nameOf(from)} took you off the ${label} team`, body: 'Your tasks for it stay on your board. They no longer stay in step with the team.', key: `team-removed:${link.id}` });
        return;
      }
      case 'roster': {
        const link = this.account.links.get(m.link);
        if (!link || link.peerId !== from) return;
        return this.takeRoster(link, m.members);
      }
      case 'befriend': {
        const link = this.account.links.get(m.link);
        if (!link || link.peerId !== from) return;
        return this.onBefriend(link, m);
      }
      default:
        for (const p of this.parts) if (p.receive?.(from, m)) return;
    }
  }

  private onRepos(from: string, prints: readonly string[]): void {
    this.account.setTheirs(from, prints);
    // They may not have mine yet (their link came up first): say it back, not too often.
    this.sendRepos(from);
    this.findOffers();
  }

  /** Friends with a repository of this computer's that you aren't a team on yet: an offer each (once). */
  private findOffers(): void {
    let changed = false;
    const repos = new Map([...this.repos.values()].map((r) => [r.key, r] as const));
    for (const [peerId, theirs] of this.account.theirs) {
      if (!this.deps.mesh.isFriend(peerId) || this.isMine(peerId)) continue;
      const prints = new Set(theirs.prints);
      const key = pairKey(this.self, peerId);
      for (const repo of repos.values()) {
        if (!prints.has(fingerprint(key, repo.key))) continue;
        if (this.linksIn(repo.key).some((l) => l.peerId === peerId)) continue;
        // The same repository on two computers of yours is one team-up: the one that speaks for it finds it.
        if (!this.decides(repo.key, true)) continue;
        // Friends who are on the team already (through others): linked without asking, so knocking
        // and sharing a chat work between them too (BLG-510).
        if (this.rosters.of(repo.key)[peerId]?.on && this.linksIn(repo.key).length) {
          const rec = this.account.offer(peerId, repo.key);
          if (rec?.state === 'asked' && rec.auto) continue;
          const link = newLink();
          this.account.putOffer({ peerId, repo: repo.key, label: repo.label, state: 'asked', at: this.now(), link, auto: true });
          this.send(peerId, { k: 'invite', print: fingerprint(key, repo.key), link, project: this.projectName(this.projectFor(repo.key)!) });
          changed = true;
          continue;
        }
        if (this.account.offer(peerId, repo.key)) continue;
        this.notice(this.account.putOffer({ peerId, repo: repo.key, label: repo.label, state: 'found', at: this.now() }));
        changed = true;
      }
    }
    if (changed) this.publish();
  }

  private onInvite(from: string, print: string, link: string, theirProject: string, team?: readonly string[]): void {
    const repo = this.repoForPrint(from, print);
    // An invite for a team that's since been left, come late (a retry): it was answered back then.
    if (!repo || this.account.gone.has(link)) return;
    const project = this.projectNameOf(repo);
    const joined = this.linksIn(repo).find((l) => l.peerId === from);
    if (joined) {
      // Already a team (an accept of ours got lost): say it again.
      this.send(from, { k: 'accept', print, link: joined.id, project });
      return;
    }
    const rec = this.account.offer(from, repo);
    if (rec?.state === 'asked' && rec.link) {
      // Both said yes at once: the smaller id is the team's.
      const id = rec.link < link ? rec.link : link;
      this.send(from, { k: 'accept', print, link: id, project });
      this.join(from, repo, id, theirProject, rec.auto);
      return;
    }
    // A friend already on this team with me (through others): yes without asking (BLG-510).
    if (this.rosters.of(repo)[from]?.on && this.linksIn(repo).length) {
      this.send(from, { k: 'accept', print, link, project });
      this.join(from, repo, link, theirProject, true);
      return;
    }
    const offer = this.account.putOffer({ peerId: from, repo, label: this.labelOf(repo), state: 'invited', at: this.now(), link, theirProject: theirProject.slice(0, 200), ...(team?.length ? { team: team.slice(0, 50) } : {}) });
    this.publish();
    this.notice(offer);
  }

  private onAccept(from: string, print: string, link: string, theirProject: string): void {
    const repo = this.repoForPrint(from, print);
    if (!repo) return;
    if (this.linksIn(repo).some((l) => l.peerId === from)) return;
    // An invite from before BLG-1484 is still keyed by where its project was: found by its link.
    const legacy = [...this.account.offers.values()].find((o) => !o.repo && !o.moved && o.peerId === from && o.state === 'asked' && o.link === link);
    if (legacy) this.account.moveOffer(legacy, { key: repo, label: this.labelOf(repo) });
    const rec = this.account.offer(from, repo);
    // An accept for a team that's since been left, come late while you ask again (BLG-721): not that team again.
    if (rec?.state !== 'asked' || this.account.gone.has(link)) {
      // We'd left (or never asked): they hear so.
      this.send(from, { k: 'leave', link });
      return;
    }
    this.join(from, repo, link, theirProject, rec.auto);
  }

  private onDecline(from: string, print: string): void {
    const repo = this.repoForPrint(from, print);
    if (!repo) return;
    const rec = this.account.offer(from, repo);
    if (rec?.state === 'invited') {
      // They took their invite back: it's a plain offer again.
      this.account.putOffer({ ...rec, state: 'found', link: undefined });
      this.publish();
      return;
    }
    if (rec?.state !== 'asked') return;
    this.account.putOffer({ ...rec, state: 'found', link: undefined, dismissed: true });
    this.publish();
    this.deps.toast?.(`${this.nameOf(from)} said not now to teaming up on ${this.labelOf(repo)}`, 'info');
  }

  // ------------------------------------------------------------------ projects and their repositories

  private projectName(projectId: string): string {
    return this.deps.store.getState().projects.find((p) => p.id === projectId)?.name ?? projectId;
  }

  /** A repository's project name as this computer has it (or its name). */
  private projectNameOf(repo: string): string {
    const projectId = this.projectFor(repo);
    return projectId ? this.projectName(projectId) : this.labelOf(repo);
  }

  /** Which projects are on GitHub (asked again when projects change). Your other computers hear it. */
  async refreshRepos(): Promise<void> {
    const projects = this.deps.store.getState().projects.filter((p) => p.root);
    const next = new Map<string, RepoRec>();
    for (const p of projects) {
      const repo = await this.deps.repoOf(p.id).catch(() => undefined);
      const found = repo ? { key: repoKey(repo), label: repoLabel(repo) } : await this.deps.plasticOf?.(p.id).catch(() => undefined);
      if (!found) continue;
      next.set(p.id, { key: found.key.slice(0, 400), label: found.label.slice(0, 200) });
    }
    if (this.stopped) return;
    const same = this.reposReady && next.size === this.repos.size && [...next].every(([id, r]) => this.repos.get(id)?.key === r.key);
    this.repos = next;
    this.reposReady = true;
    const unique = [...new Map([...next.values()].map((r) => [r.key, r])).values()];
    const told = this.device ? this.account.setDevice(this.device, unique, [...this.localIds].filter((id) => id !== this.self)) : false;
    this.claim();
    this.syncParts();
    if (!same || told) {
      for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
      this.findOffers();
    }
    this.publish();
  }

  private onAction(action: Action): void {
    if (action.type === 'projects') {
      clearTimeout(this.reposTimer);
      this.reposTimer = setTimeout(() => void this.refreshRepos(), 500);
      this.reposTimer.unref?.();
    }
    if (action.type === 'net_summary') this.publish();
    for (const p of this.parts) p.onAction?.(action);
  }

  // ------------------------------------------------------------------ state

  /** Tell every screen (and the phone) what's what now. */
  publish(): void {
    if (this.stopped) return;
    const base = teamView(this.source(), this.deps.store.getState().projects.map((p) => p.id));
    let state: TeamState = { enabled: true, ...base, working: {}, waiting: {}, assigned: [], plans: [], planShares: {}, knocks: [], myKnocks: [] };
    for (const p of this.parts) state = { ...state, ...p.view?.() };
    const before = this.deps.store.getState().team;
    if (JSON.stringify(before) !== JSON.stringify(state)) this.deps.store.dispatch({ type: 'team_state', state });
  }

  /** What the views are made of (team-view.ts): this computer's projects. */
  private source(): ViewSource {
    const { mesh } = this.deps;
    const offers = [...this.account.offers.values()].flatMap((o) => {
      const projectId = o.repo && !o.moved ? this.projectFor(o.repo) : undefined;
      return projectId ? [{ ...o, projectId }] : [];
    });
    const theirs = new Map([...this.account.theirs].map(([p, t]) => [p, new Set(t.prints)] as const));
    const repoOf = (ref: string): string => this.repoOf(ref) ?? '';
    return {
      self: this.self,
      offers,
      links: this.allLinks(),
      repos: this.repos,
      theirs,
      isFriend: (p) => mesh.isFriend(p),
      nameFor: (p) => mesh.nameFor(p),
      members: (ref) => this.rosters.members(repoOf(ref), this.mine),
      roster: (ref) => this.rosters.of(repoOf(ref)),
      teamNames: (ref) => this.teamNames(ref),
      projectName: (ref) => this.projectName(ref),
    };
  }
}
