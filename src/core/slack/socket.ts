import WebSocket from 'ws';
import { z } from 'zod';
import { type ComputerKind, keepListening, retryWait, standbyWait } from './listen-policy.js';

/**
 * One Socket Mode connection to a team's Slack app (docs/slack.md, Listeners): opened with the
 * app-level token, each event acknowledged at once (by envelope id) and then handed on. Slack's
 * `hello` says how many connections the app has: with too many this one closes and stands by,
 * looking again later (listen-policy.ts). Slack's `disconnect` (a refresh) opens a new one; a
 * connection that goes quiet is replaced.
 */

export type SocketState = 'connecting' | 'listening' | 'standby' | 'error';

const Envelope = z
  .object({
    type: z.string(),
    envelope_id: z.string().optional(),
    payload: z.unknown().optional(),
    num_connections: z.number().int().optional(),
    reason: z.string().optional(),
  })
  .passthrough();

/** What a socket needs (a fake in tests). */
export interface SocketLike {
  on(event: 'open' | 'close' | 'ping' | 'pong', fn: () => void): unknown;
  on(event: 'message', fn: (data: WebSocket.RawData) => void): unknown;
  on(event: 'error', fn: (e: Error) => void): unknown;
  send(data: string): void;
  close(): void;
  terminate?(): void;
}

export interface SlackSocketDeps {
  /** A fresh Socket Mode address (apps.connections.open with the app token). */
  readonly open: () => Promise<string>;
  /** An `events_api` payload, already acknowledged. */
  readonly onEvent: (payload: unknown) => void;
  /** An `interactive` payload (a click on one of the bot's buttons), already acknowledged. */
  readonly onAction?: (payload: unknown) => void;
  readonly onState: (state: SocketState, info: { readonly listeners?: number; readonly error?: string }) => void;
  /** Listeners the team keeps. */
  readonly wanted: () => number;
  readonly kind: () => ComputerKind;
  readonly connect?: (url: string) => SocketLike;
  readonly random?: () => number;
}

/** A connection that hears nothing (not even Slack's pings) for this long is replaced. */
const QUIET_MS = 3 * 60_000;
/** An error that means the tokens are wrong: no point trying again soon. */
const FATAL = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'missing_scope']);

export class SlackSocket {
  private socket?: SocketLike;
  private timer?: NodeJS.Timeout;
  private quiet?: NodeJS.Timeout;
  private failures = 0;
  private stopped = true;
  private listeners?: number;

  constructor(private readonly deps: SlackSocketDeps) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.drop();
  }

  /** Look again now (a listener of the team went, or the count wanted changed). */
  nudge(): void {
    if (this.stopped || this.socket) return;
    this.clearTimers();
    void this.connect();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.deps.onState('connecting', {});
    let url: string;
    try {
      url = await this.deps.open();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      this.fail(e instanceof Error ? e.message : String(e), FATAL.has(code));
      return;
    }
    if (this.stopped) return;
    const socket = (this.deps.connect ?? ((u: string) => new WebSocket(u, { handshakeTimeout: 15_000 })))(url);
    this.socket = socket;
    this.heard();
    socket.on('message', (data) => {
      this.heard();
      this.onMessage(socket, data.toString());
    });
    socket.on('ping', () => this.heard());
    socket.on('pong', () => this.heard());
    socket.on('error', () => undefined);
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      if (this.quiet) clearTimeout(this.quiet);
      if (!this.stopped && !this.timer) this.fail('The connection to Slack closed', false);
    });
  }

  private onMessage(socket: SocketLike, text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const env = Envelope.safeParse(raw);
    if (!env.success) return;
    const m = env.data;
    // Acknowledge first: Slack sends again what isn't acknowledged in a few seconds.
    if (m.envelope_id) socket.send(JSON.stringify({ envelope_id: m.envelope_id }));
    if (m.type === 'hello') {
      this.failures = 0;
      this.listeners = m.num_connections;
      if (keepListening(m.num_connections, this.deps.wanted())) {
        this.deps.onState('listening', { ...(m.num_connections !== undefined ? { listeners: m.num_connections } : {}) });
      } else {
        this.standBy();
      }
      return;
    }
    if (m.type === 'disconnect') {
      if (m.reason === 'link_disabled') {
        this.drop();
        this.fail('Socket Mode was turned off in the Slack app', true);
        return;
      }
      // A refresh (or its warning): a new connection, then this one goes.
      if (m.reason === 'refresh_requested' || m.reason === 'warning') this.replace();
      return;
    }
    if (m.type === 'events_api' && m.payload !== undefined) this.deps.onEvent(m.payload);
    if (m.type === 'interactive' && m.payload !== undefined) this.deps.onAction?.(m.payload);
  }

  /** Too many listeners: close this one and look again later. */
  private standBy(): void {
    this.drop();
    this.deps.onState('standby', { ...(this.listeners !== undefined ? { listeners: this.listeners - 1 } : {}) });
    this.schedule(standbyWait(this.deps.kind(), this.deps.random));
  }

  private replace(): void {
    this.drop();
    this.clearTimers();
    void this.connect();
  }

  private fail(error: string, fatal: boolean): void {
    this.failures++;
    this.deps.onState('error', { error });
    // A wrong token is tried again rarely (it may be fixed in Slack); anything else sooner, then less often.
    this.schedule(fatal ? 30 * 60_000 : retryWait(this.failures, this.deps.random));
  }

  private schedule(ms: number): void {
    this.clearTimers();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.connect();
    }, ms);
    this.timer.unref?.();
  }

  private heard(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.socket) this.replace();
    }, QUIET_MS);
    this.quiet.unref?.();
  }

  private drop(): void {
    const s = this.socket;
    this.socket = undefined;
    if (this.quiet) clearTimeout(this.quiet);
    if (!s) return;
    try {
      s.close();
    } catch {
      s.terminate?.();
    }
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
