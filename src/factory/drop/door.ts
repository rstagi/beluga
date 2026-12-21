import { MAX_SEALED } from '../../net/mailbox/handler.js';
import { type DropPass, signedPass } from '../../net/mesh/drop-pass.js';
import type { MessageSocket } from '../../net/transport.js';
import type { Answer, DropCore } from './core.js';

/**
 * The drop's door (BLG-1565): what an unknown caller can do before a pass is checked is almost
 * nothing. A link gets FIRST_MS for one small first frame of fixed shape (`{"t":"hello","pass":…}`,
 * at most HELLO_MAX bytes); the pass's signature is checked before anything in it is used; a bad or
 * missing pass closes the link, and STRIKES bad tries from one address shut it out for SHUT_MS. Links
 * at once are capped per address and in all, and bytes a second in all.
 *
 * After the hello: `put` / `take` / `done` requests, one answer each. Nothing else is spoken here:
 * no API method, no door protocol.
 */

export const HELLO_MAX = 4_096;
export const FIRST_MS = 5_000;
export const STRIKES = 3;
export const SHUT_MS = 10 * 60_000;
/** One request at most: a sealed piece and its envelope. */
export const REQUEST_MAX = MAX_SEALED + 8_000;
/** Links that haven't shown a pass yet, at once in all (keys cost nothing to make: this is what holds a flood). */
export const MAX_UNPROVEN = 32;
/** Requests waiting on one link at most; more closes it. */
const MAX_PENDING = 2;
/** A link with a pass that says nothing for this long is closed. */
const IDLE_MS = 60_000;
/** One link's bytes a second at most (the drop's whole budget is shared by links with a pass only). */
const LINK_BYTES_PER_SECOND = 2_000_000;
/** Addresses remembered for their bad tries at most (the oldest are forgotten first). */
const MAX_STRIKES = 10_000;

interface Hello {
  readonly t: 'hello';
  readonly pass: unknown;
}
type Ask = { readonly t: 'put'; readonly n: number; readonly to: string; readonly body: Record<string, unknown> } | { readonly t: 'take' | 'done'; readonly n: number; readonly box: string; readonly body: Record<string, unknown> };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function parseHello(text: string): Hello | undefined {
  if (text.length > HELLO_MAX) return undefined;
  const v = parse(text);
  if (!isRecord(v) || v.t !== 'hello' || Object.keys(v).length !== 2 || !('pass' in v)) return undefined;
  return { t: 'hello', pass: v.pass };
}

function parseAsk(text: string): Ask | undefined {
  if (text.length > REQUEST_MAX) return undefined;
  const v = parse(text);
  if (!isRecord(v) || typeof v.n !== 'number' || !Number.isInteger(v.n) || !isRecord(v.body)) return undefined;
  if (v.t === 'put' && typeof v.to === 'string') return { t: 'put', n: v.n, to: v.to, body: v.body };
  if ((v.t === 'take' || v.t === 'done') && typeof v.box === 'string') return { t: v.t, n: v.n, box: v.box, body: v.body };
  return undefined;
}

export interface DoorOptions {
  readonly now?: () => number;
  readonly firstMs?: number;
}

export class DropDoor {
  private readonly strikes = new Map<string, { n: number; until: number }>();
  private readonly open = new Map<string, number>();
  private total = 0;
  private unproven = 0;
  /** Bytes taken this second, and which second. */
  private second = 0;
  private bytes = 0;
  private readonly now: () => number;

  constructor(
    private readonly core: DropCore,
    private readonly opts: DoorOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
  }

  /** The firewall's question: true to refuse this address now (shut out, or no room). */
  refuses(address: string): boolean {
    if (!this.core.view.on) return true;
    const s = this.strikes.get(address);
    if (s && s.until > this.now()) return true;
    return (this.open.get(address) ?? 0) >= this.core.limits.linksPerAddress || this.total >= this.core.limits.links || this.unproven >= MAX_UNPROVEN;
  }

  /** Links open now (tests, health readings). */
  get links(): number {
    return this.total;
  }

  private strike(address: string): void {
    const now = this.now();
    const s = this.strikes.get(address);
    const n = s && s.until > now - SHUT_MS ? s.n + 1 : 1;
    this.strikes.delete(address);
    this.strikes.set(address, { n, until: n >= STRIKES ? now + SHUT_MS : now });
    if (n >= STRIKES) this.core.log('drop: shut out an address after repeated bad tries');
    // The oldest first (a Map keeps the order they were set in).
    while (this.strikes.size > MAX_STRIKES) this.strikes.delete(this.strikes.keys().next().value!);
  }

  /** Bytes taken in: false once this second's share is used up. */
  private take(n: number): boolean {
    const sec = Math.floor(this.now() / 1000);
    if (sec !== this.second) {
      this.second = sec;
      this.bytes = 0;
    }
    this.bytes += n;
    return this.bytes <= this.core.limits.bytesPerSecond;
  }

  /** A link came in from `address` (its Noise key, hex). */
  accept(socket: MessageSocket, address: string): void {
    if (this.refuses(address)) return socket.terminate();
    this.open.set(address, (this.open.get(address) ?? 0) + 1);
    this.total++;
    this.unproven++;
    let proven = false;
    const proved = (): void => {
      if (proven) return;
      proven = true;
      this.unproven--;
    };
    let pass: DropPass | undefined;
    let busy = Promise.resolve();
    let pending = 0;
    let linkSecond = 0;
    let linkBytes = 0;
    let idle: NodeJS.Timeout | undefined;
    const stillThere = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => socket.close(4008, 'Idle'), IDLE_MS);
      idle.unref?.();
    };
    const timer = setTimeout(() => {
      if (pass) return;
      this.strike(address);
      socket.terminate();
    }, this.opts.firstMs ?? FIRST_MS);
    timer.unref?.();
    socket.once('close', () => {
      clearTimeout(timer);
      clearTimeout(idle);
      proved();
      this.total--;
      const left = (this.open.get(address) ?? 1) - 1;
      if (left > 0) this.open.set(address, left);
      else this.open.delete(address);
    });
    socket.on('error', () => undefined);
    socket.on('message', (text: string) => {
      const size = Buffer.byteLength(text);
      if (!pass) {
        const hello = parseHello(text);
        const signed = hello ? signedPass(hello.pass) : undefined;
        if (!signed || !this.core.opens(signed, address)) {
          clearTimeout(timer);
          this.strike(address);
          return socket.close(4003, 'No pass');
        }
        clearTimeout(timer);
        pass = signed;
        proved();
        stillThere();
        return socket.send(JSON.stringify({ t: 'welcome' }));
      }
      stillThere();
      // Bytes: this link's share a second, and the drop's in all (links with a pass only count there).
      const sec = Math.floor(this.now() / 1000);
      if (sec !== linkSecond) {
        linkSecond = sec;
        linkBytes = 0;
      }
      linkBytes += size;
      if (linkBytes > LINK_BYTES_PER_SECOND || !this.take(size)) return socket.close(4029, 'Busy: try again later');
      const ask = parseAsk(text);
      if (!ask) return socket.close(4000, 'Not a request');
      if (++pending > MAX_PENDING) return socket.close(4029, 'One request at a time');
      const held = pass;
      // One request at a time, in order.
      busy = busy.then(async () => {
        let answer: Answer;
        try {
          answer = ask.t === 'put' ? await this.core.friendPut(held, address, ask.to, ask.body) : await this.core.friendTake(held, address, ask.t, ask.box, ask.body);
        } catch {
          answer = { status: 500, body: { error: 'It failed' } };
        }
        if (socket.isOpen) socket.send(JSON.stringify({ t: 'res', n: ask.n, status: answer.status, body: answer.body }));
        pending--;
        // A pass taken back (or the box turned off) closes its links.
        if (!this.core.opens(held, address)) socket.close(4003, 'That pass no longer opens this mailbox');
      }).catch(() => socket.terminate());
    });
  }
}
