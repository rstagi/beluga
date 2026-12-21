/// <reference path="../net/mesh/modules.d.ts" />
import { type IncomingMessage, type Server as HttpServer, createServer } from 'node:http';
import { type AddressInfo, type Server as TcpServer, type Socket, createServer as createTcpServer } from 'node:net';
import type { KeyPair, NoiseSocket } from 'hyperdht';
import { type WebSocket, WebSocketServer } from 'ws';
import type { Duplex } from 'node:stream';
import { fromStream } from '../net/transport.js';
import { LAN_KEY_BYTES, type MessagePipe, type NoiseStream, noiseResponder, socketPipe } from './dial.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * The relay's Mac end (docs/companion.md, "Any network"). A small HTTP server on 127.0.0.1 takes
 * WebSockets at `/companion/<key>`; Cloudflare's quick tunnel (cloudflared, as rooms use) puts it
 * on the internet as `wss://<name>.trycloudflare.com/companion`. Inside each socket runs the same
 * Noise handshake as over hyperdht, with this Mac as the responder holding the key the phone
 * dialed (the companion key, or an open pairing's), so Cloudflare carries only ciphertext and
 * both keys stay pinned. What comes out goes to the same handlers, behind the same firewall.
 *
 * The LAN way (1.68) answers here too: a TCP port on every interface, where a phone on the same
 * network sends the key it dials, then runs the same Noise handshake. Same routes, same firewall.
 */

/** What answers at one key: its key pair, who may come in (`true` turns them away), and where an open stream goes. */
export interface RelayRoute {
  readonly keyPair: KeyPair;
  readonly firewall?: (remotePublicKey: Buffer) => boolean;
  readonly accept: (stream: NoiseSocket) => void;
}

/**
 * A gate on LAN sockets (the factory's tailnet door, BLG-1582): who the socket's address is, asked
 * before its key is read, and whether the key that opened may come in as that login.
 */
export interface LanGate {
  vet(address: string): Promise<{ readonly ok: true; readonly login: string } | { readonly ok: false; readonly why: string }>;
  check(remotePublicKey: Buffer, login: string): string | undefined;
}

/** The login a gated stream came in as (the join's decide reads it). */
export const gatedLogin = new WeakMap<object, string>();

/** Close codes on the relay socket: nothing at that key, or turned away by the firewall. */
export const RELAY_CLOSE = { notFound: 4404, refused: 4403 } as const;
/** How long a socket has to finish its Noise handshake. */
const HANDSHAKE_MS = 15_000;
const MAX_MESSAGE = 16 * 1024 * 1024;
/** Sockets at once (a few phones, a pairing): anyone on the internet can reach the tunnel, so it's capped. */
const MAX_SOCKETS = 32;

/** A `ws` socket as the pipe secret-stream runs over. */
export function wsPipe(ws: WebSocket, open: boolean): MessagePipe {
  return {
    send: (data) => {
      if (ws.readyState === ws.OPEN) ws.send(data, { binary: true });
    },
    close: () => {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(1000);
    },
    onOpen: (fn) => {
      if (open) queueMicrotask(fn);
      else ws.once('open', fn);
    },
    // A Buffer as it comes (secret-stream's output is a slice of it, and the Mac's frame reader reads Buffers).
    onMessage: (fn) => ws.on('message', (data: Buffer) => fn(data)),
    onClose: (fn) => {
      let done = false;
      const once = (code?: number): void => {
        if (done) return;
        done = true;
        fn(code);
      };
      ws.once('close', (code: number) => once(code));
      // Never opened (an HTTP answer instead of the upgrade: 404, 502, 530…): that status.
      ws.once('unexpected-response', (_req: unknown, res: { statusCode?: number }) => {
        once(res.statusCode);
        ws.terminate();
      });
      ws.once('error', () => once(undefined));
    },
  };
}

export class RelayServer {
  private readonly routes = new Map<string, RelayRoute>();
  private http?: HttpServer;
  private wss?: WebSocketServer;
  private port = 0;
  private lan?: TcpServer;
  private readonly lanSockets = new Set<Socket>();

  constructor(
    private readonly log?: (line: string) => void,
    private readonly gate?: LanGate,
  ) {}

  get listening(): boolean {
    return this.http !== undefined;
  }

  get localPort(): number {
    return this.port;
  }

  add(route: RelayRoute): void {
    this.routes.set(route.keyPair.publicKey.toString('hex'), route);
  }

  remove(publicKey: Buffer): void {
    this.routes.delete(publicKey.toString('hex'));
  }

  async listen(): Promise<number> {
    if (this.http) return this.port;
    const http = createServer((_req, res) => {
      // Plain HTTP (cloudflared's reachability check, a browser): who this is, and nothing else.
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('Beluga companion relay\n');
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
    http.on('upgrade', (req: IncomingMessage, socket, head) => {
      const key = /^\/companion\/([0-9a-f]{64})\/?$/.exec(req.url ?? '')?.[1];
      wss.handleUpgrade(req, socket, head, (ws) => this.serve(ws, key));
    });
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(0, '127.0.0.1', () => resolve());
    });
    this.http = http;
    this.wss = wss;
    this.port = (http.address() as AddressInfo).port;
    return this.port;
  }

  /** The LAN port, once listenLan has run. */
  get lanPort(): number | undefined {
    const a = this.lan?.address();
    return a && typeof a === 'object' ? a.port : undefined;
  }

  /** Take LAN sockets on every IPv4 interface (`host`: tests bind loopback). The port stays the same when the Mac changes networks. */
  async listenLan(host = '0.0.0.0', port = 0): Promise<number> {
    if (this.lan) return this.lanPort!;
    const lan = createTcpServer((socket) => this.serveLan(socket));
    await new Promise<void>((resolve, reject) => {
      lan.once('error', reject);
      lan.listen(port, host, () => resolve());
    });
    lan.on('error', (err) => this.log?.(`relay: LAN: ${err.message}`));
    this.lan = lan;
    return this.lanPort!;
  }

  async close(): Promise<void> {
    const lan = this.lan;
    this.lan = undefined;
    for (const s of this.lanSockets) s.destroy();
    await new Promise<void>((resolve) => (lan ? lan.close(() => resolve()) : resolve()));
    const { http, wss } = this;
    this.http = undefined;
    this.wss = undefined;
    // Let what's queued go out (a removed phone's 4010), then cut whatever is left.
    const open = [...(wss?.clients ?? [])];
    if (open.length) await new Promise((r) => setTimeout(r, 300));
    for (const ws of open) ws.close(1001);
    if (open.length) await new Promise((r) => setTimeout(r, 200));
    for (const ws of open) ws.terminate();
    wss?.close();
    await new Promise<void>((resolve) => (http ? http.close(() => resolve()) : resolve()));
  }

  private serve(ws: WebSocket, key: string | undefined): void {
    const route = key ? this.routes.get(key) : undefined;
    if (!route) return ws.close(RELAY_CLOSE.notFound, 'nothing here');
    if ((this.wss?.clients.size ?? 0) > MAX_SOCKETS) return ws.close(1013, 'busy');
    const stream = noiseResponder(wsPipe(ws, true), route.keyPair);
    const timer = setTimeout(() => stream.destroy(), HANDSHAKE_MS);
    timer.unref();
    this.admit(stream, route, timer);
  }

  /** A LAN socket: the key it dials first (nothing answers at an unknown key), then the Noise handshake. */
  private serveLan(socket: Socket): void {
    socket.on('error', () => undefined);
    if (this.lanSockets.size >= MAX_SOCKETS) return void socket.destroy();
    this.lanSockets.add(socket);
    socket.once('close', () => this.lanSockets.delete(socket));
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
    timer.unref();
    let head = Buffer.alloc(0);
    // Gated: nothing is read until the address checks out (`undefined`: still asking).
    let login: string | undefined | null = this.gate ? undefined : null;
    const go = (): void => {
      if (login === undefined || head.length < LAN_KEY_BYTES) return;
      // The pipe takes the socket's data from here, in the same tick: nothing is lost in between.
      socket.off('data', onData);
      const route = this.routes.get(head.subarray(0, LAN_KEY_BYTES).toString('hex'));
      if (!route) {
        clearTimeout(timer);
        return void socket.destroy();
      }
      this.admit(noiseResponder(socketPipe(socket, head.subarray(LAN_KEY_BYTES)), route.keyPair), route, timer, login ?? undefined);
    };
    const onData = (data: Buffer): void => {
      head = Buffer.concat([head, data]);
      if (head.length > 64 * 1024) return void socket.destroy();
      go();
    };
    socket.on('data', onData);
    if (this.gate) {
      void this.gate.vet(socket.remoteAddress ?? '').then(
        (who) => {
          if (!who.ok) {
            this.log?.(`tailnet door: refused ${socket.remoteAddress ?? '?'}: ${who.why}`);
            clearTimeout(timer);
            return void socket.destroy();
          }
          login = who.login;
          go();
        },
        () => {
          clearTimeout(timer);
          socket.destroy();
        },
      );
    }
  }

  /** Once the Noise handshake opens: the firewall says yes, or the phone hears no inside the link. */
  private admit(stream: NoiseStream & { readonly opened: Promise<boolean> }, route: RelayRoute, timer: NodeJS.Timeout, login?: string): void {
    stream.on('error', () => undefined);
    void stream.opened.then((ok) => {
      clearTimeout(timer);
      if (!ok || !stream.remotePublicKey) return stream.destroy();
      const remote = Buffer.from(stream.remotePublicKey);
      // The tailnet door: this key must come from its own login (BLG-1582).
      if (this.gate && login !== undefined) {
        const refused = this.gate.check(remote, login);
        if (refused) {
          this.log?.(`tailnet door: refused a link from ${login}: ${refused}`);
          fromStream(stream as unknown as Duplex, { maxBytes: 1024, open: true }).close(4010, refused.slice(0, 120));
          return;
        }
        gatedLogin.set(stream, login);
      }
      if (route.firewall?.(remote)) {
        // Noise XX completes on the phone's side before this end knows its key, so say no inside
        // the link (as the host closes a removed phone: 4010) rather than just dropping it.
        fromStream(stream as unknown as Duplex, { maxBytes: 1024, open: true }).close(4010, `This phone isn’t paired with ${THIS_COMPUTER}`);
        return;
      }
      try {
        route.accept(stream as unknown as NoiseSocket);
      } catch (err) {
        this.log?.(`relay: ${err instanceof Error ? err.message : String(err)}`);
        stream.destroy();
      }
    });
  }
}
