import path from 'node:path';
import { z } from 'zod';
import { type LanGate, type RelayRoute, RelayServer } from '../companion/relay.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { LockPolicy, LockState } from './lock.js';
import type { Admitted } from './members.js';

/**
 * While locked (BLG-1582): three separate checks on every connection, and nothing open beside them.
 *
 * 1. The way in: the factory listens on one port bound to this machine's Tailscale address only
 *    (the tailnet door, a gated RelayServer: the dialer sends the key it dials, then the same Noise
 *    handshake and device certificate as everywhere else). Nothing on the DHT, relay or tunnel.
 * 2. Who Tailscale says it is: each connection's address is asked of Tailscale here (`tailscale
 *    whois --json`): a user's device (not tagged, not shared in), not expired, its login in the
 *    policy's domains. Answers are kept a short while only.
 * 3. That it is this member: the member's Tailscale login is recorded at join; later links must come
 *    from that same login. A certificate used from another login is refused and noted.
 *
 * Gone from the company: a member whose login Tailscale no longer knows is refused at once and
 * removed with the full cleanup (after the policy's graceHours); the admins hear what to change.
 */

/** What Tailscale says about the address of a connection. */
export interface TailnetPeer {
  readonly login?: string;
  readonly tagged: boolean;
  readonly sharedIn: boolean;
  readonly expired: boolean;
  readonly tailnet?: string;
}

/** This machine on the tailnet. */
export interface TailnetSelf {
  readonly name: string;
  readonly ips: readonly string[];
  readonly tailnet?: string;
}

/** Tailscale on this machine, as a port (tests stand it in). */
export interface TailnetPort {
  /** This machine; throws when Tailscale isn't up here. */
  self(): Promise<TailnetSelf>;
  /** Who an address is; undefined: no device of the tailnet. Throws when Tailscale can't be asked. */
  whois(address: string): Promise<TailnetPeer | undefined>;
  /** Every login Tailscale knows now (this machine's peers' users and its own). Throws when it can't be asked. */
  logins(): Promise<ReadonlySet<string>>;
}

// ---------------------------------------------------------------- reading Tailscale

const lower = (s: unknown): string | undefined => (typeof s === 'string' && s ? s.toLowerCase() : undefined);

/** `tailscale whois --json <addr>`: Node (Tags, Sharer, Expired, KeyExpiry), UserProfile (LoginName), CurrentTailnet (Name). */
export function readWhois(json: string, now = Date.now()): TailnetPeer {
  const w = JSON.parse(json) as { Node?: { Tags?: unknown[]; Sharer?: number; Expired?: boolean; KeyExpiry?: string }; UserProfile?: { LoginName?: string }; CurrentTailnet?: { Name?: string } };
  const tags = Array.isArray(w.Node?.Tags) ? w.Node!.Tags! : [];
  const expiry = w.Node?.KeyExpiry ? Date.parse(w.Node.KeyExpiry) : NaN;
  const login = lower(w.UserProfile?.LoginName);
  return {
    ...(login && login.includes('@') && login !== 'tagged-devices' ? { login } : {}),
    tagged: tags.length > 0 || login === 'tagged-devices',
    sharedIn: typeof w.Node?.Sharer === 'number' && w.Node.Sharer !== 0,
    // A zero expiry ("0001-01-01") means none.
    expired: w.Node?.Expired === true || (Number.isFinite(expiry) && expiry > 0 && expiry < now),
    ...(lower(w.CurrentTailnet?.Name) ? { tailnet: lower(w.CurrentTailnet?.Name)! } : {}),
  };
}

/** `tailscale status --json`: this machine's name and addresses, and every user it knows. */
export function readStatus(json: string): { readonly self: TailnetSelf; readonly logins: ReadonlySet<string> } {
  const s = JSON.parse(json) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] }; User?: Record<string, { LoginName?: string }>; CurrentTailnet?: { Name?: string } };
  if (s.BackendState !== 'Running') throw new Error(`Tailscale isn’t connected here (${s.BackendState ?? 'not running'})`);
  const name = (s.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
  const ips = (s.Self?.TailscaleIPs ?? []).filter((ip) => typeof ip === 'string');
  if (!ips.length) throw new Error('Tailscale gave this machine no address');
  const logins = new Set(Object.values(s.User ?? {}).flatMap((u) => (lower(u.LoginName)?.includes('@') ? [lower(u.LoginName)!] : [])));
  return { self: { name, ips, ...(lower(s.CurrentTailnet?.Name) ? { tailnet: lower(s.CurrentTailnet?.Name)! } : {}) }, logins };
}

type Run = (args: readonly string[]) => Promise<{ readonly code: number; readonly out: string; readonly err: string }>;

/** Tailscale through the existing runner (src/daemon/reach/tailscale.ts: its program on each system). */
export function tailscalePort(run: Run, now: () => number = Date.now): TailnetPort {
  const status = async (): Promise<ReturnType<typeof readStatus>> => {
    const r = await run(['status', '--json']);
    if (!r.out.trim()) throw new Error(`Tailscale isn’t running here: ${r.err.trim() || 'no answer'}`);
    return readStatus(r.out);
  };
  return {
    self: async () => (await status()).self,
    logins: async () => (await status()).logins,
    whois: async (address) => {
      const r = await run(['whois', '--json', address]);
      if (r.code !== 0) {
        if (/no match|not found|unknown/i.test(r.err + r.out)) return undefined;
        throw new Error(`tailscale whois: ${(r.err || r.out).trim() || 'no answer'}`);
      }
      return readWhois(r.out, now());
    },
  };
}

/** Whether a login is one the policy lets in: its domain, exactly or a subdomain. */
export function inDomains(login: string, domains: readonly string[]): boolean {
  const at = login.lastIndexOf('@');
  if (at < 1) return false;
  const host = login.slice(at + 1).toLowerCase();
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Check 2: why Tailscale's answer about a peer doesn't let it in, or undefined. */
export function peerRefusal(peer: TailnetPeer | undefined, policy: LockPolicy): string | undefined {
  if (!peer) return 'not a device of this tailnet';
  if (peer.tagged) return 'a tagged device belongs to no one';
  if (peer.sharedIn) return 'a device shared in from another tailnet';
  if (peer.expired) return 'its Tailscale key has expired';
  if (!peer.login) return 'Tailscale gave no login for it';
  if (!inDomains(peer.login, policy.domains)) return `${peer.login} isn’t a login at ${policy.domains.join(', ')}`;
  if (policy.tailnet && peer.tailnet && peer.tailnet !== policy.tailnet.toLowerCase()) return `another tailnet (${peer.tailnet})`;
  return undefined;
}

// ---------------------------------------------------------------- members' logins

const LoginsFile = z.object({ v: z.literal(1), logins: z.record(z.string(), z.object({ login: z.string().max(320), at: z.number() }).strict()), gone: z.record(z.string(), z.number()).default({}) });
type LoginsFile = z.infer<typeof LoginsFile>;

/** Each member's Tailscale login, recorded at join (tailnet-logins.json in the factory's folder). */
export class MemberLogins {
  private state: LoginsFile;
  constructor(private readonly file: string) {
    const parsed = LoginsFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, logins: {}, gone: {} };
  }
  get(peerId: string): string | undefined {
    return this.state.logins[peerId]?.login;
  }
  all(): ReadonlyArray<readonly [string, string]> {
    return Object.entries(this.state.logins).map(([peer, r]) => [peer, r.login] as const);
  }
  set(peerId: string, login: string, at: number): void {
    this.state = { ...this.state, logins: { ...this.state.logins, [peerId]: { login: login.toLowerCase(), at } } };
    this.save();
  }
  forget(peerId: string): void {
    const { [peerId]: _, ...logins } = this.state.logins;
    const { [peerId]: __, ...gone } = this.state.gone;
    this.state = { ...this.state, logins, gone };
    this.save();
  }
  /** When a member's login was first found gone (graceHours counts from there). */
  goneSince(peerId: string): number | undefined {
    return this.state.gone[peerId];
  }
  markGone(peerId: string, at: number | undefined): void {
    const { [peerId]: _, ...rest } = this.state.gone;
    this.state = { ...this.state, gone: at === undefined ? rest : { ...rest, [peerId]: at } };
    this.save();
  }
  private save(): void {
    writeJson(this.file, this.state);
  }
}

// ---------------------------------------------------------------- the door

/** The port the tailnet door listens on, on the Tailscale address only. */
export const TAILNET_PORT = 7643;
const CACHE_MS = 30_000;
/** Members' logins are looked up this often (links that stay open are cut when theirs is gone). */
export const RECHECK_MS = 3 * 60_000;

export const TAILSCALE_DOWN = 'Tailscale isn’t running on the factory: while it is locked, nobody gets in until it is back.';
export const WEB_OFF_TAILNET = 'This factory is locked to its company’s Tailscale: browsers come in only over the tailnet (`beluga web --tailscale`). Its administrator set that at the device.';
export const HELD_BY_LOCK = 'Off while the factory is locked to the company’s Tailscale: its administrator set that at the device.';

export interface LockDoorOptions {
  readonly lock: () => LockState;
  readonly tailnet: TailnetPort;
  readonly logins: MemberLogins;
  /** A member (or a phone of theirs) by a link key. */
  readonly member: (linkHex: string) => Admitted | undefined;
  readonly liveMembers: () => readonly { readonly peerId: string; readonly name: string }[];
  /** Remove a member with the full cleanup (FactoryHere.remove as the factory itself). */
  readonly remove: (peerId: string) => void;
  /** Cut a member's links now. */
  readonly cutOff: (peerId: string) => void;
  /** One notice to the admins. */
  readonly tellAdmins: (title: string, body: string) => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

export const GONE_NOTICE = (name: string, login: string): string =>
  `${name} (${login}) is no longer in the company’s Tailscale, so they were removed from the factory with the usual cleanup. They could read what the factory holds: change its own API keys, the projects’ variables, the Slack tokens and the factory’s GitHub sign-in.`;

/** The three checks, and the sweep for logins that are gone. */
export class LockDoor {
  private readonly cache = new Map<string, { at: number; answer: TailnetPeer | undefined }>();
  private server?: RelayServer;
  private listening?: { readonly host: string; readonly port: number; readonly name: string };
  private readonly routes = new Map<string, RelayRoute>();
  private sweepTimer?: ReturnType<typeof setInterval>;
  private up = true;

  constructor(private readonly opts: LockDoorOptions) {}

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Whether the factory obeys a lock now (locked, or closed by a lock file it can't read). */
  get locked(): boolean {
    return this.opts.lock().kind !== 'none';
  }

  /** Where members dial while locked (`name:port`), once the door listens. */
  get address(): string | undefined {
    return this.listening ? `${this.listening.name}:${this.listening.port}` : undefined;
  }

  /** Whether Tailscale answered last time it was asked. */
  get tailscaleUp(): boolean {
    return this.up;
  }

  private policy(): LockPolicy | undefined {
    const s = this.opts.lock();
    return s.kind === 'locked' ? s.policy : undefined;
  }

  /** Check 2 for one address. */
  async vet(address: string): Promise<{ readonly ok: true; readonly login: string } | { readonly ok: false; readonly why: string }> {
    const policy = this.policy();
    if (!policy) return { ok: false, why: this.opts.lock().kind === 'closed' ? 'the lock file can’t be read' : 'not locked' };
    const addr = address.replace(/^::ffff:/, '');
    let peer: TailnetPeer | undefined;
    const hit = this.cache.get(addr);
    if (hit && this.now - hit.at < CACHE_MS) peer = hit.answer;
    else {
      try {
        peer = await this.opts.tailnet.whois(addr);
        this.up = true;
      } catch (err) {
        this.up = false;
        return { ok: false, why: `Tailscale can’t be asked (${err instanceof Error ? err.message : String(err)})` };
      }
      this.cache.set(addr, { at: this.now, answer: peer });
    }
    const why = peerRefusal(peer, policy);
    return why ? { ok: false, why } : { ok: true, login: peer!.login! };
  }

  /** Check 3: this key, if a member's, must come from that member's own login. */
  check(remote: Buffer, login: string): string | undefined {
    const admitted = this.opts.member(remote.toString('hex'));
    if (!admitted) return undefined; // not a member: the route's own firewall (or an invite's proof) decides
    const peer = admitted.member.peerId;
    if (this.gone(peer)) return 'Your Tailscale login is no longer in the company’s tailnet.';
    const kept = this.opts.logins.get(peer);
    if (!kept) {
      // A member from before the lock: their first link over the tailnet records their login, and the admins hear.
      this.opts.logins.set(peer, login, this.now);
      this.opts.tellAdmins('A member’s Tailscale login was recorded', `${admitted.member.name} first came in over the tailnet as ${login}. From now on only that login reaches the factory as them.`);
      return undefined;
    }
    if (kept !== login.toLowerCase()) {
      this.opts.log?.(`factory lock: ${admitted.member.name}’s certificate came from ${login}, not their own ${kept}: refused`);
      return 'That device is a member’s, but this Tailscale login isn’t theirs.';
    }
    return undefined;
  }

  /** At join over the tailnet: the joiner's login, recorded with them. */
  joined(peerId: string, login: string | undefined): string | undefined {
    if (!this.locked) return undefined;
    if (!login) return 'While the factory is locked, join over the company’s Tailscale.';
    this.opts.logins.set(peerId, login, this.now);
    return undefined;
  }

  /** A link that stays open: asked again; false when it must be closed now. */
  async stillIn(address: string, peerId: string): Promise<boolean> {
    this.cache.delete(address.replace(/^::ffff:/, ''));
    const v = await this.vet(address);
    return v.ok && (this.opts.logins.get(peerId) ?? v.login) === v.login;
  }

  /**
   * Gone from the company: each member whose recorded login Tailscale no longer knows is refused at
   * once, then removed with the cleanup once the grace has passed. Tailscale not answering removes nobody.
   */
  async sweep(): Promise<readonly string[]> {
    const policy = this.policy();
    if (!policy) return [];
    let known: ReadonlySet<string>;
    try {
      known = await this.opts.tailnet.logins();
      this.up = true;
    } catch (err) {
      this.up = false;
      this.opts.log?.(`factory lock: ${TAILSCALE_DOWN} (${err instanceof Error ? err.message : String(err)})`);
      return [];
    }
    const removed: string[] = [];
    const live = new Map(this.opts.liveMembers().map((m) => [m.peerId, m.name]));
    for (const [peer, login] of this.opts.logins.all()) {
      const name = live.get(peer);
      if (name === undefined) {
        this.opts.logins.forget(peer);
        continue;
      }
      if (known.has(login) && inDomains(login, policy.domains)) {
        if (this.opts.logins.goneSince(peer) !== undefined) this.opts.logins.markGone(peer, undefined);
        continue;
      }
      const since = this.opts.logins.goneSince(peer) ?? this.now;
      if (this.opts.logins.goneSince(peer) === undefined) {
        this.opts.logins.markGone(peer, since);
        this.opts.cutOff(peer);
      }
      if (this.now - since < policy.graceHours * 3_600_000) continue;
      try {
        this.opts.remove(peer);
      } catch (err) {
        // The last admin can't be removed: they stay refused, and that is said.
        this.opts.log?.(`factory lock: ${name} is gone from Tailscale but couldn’t be removed: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      this.opts.logins.forget(peer);
      this.opts.tellAdmins(`${name} left the company’s Tailscale`, GONE_NOTICE(name, login));
      this.opts.log?.(`factory lock: ${name} (${login}) is gone from Tailscale: removed`);
      removed.push(peer);
    }
    return removed;
  }

  /** Whether a member is refused now because their login is gone (before the grace ends too). */
  gone(peerId: string): boolean {
    return this.locked && this.opts.logins.goneSince(peerId) !== undefined;
  }

  // ---- the listener

  /** Routes the door answers at (the companion key, each open invite's keys). */
  add(route: RelayRoute): void {
    this.routes.set(route.keyPair.publicKey.toString('hex'), route);
    this.server?.add(route);
  }

  remove(publicKey: Buffer): void {
    this.routes.delete(publicKey.toString('hex'));
    this.server?.remove(publicKey);
  }

  /** Listen on this machine's Tailscale address while locked; stop when not. Never anywhere else. */
  async sync(port = TAILNET_PORT): Promise<void> {
    if (!this.locked) return this.close();
    if (this.server) return;
    let self: TailnetSelf;
    try {
      self = await this.opts.tailnet.self();
      this.up = true;
    } catch (err) {
      this.up = false;
      this.opts.log?.(`factory lock: ${TAILSCALE_DOWN} (${err instanceof Error ? err.message : String(err)})`);
      return;
    }
    const host = self.ips.find((ip) => /^100\./.test(ip)) ?? self.ips[0]!;
    const gate: LanGate = { vet: (a) => this.vet(a), check: (k, l) => this.check(k, l) };
    const server = new RelayServer(this.opts.log, gate);
    for (const r of this.routes.values()) server.add(r);
    try {
      const at = await server.listenLan(host, port);
      this.server = server;
      this.listening = { host, port: at, name: self.name || host };
      this.opts.log?.(`factory lock: members come in at ${this.address} (Tailscale only)`);
    } catch (err) {
      await server.close().catch(() => undefined);
      this.opts.log?.(`factory lock: couldn’t listen on ${host}:${port}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Every few minutes: logins gone are cut off, and the door follows the lock and Tailscale. */
  start(): void {
    this.sweepTimer = setInterval(() => void this.sweep().then(() => this.sync()), RECHECK_MS);
    this.sweepTimer.unref?.();
  }

  async close(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    this.listening = undefined;
    await s?.close();
  }

  async stop(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    await this.close();
  }
}

export const memberLoginsFile = (dir: string): string => path.join(dir, 'tailnet-logins.json');
