import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import { canon } from './crdt.js';
import type { TeamOffer } from './model.js';
import { type Member, TeamRosters } from './roster.js';
import { type LoadedTeams, loadTeams, saveTeams, wasOf } from './team-files.js';

/**
 * Team-ups belong to your account, and every computer of yours is a full peer in them (BLG-1484).
 * Each computer that has a repository runs its own team service and talks to teammates directly;
 * there is no hub. What a team-up is, though, is the account's, and stays the same on every computer
 * of yours, kept in step by the `team` store (net/mesh/account-sync.ts):
 *
 * - links (`l:<id>`): which friend you teamed up with on which repository. Per repository, not per
 *   project: the same repository on two of your computers is one team-up. A link you left stays
 *   gone (a tombstone), so a late copy never brings it back.
 * - offers (`o:<friend>|<repository>`): found, asked, invited, Not Now.
 * - the roster (`m:<repository>|<person>`): who's on each team, last writer wins on `at`.
 * - what each friend's Mac said it has (`t:<friend>`): fingerprints of their repositories.
 * - each computer's repositories (`d:<address>`): so every computer tells friends about all of
 *   them, and knows which other computer to pass a friend's message for a project to. With them, the
 *   ids that are you on that computer (`ids`, BLG-1489): an identity it had before it joined your
 *   account is hidden from teams on every computer of yours, not only on that one.
 *
 * Every merge here is a total order (a newer `rev`, then the larger value), so two computers that saw
 * the same things agree whatever order they saw them in, and taking the same item twice does nothing.
 *
 * Team-ups from before (BLG-1476) said which computer had the project (`was`: its computer id there
 * and the project's id) instead of the repository: that computer fills in the repository when it
 * starts (service.ts `claim`), and everything keyed by the old project key moves over then.
 */

/** A short, fixed-length tag for a repository key (keys on the wire stay short). */
export const repoTag = (repo: string): string => createHash('sha256').update(repo).digest('hex').slice(0, 16);

/** Where a team-up from before BLG-1484 was: a computer of yours ('' this one) and its project id there. */
export interface Was {
  readonly machine: string;
  readonly project: string;
}
export const wasKey = (w: Was): string => `@${w.machine}:${w.project}`;

/** A team-up as your account keeps it. */
export interface AcctLink {
  readonly id: string;
  readonly peerId: string;
  /** The repository (fingerprint.ts repoKey). Missing only for a team-up from before, until its computer says. */
  readonly repo?: string;
  /** The repository's name ("acme/api"), for your computers that don't have it. */
  readonly label?: string;
  readonly was?: Was;
  readonly theirProject: string;
  readonly since: number;
  /** When it last changed (a clock that only goes up: the newer wins). */
  readonly rev: number;
}

export interface AcctOffer {
  readonly peerId: string;
  readonly repo?: string;
  readonly label?: string;
  readonly was?: Was;
  readonly state: TeamOffer['state'];
  readonly at: number;
  readonly link?: string;
  readonly theirProject?: string;
  readonly dismissed?: boolean;
  readonly team?: readonly string[];
  readonly auto?: boolean;
  /** A team-up from before, moved to its repository's key: hidden. */
  readonly moved?: true;
  readonly rev: number;
}

export interface RepoRec {
  readonly key: string;
  readonly label: string;
}

/** One computer's repositories, as it said them last. */
export interface DeviceRepos {
  readonly repos: readonly RepoRec[];
  readonly at: number;
  /** The ids that are you on that computer (own-ids.ts, BLG-1489): never a teammate on any computer of yours. */
  readonly ids?: readonly string[];
}

/** Own ids a computer says at most. */
const MAX_IDS = 50;

export interface TheirRepos {
  readonly prints: readonly string[];
  readonly at: number;
}

/** The key an offer is kept under. */
export const offerKey = (o: Pick<AcctOffer, 'peerId' | 'repo' | 'was'>): string => `${o.peerId}|${o.repo ? repoTag(o.repo) : `@${repoTag(o.was ? wasKey(o.was) : '')}`}`;

/** The roster key of a team-up: its repository, or where it was until that's known. */
export const rosterKey = (l: Pick<AcctLink, 'repo' | 'was'>): string => l.repo ?? (l.was ? wasKey(l.was) : '');

// ---- the store's items (from another computer of yours: checked, then merged)

const peer = z.string().min(1).max(200);
const int = z.number().int().min(0);
const WasSchema = z.object({ machine: z.string().max(64), project: z.string().min(1).max(200) });
const LinkSchema = z.object({ id: z.string().min(1).max(60), peerId: peer, repo: z.string().min(1).max(400).optional(), label: z.string().max(200).optional(), was: WasSchema.optional(), theirProject: z.string().max(200), since: int, rev: int });
const OfferSchema = z.object({
  peerId: peer,
  repo: z.string().min(1).max(400).optional(),
  label: z.string().max(200).optional(),
  was: WasSchema.optional(),
  state: z.enum(['found', 'asked', 'invited']),
  at: int,
  link: z.string().min(1).max(60).optional(),
  theirProject: z.string().max(200).optional(),
  dismissed: z.boolean().optional(),
  team: z.array(z.string().max(80)).max(50).optional(),
  auto: z.boolean().optional(),
  moved: z.literal(true).optional(),
  rev: int,
});
const MemberSchema = z.object({ peerId: peer, name: z.string().max(80), since: int, on: z.boolean(), at: int, by: z.string().max(80).optional() });
const Item = z.discriminatedUnion('k', [
  z.object({ k: z.literal('l'), l: LinkSchema }),
  z.object({ k: z.literal('x'), id: z.string().min(1).max(60), gone: int }),
  z.object({ k: z.literal('o'), o: OfferSchema }),
  z.object({ k: z.literal('m'), r: z.string().min(1).max(400), m: MemberSchema }),
  z.object({ k: z.literal('t'), p: peer, prints: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(500), at: int }),
  z.object({ k: z.literal('d'), d: z.string().min(1).max(128), repos: z.array(z.object({ key: z.string().min(1).max(400), label: z.string().max(200) })).max(500), at: int, ids: z.array(peer).max(MAX_IDS).optional() }),
]);
type Item = z.infer<typeof Item>;

const versionOf = (v: unknown): string => createHash('sha256').update(canon(v)).digest('base64url').slice(0, 16);

/** `x` wins over `y`: the newer rev, then (the same rev from two computers at once) the larger value. */
const wins = <T extends { readonly rev: number }>(x: T, y: T | undefined): boolean => !y || x.rev > y.rev || (x.rev === y.rev && canon(x) > canon(y));
/** The roster's order (roster.ts `newerMember`), with a tie broken the same way on every computer. */
export const memberWins = (x: Member, y: Member | undefined): boolean => !y || x.at > y.at || (x.at === y.at && (x.on !== y.on ? !x.on : canon(x) > canon(y)));
const stampWins = <T extends { readonly at: number }>(x: T, y: T | undefined): boolean => !y || x.at > y.at || (x.at === y.at && canon(x) > canon(y));

/** Left links remembered (each a tombstone), the newest. */
const MAX_GONE = 2_000;

/** What changed when items from another computer of yours were taken. */
export interface Taken {
  readonly links: boolean;
  readonly offers: readonly AcctOffer[];
  readonly roster: readonly string[];
  readonly theirs: boolean;
  readonly devices: boolean;
}

export interface TeamAccountHost {
  readonly dir: string | null;
  readonly now: () => number;
  /** Tell your other computers these keys changed here. */
  readonly changed: (keys: readonly string[]) => void;
  /** Items from another computer of yours were merged. */
  readonly taken: (t: Taken) => void;
  /** A former id of yours (own-ids.ts, not the one you are now): another computer's roster line about it isn't taken (BLG-1489). */
  readonly isMine?: (peerId: string) => boolean;
}

export class TeamAccount {
  readonly links = new Map<string, AcctLink>();
  /** Links left, and when. */
  readonly gone = new Map<string, number>();
  readonly offers = new Map<string, AcctOffer>();
  readonly rosters: TeamRosters;
  readonly theirs = new Map<string, TheirRepos>();
  readonly devices = new Map<string, DeviceRepos>();
  /** Which project of this computer carries a repository's team (when two have it). This computer's own. */
  readonly pins = new Map<string, string>();
  /** The teams.json being read was from before BLG-1484 (written again once). */
  readonly legacy: LoadedTeams['legacy'];

  constructor(private readonly host: TeamAccountHost) {
    this.rosters = new TeamRosters(host.dir);
    const loaded = host.dir ? loadTeams(host.dir) : undefined;
    this.legacy = loaded?.legacy;
    if (loaded) {
      for (const l of loaded.links) this.links.set(l.id, l);
      for (const [id, at] of loaded.gone) this.gone.set(id, at);
      for (const o of loaded.offers) this.offers.set(offerKey(o), o);
      for (const [d, r] of Object.entries(loaded.devices)) this.devices.set(d, r);
      for (const [repo, p] of Object.entries(loaded.pins)) this.pins.set(repo, p);
    }
    // Rosters keyed by the project keys of before: where each team-up was.
    if (this.rosters.legacy) this.rosters.rekey((ref) => wasKey(wasOf(ref, loaded?.legacy?.writer ?? '')));
    if (loaded?.legacy) this.save();
  }

  /** A clock that only goes up (for `rev`). */
  tick(prev = 0): number {
    return Math.max(this.host.now(), prev + 1);
  }

  live(): AcctLink[] {
    return [...this.links.values()];
  }

  // ---- changes made here

  putLink(l: Omit<AcctLink, 'rev'>): AcctLink {
    const had = this.links.get(l.id);
    const next: AcctLink = { ...l, rev: this.tick(had?.rev) };
    this.links.set(l.id, next);
    this.save();
    this.host.changed([`l:${l.id}`]);
    return next;
  }

  dropLink(id: string): void {
    if (!this.links.has(id) && this.gone.has(id)) return;
    this.links.delete(id);
    this.gone.set(id, this.host.now());
    this.trimGone();
    this.save();
    this.host.changed([`l:${id}`]);
  }

  /** Set an offer (`undefined` fields drop out). */
  putOffer(o: Omit<AcctOffer, 'rev'>): AcctOffer {
    const key = offerKey(o);
    const next = Object.fromEntries(Object.entries({ ...o, rev: this.tick(this.offers.get(key)?.rev) }).filter(([, v]) => v !== undefined)) as unknown as AcctOffer;
    this.offers.set(key, next);
    this.save();
    this.host.changed([`o:${key}`]);
    return next;
  }

  offer(peerId: string, repo: string): AcctOffer | undefined {
    const o = this.offers.get(offerKey({ peerId, repo }));
    return o && !o.moved ? o : undefined;
  }

  /** One roster line set here. → whether it changed. */
  putMember(key: string, m: Member): boolean {
    if (!this.rosters.put(key, m)) return false;
    this.host.changed([`m:${repoTag(key)}|${m.peerId}`]);
    return true;
  }

  /** Lines merged here from a teammate (roster.ts). → the lines that won. */
  mergeMembers(key: string, members: readonly Member[], me: ReadonlySet<string>): readonly Member[] {
    const won = this.rosters.merge(key, members, me);
    if (won.length) this.host.changed(won.map((m) => `m:${repoTag(key)}|${m.peerId}`));
    return won;
  }

  setTheirs(peerId: string, prints: readonly string[]): void {
    const sorted = [...new Set(prints)].sort();
    const had = this.theirs.get(peerId);
    if (had && canon(had.prints) === canon(sorted)) return;
    this.theirs.set(peerId, { prints: sorted, at: this.tick(had?.at) });
    this.host.changed([`t:${peerId}`]);
  }

  /** This computer's repositories and own ids (`address`: its own). → whether they changed. */
  setDevice(address: string, repos: readonly RepoRec[], ids: readonly string[] = []): boolean {
    const sorted = [...repos].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const own = [...new Set(ids)].sort().slice(0, MAX_IDS);
    const had = this.devices.get(address);
    if (had && canon(had.repos) === canon(sorted) && canon(had.ids ?? []) === canon(own)) return false;
    this.devices.set(address, { repos: sorted, at: this.tick(had?.at), ...(own.length ? { ids: own } : {}) });
    this.save();
    this.host.changed([`d:${address}`]);
    return true;
  }

  /** A teammate's identity moved (BLG-1477): their links and offers follow them. → whether anything changed. */
  movePeer(from: string, to: string): boolean {
    let changed = false;
    for (const l of [...this.links.values()]) {
      if (l.peerId !== from) continue;
      this.putLink({ ...l, peerId: to });
      changed = true;
    }
    for (const o of [...this.offers.values()]) {
      if (o.peerId !== from || o.moved) continue;
      this.putOffer({ ...o, moved: true });
      this.putOffer({ ...o, peerId: to });
      changed = true;
    }
    if (this.rosters.movePeer(from, to)) changed = true;
    return changed;
  }

  // ---- team-ups from before BLG-1484

  /**
   * Team-ups keyed by where they were: this computer fills in the repository of its own projects
   * (`repos`: project id → repository; `isHere`: a computer id that is this one), and anything still
   * keyed the old way moves to the repository, whichever computer of yours learned it. Nothing is
   * lost on the way. → whether roster lines moved (your other computers should compare again).
   */
  claim(repos: ReadonlyMap<string, RepoRec>, isHere: (machine: string) => boolean): boolean {
    for (const l of this.live()) {
      if (l.repo || !l.was || !isHere(l.was.machine)) continue;
      const r = repos.get(l.was.project);
      if (!r) continue;
      this.pins.set(r.key, l.was.project);
      this.putLink({ ...l, repo: r.key, label: r.label });
    }
    const known = new Map<string, RepoRec>();
    for (const l of this.live()) if (l.repo && l.was) known.set(wasKey(l.was), { key: l.repo, label: l.label ?? l.repo });
    for (const o of [...this.offers.values()]) {
      if (o.repo || o.moved || !o.was) continue;
      const r = known.get(wasKey(o.was)) ?? (isHere(o.was.machine) ? repos.get(o.was.project) : undefined);
      if (r) this.moveOffer(o, r);
    }
    let moved = false;
    for (const [from, r] of known) moved = this.rosters.move(from, r.key) || moved;
    return moved;
  }

  /** An offer from before, keyed by its repository now (the newer of the two stays). */
  moveOffer(o: AcctOffer, r: RepoRec): void {
    const cur = this.offer(o.peerId, r.key);
    this.putOffer({ ...o, moved: true });
    if (cur && cur.at >= o.at) return;
    const { was: _was, moved: _moved, ...rest } = o;
    this.putOffer({ ...rest, repo: r.key, label: r.label });
  }

  // ---- the store (net/mesh/account-sync.ts)

  store(): SyncStore {
    return {
      name: 'team',
      versions: () => {
        const out = new Map<string, string>();
        for (const [key, item] of this.entries()) out.set(key, versionOf(item));
        return out;
      },
      items: (keys) => {
        const all = new Map(this.entries());
        return keys.flatMap((k) => (all.has(k) ? [all.get(k)!] : []));
      },
      take: (items) => this.take(items),
    };
  }

  /** Every item this computer has, by key. */
  private *entries(): Generator<readonly [string, unknown]> {
    for (const l of this.links.values()) yield [`l:${l.id}`, { k: 'l', l: { ...l } }];
    for (const [id, gone] of this.gone) yield [`l:${id}`, { k: 'x', id, gone }];
    for (const o of this.offers.values()) yield [`o:${offerKey(o)}`, { k: 'o', o }];
    // Only rosters of a team-up still on: one left is forgotten here, and a copy of it isn't asked for again.
    const on = new Set(this.live().map(rosterKey));
    for (const key of this.rosters.keys()) {
      if (!on.has(key)) continue;
      for (const m of Object.values(this.rosters.of(key))) yield [`m:${repoTag(key)}|${m.peerId}`, { k: 'm', r: key, m: { ...m } }];
    }
    for (const [p, t] of this.theirs) yield [`t:${p}`, { k: 't', p, prints: [...t.prints], at: t.at }];
    for (const [d, r] of this.devices) yield [`d:${d}`, { k: 'd', d, repos: r.repos.map((x) => ({ ...x })), at: r.at, ...(r.ids?.length ? { ids: [...r.ids] } : {}) }];
  }

  /** Items from another computer of yours: each checked, merged in a total order. */
  take(raw: readonly unknown[]): void {
    let links = false;
    let theirs = false;
    let devices = false;
    const offers: AcctOffer[] = [];
    const roster = new Set<string>();
    const forward: string[] = [];
    const parsed = raw.flatMap((r) => {
      const p = Item.safeParse(r);
      return p.success ? [p.data] : [];
    });
    // Links first: a roster line in the same batch may be of a team-up that comes with it.
    const order = (i: Item): number => (i.k === 'l' || i.k === 'x' ? 0 : 1);
    let on = new Set(this.live().map(rosterKey));
    let first = true;
    for (const item of [...parsed].sort((a, b) => order(a) - order(b))) {
      if (first && order(item) === 1) {
        first = false;
        on = new Set(this.live().map(rosterKey));
      }
      switch (item.k) {
        case 'l': {
          const l = item.l as AcctLink;
          if (this.gone.has(l.id) || !wins(l, this.links.get(l.id))) break;
          this.links.set(l.id, l);
          links = true;
          forward.push(`l:${l.id}`);
          break;
        }
        case 'x': {
          if ((this.gone.get(item.id) ?? -1) >= item.gone) break;
          this.links.delete(item.id);
          this.gone.set(item.id, Math.max(item.gone, this.gone.get(item.id) ?? 0));
          links = true;
          forward.push(`l:${item.id}`);
          break;
        }
        case 'o': {
          const o = item.o as AcctOffer;
          const key = offerKey(o);
          if (!wins(o, this.offers.get(key))) break;
          this.offers.set(key, o);
          offers.push(o);
          forward.push(`o:${key}`);
          break;
        }
        case 'm': {
          // A roster line of a team-up this computer doesn't have (yet): asked for again once it has it.
          if (!on.has(item.r)) break;
          const m = item.m as Member;
          if (this.host.isMine?.(m.peerId)) break;
          if (!memberWins(m, this.rosters.of(item.r)[m.peerId])) break;
          this.rosters.set(item.r, m);
          roster.add(item.r);
          forward.push(`m:${repoTag(item.r)}|${m.peerId}`);
          break;
        }
        case 't': {
          const t: TheirRepos = { prints: item.prints, at: item.at };
          if (!stampWins(t, this.theirs.get(item.p))) break;
          this.theirs.set(item.p, t);
          theirs = true;
          forward.push(`t:${item.p}`);
          break;
        }
        case 'd': {
          const d: DeviceRepos = { repos: item.repos, at: item.at, ...(item.ids?.length ? { ids: item.ids } : {}) };
          if (!stampWins(d, this.devices.get(item.d))) break;
          this.devices.set(item.d, d);
          devices = true;
          forward.push(`d:${item.d}`);
          break;
        }
        default:
      }
    }
    if (!forward.length) return;
    this.trimGone();
    this.save();
    // On to your other computers linked here (each skips what it has).
    this.host.changed(forward);
    // A team-up new here: its roster lines (turned down until now) are compared again.
    if (links) this.host.changed([]);
    this.host.taken({ links, offers, roster: [...roster], theirs, devices });
  }

  private trimGone(): void {
    if (this.gone.size <= MAX_GONE) return;
    const oldest = [...this.gone].sort((a, b) => a[1] - b[1]).slice(0, this.gone.size - MAX_GONE);
    for (const [id] of oldest) this.gone.delete(id);
  }

  save(): void {
    if (!this.host.dir) return;
    try {
      saveTeams(this.host.dir, { links: this.live(), gone: [...this.gone], offers: [...this.offers.values()], devices: Object.fromEntries(this.devices), pins: Object.fromEntries(this.pins) });
    } catch {
      // Best effort: it's in memory, and written again on the next change.
    }
  }
}
