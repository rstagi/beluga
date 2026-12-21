import { EventEmitter } from 'node:events';
import type { MessageSocket, RouteKind } from '../transport.js';
import { type LinkMessage, parseLink } from './wire.js';

/** Why a link was closed (close codes travel in the close frame, see transport.ts). */
export const CLOSE = { duplicate: 4000, notAllowed: 4001, version: 4002, flooding: 4029, quiet: 4008 } as const;

/** Close codes in words, for the log (1006: the connection dropped or a heartbeat went unanswered). */
const CLOSE_WORDS: Readonly<Record<number, string>> = {
  [CLOSE.duplicate]: 'duplicate or not needed',
  [CLOSE.notAllowed]: 'not known',
  [CLOSE.version]: 'different protocol version',
  [CLOSE.flooding]: 'too many messages',
  [CLOSE.quiet]: 'closed',
  1000: 'closed',
  1006: 'dropped',
};

/** Messages per second a link may carry on average, and in a burst. */
const RATE = 300;
const BURST = 1_500;
/** Bytes per second on average, and in a burst (catching up on a group sends a lot at once). */
const BYTE_RATE = 4 * 1024 * 1024;
const BYTE_BURST = 32 * 1024 * 1024;
/**
 * Chat file pieces have their own, larger allowance while you're pulling a file from that Mac
 * (`wantsFiles`): they only come when asked for, a few at a time (core/chat/file-transfer.ts), so
 * they can use the link's speed without starving everything else. Unasked, they count as usual.
 */
const FILE_BYTE_RATE = 64 * 1024 * 1024;
const FILE_BYTE_BURST = 128 * 1024 * 1024;
const FILE_PREFIX = '{"t":"f_data"';
/** Messages dropped for flooding before the link is closed. */
const MAX_DROPS = 3_000;

/** A token bucket: lets bursts through, then holds to an average rate. */
export class Bucket {
  private tokens: number;
  private at = Date.now();

  constructor(
    private readonly rate: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }

  take(cost = 1): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.rate);
    this.at = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

/** A link's state for the black box (MeshLink.health). */
export interface LinkHealth {
  /** Bytes written to it that haven't gone out yet. */
  readonly backlogBytes: number;
  readonly rttMs?: number;
  /** Bytes sent since it was last asked, by frame kind, most first. */
  readonly sent: ReadonlyArray<{ readonly kind: string; readonly bytes: number }>;
}

interface LinkEvents {
  message: [LinkMessage];
  close: [number];
}

/**
 * An authenticated, encrypted connection to one person's Mac: direct, or through another
 * member's Mac (a relay that only sees ciphertext). Rate-limited, and closed when the other
 * side goes quiet (no pong for a while).
 */
export class MeshLink extends EventEmitter<LinkEvents> {
  readonly openedAt = Date.now();
  private readonly bucket = new Bucket(RATE, BURST);
  private readonly bytes = new Bucket(BYTE_RATE, BYTE_BURST);
  private readonly fileBytes = new Bucket(FILE_BYTE_RATE, FILE_BYTE_BURST);
  private drops = 0;
  /** Bytes sent by frame kind since `health()` was last asked. */
  private sent = new Map<string, number>();
  private heard = Date.now();
  private readonly beat: NodeJS.Timeout;
  private closed = false;
  /** How it closed (a CLOSE code, or the socket's), once it has. */
  private closeCode: number | undefined;

  constructor(
    readonly peerId: string,
    private readonly socket: MessageSocket,
    /** You opened this connection (decides which of two simultaneous ones is kept). */
    readonly outgoing: boolean,
    readonly via: 'direct' | 'relay',
    pingMs: number,
    /** Are you pulling a file from them now? (their pieces get the file allowance) */
    private readonly wantsFiles: () => boolean = () => false,
    /** Which of their computers this is: its address on the network (BLG-1482). */
    readonly address = '',
    /** This side is on the account's old address (the door, links.ts). */
    readonly door = false,
  ) {
    super();
    socket.on('message', (text) => this.onText(text));
    socket.on('pong', () => (this.heard = Date.now()));
    socket.on('close', (code) => this.finish(code));
    socket.on('error', () => undefined);
    this.beat = setInterval(() => {
      if (Date.now() - this.heard > pingMs * 3) socket.terminate();
      else socket.ping();
    }, pingMs);
    this.beat.unref();
  }

  /** The endpoint this link is to (links.ts `endpointKey`). */
  get key(): string {
    return `${this.door ? 'd' : 'n'}:${this.address}`;
  }

  get isOpen(): boolean {
    return !this.closed && this.socket.isOpen;
  }

  /** Why it closed, in a few words, for the log (BLG-1491); undefined while open. */
  get closedBecause(): string | undefined {
    if (this.closeCode === undefined) return undefined;
    return CLOSE_WORDS[this.closeCode] ?? `code ${this.closeCode}`;
  }

  /** Which way it goes (LAN, Tailscale, internet), for the log (BLG-1604); undefined when unknown. */
  get route(): RouteKind | undefined {
    return this.socket.route?.();
  }

  /** The transport's error (ETIMEDOUT: nothing got through for 13 s), for the log (BLG-1604). */
  get failure(): string | undefined {
    return this.socket.failure?.();
  }

  send(msg: LinkMessage): void {
    if (!this.isOpen) return;
    const text = JSON.stringify(msg);
    this.sent.set(msg.t, (this.sent.get(msg.t) ?? 0) + text.length);
    this.socket.send(text);
  }

  /** Bytes waiting to go out now (a call's packets through the link are dropped past a limit, BLG-1237). */
  backlogBytes(): number {
    return this.socket.backlog?.().bytes ?? 0;
  }

  /**
   * How the link is doing (BLG-1207): what waits to go out, the round trip, and what was sent since
   * the last time this was asked, by kind of frame (most first). Pongs only say the other side is
   * there: a link whose frames wait behind megabytes still answers them.
   */
  health(): LinkHealth {
    const backlog = this.socket.backlog?.() ?? { bytes: 0 };
    const sent = [...this.sent].sort((a, b) => b[1] - a[1]).map(([kind, bytes]) => ({ kind, bytes }));
    this.sent = new Map();
    return { backlogBytes: backlog.bytes, ...(backlog.rttMs !== undefined ? { rttMs: backlog.rttMs } : {}), sent };
  }

  close(code: number = CLOSE.quiet, reason = ''): void {
    this.socket.close(code, reason);
  }

  terminate(): void {
    this.socket.terminate();
  }

  private onText(text: string): void {
    this.heard = Date.now();
    const piece = text.startsWith(FILE_PREFIX) && this.wantsFiles();
    if (!this.bucket.take() || !(piece ? this.fileBytes : this.bytes).take(text.length)) {
      this.drops += 1;
      if (this.drops > MAX_DROPS) this.close(CLOSE.flooding, 'too many messages');
      return;
    }
    const msg = parseLink(text);
    // A frame that claimed to be a file piece to use that allowance must be one.
    if (msg && (!piece || msg.t === 'f_data')) this.emit('message', msg);
  }

  private finish(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    clearInterval(this.beat);
    this.emit('close', code);
  }
}
