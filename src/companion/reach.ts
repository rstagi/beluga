import os from 'node:os';
import type DHT from 'hyperdht';
import type { KeyPair } from 'hyperdht';
import { openTunnel, waitUntilReachable } from '../net/tunnel.js';
import type { RelayRecord } from './protocol.js';
import { RelayServer } from './relay.js';

/**
 * How phones find this Mac when a direct connection can't be made (docs/companion.md, "Any
 * network"): the relay server (relay.ts) behind a Cloudflare quick tunnel, and the Mac's signed
 * record on the DHT naming the tunnel's current URL (it changes whenever cloudflared restarts).
 * The relay server runs while the companion host's node does; the tunnel opens only while something
 * uses it (a phone paired, a pairing open, another computer of yours: `wanted`, #891).
 *
 * The record also names this Mac's private IPv4 addresses and its LAN port (1.68), so a phone on
 * the same network dials them directly (dial.ts, the LAN way). The Mac changes networks often:
 * the addresses are checked every few seconds and the record is put again when they change.
 */

/** Makes the relay public: cloudflared's quick tunnel, none, or (tests) a function. */
export type RelayTunnel = 'cloudflared' | 'off' | ((localPort: number) => Promise<{ url: string; close(): void }>);

/** How often the DHT record is put again (records fade from the DHT after a while). */
const REPUBLISH_MS = 10 * 60_000;
/** A tunnel that died is opened again after this long (one whose name Cloudflare dropped: at once, it's known dead). */
const RETRY_MS = 30_000;
const RETRY_DEAD_MS = 2_000;
/** Failures in a row wait longer each time, up to this (#891: a cloudflared that can't start retried every 30 s). */
const RETRY_MAX_MS = 10 * 60_000;

/** How long to wait before the next try after `failures` failures in a row: 30 s, 1 min, 2 min, … 10 min. */
export const retryDelay = (failures: number): number => Math.min(RETRY_MS * 2 ** Math.max(0, failures - 1), RETRY_MAX_MS);
/** How often the private addresses are checked (a new Wi-Fi, a hotspot). */
const LAN_CHECK_MS = 5_000;
/** At most this many addresses in the record (its size is capped on the DHT). */
const LAN_MAX = 4;
/** RFC 1918: the addresses a phone on the same network can dial. */
const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** How the relay is, for Settings › Phone: ready (its URL answers), starting (or restarting), off (not used here). */
export type RelayState = 'ready' | 'starting' | 'off';

export interface ReachOptions {
  readonly tunnel: RelayTunnel;
  /** The relay's URL changed (it's in pairing links and welcomes). */
  readonly onChange: () => void;
  readonly log?: (line: string) => void;
  /** The phones this key's record names (its link keys' first 16 hex), or undefined: none named (a pairing's key). */
  readonly phones?: (publicKey: Buffer) => readonly string[] | undefined;
  /** The LAN way: off (the default), on (this Mac's private IPv4 addresses), or the addresses to name (tests: loopback, bound there too). */
  readonly lan?: boolean | (() => readonly string[]);
  /**
   * Whether anything uses the tunnel now (a phone, a pairing, another computer of yours; #891).
   * False: no tunnel opens (cloudflared isn't even downloaded), the relay server and the LAN way
   * still run. Asked again at `refresh()`. Unset: always.
   */
  readonly wanted?: () => boolean;
}

export class Reach {
  readonly server: RelayServer;
  private url?: string;
  private tunnel?: { close(): void };
  private running = false;
  private retry?: NodeJS.Timeout;
  private republish?: NodeJS.Timeout;
  private publishing?: { node: DHT; keyPairs: () => readonly KeyPair[] };
  private seq = 0;
  private lanCheck?: NodeJS.Timeout;
  /** The LAN addresses the last record named (`host:port`). */
  private lanNamed: readonly string[] = [];
  /** A tunnel being opened now (cloudflared starting, its name resolving). */
  private opening = false;
  /** Tries in a row that failed: each waits longer before the next. */
  private failures = 0;

  constructor(private readonly opts: ReachOptions) {
    this.server = new RelayServer(opts.log);
  }

  /** The relay's base URL (`wss://….trycloudflare.com/companion`), once its tunnel answers. */
  relayUrl(): string | undefined {
    return this.url;
  }

  state(): RelayState {
    if (!this.tunnelWanted()) return 'off';
    return this.url ? 'ready' : 'starting';
  }

  /** Whether a tunnel should be open now: running, a tunnel kind set, and something using it. */
  private tunnelWanted(): boolean {
    return this.running && this.opts.tunnel !== 'off' && (this.opts.wanted?.() ?? true);
  }

  /** What uses the tunnel changed (a phone paired or went, a pairing opened): open or close it. */
  refresh(): void {
    if (!this.running) return;
    if (this.tunnelWanted()) {
      if (this.tunnel || this.opening || this.retry) return;
      this.failures = 0;
      void this.openTunnel();
      return;
    }
    clearTimeout(this.retry);
    this.retry = undefined;
    if (!this.tunnel && !this.url) return;
    this.tunnel?.close();
    this.tunnel = undefined;
    this.url = undefined;
    this.opts.onChange();
    void this.publish();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.opts.onChange();
    await this.server.listen();
    await this.startLan();
    void this.openTunnel();
  }

  /** The private addresses with the LAN port, as the record names them (`host:port`). */
  lanAddresses(): readonly string[] {
    const port = this.server.lanPort;
    const lan = this.opts.lan;
    if (!port || !lan) return [];
    const hosts = typeof lan === 'function' ? lan() : privateV4();
    return hosts.slice(0, LAN_MAX).map((h) => `${h}:${port}`);
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    clearInterval(this.republish);
    clearInterval(this.lanCheck);
    this.publishing = undefined;
    this.tunnel?.close();
    this.tunnel = undefined;
    const had = this.url;
    this.url = undefined;
    await this.server.close();
    if (had) this.opts.onChange();
  }

  /** Keep the record of where this Mac's relay is on the DHT, under each of these key pairs. */
  publishOn(node: DHT, keyPairs: () => readonly KeyPair[]): void {
    this.publishing = { node, keyPairs };
    clearInterval(this.republish);
    this.republish = setInterval(() => void this.publish(), REPUBLISH_MS);
    this.republish.unref();
    void this.publish();
  }

  /** Put the record now (the relay changed, a pairing opened). */
  async publish(): Promise<void> {
    const p = this.publishing;
    if (!p || !this.running) return;
    this.lanNamed = this.lanAddresses();
    const record: RelayRecord = { v: 1, at: Date.now(), ...(this.url ? { relay: this.url } : {}), ...(this.lanNamed.length ? { lan: [...this.lanNamed] } : {}) };
    // Each put must outnumber the last one stored: seconds since the epoch, and never the same twice
    // (a put in the same second as the last would be refused, and the older record would stay).
    const seq = Math.max(Math.floor(Date.now() / 1000), this.seq + 1);
    this.seq = seq;
    const valueFor = (kp: KeyPair): Buffer => {
      const phones = this.opts.phones?.(kp.publicKey);
      return Buffer.from(JSON.stringify(phones ? { ...record, phones: phones.slice(0, 8) } : record));
    };
    await Promise.all(p.keyPairs().map((kp) => p.node.mutablePut(kp, valueFor(kp), { seq }).catch((err: unknown) => this.opts.log?.(`companion: relay record not stored: ${String(err)}`))));
  }

  /** The LAN port (on loopback when tests name the addresses), and the check that puts the record again when the addresses change. */
  private async startLan(): Promise<void> {
    const lan = this.opts.lan;
    if (!lan) return;
    try {
      await this.server.listenLan(typeof lan === 'function' ? '127.0.0.1' : '0.0.0.0');
    } catch (err) {
      return this.opts.log?.(`companion: no LAN port: ${err instanceof Error ? err.message : String(err)}`);
    }
    clearInterval(this.lanCheck);
    this.lanCheck = setInterval(() => {
      if (this.lanAddresses().join() !== this.lanNamed.join()) void this.publish();
    }, LAN_CHECK_MS);
    this.lanCheck.unref();
  }

  private async openTunnel(): Promise<void> {
    const kind = this.opts.tunnel;
    this.retry = undefined;
    if (kind === 'off' || !this.tunnelWanted() || this.opening) return;
    this.opening = true;
    try {
      let url: string;
      if (typeof kind === 'function') {
        const t = await kind(this.server.localPort);
        this.tunnel = t;
        url = t.url;
      } else {
        const t = await openTunnel('cloudflared', this.server.localPort, {
          onDied: (reason) => {
            this.opts.log?.(`companion: relay tunnel stopped: ${reason}`);
            this.lost(/stopped answering/.test(reason) ? RETRY_DEAD_MS : RETRY_MS);
          },
        });
        if (!t) return;
        this.tunnel = t;
        // A fresh quick-tunnel name takes a moment to resolve: hand it out once it answers.
        if (!(await waitUntilReachable(t.publicUrl, 90_000))) throw new Error('the tunnel never answered');
        url = `${t.publicUrl.replace(/^http/, 'ws')}/companion`;
      }
      if (!this.tunnelWanted()) {
        this.tunnel?.close();
        this.tunnel = undefined;
        return;
      }
      this.url = url;
      this.failures = 0;
      this.opts.onChange();
      void this.publish();
    } catch (err) {
      this.opts.log?.(`companion: no relay: ${err instanceof Error ? err.message : String(err)}`);
      this.failures++;
      this.lost(retryDelay(this.failures));
    } finally {
      this.opening = false;
    }
  }

  private lost(after = RETRY_MS): void {
    this.tunnel?.close();
    this.tunnel = undefined;
    if (this.url) {
      this.url = undefined;
      this.opts.onChange();
      void this.publish();
    }
    if (!this.tunnelWanted()) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.openTunnel(), after);
    this.retry.unref();
  }
}

/** This Mac's private IPv4 addresses now (Wi-Fi, Ethernet, a phone's hotspot), never loopback. */
function privateV4(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && PRIVATE_V4.test(a.address)) out.push(a.address);
  return [...new Set(out)];
}
