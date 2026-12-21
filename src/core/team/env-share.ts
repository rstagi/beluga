import { createHash, randomBytes } from 'node:crypto';
import { MAX_TEAM_ENV_BYTES, MAX_TEAM_ENV_FILES, MAX_TEAM_ENV_KEYS, TEAM_ENV_KEPT, type TeamEnvAsk, type TeamEnvChoice, type TeamEnvKeyRef, type TeamEnvKeyStatus, type TeamEnvOffer, type TeamEnvSharedKey, type TeamEnvVersion, type TeamEnvWant, UNSHARED, keyList, missingFrom, newerVersion, pickWants, teamEnvDetail, teamEnvWords, teamOfferWords, teamKeyOk, teamShareDetail, teamShareWords, teamValueOk, wantedKeys, wantsLeft, wantsPrint } from '../../shared/team-env.js';
import { trustOf } from '../trust.js';
import type { TeamState } from './model.js';
import type { TeamMsg } from './protocol.js';
import type { TeamBoards, TeamLink, TeamPart, TeamRoute } from './service.js';
import { readTeamEnv, teamPathOk, writeTeamKeys } from './env-files.js';
import { type Book, type BookEntry, type PeerFiles, bookKey, highest, linkHash, localHash, mineOf, teamStatus, wireFiles } from './env-book.js';
import { type EnvKept, MAX_PASSED, type ShareRec, loadKept, saveKept } from './env-store.js';

/**
 * A teamed project's env between teammates (BLG-1071).
 *
 * In step: each Mac tells its teammates every key it has, with its value's fingerprint for that
 * link (env-book.ts) and its version, so the Environment settings show each key the same for
 * everyone, newer at a teammate, different, only yours, or only theirs.
 *
 * Asked: a Mac that lacks keys the team has offers to ask the teammate who has the most (BLG-1363):
 * you see the names, tick the ones you want, and say Ask, or Not Now; nothing is asked before. Use
 * Theirs asks for theirs over yours. The teammate sees the names, ticks the ones that go, and says
 * Send, Always for This Team, or Don't Send, unless they trust you fully, or the value is one the
 * team already shared. Keys you passed over, or they didn't send, aren't offered again from them.
 *
 * Shared: Share with the Team gives your values a new version (the highest any Mac has seen, plus
 * one) and tells every teammate, names and versions only, through the outbox and their mailbox, so
 * a Mac that was off hears it when it's back: Use Them (or at once, from someone they trust fully,
 * unless it would replace a change made there), or Not Now. The value comes from whichever
 * teammate has that version and is online.
 *
 * Never a loop, never older over newer: a value is only ever taken when it's newer than yours, or
 * you chose it (Use Theirs); a share older than what you have is dropped; nothing shares by itself.
 * Values travel only over a live link, never through the outbox or a mailbox, are written 0600, and
 * are never logged or on a screen. Never: keys that run code (NODE_OPTIONS, DYLD_*…), .envrc, keys
 * and certificates, anyone on the team through others, anything a Mac didn't ask for.
 */

export interface TeamEnvDeps {
  readonly root: (projectId: string) => string | undefined;
  readonly projectName: (projectId: string) => string;
  /** The variables Beluga keeps for a project (env.json), and setting a teammate's (`add` replaces a name set). */
  readonly kept: {
    readonly vars: (projectId: string) => Readonly<Record<string, string>>;
    readonly add: (projectId: string, vars: Readonly<Record<string, string>>) => number;
  };
  /** Where team-env.json lives; null: memory only. */
  readonly dir: string | null;
  readonly read?: (root: string) => Promise<Map<string, Map<string, string>>>;
  /** Names and counts only. */
  readonly log?: (line: string) => void;
  /** How often what this Mac has is looked at and told again (a key added to a .env since). */
  readonly retellMs?: number;
}

/** What this Mac asked a teammate for, and waits on. */
interface Asked {
  readonly id: string;
  readonly linkId: string;
  readonly peerId: string;
  readonly projectId: string;
  readonly wants: readonly TeamEnvWant[];
  /** Keys (`path\0key`) you chose their value for: yours is replaced. */
  readonly replace: readonly string[];
  /** Asked for missing keys from an offer you said Ask to (one at a time per project). */
  readonly auto?: boolean;
  /** For a share you said Use Them to. */
  readonly shareId?: string;
  readonly print: string;
  readonly at: number;
}

type EnvFiles = Map<string, Map<string, string>>;
const RETELL_MS = 5 * 60_000;
const newId = (): string => `te_${randomBytes(9).toString('base64url')}`;
const OFFER_NEED = 'team-env-offer:';

/**
 * An offer's id from its teammate link and the keys it wants: the same offer keeps the same id (and
 * the same `team-env-offer:<id>` needs-you item) after a restart, so a dismissal still matches it.
 */
export const offerIdOf = (linkId: string, print: string): string => `te_${createHash('sha256').update(`${linkId}\0${print}`).digest('base64url').slice(0, 16)}`;
const wire = (wants: readonly TeamEnvWant[]): Array<{ path: string; keys: string[] }> => wants.map((w) => ({ path: w.path, keys: [...w.keys] }));
const wantsOf = (refs: readonly TeamEnvKeyRef[]): TeamEnvWant[] => {
  const by = new Map<string, string[]>();
  for (const r of refs) by.set(r.path, [...new Set([...(by.get(r.path) ?? []), r.key])].sort());
  return [...by].map(([p, keys]) => ({ path: p, keys })).slice(0, MAX_TEAM_ENV_FILES);
};
const fail = (log: TeamEnvDeps['log']) => (err: unknown) => log?.(`team env: ${err instanceof Error ? err.message : String(err)}`);

export class TeamEnv implements TeamPart {
  private asks: TeamEnvAsk[] = [];
  private readonly askLink = new Map<string, string>();
  private readonly approved = new Map<string, TeamEnvAsk>();
  private readonly asked = new Map<string, Asked>();
  /** Project id → the offer to ask a teammate for keys this Mac lacks, waiting on you. */
  private readonly offers = new Map<string, TeamEnvOffer & { readonly linkId: string; readonly print: string }>();
  private readonly told = new Map<string, string>();
  private readonly status = new Map<string, readonly TeamEnvKeyStatus[]>();
  private readonly queue = new Map<string, Promise<void>>();
  private kept: EnvKept;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly team: TeamBoards,
    private readonly deps: TeamEnvDeps,
  ) {
    this.kept = loadKept(deps.dir);
    this.timer = setInterval(() => this.retell(), deps.retellMs ?? RETELL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  // ------------------------------------------------------------------ this Mac's env

  private async mine(projectId: string): Promise<EnvFiles> {
    const root = this.deps.root(projectId);
    const files: EnvFiles = root ? await (this.deps.read ?? readTeamEnv)(root).catch(() => new Map()) : new Map();
    const kept = Object.entries(this.deps.kept.vars(projectId)).filter(([k, v]) => teamKeyOk(k) && teamValueOk(v));
    if (kept.length) files.set(TEAM_ENV_KEPT, new Map(kept.slice(0, MAX_TEAM_ENV_KEYS)));
    return files;
  }

  private book(projectId: string): Book {
    return this.kept.book[projectId] ?? {};
  }

  private setBook(projectId: string, entries: Book): void {
    this.kept = { ...this.kept, book: { ...this.kept.book, [projectId]: { ...this.book(projectId), ...entries } } };
  }

  private save(): void {
    saveKept(this.deps.dir, this.kept);
  }

  private live(peerId: string, m: TeamMsg): boolean {
    return this.team.courier.send(peerId, m, { reliable: false });
  }

  /** One thing at a time per project (reading files, then deciding on what was read). */
  private serial(projectId: string, fn: () => Promise<void>): Promise<void> {
    const next = (this.queue.get(projectId) ?? Promise.resolve()).then(fn);
    this.queue.set(projectId, next.catch(() => undefined));
    return next;
  }

  private peersOf(projectId: string): PeerFiles[] {
    return this.team.linksOf(projectId).flatMap((l) => {
      const s = this.kept.seen[l.id];
      return s ? [{ peerId: l.peerId, name: this.team.nameOf(l.peerId), linkId: l.id, seen: s.at, files: s.files }] : [];
    });
  }

  /** Tell a teammate what I have (fingerprints for our link), unless they heard it already. It waits for their Mac. */
  private async tell(link: TeamLink, force = false): Promise<void> {
    if (this.team.cannot(link.peerId, 'team.env')) return;
    const files = wireFiles(await this.mine(link.projectId), this.book(link.projectId), link.id).slice(0, MAX_TEAM_ENV_FILES);
    const print = JSON.stringify(files);
    if (!force && this.told.get(link.id) === print) return;
    this.told.set(link.id, print);
    this.team.send(link.peerId, { k: 'env_state', link: link.id, files: files.map((f) => ({ path: f.path, keys: [...f.keys] })) }, `env_state:${link.id}`);
  }

  private tellAll(projectId: string): void {
    for (const l of this.team.linksOf(projectId)) void this.tell(l).catch(fail(this.deps.log));
  }

  private retell(): void {
    const projects = new Set(this.team.allLinks().map((l) => l.projectId));
    for (const p of projects) void this.refresh(p).then(() => this.tellAll(p)).catch(fail(this.deps.log));
  }

  /** Look at the files again: what's told to teammates, and the status screens show. */
  async refresh(projectId: string): Promise<void> {
    await this.serial(projectId, async () => {
      const files = await this.mine(projectId);
      const names = (id: string): string => (id === this.team.self ? 'you' : this.team.nameOf(id));
      this.status.set(projectId, teamStatus(files, this.book(projectId), this.peersOf(projectId)).map((s) => (s.sharedBy ? { ...s, sharedBy: names(s.sharedBy) } : s)));
      this.pruneShares(projectId, files);
    });
    this.team.publish();
  }

  // ------------------------------------------------------------------ links

  joined(link: TeamLink): void {
    void this.tell(link, true).catch(fail(this.deps.log));
    void this.refresh(link.projectId).catch(fail(this.deps.log));
  }

  linkUp(peerId: string): void {
    for (const link of this.team.allLinks()) {
      if (link.peerId !== peerId) continue;
      void this.tell(link).catch(fail(this.deps.log));
      for (const a of this.asked.values()) if (a.linkId === link.id) this.live(peerId, { k: 'env_ask', link: link.id, id: a.id, wants: wire(a.wants) });
    }
    for (const ask of [...this.approved.values()]) if (ask.peerId === peerId) void this.give(ask).catch(fail(this.deps.log));
    for (const s of this.kept.shares) if (s.accepted && ![...this.asked.values()].some((a) => a.shareId === s.id)) void this.fetchShare(s).catch(fail(this.deps.log));
  }

  left(link: TeamLink): void {
    this.told.delete(link.id);
    const { [link.id]: _gone, ...seen } = this.kept.seen;
    this.kept = { ...this.kept, seen };
    this.save();
    this.asks = this.asks.filter((a) => this.askLink.get(a.id) !== link.id);
    for (const [id, a] of this.asked) if (a.linkId === link.id) this.asked.delete(id);
    if (this.offers.get(link.projectId)?.linkId === link.id) this.offers.delete(link.projectId);
    const { [link.id]: _passed, ...passed } = this.kept.passed;
    this.kept = { ...this.kept, passed };
    this.save();
    void this.refresh(link.projectId).catch(fail(this.deps.log));
  }

  /** What they gave (or said no to) is for the computer of yours that asked (BLG-1484). */
  route(_from: string, m: TeamMsg): TeamRoute | undefined {
    if (m.k !== 'env_give' && m.k !== 'env_no') return undefined;
    return this.asked.has(m.id) ? 'here' : 'siblings';
  }

  receive(from: string, m: TeamMsg): boolean {
    if (!m.k.startsWith('env_')) return false;
    const link = this.team.linkById((m as { link: string }).link);
    if (!link || link.peerId !== from) return true;
    const done = fail(this.deps.log);
    if (m.k === 'env_state') void this.onState(link, m.files).catch(done);
    else if (m.k === 'env_share') void this.onShare(link, m).catch(done);
    else if (m.k === 'env_ask') void this.onAsk(link, m.id, m.wants).catch(done);
    else if (m.k === 'env_give') void this.onGive(link, m).catch(done);
    else if (m.k === 'env_no') this.onNo(link, m.id);
    return true;
  }

  // ------------------------------------------------------------------ in step

  private async onState(link: TeamLink, files: Extract<TeamMsg, { k: 'env_state' }>['files']): Promise<void> {
    this.kept = { ...this.kept, seen: { ...this.kept.seen, [link.id]: { files, at: this.team.now() } } };
    await this.serial(link.projectId, async () => {
      // Their value is the same as mine and a newer version: mine is that version too (nothing travels).
      const mine = await this.mine(link.projectId);
      const book = this.book(link.projectId);
      const adopt: Record<string, ReturnType<typeof mineOf>['v'] & { h: string }> = {};
      for (const f of files)
        for (const w of f.keys) {
          const value = mine.get(f.path)?.get(w.k);
          if (value === undefined || w.c || linkHash(link.id, value) !== w.h) continue;
          const m = mineOf(book, f.path, w.k, value);
          if (!m.changed && newerVersion(w, m.v)) adopt[bookKey(f.path, w.k)] = { l: w.l, a: w.a, at: w.at, h: localHash(value) };
        }
      if (Object.keys(adopt).length) this.setBook(link.projectId, adopt);
    });
    this.save();
    if (Object.keys(this.book(link.projectId)).length) this.tellAll(link.projectId);
    await this.refresh(link.projectId);
    await this.checkMissing(link.projectId);
    for (const s of this.kept.shares) if (s.projectId === link.projectId && s.accepted && ![...this.asked.values()].some((a) => a.shareId === s.id)) await this.fetchShare(s);
  }

  /**
   * Keys a teammate has that this project lacks: offer to ask the one who has the most (BLG-1363).
   * Nothing is asked until you say Ask; one ask at a time per project.
   */
  private async checkMissing(projectId: string): Promise<void> {
    if ([...this.asked.values()].some((a) => a.projectId === projectId && a.auto)) return this.setOffer(projectId, undefined);
    const have = new Map([...(await this.mine(projectId))].map(([p, vars]) => [p, new Set(vars.keys())] as const));
    let best: { link: TeamLink; wants: TeamEnvWant[]; print: string } | undefined;
    for (const link of this.team.linksOf(projectId)) {
      const theirs = this.kept.seen[link.id]?.files;
      if (!theirs || !this.team.deps.mesh.isLinked(link.peerId) || this.team.cannot(link.peerId, 'team.env')) continue;
      const passed = new Set(this.kept.passed[link.id] ?? []);
      const wants = missingFrom(theirs.filter((f) => f.path === TEAM_ENV_KEPT || teamPathOk(f.path)).map((f) => ({ path: f.path, keys: f.keys.filter((w) => !w.c && !passed.has(bookKey(f.path, w.k))).map((w) => w.k) })), have);
      if (!wants.length) continue;
      const print = wantsPrint(wants);
      // Said no to before BLG-1363, as one set.
      if (this.kept.declinedByThem[link.id] === print) continue;
      if (!best || wantedKeys(wants) > wantedKeys(best.wants)) best = { link, wants, print };
    }
    this.setOffer(projectId, best);
  }

  /** The offer for a project now: the same one stays (and isn't told again), another replaces it, none clears it. */
  private setOffer(projectId: string, best: { link: TeamLink; wants: TeamEnvWant[]; print: string } | undefined): void {
    const was = this.offers.get(projectId);
    if (!best) {
      if (!was) return;
      this.offers.delete(projectId);
      this.team.publish();
      return;
    }
    if (was && was.linkId === best.link.id && was.print === best.print) return;
    const offer = { id: offerIdOf(best.link.id, best.print), linkId: best.link.id, print: best.print, peerId: best.link.peerId, name: this.team.nameOf(best.link.peerId), projectId, projectName: this.deps.projectName(projectId), wants: best.wants, at: this.team.now() };
    this.offers.set(projectId, offer);
    this.team.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: teamOfferWords(offer), body: `${teamEnvDetail(offer.wants)}. Ask ${offer.name} for them? Nothing is asked until you say so.`, need: `${OFFER_NEED}${offer.id}`, key: `${OFFER_NEED}${offer.id}` });
    this.team.publish();
  }

  /** Keys not to offer from this teammate again (a key they add later is). */
  private pass(linkId: string, wants: readonly TeamEnvWant[]): void {
    const keys = wants.flatMap((w) => w.keys.map((k) => bookKey(w.path, k)));
    if (!keys.length) return;
    this.kept = { ...this.kept, passed: { ...this.kept.passed, [linkId]: [...new Set([...(this.kept.passed[linkId] ?? []), ...keys])].slice(-MAX_PASSED) } };
    this.save();
  }

  private offerById(id: string): (TeamEnvOffer & { readonly linkId: string }) | undefined {
    return [...this.offers.values()].find((o) => o.id === id);
  }

  /** Ask: ask the teammate for an offer's keys (all, or the ones you ticked); the rest aren't offered from them again. */
  async askOffer(id: string, picked?: readonly TeamEnvKeyRef[]): Promise<{ asked: number }> {
    const offer = this.offerById(id);
    if (!offer) throw new Error('That was already taken care of');
    const link = this.team.linkById(offer.linkId);
    if (!link) throw new Error(`${offer.name} is no longer on this project’s team`);
    const wants = picked ? pickWants(offer.wants, picked) : [...offer.wants];
    if (!wants.length) throw new Error('Tick at least one key to ask for');
    this.offers.delete(offer.projectId);
    this.pass(link.id, wantsLeft(offer.wants, wants));
    // While their Mac is away it's asked again when it's back (linkUp).
    this.ask(link, wants, [], { auto: true });
    return { asked: wantedKeys(wants) };
  }

  /** Not Now: these keys aren't offered from that teammate again; another teammate's may be. */
  async skipOffer(id: string): Promise<void> {
    if (!(await this.passOffer(id))) throw new Error('That offer is gone. If those keys are still missing, it comes back with the keys it asks for now');
  }

  /**
   * A needs-you item you dismissed (Notification Center, the phone): a team env offer's keys are
   * passed over like Not Now, or the offer comes back. True when it was one waiting here.
   */
  async dismissed(needId: string): Promise<boolean> {
    return needId.startsWith(OFFER_NEED) && this.passOffer(needId.slice(OFFER_NEED.length));
  }

  private async passOffer(id: string): Promise<boolean> {
    const offer = this.offerById(id);
    if (!offer) return false;
    this.offers.delete(offer.projectId);
    this.pass(offer.linkId, offer.wants);
    this.team.publish();
    await this.checkMissing(offer.projectId);
    return true;
  }

  private ask(link: TeamLink, wants: readonly TeamEnvWant[], replace: readonly string[], opts: { auto?: boolean; shareId?: string } = {}): Asked {
    const a: Asked = { id: newId(), linkId: link.id, peerId: link.peerId, projectId: link.projectId, wants, replace, print: wantsPrint(wants), at: this.team.now(), ...opts };
    this.asked.set(a.id, a);
    this.live(a.peerId, { k: 'env_ask', link: a.linkId, id: a.id, wants: wire(a.wants) });
    this.deps.log?.(`team env: asked ${this.team.nameOf(a.peerId)} for ${wantedKeys(wants)} key(s) for ${this.deps.projectName(link.projectId)}`);
    this.team.publish();
    return a;
  }

  /** Use Theirs (or Fetch): ask the teammate with the newest value for these keys; yours are replaced. */
  async fetch(projectId: string, refs: readonly TeamEnvKeyRef[]): Promise<{ asked: number }> {
    await this.refresh(projectId);
    const status = this.status.get(projectId) ?? [];
    const by = new Map<string, TeamEnvKeyStatus[]>();
    for (const r of refs) {
      const s = status.find((x) => x.path === r.path && x.key === r.key);
      if (s?.from) by.set(s.from.peerId, [...(by.get(s.from.peerId) ?? []), s]);
    }
    if (!by.size) throw new Error('No teammate has a different value for that');
    let asked = 0;
    for (const [peerId, keys] of by) {
      const link = this.team.linksOf(projectId).find((l) => l.peerId === peerId);
      if (!link || !this.team.deps.mesh.isLinked(peerId)) throw new Error(`${this.team.nameOf(peerId)}’s computer is offline right now: try again when they’re back`);
      const { [link.id]: _again, ...declinedByThem } = this.kept.declinedByThem;
      // You chose these: passed over before or not, they're asked for now.
      const chosen = new Set(keys.map((k) => bookKey(k.path, k.key)));
      const passed = (this.kept.passed[link.id] ?? []).filter((k) => !chosen.has(k));
      this.kept = { ...this.kept, declinedByThem, passed: { ...this.kept.passed, [link.id]: passed } };
      this.ask(link, wantsOf(keys), keys.filter((k) => k.state !== 'theirs').map((k) => bookKey(k.path, k.key)));
      asked += keys.length;
    }
    this.save();
    return { asked };
  }

  // ------------------------------------------------------------------ sharing

  /** Share with the Team: these values become the newest version, and every teammate hears of it. */
  async share(projectId: string, refs: readonly TeamEnvKeyRef[]): Promise<{ shared: number }> {
    const links = this.team.linksOf(projectId);
    if (!links.length) throw new Error('This project isn’t worked on as a team');
    let shared: Array<{ path: string; k: string; value: string; v: TeamEnvVersion }> = [];
    await this.serial(projectId, async () => {
      const files = await this.mine(projectId);
      const peers = this.peersOf(projectId);
      const now = this.team.now();
      shared = refs.flatMap((r) => {
        const value = files.get(r.path)?.get(r.key);
        return value === undefined ? [] : [{ path: r.path, k: r.key, value, v: { l: highest(this.book(projectId), peers, r.path, r.key) + 1, a: this.team.self, at: now } }];
      });
      this.setBook(projectId, Object.fromEntries(shared.map((s) => [bookKey(s.path, s.k), { ...s.v, h: localHash(s.value) }])));
    });
    if (!shared.length) throw new Error('Nothing here to share');
    this.save();
    for (const link of links) {
      const keys = shared.map((s) => ({ path: s.path, k: s.k, h: linkHash(link.id, s.value), ...s.v })).slice(0, MAX_TEAM_ENV_KEYS);
      const id = newId();
      this.team.send(link.peerId, { k: 'env_share', link: link.id, id, keys }, `env_share:${link.id}:${id}`);
      void this.tell(link).catch(fail(this.deps.log));
    }
    this.deps.log?.(`team env: shared ${shared.length} key(s) of ${this.deps.projectName(projectId)} with the team: ${shared.map((s) => s.k).join(', ')}`);
    await this.refresh(projectId);
    return { shared: shared.length };
  }

  private async onShare(link: TeamLink, m: Extract<TeamMsg, { k: 'env_share' }>): Promise<void> {
    if (this.kept.shares.some((s) => s.id === m.id)) return;
    const pid = link.projectId;
    let rec: ShareRec | undefined;
    await this.serial(pid, async () => {
      const files = await this.mine(pid);
      const book = this.book(pid);
      const skipped = this.kept.skipped[pid] ?? {};
      const adopt: Record<string, BookEntry> = {};
      const keys: TeamEnvSharedKey[] = [];
      const v: Record<string, TeamEnvVersion> = {};
      for (const k of m.keys) {
        if (!teamKeyOk(k.k) || (k.path !== TEAM_ENV_KEPT && !teamPathOk(k.path))) continue;
        const id = bookKey(k.path, k.k);
        const value = files.get(k.path)?.get(k.k);
        const here = value === undefined ? undefined : mineOf(book, k.path, k.k, value);
        // Older than (or the same as) what's here, late from a mailbox: dropped.
        if (here && !newerVersion(k, here.v)) continue;
        if (value !== undefined && linkHash(link.id, value) === k.h) {
          adopt[id] = { l: k.l, a: k.a, at: k.at, h: localHash(value) };
          continue;
        }
        const no = skipped[id];
        if (no && !newerVersion(k, no)) continue;
        keys.push({ path: k.path, key: k.k, ...(here ? { replaces: true as const } : {}), ...(here?.changed ? { yoursChanged: true as const } : {}) });
        v[id] = { l: k.l, a: k.a, at: k.at };
      }
      if (Object.keys(adopt).length) this.setBook(pid, adopt);
      if (!keys.length) return;
      rec = { id: m.id, peerId: link.peerId, name: this.team.nameOf(link.peerId), projectId: pid, projectName: this.deps.projectName(pid), keys, v, at: this.team.now() };
      // A newer share of a key takes it from an older one still waiting.
      const shares = this.kept.shares.map((s) => (s.projectId !== pid ? s : { ...s, keys: s.keys.filter((k) => !v[bookKey(k.path, k.key)]) })).filter((s) => s.keys.length);
      this.kept = { ...this.kept, shares: [...shares, rec] };
    });
    this.save();
    if (rec) {
      const trusted = trustOf(this.team.deps.store.getState(), link.peerId) === 'full';
      // From someone you trust fully it comes at once, unless it would replace a change made here.
      if (trusted && !rec.keys.some((k) => k.yoursChanged)) await this.use(rec.id);
      else this.team.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: teamShareWords(rec), body: `${teamShareDetail(rec.keys)}. Use them, or keep yours.`, need: `team-env-share:${rec.id}`, key: `team-env-share:${rec.id}` });
    }
    await this.refresh(pid);
  }

  /** Use Them: the share's values come from whoever has them and is online (now, or when they are). */
  async use(shareId: string): Promise<{ asked: boolean }> {
    const rec = this.kept.shares.find((s) => s.id === shareId);
    if (!rec) throw new Error('That share was already taken care of');
    const accepted: ShareRec = { ...rec, accepted: true };
    this.kept = { ...this.kept, shares: this.kept.shares.map((s) => (s.id === shareId ? accepted : s)) };
    this.save();
    this.team.publish();
    return { asked: await this.fetchShare(accepted) };
  }

  /** Not Now: that version isn't asked about again (a newer one is). */
  skip(shareId: string): void {
    const rec = this.kept.shares.find((s) => s.id === shareId);
    if (!rec) return;
    this.kept = { ...this.kept, shares: this.kept.shares.filter((s) => s.id !== shareId), skipped: { ...this.kept.skipped, [rec.projectId]: { ...this.kept.skipped[rec.projectId], ...Object.fromEntries(Object.entries(rec.v).map(([k, v]) => [k, { l: v.l, a: v.a }])) } } };
    this.save();
    this.team.publish();
  }

  private async fetchShare(rec: ShareRec): Promise<boolean> {
    const holds = (link: TeamLink): boolean =>
      this.team.deps.mesh.isLinked(link.peerId) &&
      (link.peerId === rec.peerId || rec.keys.every((k) => this.kept.seen[link.id]?.files.find((f) => f.path === k.path)?.keys.some((w) => !w.c && w.l === rec.v[bookKey(k.path, k.key)]?.l && w.a === rec.v[bookKey(k.path, k.key)]?.a)));
    const links = this.team.linksOf(rec.projectId);
    const link = links.find((l) => l.peerId === rec.peerId && holds(l)) ?? links.find(holds);
    if (!link) return false;
    this.ask(link, wantsOf(rec.keys), rec.keys.filter((k) => k.replaces).map((k) => bookKey(k.path, k.key)), { shareId: rec.id });
    return true;
  }

  /** Shares whose keys this Mac has at that version or newer by now: gone. */
  private pruneShares(projectId: string, files: EnvFiles): void {
    const book = this.book(projectId);
    const shares = this.kept.shares
      .map((s) => (s.projectId !== projectId ? s : { ...s, keys: s.keys.filter((k) => {
        const value = files.get(k.path)?.get(k.key);
        const v = s.v[bookKey(k.path, k.key)];
        return !v || value === undefined || newerVersion(v, mineOf(book, k.path, k.key, value).v);
      }) }))
      .filter((s) => s.keys.length);
    if (shares.length !== this.kept.shares.length || shares.some((s, i) => s.keys.length !== this.kept.shares[i]?.keys.length)) {
      this.kept = { ...this.kept, shares };
      this.save();
    }
  }

  // ------------------------------------------------------------------ taking what came

  private async onGive(link: TeamLink, m: Extract<TeamMsg, { k: 'env_give' }>): Promise<void> {
    const mine = this.asked.get(m.id);
    // Only what this Mac asked that teammate for, under that ask.
    if (!mine || mine.linkId !== link.id) return;
    this.asked.delete(m.id);
    const pid = link.projectId;
    const name = this.team.nameOf(link.peerId);
    const written: string[] = [];
    await this.serial(pid, async () => {
      const files = await this.mine(pid);
      const book = this.book(pid);
      const root = this.deps.root(pid);
      const replace = new Set(mine.replace);
      const entries: Record<string, BookEntry> = {};
      for (const f of m.files) {
        const want = mine.wants.find((w) => w.path === f.path);
        if (!want) continue;
        const vars: Record<string, string> = {};
        for (const k of want.keys) {
          const value = f.vars[k];
          if (typeof value !== 'string' || !teamKeyOk(k) || !teamValueOk(value)) continue;
          const v = f.v?.[k] ?? UNSHARED;
          const here = files.get(f.path)?.get(k);
          // Yours stays unless you chose theirs; a share's value replaces yours only when it's newer.
          if (here !== undefined && (!replace.has(bookKey(f.path, k)) || (mine.shareId && !newerVersion(v, mineOf(book, f.path, k, here).v)))) continue;
          vars[k] = value;
          entries[bookKey(f.path, k)] = { l: v.l, a: v.a, at: v.at, h: localHash(value) };
        }
        if (!Object.keys(vars).length) continue;
        if (f.path === TEAM_ENV_KEPT) {
          this.deps.kept.add(pid, vars);
          written.push(...Object.keys(vars));
        } else if (root && teamPathOk(f.path)) {
          written.push(...(await writeTeamKeys(root, f.path, vars, name, new Date(this.team.now()), replace.size ? new Set(Object.keys(vars).filter((k) => replace.has(bookKey(f.path, k)))) : undefined)));
        }
      }
      this.setBook(pid, entries);
      // What they didn't send (they unticked it, or no longer have it) isn't offered from them again.
      if (mine.auto) this.pass(link.id, wantsLeft(mine.wants, m.files.map((f) => ({ path: f.path, keys: Object.keys(f.vars) }))));
      if (mine.shareId) this.kept = { ...this.kept, shares: this.kept.shares.filter((s) => s.id !== mine.shareId) };
    });
    this.save();
    const project = this.deps.projectName(pid);
    this.deps.log?.(`team env: ${written.length} key(s) from ${name} written for ${project}: ${written.join(', ')}`);
    if (written.length) this.team.deps.notify?.({ kind: 'people', tag: 'joined', title: `${name} sent ${written.length === 1 ? '1 key' : `${written.length} keys`} for ${project}`, body: `${keyList(written.sort())}: in your env now; nothing else changed.`, key: `team-env-got:${m.id}` });
    this.tellAll(pid);
    await this.refresh(pid);
    await this.checkMissing(pid);
  }

  private onNo(link: TeamLink, id: string): void {
    const mine = this.asked.get(id);
    if (!mine || mine.linkId !== link.id) return;
    this.asked.delete(id);
    if (mine.auto) this.pass(link.id, mine.wants);
    this.save();
    this.team.publish();
    if (mine.auto) void this.checkMissing(link.projectId).catch(fail(this.deps.log));
  }

  // ------------------------------------------------------------------ asked (the Mac that has them)

  private async onAsk(link: TeamLink, id: string, wants: readonly TeamEnvWant[]): Promise<void> {
    if (this.asks.some((a) => a.id === id) || this.approved.has(id)) return;
    const files = await this.mine(link.projectId);
    const book = this.book(link.projectId);
    const fit = wants
      .filter((w) => w.path === TEAM_ENV_KEPT || teamPathOk(w.path))
      .map((w) => ({ path: w.path, keys: [...new Set(w.keys)].filter((k) => teamKeyOk(k) && files.get(w.path)?.has(k)).sort() }))
      .filter((w) => w.keys.length)
      .slice(0, MAX_TEAM_ENV_FILES);
    if (!fit.length) return;
    if (this.kept.declinedByMe[link.id] === wantsPrint(fit)) {
      this.live(link.peerId, { k: 'env_no', link: link.id, id });
      return;
    }
    const ask: TeamEnvAsk = { id, peerId: link.peerId, name: this.team.nameOf(link.peerId), projectId: link.projectId, projectName: this.deps.projectName(link.projectId), wants: fit, at: this.team.now() };
    this.askLink.set(id, link.id);
    // Without asking: Always for This Team, someone you trust fully, or values the team already shared.
    const teamValues = fit.every((w) => w.keys.every((k) => {
      const m = mineOf(book, w.path, k, files.get(w.path)!.get(k)!);
      return m.v.a !== '' && !m.changed;
    }));
    if (this.kept.always.includes(link.projectId) || trustOf(this.team.deps.store.getState(), link.peerId) === 'full' || teamValues) {
      await this.give(ask);
      return;
    }
    this.asks = [...this.asks.filter((a) => this.askLink.get(a.id) !== link.id), ask];
    this.team.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: teamEnvWords(ask), body: `${teamEnvDetail(fit)}. Only these go, over your encrypted link.`, need: `team-env:${id}`, key: `team-env:${id}` });
    this.team.publish();
  }

  /**
   * Your answer to a teammate's ask → how many keys went, or that they go when their Mac is back.
   * `picked`: only these of the keys asked go (BLG-1363); none of them is Don't Send.
   */
  async decide(id: string, choice: TeamEnvChoice, picked?: readonly TeamEnvKeyRef[]): Promise<{ sent: number; waiting?: true }> {
    const asked = this.asks.find((a) => a.id === id);
    if (!asked) throw new Error('That ask was already answered');
    const wants = picked && choice !== 'never' ? pickWants(asked.wants, picked) : asked.wants;
    if (!wants.length) return this.decide(id, 'never');
    const ask: TeamEnvAsk = { ...asked, wants };
    this.asks = this.asks.filter((a) => a !== asked);
    const linkId = this.askLink.get(id);
    if (choice === 'never') {
      if (linkId) {
        this.kept = { ...this.kept, declinedByMe: { ...this.kept.declinedByMe, [linkId]: wantsPrint(ask.wants) } };
        this.save();
        this.live(ask.peerId, { k: 'env_no', link: linkId, id });
      }
      this.askLink.delete(id);
      this.team.publish();
      return { sent: 0 };
    }
    if (choice === 'always' && !this.kept.always.includes(ask.projectId)) {
      this.kept = { ...this.kept, always: [...this.kept.always, ask.projectId] };
      this.save();
    }
    this.team.publish();
    return this.give(ask);
  }

  /** Take Always for This Team back: asked each time again. */
  forget(projectId: string): void {
    this.kept = { ...this.kept, always: this.kept.always.filter((p) => p !== projectId) };
    this.save();
    this.team.publish();
  }

  /** Send an ask's keys with their versions, read fresh now; while their Mac is away it waits here (in memory only). */
  private async give(ask: TeamEnvAsk): Promise<{ sent: number; waiting?: true }> {
    const link = this.team.linkById(this.askLink.get(ask.id) ?? '');
    if (!link) throw new Error(`${ask.name} is no longer on this project’s team`);
    if (!this.team.deps.mesh.isLinked(link.peerId)) {
      this.approved.set(ask.id, ask);
      return { sent: 0, waiting: true };
    }
    const have = await this.mine(ask.projectId);
    const book = this.book(ask.projectId);
    let bytes = 0;
    const files: Array<{ path: string; vars: Record<string, string>; v: Record<string, TeamEnvVersion> }> = [];
    for (const w of ask.wants) {
      const vars: Record<string, string> = {};
      const v: Record<string, TeamEnvVersion> = {};
      for (const k of w.keys) {
        const value = have.get(w.path)?.get(k);
        if (value === undefined || !teamKeyOk(k) || !teamValueOk(value)) continue;
        bytes += k.length + value.length;
        if (bytes > MAX_TEAM_ENV_BYTES) break;
        vars[k] = value;
        // A change made here nobody shared goes as a value nobody shared.
        const m = mineOf(book, w.path, k, value);
        v[k] = m.changed ? UNSHARED : m.v;
      }
      if (Object.keys(vars).length) files.push({ path: w.path, vars, v });
    }
    const keys = files.flatMap((f) => Object.keys(f.vars));
    if (keys.length && !this.live(link.peerId, { k: 'env_give', link: link.id, id: ask.id, files })) {
      this.approved.set(ask.id, ask);
      return { sent: 0, waiting: true };
    }
    this.approved.delete(ask.id);
    this.askLink.delete(ask.id);
    this.deps.log?.(`team env: ${keys.length} key(s) sent to ${ask.name} for ${ask.projectName}: ${keys.join(', ')}`);
    return { sent: keys.length };
  }

  // ------------------------------------------------------------------ screens

  view(): Partial<TeamState> {
    const envAsked: Record<string, { peerId: string; name: string; keys: number; at: number }> = {};
    for (const a of this.asked.values()) envAsked[a.projectId] ??= { peerId: a.peerId, name: this.team.nameOf(a.peerId), keys: wantedKeys(a.wants), at: a.at };
    const envShares = this.kept.shares.map(({ v: _v, ...s }) => s);
    const envOffers = [...this.offers.values()].map(({ linkId: _l, print: _p, ...o }) => o);
    return { envAsks: this.asks, envOffers, envAlways: this.kept.always, envAsked, envShares, envSync: Object.fromEntries(this.status) };
  }
}
