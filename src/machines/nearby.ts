import { randomBytes, randomInt } from 'node:crypto';
import type { Answer } from 'dns-packet';
import makeMdns from 'multicast-dns';
import { FINGERPRINT_EMOJI, parseComputerTicket } from '../companion/device-crypto.js';
import type { MachinePlatform } from './machines.js';

/**
 * Your devices find a new one on the same network by themselves (BLG-1398). The welcome's I Already Use
 * Beluga opens a pairing that asks for Allow on the new device too, and while it is open this announces
 * it over mDNS (`_beluga-pair._tcp.local`): an id, the device's name and platform, and its pairing link.
 * A signed-in app that browses (Settings and its nearby card ask every few seconds) offers to add it.
 *
 * The link is the pairing's secret, so anyone on the network can dial it. That is safe only because
 * both sides must say yes: the new device's Allow (join.ts `confirm`) and the app's Join, after the
 * app's user picks the four pictures the new device shows out of three choices (`pictureChoices`).
 */

export const SERVICE = '_beluga-pair._tcp.local';
/** How often an open pairing says it is here, unasked. */
const ANNOUNCE_MS = 3_000;
/** How often a browsing app asks who is here (an open pairing says so every few seconds unasked, too). */
const QUERY_MS = 15_000;
/** An offer not heard for this long is gone. */
const FRESH_MS = 10_000;
/** Browsing stops when nothing asked for the list for this long. */
const IDLE_MS = 30_000;
const MAX_NAME = 64;
const PLATFORMS: readonly MachinePlatform[] = ['macos', 'linux', 'windows'];

export interface NearbyAnnouncement {
  readonly id: string;
  readonly name: string;
  readonly platform: MachinePlatform;
  readonly link: string;
}

/** A device nearby that waits to join, as the app lists it (no link: that stays in the daemon). */
export interface NearbyView {
  readonly id: string;
  readonly name: string;
  readonly platform: MachinePlatform;
}

interface Heard extends NearbyAnnouncement {
  readonly seenAt: number;
}

/** What Nearby needs of multicast-dns (tests pass a bus of their own). */
export interface MdnsLike {
  on(event: 'query', fn: (q: { questions: ReadonlyArray<{ name: string; type: string }> }) => void): unknown;
  on(event: 'response', fn: (r: { answers: readonly Answer[]; additionals?: readonly Answer[] }) => void): unknown;
  on(event: 'error' | 'warning', fn: (err: Error) => void): unknown;
  query(q: { questions: Array<{ name: string; type: 'PTR' }> }): void;
  respond(r: { answers: Answer[] }): void;
  destroy(): void;
}

export const newNearbyId = (): string => randomBytes(6).toString('hex');

/** The records that say a pairing is here: a PTR to it, and a TXT with what it is. */
export function announcementRecords(a: NearbyAnnouncement): Answer[] {
  const instance = `${a.id}.${SERVICE}`;
  return [
    { name: SERVICE, type: 'PTR', ttl: 10, data: instance },
    { name: instance, type: 'TXT', ttl: 10, data: ['v=1', `n=${a.name.slice(0, MAX_NAME)}`, `p=${a.platform}`, `l=${a.link}`] },
  ];
}

const cleanName = (raw: string): string =>
  raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, MAX_NAME);

/** The pairings a response says are here, checked: anything else on the network is ignored. */
export function announcementsIn(answers: readonly Answer[]): NearbyAnnouncement[] {
  const out: NearbyAnnouncement[] = [];
  for (const a of answers) {
    if (a.type !== 'TXT' || !a.name.endsWith(`.${SERVICE}`)) continue;
    const id = a.name.slice(0, -SERVICE.length - 1);
    if (!/^[0-9a-f]{12}$/.test(id)) continue;
    const parts = (Array.isArray(a.data) ? a.data : [a.data]).map((d) => (typeof d === 'string' ? d : Buffer.from(d).toString('utf8')));
    const field = (k: string): string | undefined => parts.find((p) => p.startsWith(`${k}=`))?.slice(k.length + 1);
    const name = cleanName(field('n') ?? '');
    const platform = field('p') as MachinePlatform | undefined;
    const link = field('l') ?? '';
    if (field('v') !== '1' || !name || !platform || !PLATFORMS.includes(platform)) continue;
    if (link.length > 400 || parseComputerTicket(link)?.via !== 'link') continue;
    out.push({ id, name, platform, link });
  }
  return out;
}

/**
 * The four pictures the new device shows, among two made-up sets, in a random order: the app's user
 * picks the one on the new device's screen, so a device they can't see can't be added by a blind Join.
 */
export function pictureChoices(real: string, count = 3, pick: (n: number) => number = randomInt): string[] {
  const size = real.split(' ').length;
  const made = new Set<string>([real]);
  while (made.size < count) made.add(Array.from({ length: size }, () => FINGERPRINT_EMOJI[pick(FINGERPRINT_EMOJI.length)]!).join(' '));
  const all = [...made];
  for (let i = all.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all;
}

export interface NearbyOptions {
  readonly mdns?: () => MdnsLike;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

/** One mDNS socket for both: announcing this install's open pairing, and browsing for others'. */
export class Nearby {
  private mdns?: MdnsLike;
  private own?: NearbyAnnouncement;
  private readonly heard = new Map<string, Heard>();
  private announceTimer?: NodeJS.Timeout;
  private queryTimer?: NodeJS.Timeout;
  private browsedAt = 0;

  constructor(private readonly opts: NearbyOptions = {}) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private socket(): MdnsLike | undefined {
    if (this.mdns) return this.mdns;
    try {
      const m = this.opts.mdns?.() ?? (makeMdns() as unknown as MdnsLike);
      m.on('error', (err) => {
        this.opts.log?.(`machines: nearby discovery stopped: ${err.message}`);
        clearInterval(this.queryTimer);
        this.queryTimer = undefined;
        this.drop();
      });
      m.on('warning', () => undefined);
      m.on('query', (q) => {
        if (this.own && q.questions.some((x) => x.name === SERVICE && (x.type === 'PTR' || x.type === 'ANY'))) this.say();
      });
      m.on('response', (r) => {
        const at = this.now();
        for (const a of announcementsIn([...r.answers, ...(r.additionals ?? [])])) {
          if (a.id !== this.own?.id) this.heard.set(a.id, { ...a, seenAt: at });
        }
      });
      this.mdns = m;
      return m;
    } catch (err) {
      this.opts.log?.(`machines: nearby discovery can't start: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  private say(): void {
    if (this.own) this.mdns?.respond({ answers: announcementRecords(this.own) });
  }

  private ask(): void {
    this.mdns?.query({ questions: [{ name: SERVICE, type: 'PTR' }] });
  }

  /** Say this install's pairing is here (none: stop saying it). */
  announce(a: NearbyAnnouncement | undefined): void {
    clearInterval(this.announceTimer);
    this.announceTimer = undefined;
    this.own = a;
    if (!a) return this.idle();
    if (!this.socket()) return;
    this.say();
    this.announceTimer = setInterval(() => this.say(), ANNOUNCE_MS);
    this.announceTimer.unref();
  }

  /** The pairings nearby now; asking keeps browsing on for a while. */
  list(): NearbyView[] {
    this.browsedAt = this.now();
    if (!this.queryTimer && this.socket()) {
      this.ask();
      this.queryTimer = setInterval(() => {
        if (this.now() - this.browsedAt > IDLE_MS) return this.stopBrowsing();
        this.ask();
      }, QUERY_MS);
      this.queryTimer.unref();
    }
    const at = this.now();
    for (const [id, h] of this.heard) if (at - h.seenAt > FRESH_MS) this.heard.delete(id);
    return [...this.heard.values()].map(({ id, name, platform }) => ({ id, name, platform }));
  }

  /** The pairing link of one listed now. */
  linkOf(id: string): string | undefined {
    const h = this.heard.get(id);
    return h && this.now() - h.seenAt <= FRESH_MS ? h.link : undefined;
  }

  private stopBrowsing(): void {
    clearInterval(this.queryTimer);
    this.queryTimer = undefined;
    this.heard.clear();
    this.idle();
  }

  /** Neither announcing nor browsing: let the socket go. */
  private idle(): void {
    if (!this.own && !this.queryTimer) this.drop();
  }

  private drop(): void {
    const m = this.mdns;
    this.mdns = undefined;
    try {
      m?.destroy();
    } catch {
      // already closed
    }
  }

  stop(): void {
    clearInterval(this.announceTimer);
    clearInterval(this.queryTimer);
    this.announceTimer = undefined;
    this.queryTimer = undefined;
    this.own = undefined;
    this.heard.clear();
    this.drop();
  }
}
