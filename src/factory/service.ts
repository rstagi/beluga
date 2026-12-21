import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type DHT from 'hyperdht';
import { z } from 'zod';
import { deviceId } from '../companion/devices.js';
import { currentAsker } from '../core/client-context.js';
import type { MachineRecord } from '../machines/book.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { FACTORY_NOT_READY, type FactoryView, type Invite, type Role } from '../shared/factory.js';
import type { DomainState } from '../core/store.js';
import { askedByOf } from '../shared/asked-by.js';
import type { Access, FactoryItem, ItemRef, PickUp, Waiting } from '../shared/factory.js';
import { AccessBook, type BoardPort, FACTORY_OWNER, NOT_HERE, type OwnedItem, type TaskLike, memberRefuses } from './access.js';
import type { FactoryHost, FactoryMethod, MemberPolicy } from './host.js';
import { type FactoryAbout, InviteBook, JoinHost, type JoinResult } from './invites.js';
import { FactoryError, MemberBook } from './members.js';
import { FactoryMailbox } from './mailbox.js';
import { FactoryRelay } from './relay.js';
import { type LockPlace, LockWatch, hostLockPlace, lockView } from './lock.js';
import { HELD_BY_LOCK, LockDoor, MemberLogins, TAILSCALE_DOWN, type TailnetPort, memberLoginsFile, tailscalePort } from './lock-door.js';
import { TailscaleReach } from '../daemon/reach/tailscale.js';
import { FactoryDrop } from './drop/here.js';
import type { DropPort } from './drop/port.js';
import type { FactoryPort } from './port.js';
import type { RelayRoute } from '../companion/relay.js';
import { FactoryTaskLinks } from './task-link.js';
import { FollowBook, NewsBook, recipients } from './follow.js';
import { maySee } from '../shared/factory.js';
import type { TaskHere } from './task-here.js';
import { PickUpBook, runTimes } from './pick-up.js';
import { liveFrom } from '../core/plans/progress.js';
import { type RunThereDeps, type RunThereResult, runThere, sweepShortLived } from './run-there.js';

/** factory.runThere's last argument, as it reaches the factory. */
type RunThereOpts = { readonly sent?: { readonly token: string; readonly project: { readonly name: string; readonly origin?: string }; readonly from: string }; readonly keep?: boolean; readonly timeoutSec?: number };
import type { TaskReport } from '../shared/factory.js';

/**
 * A factory here (BLG-1522): this computer is its own person, with its own identity (never a
 * member's account), its name, its member book and its invites, all in ~/.beluga/factory.
 * `beluga factory setup` makes factory.json; the daemon finds it and turns into a factory.
 */

/** How often the factory looks at who's away and what ran meanwhile (Ready to pick up, BLG-1617). */
const PICK_UP_EVERY_MS = 30_000;

export const factoryDir = (home: string): string => path.join(home, 'factory');
const FactoryFile = z.object({ v: z.literal(1), name: z.string().min(1).max(80), icon: z.string().min(1).max(40).default('server'), createdAt: z.number().int().nonnegative() });
type FactoryFile = z.infer<typeof FactoryFile>;

/** Whether this Beluga is a factory. */
export const isFactory = (home: string): boolean => existsSync(path.join(factoryDir(home), 'factory.json'));

export function readFactoryFile(home: string): FactoryFile | undefined {
  const parsed = FactoryFile.safeParse(readJson(path.join(factoryDir(home), 'factory.json')));
  return parsed.success ? parsed.data : undefined;
}

export function writeFactoryFile(home: string, file: FactoryFile): void {
  writeJson(path.join(factoryDir(home), 'factory.json'), file);
}

/** Who asks, on a factory: a member driving it from their app, or the factory's own terminal (undefined: its owner at the box). */
function askerPeer(): string | undefined {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
}

export interface FactoryHereOptions {
  readonly home: string;
  /** The member who made a sentinel here (its askedBy), for who may follow it (BLG-1539). */
  readonly sentinelOwner?: (id: string) => string | undefined;
  /** What run_there needs here (BLG-1538): getting the project ready, landing, running, removing. */
  readonly runThere?: RunThereDeps;
  readonly about: () => FactoryAbout;
  readonly node: () => Promise<DHT>;
  readonly version: string;
  /** Close a cut-off device's links at once. */
  readonly cutOff: (device: string) => void;
  /** The daemon's state (its chats and worktrees, for owners and what each member sees). */
  readonly state: () => DomainState;
  /** The factory's board (claiming a task assigns it), when it has one. */
  readonly board?: () => BoardPort | undefined;
  readonly refuseDirect?: boolean;
  /** The drop (tests: one in-process; default: its own process). */
  readonly dropPort?: () => DropPort;
  /** The headless relay: invites answer there too (BLG-1570). */
  readonly relay?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  readonly log?: (line: string) => void;
  /** A member left or was removed: their sign-ins and tokens go at once (runs-here.ts memberRemoved). */
  readonly onRemoved?: (peerId: string) => void;
  /** Where the device lock is read (tests: a stand-in; default: this system's root-owned place). */
  readonly lockPlace?: LockPlace;
  /** Tailscale here (tests: a stand-in; default: the tailscale program). */
  readonly tailnet?: TailnetPort;
  /** The tailnet door's port (tests: 0). */
  readonly lockPort?: number;
}

/** The factory's side: members, invites, and the join host. */
export class FactoryHere {
  readonly members: MemberBook;
  readonly invites: InviteBook;
  readonly access: AccessBook;
  readonly taskLinks: FactoryTaskLinks;
  readonly follows: FollowBook;
  private readonly news = new NewsBook();
  /** Members' mail while they're away (BLG-1561). */
  readonly mail: FactoryMailbox;
  /** Links between members who can't connect directly (BLG-1562). */
  readonly linkRelay: FactoryRelay;
  /** Members' boxes for their outside friends (BLG-1565). */
  readonly drop: FactoryDrop;
  /** The device lock (BLG-1581): read only, set at the device by its administrator. */
  readonly lock: LockWatch;
  /** While locked (BLG-1582): the tailnet door and its three checks. */
  readonly door: LockDoor;
  /** Ready to pick up (BLG-1617): members' work that ran while they were away. */
  readonly pickUps: PickUpBook;
  private pickUpTimer?: NodeJS.Timeout;
  private joins?: JoinHost;

  constructor(private readonly opts: FactoryHereOptions) {
    const dir = factoryDir(opts.home);
    this.members = new MemberBook({ file: path.join(dir, 'members.json') });
    this.invites = new InviteBook(path.join(dir, 'invites.json'));
    this.access = new AccessBook(path.join(dir, 'access.json'));
    this.taskLinks = new FactoryTaskLinks(path.join(dir, 'task-links.json'));
    this.follows = new FollowBook(path.join(dir, 'follows.json'));
    this.pickUps = new PickUpBook(path.join(dir, 'pick-up.json'));
    this.access.issues = () => (this.opts.state() as { board?: { issues?: readonly TaskLike[] } }).board?.issues ?? [];
    this.drop = new FactoryDrop({ file: path.join(dir, 'drop.json'), folder: path.join(dir, 'drop'), members: this.members, held: () => (this.lock?.state.kind !== 'none' ? HELD_BY_LOCK : undefined), ...(opts.dropPort ? { port: opts.dropPort } : {}), ...(opts.log ? { log: opts.log } : {}) });
    this.mail = new FactoryMailbox({ dir: path.join(dir, 'mail'), isMember: (peer) => this.members.get(peer) !== undefined, drop: () => this.drop, ...(opts.log ? { log: opts.log } : {}) });
    this.linkRelay = new FactoryRelay({ keyFile: path.join(dir, 'relay-key.json'), node: opts.node, memberKey: (peer) => this.members.get(peer)?.card.publicKey, outsideClosed: () => this.door?.locked ?? false, ...(opts.log ? { log: opts.log } : {}) });
    this.lock = new LockWatch({ place: opts.lockPlace ?? hostLockPlace(), note: path.join(dir, 'lock-obeyed.json'), ...(opts.log ? { log: opts.log } : {}) });
    this.door = new LockDoor({
      lock: () => this.lock.state,
      tailnet: opts.tailnet ?? tailscalePort((args) => new TailscaleReach(opts.log ? { log: opts.log } : {}).ask(args)),
      logins: new MemberLogins(memberLoginsFile(dir)),
      member: (linkHex) => this.members.admit(linkHex) ?? this.members.admitPhone(linkHex),
      liveMembers: () => this.members.live(),
      remove: (peerId) => this.remove(peerId),
      cutOff: (peerId) => {
        const m = this.members.get(peerId);
        for (const c of m ? this.members.devicesOf(m) : []) opts.cutOff(c.device);
      },
      tellAdmins: (title, body) => {
        const at = Date.now();
        this.news.post({ id: `factory-lock:${at}`, sentinel: 'factory-lock', title: title.slice(0, 200), body: body.slice(0, 1000), ok: false, at }, this.members.admins().map((m) => m.peerId));
      },
      ...(opts.log ? { log: opts.log } : {}),
    });
    // The lock changed at the device: the door, the drop and the sweep follow at once.
    this.lock.onChange(() => void this.lockChanged());
    this.members.onChange((cut) => {
      for (const c of cut) opts.cutOff(c.device);
      this.linkRelay.membersChanged();
      this.drop.membersChanged();
      // A removed member's mail is deleted.
      for (const m of this.members.all()) if (m.removedAt !== undefined && !this.members.get(m.peerId)) this.mail.drop(m.peerId);
    });
  }

  /** What Machines asks (the firewall, rosters). */
  readonly port: FactoryPort = {
    admit: (linkHex) => this.members.admit(linkHex),
    takeRoster: (peerId, roster, forgotten) => this.members.takeRoster(peerId, roster, forgotten),
    phone: (linkHex) => this.members.admitPhone(linkHex),
    refuses: (peer, method, args) => this.policy.refuses(peer, method, args),
    hidden: (peer) => this.policy.hidden(peer),
    mail: (socket, peer, first) => this.mail.serve(socket, peer, first),
  };

  /** What a member may call and see (the daemon's server asks it, BLG-1523). */
  readonly policy: MemberPolicy = {
    refuses: (peer, method, args) => {
      if (!this.members.get(peer)) return 'You are no longer a member of this factory.';
      if (this.door.gone(peer)) return 'Your Tailscale login is no longer in the company’s tailnet.';
      return memberRefuses(this.opts.state(), this.access, { method, args, peer, admin: this.members.isAdmin(peer) });
    },
    hidden: (peer) => (this.members.isAdmin(peer) ? new Set<string>() : this.access.hiddenFrom(this.opts.state(), peer)),
    admins: () => this.members.admins().map((m) => m.peerId),
    arrived: (workspaceId, access) => this.setAccess({ kind: 'worktree', id: workspaceId }, access),
  };

  /** The asker and whether they're an admin (the factory's own terminal is). */
  private who(): { readonly peer: string; readonly admin: boolean; readonly name: string } {
    const by = currentAsker();
    if (by?.kind !== 'member') return { peer: FACTORY_OWNER, admin: true, name: this.file().name };
    return { peer: by.id, admin: this.members.isAdmin(by.id), name: by.name };
  }

  /** Answers the item's access as it is now, so the app shows it at once (no wait for its next view). */
  setAccess(item: ItemRef, access: Access, letIn?: readonly string[]): OwnedItem {
    const w = this.who();
    return this.access.set(this.opts.state(), w.peer, w.admin, item, access, letIn);
  }

  knock(item: ItemRef): void {
    const w = this.who();
    this.access.knock(this.opts.state(), w.peer, w.name, item);
  }

  answerKnock(item: ItemRef, who: string, allow: boolean): void {
    const w = this.who();
    this.access.answer(this.opts.state(), w.peer, w.admin, item, who, allow);
  }

  claim(item: ItemRef): void {
    const w = this.who();
    if (w.peer === FACTORY_OWNER) throw new FactoryError('Claim from your app: a claim is a member’s.');
    if (item.kind === 'task') return this.access.claimTask(this.needBoard(), { peer: w.peer, name: w.name }, w.admin, item.id);
    this.access.claim(this.opts.state(), w.peer, w.admin, item);
  }

  /**
   * run_there (BLG-1538): a member's worktree, sent by their Mac, run in a short-lived worktree of
   * theirs here; its output back, the worktree removed unless kept.
   */
  /** Follow a sentinel you can see (or stop): its results reach you (BLG-1539). */
  follow(sentinel: string, on: boolean): void {
    const w = this.who();
    if (w.peer === FACTORY_OWNER) throw new FactoryError('Follow from your app: it’s a member’s.');
    if (!maySee(this.access.ownedById(sentinel, this.opts.sentinelOwner?.(sentinel)), w.peer)) throw new FactoryError(NOT_HERE);
    this.follows.set(sentinel, w.peer, on);
  }

  /** A sentinel's run ended: its owner, followers (and, For the Team, everyone) who may see it hear of it. */
  sentinelRan(s: { readonly id: string; readonly name: string; readonly askedBy?: string; readonly forTeam?: boolean }, run: { readonly id: string; readonly state: string; readonly headline?: string }, at: number): void {
    if (run.state !== 'done' && run.state !== 'failed') return;
    const owned = this.access.ownedById(s.id, s.askedBy);
    const to = recipients(owned, this.members.live().map((m) => m.peerId), this.follows.followers(s.id), s.forTeam);
    this.news.post({ id: run.id.slice(0, 120), sentinel: s.id.slice(0, 64), title: (run.state === 'failed' ? `${s.name} failed` : s.name).slice(0, 200), body: (run.headline ?? '').slice(0, 1000), ok: run.state === 'done', at }, to);
  }

  /** At start: short-lived run_there worktrees a crash left behind are removed. */
  sweepRunThere(): Promise<number> {
    return this.opts.runThere ? sweepShortLived(this.opts.runThere) : Promise.resolve(0);
  }

  async runThere(opts: RunThereOpts | undefined, command: string): Promise<RunThereResult> {
    const w = this.who();
    if (w.peer === FACTORY_OWNER) throw new FactoryError('run_there comes from a member’s chat.');
    if (!opts?.sent || !this.opts.runThere) throw new FactoryError('Send the worktree from your app or chat first (run_there does it).');
    return runThere(this.opts.runThere, { token: opts.sent.token, project: opts.sent.project, from: opts.sent.from, command, ...(opts.keep ? { keep: true } : {}), ...(opts.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) });
  }

  /**
   * Do It on My Mac (BLG-1537): the task is claimed for you and noted as done on your computer
   * (→ its key and title, for the worktree there). With a report: how it stands there (only you, who have it).
   */
  doTaskHere(key: string, report?: TaskReport): { readonly key: string; readonly title: string; readonly project?: string } | undefined {
    const w = this.who();
    if (w.peer === FACTORY_OWNER) throw new FactoryError('Do It on My Mac from your app: it’s a member’s.');
    if (report) return void this.taskLinks.report(this.access, this.needBoard(), w.peer, key, report);
    const done = this.taskLinks.doHere(this.access, this.needBoard(), { peer: w.peer, name: w.name }, w.admin, key, `${w.name}’s computer`);
    // Its project's name, so their computer finds the same project there.
    const task = this.access.issues().find((i) => i.key === key) as { readonly projectId?: string } | undefined;
    const project = this.opts.state().projects.find((p) => p.id === task?.projectId)?.name;
    return { ...done, ...(project ? { project } : {}) };
  }

  release(item: ItemRef): void {
    const w = this.who();
    if (item.kind === 'task') return this.access.releaseTask(this.needBoard(), w.peer, w.admin, item.id);
    this.access.release(this.opts.state(), w.peer, w.admin, item);
  }

  private needBoard(): BoardPort {
    const board = this.opts.board?.();
    if (!board) throw new FactoryError('This factory has no board to claim tasks on.');
    return board;
  }

  /**
   * What waits in members' items while they're away (admins see it): questions and approvals in a
   * chat or worktree a member asked for, once that member hasn't been linked for 15 minutes (their
   * id has left the state's `askers`, src/machines/asker-presence.ts).
   */
  waiting(): Waiting[] {
    const state = this.opts.state();
    const out: Waiting[] = [];
    const waitIn = (channel: string | undefined, title: string): void => {
      const id = channel?.startsWith('ws:') ? channel.slice(3) : undefined;
      const w = id ? state.projects.flatMap((p) => p.workspaces).find((x) => x.id === id) : undefined;
      if (!w) return;
      const owner = this.access.owned(w).owner;
      if (!this.members.get(owner) || state.askers[owner] !== undefined) return;
      out.push({ item: { kind: w.kind === 'chat' ? 'chat' : 'worktree', id: w.id }, title: title.slice(0, 300) || 'A question', in: (w.name || 'Chat').slice(0, 200), owner });
    };
    for (const q of (state as { questions?: readonly { channel: string; question: { kind: string; questions?: readonly { question: string }[] } }[] }).questions ?? []) waitIn(q.channel, q.question.kind === 'plan' ? 'A plan to approve' : (q.question.questions?.[0]?.question ?? 'A question'));
    for (const a of state.approvals) waitIn(a.channel, a.title);
    return out;
  }

  /** The members' chats and worktrees, by owner (the factory's own aren't anybody's to pick up). */
  private memberWork(): { readonly id: string; readonly owner: string; readonly title: string; readonly project: string; readonly kind: 'chat' | 'worktree' }[] {
    return this.opts.state().projects.flatMap((p) =>
      p.workspaces
        .filter((w) => (w.kind === 'chat' || w.kind === 'worktree') && !w.archived)
        .flatMap((w) => {
          const owner = this.access.owned(w).owner;
          return this.members.get(owner) ? [{ id: w.id, owner, title: (w.name || 'Chat').slice(0, 200), project: p.name.slice(0, 200), kind: w.kind === 'chat' ? ('chat' as const) : ('worktree' as const) }] : [];
        }),
    );
  }

  /** Ready to pick up (BLG-1617, factory/pick-up.ts): who went, who's back, what ran meanwhile. */
  stepPickUps(now = Date.now()): void {
    try {
      const state = this.opts.state();
      const runs = runTimes(state.log);
      this.pickUps.step({ items: this.memberWork(), runs: (id) => runs.get(`ws:${id}`), present: (peer) => state.askers[peer] !== undefined, members: this.members.live().map((m) => m.peerId), now });
    } catch (err) {
      this.opts.log?.(`factory: couldn't look for work to pick up: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A member's work ready to pick up, as their view shows it. */
  private pickUpFor(peer: string): PickUp[] {
    this.stepPickUps();
    const marks = this.pickUps.marksOf(peer);
    if (!marks.length) return [];
    const state = this.opts.state();
    const live = liveFrom(state);
    const runs = runTimes(state.log);
    const work = new Map(this.memberWork().map((w) => [w.id, w]));
    return marks.flatMap(([id, at]): PickUp[] => {
      const w = work.get(id);
      const finished = runs.get(`ws:${id}`)?.heard;
      return w ? [{ item: { kind: w.kind, id }, title: w.title, project: w.project, at, ...(finished ? { finished } : {}), running: live.busy(`ws:${id}`) || live.asking(`ws:${id}`) }] : [];
    }).slice(0, 50);
  }

  /** The factory's chats and worktrees the asker may see, each with its owner and access. */
  private items(peer: string | undefined): FactoryItem[] {
    const state = this.opts.state();
    const members = new Set(this.members.live().map((m) => m.peerId));
    return state.projects.flatMap((p) =>
      p.workspaces
        .filter((w) => (w.kind === 'chat' || w.kind === 'worktree') && !w.archived)
        .flatMap((w): FactoryItem[] => {
          const o = this.access.owned(w);
          if (peer !== undefined && o.access === 'private' && o.owner !== peer && !o.letIn.includes(peer) && !this.members.isAdmin(peer)) return [];
          // Shown with a member as owner; the factory's own work shows its first admin's.
          const owner = members.has(o.owner) ? o.owner : (askedByOf(w.askedBy)?.id ?? this.members.admins()[0]?.peerId);
          if (!owner) return [];
          // A chat outside a project names none (BLG-1629): the app's Chats goes by the id, not the name "Chats".
          return [{ item: { kind: w.kind === 'chat' ? 'chat' : 'worktree', id: w.id }, title: (w.name || 'Chat').slice(0, 200), ...(p.id === 'chats' ? {} : { project: p.name.slice(0, 200) }), owned: { owner, access: o.access, letIn: [...o.letIn] }, running: false }];
        }),
    );
  }

  get id(): string {
    return this.opts.about().id;
  }

  file(): FactoryFile {
    return readFactoryFile(this.opts.home) ?? { v: 1, name: this.opts.about().name, icon: 'server', createdAt: 0 };
  }

  /** Listen for the open invites (after the node is up). */
  /** The lock changed at the device: the door listens or closes, the drop stops or starts, logins are looked up. */
  private async lockChanged(): Promise<void> {
    try {
      await this.door.sync(this.opts.lockPort);
      if (this.door.locked) await this.drop.stop();
      else await this.drop.start();
      await this.door.sweep();
    } catch (err) {
      this.opts.log?.(`factory lock: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async start(): Promise<void> {
    // Who's away, and what ran meanwhile, is looked at every half minute (and when a member asks for the view).
    this.stepPickUps();
    this.pickUpTimer = setInterval(() => this.stepPickUps(), PICK_UP_EVERY_MS);
    this.pickUpTimer.unref?.();
    this.lock.start();
    this.door.start();
    await this.door.sync(this.opts.lockPort);
    void this.door.sweep().catch(() => undefined);
    this.joins = new JoinHost({
      node: this.opts.node,
      invites: this.invites,
      about: this.opts.about,
      ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(this.opts.relay ? { relay: this.opts.relay } : {}),
      outsideClosed: () => this.door.locked,
      door: this.door,
      decide: (record, hello, login) => {
        const refused = this.door.locked ? this.door.joined(hello.card.peerId, login) : undefined;
        if (refused) return { kind: 'refused', reason: refused };
        if (record.kind === 'request' && !this.members.get(hello.card.peerId)) {
          this.members.request(hello.card, hello.name, hello.roster);
          this.opts.log?.(`factory: ${hello.name} asked to join; an admin approves them`);
          return { kind: 'wait' };
        }
        const m = this.members.join(hello.card, hello.name, record.role, hello.roster);
        this.opts.log?.(`factory: ${m.name} joined as ${m.role}`);
        return { kind: 'ok', role: m.role };
      },
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    await this.joins.start();
    await this.linkRelay.start().catch((err: unknown) => this.opts.log?.(`factory relay: couldn't listen: ${err instanceof Error ? err.message : String(err)}`));
    // Members who can't link directly link through it over the tailnet too (BLG-1586).
    const relayRoute = this.linkRelay.route();
    if (relayRoute) this.door.add(relayRoute);
    await this.drop.start().catch((err: unknown) => this.opts.log?.(`factory drop: couldn't start: ${err instanceof Error ? err.message : String(err)}`));
  }

  async stop(): Promise<void> {
    clearInterval(this.pickUpTimer);
    this.lock.stop();
    await this.door.stop();
    await this.joins?.close();
    await this.linkRelay.stop();
    await this.drop.stop();
  }

  /** The admins' switch: Let Members Keep a Mailbox for Outside Friends. */
  async setDropOn(on: boolean): Promise<void> {
    this.admin();
    await this.drop.setOn(on);
  }

  /** An admin gives the drop a new address: every outside friend is cut off at once. */
  async newDropAddress(): Promise<string> {
    this.admin();
    return this.drop.newAddress();
  }

  /** A member's own switch: Keep My Messages on the factory While I'm Offline. */
  async setKeepMail(on: boolean, peer = askerPeer()): Promise<void> {
    if (!peer) throw new FactoryError('Turn your mailbox on from your app: it’s a member’s.');
    await this.drop.setMine(peer, on);
  }

  /** A new invite: an admin's, or the factory's own terminal's (`beluga factory invite`). */
  async invite(opts: { readonly role?: Role; readonly kind?: 'invite' | 'request' } = {}): Promise<Invite> {
    const by = askerPeer();
    if (by !== undefined && !this.members.isAdmin(by)) throw new FactoryError('Only an admin of this factory can invite people');
    // Nobody is in yet: the first invite makes an admin.
    const role = this.members.admins().length === 0 ? 'admin' : (opts.role ?? 'member');
    const record = this.invites.create({ role, ...(opts.kind ? { kind: opts.kind } : {}), ...(by ? { by } : {}) });
    await this.joins?.listen(record);
    // Locked to the tailnet (BLG-1582): the link names the tailnet door, never the public relay.
    return this.door.locked ? InviteBook.shown(record, this.id, undefined, this.door.address) : InviteBook.shown(record, this.id, this.opts.about().relays[0]);
  }

  /** The asker as an admin: a member who is one, or the factory's own terminal (its owner at the box). */
  private admin(): string {
    const by = askerPeer();
    if (by === undefined) return this.members.admins()[0]?.peerId ?? '';
    if (!this.members.isAdmin(by)) throw new FactoryError('Only an admin of this factory can do that');
    return by;
  }

  /** As the box's own terminal, an admin check passes by acting as the first admin; with none yet, nothing to change. */
  setRole(peerId: string, role: Role): void {
    this.members.setRole(this.admin(), peerId, role);
  }

  remove(peerId: string): void {
    const by = askerPeer();
    const remover = by === peerId ? peerId : this.admin();
    this.members.remove(remover, peerId);
    // Their items go to the admin who removed them (or the first admin, when they left), Private ones
    // Claimed; then their sign-ins, GitHub token and queued work go (BLG-1542).
    const to = remover !== peerId && this.members.isAdmin(remover) ? remover : (this.members.admins()[0]?.peerId ?? FACTORY_OWNER);
    this.access.handOver(this.opts.state(), peerId, to);
    this.opts.onRemoved?.(peerId);
  }

  approve(peerId: string): void {
    this.members.approve(this.admin(), peerId);
  }

  decline(peerId: string): void {
    this.members.decline(this.admin(), peerId);
  }

  rename(name: string): void {
    this.admin();
    writeFactoryFile(this.opts.home, { ...this.file(), name });
  }

  setIcon(icon: string): void {
    this.admin();
    writeFactoryFile(this.opts.home, { ...this.file(), icon });
  }

  /** The lock as every member sees it: read-only, with where to dial and whether Tailscale is up. */
  private lockShown(): NonNullable<FactoryView['lock']> {
    const v = lockView(this.lock.state);
    if (v.state === 'none') return v;
    const down = !this.door.tailscaleUp;
    return { ...v, ...(this.door.address ? { address: this.door.address } : {}), tailscale: down ? 'down' : 'up', ...(down && !v.problem ? { problem: TAILSCALE_DOWN } : {}) };
  }

  /** The factory as the asking member sees it. */
  view(): FactoryView {
    const by = askerPeer();
    const role: Role = by === undefined ? 'admin' : (this.members.get(by)?.role ?? 'member');
    const about = this.opts.about();
    const pickUp = by ? this.pickUpFor(by) : [];
    const { askers } = this.opts.state();
    return {
      id: about.id,
      name: this.file().name,
      kind: `${os.type()} ${os.release()}`.slice(0, 80),
      icon: this.file().icon,
      online: true,
      version: this.opts.version.slice(0, 40),
      // Your own peer id here (BLG-1625): the app's Mine and whose each item is go by it, not by its own network id.
      you: { ...(by ? { peerId: by } : {}), role, signIns: [] },
      // Online: linked to this factory now (its askers), or the member asking through their link. Counts come from the queue (runs-here.ts).
      members: this.members.live().map((m) => ({ peerId: m.peerId, name: m.name, role: m.role, online: m.peerId === by || askers[m.peerId] === true, running: 0, queued: 0 })),
      items: this.items(by),
      requests: role === 'admin' ? this.members.requests().map((r) => ({ peerId: r.peerId, name: r.name, at: r.at })) : [],
      knocks: this.access.knocks(this.opts.state(), by, role === 'admin'),
      ...(role === 'admin' ? { waiting: this.waiting() } : {}),
      ...(pickUp.length ? { pickUp } : {}),
      ...(this.news.for(by).length ? { news: this.news.for(by) } : {}),
      runners: [],
      queue: [],
      limits: { running: 4, perMember: 2 },
      load: os.loadavg()[0]! / Math.max(1, os.cpus().length),
      slack: { connected: false },
      ...(role === 'admin' ? { mail: { items: this.mail.total().items + this.drop.total().items, bytes: this.mail.total().bytes + this.drop.total().bytes } } : {}),
      drop: { on: this.drop.on && !this.drop.held, ...(this.drop.on && !this.drop.held && this.drop.address ? { address: this.drop.address } : {}), mine: by ? this.drop.mine(by) : false, ...(by && this.drop.usage(by) ? { use: this.drop.usage(by)! } : {}), isolation: this.drop.isolation, ...(this.drop.held ? { held: this.drop.held } : {}) },
      ...(this.linkRelay.address ? { relay: this.linkRelay.address } : {}),
      lock: this.lockShown(),
    };
  }
}

/** What a member's app keeps of factories it joined (Machines, kept in its book). */
export interface Memberships {
  factories(): readonly MachineRecord[];
  joinFactory(typed: string): Promise<JoinResult>;
  forgetFactory(id: string): void;
  /** One call there, as you. */
  callFactory(id: string, method: string, args: readonly unknown[]): Promise<unknown>;
  /** Each factory as it last showed itself to you. */
  factoryViewList(): readonly FactoryView[];
  refreshFactories(): Promise<readonly FactoryView[]>;
}

/** A factory you joined, as your app sees it before it asks the factory itself. */
function membershipView(r: MachineRecord): FactoryView {
  return {
    id: r.cert.device,
    name: r.name.slice(0, 80),
    kind: 'Factory',
    icon: 'server',
    online: r.lastSeen !== undefined && Date.now() - r.lastSeen < 5 * 60_000,
    version: (r.version ?? '').slice(0, 40),
    you: { role: r.role ?? 'member', signIns: [] },
    members: [],
    items: [],
    requests: [],
    knocks: [],
    runners: [],
    queue: [],
    limits: { running: 4, perMember: 2 },
    load: 0,
    slack: { connected: false },
  };
}

/** The `factory.*` methods on this daemon: the factory here (when it is one), and the factories this app joined. */
/** What this Mac does itself for factories it's in (BLG-1537, BLG-1538, BLG-1540). */
export interface FactoryHostExtras {
  readonly taskHere?: TaskHere;
  /** run_there: send this worktree, then the factory runs the command. */
  readonly runThere?: (factory: string, factoryName: string, wsId: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number }) => Promise<unknown>;
  /** Take what waits in your mailboxes now (Mesh.checkMail), before your box at a factory's drop goes (BLG-1577). */
  readonly checkMail?: () => Promise<unknown>;
  /** Ready to pick up (BLG-1617): Continue Here moves your work from the factory to this computer, in the background. */
  readonly pickUp?: (factory: string, factoryName: string, workspaceId: string) => void;
  /** The team's Slack app this Beluga is connected to, for Connect Slack on a factory. */
  readonly teamSlack?: () => { readonly botToken: string; readonly appToken: string } | undefined;
}

export function factoryHost(here: FactoryHere | undefined, mine: Memberships | undefined, extras: FactoryHostExtras = {}): FactoryHost {
  const { taskHere, teamSlack } = extras;
  const own = (fid: unknown): FactoryHere => {
    if (here && fid === here.id) return here;
    throw new Error(here ? 'That factory isn’t this computer: open it from your app.' : FACTORY_NOT_READY);
  };
  return {
    list: () => {
      const seen = mine?.factoryViewList() ?? [];
      const rest = (mine?.factories() ?? []).filter((r) => !seen.some((v) => v.id === r.cert.device)).map(membershipView);
      return [...(here ? [here.view()] : []), ...seen, ...rest];
    },
    call: async (method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]) => {
      const [fid, a, b] = args;
      // A factory you're in (not this computer): the call goes there as you, and its view comes back fresh.
      const membership = method !== 'factory.join' && method !== 'factory.leave' ? mine?.factories().find((x) => x.cert.device === fid) : undefined;
      if (membership && mine) {
        // Connect Slack (an admin, BLG-1540): the team's app this Beluga is connected to goes to the factory, which keeps it in its own slack.json.
        if (method === 'factory.slack.connect') {
          const tokens = teamSlack?.();
          if (!tokens) throw new Error('Connect this Beluga to your team’s Slack first (Settings › Slack), then connect the factory.');
          const done = (await mine.callFactory(deviceId(membership.cert), 'slack.setup', [tokens.botToken, tokens.appToken])) as { ok: boolean; error?: string; team?: string };
          if (!done.ok) throw new Error(done.error ?? 'The factory couldn’t connect to Slack');
          void mine.refreshFactories().catch(() => undefined);
          return { team: done.team };
        }
        // Do It on My Mac (BLG-1537): claimed there, then its worktree here, linked.
        if (method === 'factory.task.doHere' && args[2] === undefined && taskHere) return taskHere.doHere(String(fid), membership.name ?? 'the factory', String(a));
        // Ready to pick up (BLG-1617): your computer pulls it from the factory with Continue On; the outcome comes as a notice.
        if (method === 'factory.pickUp') {
          if (!extras.pickUp) throw new Error('Continue Here needs the Beluga app on this computer.');
          extras.pickUp(String(fid), membership.name ?? 'the factory', String(a));
          return { started: true };
        }
        // Your box at its drop going off (BLG-1577): what's in it comes here first, then the factory deletes it.
        if (method === 'factory.drop.mine' && a === false) await extras.checkMail?.().catch(() => undefined);
        const runOpts = args[3] as { sent?: unknown; keep?: boolean; timeoutSec?: number } | undefined;
        if (method === 'factory.runThere' && !runOpts?.sent && extras.runThere) return extras.runThere(String(fid), membership.name ?? 'the factory', String(a), String(b), { ...(runOpts?.keep ? { keep: true } : {}), ...(runOpts?.timeoutSec ? { timeoutSec: runOpts.timeoutSec } : {}) });
        const value = await mine.callFactory(deviceId(membership.cert), method, args);
        void mine.refreshFactories().catch(() => undefined);
        return value;
      }
      switch (method) {
        case 'factory.join': {
          if (!mine) throw new Error('Join a factory from a Mac or PC of yours with the app.');
          try {
            const r = await mine.joinFactory(String(fid));
            if (r.kind === 'waiting') return { ok: false, error: `You asked to join ${r.name}. An admin there lets you in; then join again with the same link.` };
            const record = mine.factories().find((x) => x.cert.device === r.factory.id);
            return { ok: true, factory: record ? membershipView(record) : undefined };
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        case 'factory.leave': {
          const record = mine?.factories().find((x) => x.cert.device === fid);
          if (record) return void mine!.forgetFactory(deviceId(record.cert));
          const f = own(fid);
          const by = currentAsker();
          if (by?.kind !== 'member') throw new Error('Leave a factory from your app.');
          return void f.members.leave(by.id);
        }
        case 'factory.invite':
          return own(fid).invite();
        case 'factory.requests.approve':
          return own(fid).approve(String(a));
        case 'factory.requests.decline':
          return own(fid).decline(String(a));
        case 'factory.members.setRole':
          return own(fid).setRole(String(a), b as Role);
        case 'factory.members.remove':
          return own(fid).remove(String(a));
        case 'factory.rename':
          return own(fid).rename(String(a));
        case 'factory.setIcon':
          return own(fid).setIcon(String(a));
        case 'factory.access.set':
          return own(fid).setAccess(a as ItemRef, b as Access, args[3] as readonly string[] | undefined);
        case 'factory.knock':
          return own(fid).knock(a as ItemRef);
        case 'factory.knock.answer':
          return own(fid).answerKnock(a as ItemRef, String(b), args[3] === true);
        case 'factory.claim':
          return own(fid).claim(a as ItemRef);
        case 'factory.release':
          return own(fid).release(a as ItemRef);
        case 'factory.follow':
        case 'factory.unfollow':
          return own(fid).follow(String(a), method === 'factory.follow');
        case 'factory.drop.set':
          return own(fid).setDropOn(a === true);
        case 'factory.drop.mine':
          return own(fid).setKeepMail(a === true);
        case 'factory.drop.newAddress':
          return own(fid).newDropAddress();
        case 'factory.runThere':
          return own(fid).runThere(args[3] as RunThereOpts | undefined, String(b));
        case 'factory.task.doHere':
          return own(fid).doTaskHere(String(a), b as TaskReport | undefined);
        default:
          throw new Error(FACTORY_NOT_READY);
      }
    },
  };
}

