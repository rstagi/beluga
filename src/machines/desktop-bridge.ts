import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * A computer's desktop on this screen (BLG-1535): this daemon listens for WebSockets on 127.0.0.1
 * only, and each one, with a one-time token of its own, is carried to the computer's VNC port
 * through Beluga's link (Forwarder.openPort). The viewer (noVNC) speaks RFB over it as binary.
 */

/** How long a token waits for its viewer. */
export const TOKEN_MS = 2 * 60_000;
const MAX_VIEWERS = 8;

export interface BridgeDeps {
  /** One stream to the computer's 127.0.0.1:<port>. */
  readonly open: (machineId: string, port: number) => Promise<Duplex>;
  /** A viewer is connected to this computer's desktop (it isn't idle). */
  readonly using?: (machineId: string) => void;
  readonly now?: () => number;
}

interface Ticket {
  readonly machineId: string;
  readonly port: number;
  readonly until: number;
}

export class DesktopBridge {
  private server: http.Server | undefined;
  private listening: Promise<number> | undefined;
  private readonly tickets = new Map<string, Ticket>();
  private viewers = 0;

  constructor(private readonly deps: BridgeDeps) {}

  /** A ws:// URL for one viewer of `machineId`'s desktop on its `port`: good once, for TOKEN_MS. */
  async url(machineId: string, port: number): Promise<string> {
    const at = await this.listen();
    this.sweep();
    const token = randomBytes(24).toString('base64url');
    this.tickets.set(token, { machineId, port, until: this.now() + TOKEN_MS });
    return `ws://127.0.0.1:${at}/desktop/${token}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.listening = undefined;
    this.tickets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** The ticket a path holds, used up; none when it's unknown or late. */
  take(path: string): Ticket | undefined {
    const token = /^\/desktop\/([A-Za-z0-9_-]{16,64})$/.exec(path)?.[1];
    if (!token) return undefined;
    const match = [...this.tickets.keys()].find((t) => t.length === token.length && timingSafeEqual(Buffer.from(t), Buffer.from(token)));
    const ticket = match ? this.tickets.get(match) : undefined;
    if (match) this.tickets.delete(match);
    return ticket && ticket.until >= this.now() ? ticket : undefined;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private sweep(): void {
    for (const [t, ticket] of this.tickets) if (ticket.until < this.now()) this.tickets.delete(t);
  }

  private listen(): Promise<number> {
    this.listening ??= new Promise<number>((resolve, reject) => {
      const server = http.createServer((_req, res) => res.writeHead(404).end());
      const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
      server.on('upgrade', (req, socket, head) => {
        const ticket = this.viewers < MAX_VIEWERS ? this.take(new URL(req.url ?? '/', 'http://x').pathname) : undefined;
        if (!ticket) {
          socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => void this.carry(ws, ticket));
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        resolve((server.address() as { port: number }).port);
      });
    });
    return this.listening;
  }

  /** One viewer's bytes to the computer's VNC port and back, until either end closes. */
  private async carry(ws: WebSocket, ticket: Ticket): Promise<void> {
    this.viewers++;
    let stream: Duplex | undefined;
    let beat: ReturnType<typeof setInterval> | undefined;
    const done = (): void => {
      if (beat) clearInterval(beat);
      beat = undefined;
      stream?.destroy();
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close();
    };
    ws.once('close', () => {
      this.viewers--;
      done();
    });
    try {
      stream = await this.deps.open(ticket.machineId, ticket.port);
    } catch (err) {
      ws.close(1011, (err instanceof Error ? err.message : 'The computer can’t be reached').slice(0, 120));
      return;
    }
    if (ws.readyState !== ws.OPEN) return void stream.destroy();
    this.deps.using?.(ticket.machineId);
    beat = setInterval(() => this.deps.using?.(ticket.machineId), 60_000);
    beat.unref?.();
    stream.on('data', (b: Buffer) => {
      if (ws.readyState === ws.OPEN) ws.send(b, { binary: true });
    });
    stream.once('close', done);
    stream.once('error', done);
    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      stream?.write(buf);
    });
  }
}
