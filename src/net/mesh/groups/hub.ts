import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { canonical } from '../files.js';
import type { InvitationRecord } from '../invitations.js';
import type { MeshKeys } from '../keys.js';
import { Bucket, CLOSE, type MeshLink } from '../link.js';
import type { PairResult, PairingDecision } from '../pairing.js';
import type { Entry, Profile } from '../schemas.js';
import type { LinkMessage } from '../wire.js';
import { AccountGroups, GroupIndexItem } from './account-groups.js';
import { GroupEngine } from './engine.js';
import { Forgotten } from './forgotten.js';
import { Goodbyes, closingEntries, goodbyeEntries } from './goodbyes.js';
import { JOIN_TTL_MS, Joins } from './joins.js';
import { GroupLog, PROBE_PENDING_BYTES } from './log.js';
import { OwnChains } from './own-chains.js';

/**
 * All your groups on this Mac, and keeping them in step with the other members:
 * - when a link comes up (and every so often), each side says what its newest entries are
 *   (`g_heads`); whoever is missing something asks (`g_sync`) and gets it oldest first, in
 *   bounded batches (`g_entries`), so coming back after a week catches up from anyone online;
 * - anything new (written here or received) is passed on to every linked member except the
 *   one it came from (gossip), so it reaches people you can't link to directly.
 * Entries are only sent to people who are members (someone removed only learns of their removal).
 *
 * Your other computers are members as you are (BLG-1483): they hear everything, catch each other up,
 * and learn which groups you're in from each other (account-groups.ts). Each sends on chains of
 * its own (own-chains.ts).
 */

const BATCH = 200;
const BATCH_BYTES = 512 * 1024;
const MAX_PROBES = 20;
const MAX_PROBES_PER_PEER = 4;
/** A group being fetched that never turned out to include you is dropped after this long. */
const PROBE_TTL_MS = 2 * 60 * 1000;
/** The most groups one Mac keeps. */
const MAX_GROUPS = 500;
/** Catch-up requests one person may make (each one can mean a 512 KB answer): per second, and in a burst. */
const SYNC_RATE = 10;
const SYNC_BURST = 60;
/** Bad entries someone may send before their link is dropped. */
const MAX_REJECTED = 200;

interface Probe {
  readonly engine: GroupEngine;
  readonly from: string;
  readonly at: number;
  /** A group you deleted, offered back by someone whose copy doesn't know you left: not fetched again from them for a while. */
  readonly refused?: boolean;
}

export interface GroupHubOptions {
  readonly keys: MeshKeys;
  readonly dir: string;
  readonly myName: () => string;
  readonly linkOf: (peerId: string) => MeshLink | undefined;
  readonly linked: () => readonly MeshLink[];
  /** Who's in a group, its name or the requests changed (contacts may need a refresh). */
  readonly onChange: () => void;
  /** New messages in a group (written here or received). */
  readonly onMessages: (groupId: string, entries: readonly Entry[]) => void;
  /** Someone who may put you in a group without you asking (a friend). */
  readonly trusted: (peerId: string) => boolean;
  /** A group was kept, made or deleted here: your other computers hear (BLG-1483). */
  readonly onIndex?: (groupId: string) => void;
}

export class GroupHub {
  private readonly engines = new Map<string, GroupEngine>();
  /** Groups someone says you're in, being fetched before they're kept. */
  private readonly probes = new Map<string, Probe>();
  readonly joins: Joins;
  private readonly forgotten: Forgotten;
  private readonly goodbyes: Goodbyes;
  private readonly syncBudget = new Map<string, Bucket>();
  private readonly rejectedBy = new Map<string, number>();
  private readonly chains: OwnChains;
  private readonly account: AccountGroups;

  constructor(private readonly opts: GroupHubOptions) {
    this.joins = new Joins(path.join(opts.dir, 'joins.json'));
    this.forgotten = new Forgotten(path.join(opts.dir, 'forgotten.json'));
    this.goodbyes = new Goodbyes(path.join(opts.dir, 'goodbyes.json'));
    this.chains = new OwnChains(path.join(opts.dir, 'chains.json'));
    this.account = new AccountGroups(path.join(opts.dir, 'account.json'));
    let files: string[] = [];
    try {
      files = readdirSync(opts.dir).filter((f) => /^[0-9a-f]{32}\.jsonl$/.test(f));
    } catch {
      // No groups yet.
    }
    for (const f of files) {
      const id = f.slice(0, 32);
      const engine = new GroupEngine(opts.keys, GroupLog.load(id, this.file(id)), this.chains);
      if (engine.model) this.engines.set(id, engine);
    }
    if (this.chains.fresh) {
      for (const engine of this.engines.values()) this.chains.adoptOld(engine.id, engine.myChainIds());
      this.chains.save();
    }
  }

  private get me(): string {
    return this.opts.keys.identity.peerId;
  }

  list = (): GroupEngine[] => [...this.engines.values()];
  get = (id: string): GroupEngine | undefined => this.engines.get(id);

  need(id: string): GroupEngine {
    const engine = this.engines.get(id);
    if (!engine) throw new Error('No such group');
    return engine;
  }

  create(name: string, members: readonly Profile[]): GroupEngine {
    const engine = GroupEngine.create(this.opts.keys, name, this.opts.myName(), (id) => this.file(id), this.chains);
    this.engines.set(engine.id, engine);
    for (const m of members) engine.addMember(m);
    this.gossip(engine, engine.log.ordered());
    this.opts.onChange();
    this.opts.onIndex?.(engine.id);
    return engine;
  }

  /** Change a group as you (add, remove, rename, send…), then pass it on. */
  apply(id: string, change: (engine: GroupEngine) => Entry | readonly Entry[]): Entry[] {
    const engine = this.need(id);
    const out = change(engine);
    const entries = Array.isArray(out) ? [...out] : [out as Entry];
    this.gossip(engine, entries);
    this.settled(engine, entries);
    return entries;
  }

  /** Leave a group. Nobody in it online: the goodbye waits for the first of them you meet. */
  leave(id: string): void {
    const engine = this.need(id);
    const me = this.opts.keys.identity.peerId;
    const others = [...(engine.model?.members.values() ?? [])].filter((m) => m.card.peerId !== me).map((m) => ({ card: m.card, name: m.name }));
    const heard = others.some((m) => this.opts.linkOf(m.card.peerId)?.isOpen);
    const [removal] = this.apply(id, (e) => e.removeMember(me));
    if (!heard && removal) this.goodbyes.add(id, goodbyeEntries(engine.log.ordered(), removal), others);
  }

  /**
   * Close a group for everyone (an admin, BLG-1038): everyone else is taken out, then you leave.
   * Nobody is left in it to pass that on, so each of them hears it from you: now if they're
   * online, else the next time you meet.
   */
  close(id: string): void {
    const engine = this.need(id);
    if (!engine.isMember() || !engine.isAdmin()) throw new Error('Only an admin can close a channel');
    const me = this.opts.keys.identity.peerId;
    // Closing takes everyone out, and an admin can only remove admins made after them (model.ts).
    const mine = engine.model?.members.get(me)?.adminSince ?? Number.POSITIVE_INFINITY;
    const senior = [...(engine.model?.members.values() ?? [])].find((m) => m.admin && m.card.peerId !== me && (m.adminSince ?? Number.POSITIVE_INFINITY) < mine);
    if (senior) throw new Error(`Only ${senior.name} (an admin before you) can close this channel`);
    const others = [...(engine.model?.members.values() ?? [])].filter((m) => m.card.peerId !== me).map((m) => ({ card: m.card, name: m.name }));
    const closing = [...others.map((m) => engine.removeMember(m.card.peerId)), engine.removeMember(me)];
    this.settled(engine, closing);
    this.goodbyes.add(id, closingEntries(engine.log.ordered(), closing), others, true);
    for (const m of others) {
      const link = this.opts.linkOf(m.card.peerId);
      if (link?.isOpen) this.sayGoodbye(link);
    }
    this.opts.onChange();
  }

  /**
   * Delete a group you're no longer in from this Mac: its log, its join requests, and a note so
   * the others' copies don't bring it back (unless someone adds you again).
   */
  forget(id: string, at = Date.now()): void {
    const engine = this.need(id);
    const removal = engine.model?.removed.get(this.opts.keys.identity.peerId);
    if (engine.isMember() || !removal) throw new Error('Leave the channel before deleting it');
    this.forgotten.add({ groupId: id, removal: removal.id, at, entry: removal });
    this.engines.delete(id);
    this.probes.delete(id);
    this.joins.forget(id);
    this.chains.forget(id);
    this.account.done(id);
    rmSync(this.file(id), { force: true });
    this.opts.onChange();
    this.opts.onIndex?.(id);
  }

  /**
   * People to stay linked with (members of groups you're in, admins you asked to join), and
   * people to let in without dialing them (recently removed, so they can learn of it).
   */
  people(): { wanted: Map<string, Profile>; allowed: Map<string, Profile> } {
    const wanted = new Map<string, Profile>();
    const allowed = new Map<string, Profile>();
    const me = this.opts.keys.identity.peerId;
    for (const engine of this.engines.values()) {
      const model = engine.model;
      if (!model || !engine.isMember()) continue;
      for (const m of model.members.values()) if (m.card.peerId !== me) wanted.set(m.card.peerId, { card: m.card, name: m.name });
      for (const [peerId, entry] of model.removed) {
        const profile = model.known.get(peerId);
        if (profile && peerId !== me && entry.ts + JOIN_TTL_MS > Date.now()) allowed.set(peerId, profile);
      }
    }
    for (const a of this.joins.allAsked()) wanted.set(a.inviter.card.peerId, a.inviter);
    for (const g of this.goodbyes.all()) for (const p of g.to) if (p.card.peerId !== me) wanted.set(p.card.peerId, p);
    for (const [k, v] of wanted) allowed.set(k, v);
    return { wanted, allowed };
  }

  /** An invitation to one of your groups was used: let them in, or keep their request for an admin. */
  decideJoin(record: InvitationRecord, profile: Profile): PairingDecision {
    const engine = record.groupId ? this.engines.get(record.groupId) : undefined;
    if (!engine?.model || !engine.isMember()) return { ok: false, reason: "That group isn't here any more" };
    const group = { id: engine.id, name: engine.model.name };
    if (engine.isMember(profile.card.peerId)) return { ok: true, kind: 'group', group: { ...group, status: 'joined' } };
    // Someone who was removed needs an admin to let them back in, even with an automatic link.
    if (record.auto && engine.isAdmin() && !engine.model.removed.has(profile.card.peerId)) {
      this.apply(engine.id, (e) => e.addMember(profile));
      return { ok: true, kind: 'group', group: { ...group, status: 'joined' } };
    }
    this.joins.request({ groupId: engine.id, profile, ts: Date.now() });
    this.opts.onChange();
    return { ok: true, kind: 'group', group: { ...group, status: 'waiting' } };
  }

  approve(groupId: string, peerId: string): void {
    const request = this.joins.requestsFor(groupId).find((r) => r.profile.card.peerId === peerId);
    if (!request) throw new Error('Nobody by that name is waiting to join');
    if (!this.need(groupId).isMember(peerId)) this.apply(groupId, (e) => e.addMember(request.profile));
    this.joins.settle(groupId, peerId);
    this.opts.onChange();
  }

  decline(groupId: string, peerId: string): void {
    this.joins.settle(groupId, peerId);
    this.opts.onChange();
  }

  /** You used a group invitation: remember the admin to fetch the group from once you're in. */
  asked(result: PairResult): void {
    if (!result.group || this.engines.get(result.group.id)?.isMember()) return;
    this.joins.ask({ groupId: result.group.id, name: result.group.name, inviter: result.profile, since: Date.now() });
    this.opts.onChange();
  }

  /** A link came up: compare notes on every group you share. */
  linkUp(link: MeshLink): void {
    // Groups you left while nobody was there: tell the first of them you meet (they pass it on).
    this.sayGoodbye(link);
    for (const engine of this.engines.values()) if (this.mayHear(engine, link.peerId)) this.sendHeads(engine, link);
    // Groups you asked to join: ask the admin for everything, in case you're in now.
    for (const a of this.joins.allAsked()) if (a.inviter.card.peerId === link.peerId) link.send({ t: 'g_sync', group: a.groupId, heads: [] });
    // Groups another computer of yours is in: ask it, or anyone in them (BLG-1483).
    for (const [groupId, w] of this.account.allWanted()) if (!this.engines.has(groupId) && (link.peerId === this.me || w.ask.includes(link.peerId))) link.send({ t: 'g_sync', group: groupId, heads: [] });
  }

  /** Every so often: tell linked members what you have (catches anything gossip missed). */
  tick(): void {
    for (const [id, p] of this.probes) if (Date.now() - p.at > PROBE_TTL_MS) this.probes.delete(id);
    this.account.sweep();
    this.forgetWaiting();
    for (const link of this.opts.linked()) this.linkUp(link);
  }

  // ---- your other computers (BLG-1483): which groups you're in

  /** Every group kept here (`in`) or deleted here (`x<when>`). */
  indexVersions(): Map<string, string> {
    const out = new Map<string, string>();
    for (const f of this.forgotten.all()) out.set(f.groupId, `x${f.at}`);
    for (const id of this.engines.keys()) out.set(id, 'in');
    return out;
  }

  indexItems(ids: readonly string[]): GroupIndexItem[] {
    return ids.flatMap((g): GroupIndexItem[] => {
      const engine = this.engines.get(g);
      if (engine) return [{ g, ask: [...(engine.model?.members.keys() ?? [])].filter((p) => p !== this.me).slice(0, 100) }];
      const f = this.forgotten.get(g);
      return f ? [{ g, x: f.at, ...(/^[0-9a-f]{64}$/.test(f.removal) ? { r: f.removal } : {}), ...(f.entry !== undefined ? { e: f.entry } : {}) }] : [];
    });
  }

  /** Groups as another computer of yours has them: fetch the ones it's in, delete the ones it deleted. */
  takeIndex(raw: readonly unknown[]): void {
    for (const one of raw) {
      const parsed = GroupIndexItem.safeParse(one);
      if (!parsed.success) continue;
      const item = parsed.data;
      if (item.x === undefined) this.indexIn(item.g, item.ask ?? []);
      else this.indexGone(item.g, item.x, item.r, item.e);
    }
  }

  private indexIn(groupId: string, ask: readonly string[]): void {
    if (this.engines.has(groupId)) return;
    this.account.want(groupId, ask);
    for (const link of this.opts.linked()) if (link.peerId === this.me || ask.includes(link.peerId)) link.send({ t: 'g_sync', group: groupId, heads: [] });
  }

  private indexGone(groupId: string, at: number, removal: string | undefined, entry: unknown): void {
    const engine = this.engines.get(groupId);
    if (!engine) {
      const had = this.forgotten.get(groupId);
      if (had && had.at >= at) return;
      const by = removal ?? had?.removal;
      if (!by) return;
      this.forgotten.add({ groupId, removal: by, at, ...(entry !== undefined ? { entry } : had?.entry !== undefined ? { entry: had.entry } : {}) });
      this.probes.delete(groupId);
      this.account.done(groupId);
      this.opts.onIndex?.(groupId);
      return;
    }
    // Your other computer left first: its removal brings this log up to it, then the group goes here too.
    if (engine.isMember() && entry !== undefined) {
      const { added } = engine.ingest([entry]);
      if (added.length) {
        this.gossip(engine, added);
        this.settled(engine, added);
      }
    }
    if (!engine.isMember()) return this.forget(groupId, at);
    if (removal) this.account.forgetLater(groupId, at, removal);
  }

  /** Groups another computer of yours deleted, whose log here has since heard you left. */
  private forgetWaiting(): void {
    for (const [groupId, f] of this.account.forgetting()) {
      const engine = this.engines.get(groupId);
      if (!engine) {
        this.account.done(groupId);
        continue;
      }
      if (engine.isMember()) continue;
      if (engine.model?.removed.get(this.me)?.id === f.removal) this.forget(groupId, f.at);
      else this.account.done(groupId);
    }
  }

  handle(link: MeshLink, msg: LinkMessage): boolean {
    switch (msg.t) {
      case 'g_heads': {
        const engine = this.engines.get(msg.group) ?? this.probe(msg.group, link.peerId);
        if (engine && msg.heads.some((h) => !engine.log.has(h))) link.send({ t: 'g_sync', group: msg.group, heads: engine.log.heads().slice(0, 64) });
        return true;
      }
      case 'g_sync':
        this.serveSync(link, msg.group, msg.heads);
        return true;
      case 'g_entries':
        this.receive(link, msg.group, msg.entries, msg.more === true);
        return true;
      default:
        return false;
    }
  }

  /** Goodbyes waiting for them: sent now. */
  private sayGoodbye(link: MeshLink): void {
    for (const g of this.goodbyes.all()) {
      if (!g.to.some((p) => p.card.peerId === link.peerId)) continue;
      link.send({ t: 'g_entries', group: g.groupId, entries: [...g.entries] });
      this.goodbyes.said(g.groupId, link.peerId);
      this.opts.onChange();
    }
  }

  private file(id: string): string {
    return path.join(this.opts.dir, `${id}.jsonl`);
  }

  /** Someone may be sent this group's entries: a member, or someone recently removed (up to their removal). */
  private mayHear(engine: GroupEngine, peerId: string): boolean {
    return engine.isMember() && (engine.isMember(peerId) || engine.model?.removed.has(peerId) === true);
  }

  private sendHeads(engine: GroupEngine, link: MeshLink): void {
    link.send({ t: 'g_heads', group: engine.id, heads: engine.log.heads().slice(0, 64) });
  }

  /**
   * Start fetching a group you don't have: one you asked to join (from its admin), or one a
   * friend put you in. Bounded, and dropped if it never turns out to include you.
   */
  private probe(groupId: string, from: string): GroupEngine | undefined {
    const known = this.probes.get(groupId);
    // Your other computers, and anyone in a group one of them is in (BLG-1483), may hand it to you.
    const own = from === this.me || this.account.wanted(groupId)?.ask.includes(from) === true;
    const asked = own || this.joins.askedFor(groupId)?.inviter.card.peerId === from;
    if (known && !known.refused) return known.from === from ? known.engine : undefined;
    // Refused from them a moment ago: not again, unless you've since used their invitation.
    if (known?.from === from && !asked) return undefined;
    if (!asked && !this.opts.trusted(from)) return undefined;
    const fromPeer = [...this.probes.values()].filter((p) => p.from === from).length;
    if (this.probes.size >= MAX_PROBES || (fromPeer >= MAX_PROBES_PER_PEER && from !== this.me) || this.engines.size >= MAX_GROUPS) return undefined;
    const engine = new GroupEngine(this.opts.keys, new GroupLog(groupId, undefined, PROBE_PENDING_BYTES), this.chains);
    this.probes.set(groupId, { engine, from, at: Date.now() });
    return engine;
  }

  private serveSync(link: MeshLink, groupId: string, heads: readonly string[]): void {
    const engine = this.engines.get(groupId);
    if (!engine || !this.mayHear(engine, link.peerId)) return;
    let budget = this.syncBudget.get(link.peerId);
    if (!budget) {
      budget = new Bucket(SYNC_RATE, SYNC_BURST);
      this.syncBudget.set(link.peerId, budget);
    }
    // Over budget: skip this one (they ask again on the next round).
    if (!budget.take()) return;
    const removal = engine.isMember(link.peerId) ? undefined : engine.model?.removed.get(link.peerId)?.id;
    const { entries, more } = engine.log.missingFor(heads, BATCH, removal);
    let bytes = 0;
    const batch = entries.filter((e) => (bytes += canonical(e).length) <= BATCH_BYTES || e === entries[0]);
    if (batch.length || more) link.send({ t: 'g_entries', group: groupId, entries: batch, more: more || batch.length < entries.length });
  }

  private receive(link: MeshLink, groupId: string, raws: readonly unknown[], more: boolean): void {
    // A group you don't have yet may be one you were just added to: fetch it (kept only if you're in it).
    const engine = this.engines.get(groupId) ?? this.probe(groupId, link.peerId);
    if (!engine) return;
    const { added, rejected } = engine.ingest(raws);
    if (rejected) {
      const bad = (this.rejectedBy.get(link.peerId) ?? 0) + rejected;
      this.rejectedBy.set(link.peerId, bad);
      if (bad > MAX_REJECTED) {
        this.rejectedBy.delete(link.peerId);
        link.close(CLOSE.flooding, 'too many bad entries');
        return;
      }
    }
    if (more || engine.log.missing().length) link.send({ t: 'g_sync', group: groupId, heads: engine.log.heads().slice(0, 64) });
    if (!added.length) return;
    if (this.probes.get(groupId)?.engine === engine) {
      this.adoptProbe(engine);
      return;
    }
    this.gossip(engine, added, link);
    this.settled(engine, added);
  }

  /** A fetched group you turn out to be in is kept from now on. */
  private adoptProbe(probe: GroupEngine): void {
    if (!probe.model || !probe.isMember() || probe.log.missing().length) return;
    // Deleted here: only a copy that knows you left and has you back in it brings it back (or
    // the copy of the admin whose invitation you used since).
    const forgot = this.forgotten.get(probe.id);
    const from = this.probes.get(probe.id)?.from;
    if (forgot && !probe.log.has(forgot.removal) && this.joins.askedFor(probe.id)?.inviter.card.peerId !== from) {
      if (from) this.probes.set(probe.id, { engine: probe, from, at: Date.now(), refused: true });
      return;
    }
    this.probes.delete(probe.id);
    this.forgotten.drop(probe.id);
    this.goodbyes.drop(probe.id);
    this.account.done(probe.id);
    const engine = new GroupEngine(this.opts.keys, probe.log.persistTo(this.file(probe.id)), this.chains);
    this.engines.set(engine.id, engine);
    this.joins.joined(engine.id);
    this.settled(engine, engine.log.ordered());
    for (const link of this.opts.linked()) if (this.mayHear(engine, link.peerId)) this.sendHeads(engine, link);
    this.opts.onIndex?.(engine.id);
  }

  private settled(engine: GroupEngine, entries: readonly Entry[]): void {
    // Only what the group counts: an ex-member's post (or one far ahead of its chain) stays in the log, unseen.
    const messages = entries.filter((e) => e.type === 'message' && engine.accepted(e));
    if (messages.length) this.opts.onMessages(engine.id, messages);
    if (entries.some((e) => e.type !== 'message' && e.type !== 'sender_key')) this.opts.onChange();
  }

  /**
   * Pass entries on to every linked member, except where they came from: that person's computers (they
   * keep each other in step), or only that link when it was another computer of yours.
   */
  private gossip(engine: GroupEngine, entries: readonly Entry[], from?: MeshLink): void {
    if (!entries.length) return;
    for (const link of this.opts.linked()) {
      if (link === from || (from && from.peerId !== this.me && link.peerId === from.peerId)) continue;
      if (engine.isMember(link.peerId)) {
        for (let i = 0; i < entries.length; i += BATCH) link.send({ t: 'g_entries', group: engine.id, entries: entries.slice(i, i + BATCH) });
      } else if (engine.model?.removed.has(link.peerId)) {
        // They were just removed: let them know (they get nothing after it).
        this.sendHeads(engine, link);
      }
    }
  }
}
