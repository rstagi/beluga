/// <reference path="../net/mesh/modules.d.ts" />
import { randomInt } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type DHT from 'hyperdht';
import type { KeyPair, NoiseSocket, Server } from 'hyperdht';
import { z } from 'zod';
import { CODE_ALPHABET, CODE_LENGTH, PAIR_TTL_MS, canonical, checkDevProof, devProof, deviceSecrets, formatCode, parseComputerTicket, readCode, signKeyPair } from '../companion/device-crypto.js';
import { DialError, type OpenRelay, dialMac } from '../companion/dial.js';
import type { RelayRoute } from '../companion/relay.js';
import { type MessageSocket, fromStream } from '../net/transport.js';
import type { MachinePlatform } from './machines.js';

/**
 * A code your app shows, typed on the new device (BLG-1404): the other way round from the code the new
 * device shows. The new device has its own pairing open (I Already Use Beluga, join.ts with confirm).
 * Typing your app's code dials this invite and hands over that pairing's link, proven with the code.
 * Your app then dials the link as if you had typed the new device's code: the same four pictures, the
 * new device's Allow and your Join. The invite only carries the link: it adds nothing by itself.
 */

const MAX_INVITE_BYTES = 8 * 1024;
const MAX_FAILURES = 5;
const MAX_NAME = 64;
const NOT_FOUND = 'Your other device isn’t answering that code. Check it, and that Add a Computer still shows it there.';

const Hello = z.object({ t: z.literal('iv_hello'), link: z.string().max(400), name: z.string().max(200), platform: z.enum(['macos', 'linux', 'windows']), mac: z.string().max(200) }).strict();
const Answer = z.discriminatedUnion('t', [z.object({ t: z.literal('iv_ok') }).strict(), z.object({ t: z.literal('iv_refused'), reason: z.string().max(300) }).strict()]);
type InviteMsg = z.infer<typeof Hello> | z.infer<typeof Answer>;

const send = (socket: MessageSocket, msg: InviteMsg): void => socket.send(JSON.stringify(msg));
const parse = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    const r = schema.safeParse(JSON.parse(text));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
};
const cleanName = (raw: string): string =>
  raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, MAX_NAME) || 'Computer';

export interface InviteInfo {
  readonly code: string;
  readonly expiresAt: number;
  /** The code listens (its Argon2id takes a moment): typing it works from now. */
  readonly ready: boolean;
}

/** Who typed the code: the new device, and its pairing link (kept in the daemon, never shown). */
export interface InviteArrival {
  readonly link: string;
  readonly name: string;
  readonly platform: MachinePlatform;
}

export interface InviteHostOptions {
  readonly node: () => Promise<DHT>;
  readonly relay?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  readonly refuseDirect?: boolean;
  readonly ttlMs?: number;
  readonly onChange: () => void;
  /** The new device typed the code and proved it: dial its pairing. */
  readonly onArrival: (a: InviteArrival) => void;
  readonly log?: (line: string) => void;
}

interface OpenInvite {
  readonly code: string;
  readonly expiresAt: number;
  readonly timer: NodeJS.Timeout;
  server?: Server;
  keyPair?: KeyPair;
  ready: boolean;
  failures: number;
}

/** In your app: one invite code at a time, good for 10 minutes and one device. */
export class InviteHost {
  private open?: OpenInvite;

  constructor(private readonly opts: InviteHostOptions) {}

  info(): InviteInfo | undefined {
    const o = this.open;
    return o ? { code: formatCode(o.code), expiresAt: o.expiresAt, ready: o.ready } : undefined;
  }

  /** Open a new code (an open one closes first). It returns at once; `ready` follows once it listens. */
  async start(): Promise<InviteInfo> {
    await this.cancel();
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const expiresAt = Date.now() + (this.opts.ttlMs ?? PAIR_TTL_MS);
    const timer = setTimeout(() => void this.cancel(), Math.max(0, expiresAt - Date.now()));
    timer.unref();
    const open: OpenInvite = { code, expiresAt, timer, ready: false, failures: 0 };
    this.open = open;
    void this.listen(open).catch((err: unknown) => {
      this.opts.log?.(`machines: the invite code couldn't listen: ${err instanceof Error ? err.message : String(err)}`);
      if (this.open === open) void this.cancel();
    });
    this.opts.onChange();
    return this.info()!;
  }

  private async listen(open: OpenInvite): Promise<void> {
    const [dht, secrets] = await Promise.all([this.opts.node(), deviceSecrets({ via: 'code', code: open.code }, 'invite')]);
    if (this.open !== open) return;
    const raw = signKeyPair(secrets.seed);
    const keyPair: KeyPair = { publicKey: Buffer.from(raw.publicKey), secretKey: Buffer.from(raw.secretKey) };
    const accept = (stream: NoiseSocket): void => this.serve(open, secrets.auth, stream);
    const server = dht.createServer(this.opts.refuseDirect ? { firewall: () => true } : {}, accept);
    open.server = server;
    open.keyPair = keyPair;
    this.opts.relay?.add({ keyPair, accept });
    await server.listen(keyPair);
    if (this.open !== open) return;
    open.ready = true;
    this.opts.onChange();
  }

  private serve(open: OpenInvite, auth: Uint8Array, stream: NoiseSocket): void {
    const socket = fromStream(stream as unknown as Duplex, { maxBytes: MAX_INVITE_BYTES, open: true });
    socket.on('error', () => undefined);
    const timer = setTimeout(() => socket.terminate(), 30_000);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    const refuse = (reason: string): void => {
      send(socket, { t: 'iv_refused', reason });
      socket.close(1000);
    };
    socket.on('message', (text) => {
      if (this.open !== open) return refuse('That code has closed. Open a new one on your other device.');
      const msg = parse(Hello, text);
      const hh = stream.handshakeHash;
      const { mac, ...about } = msg ?? ({} as z.infer<typeof Hello>);
      if (!msg || !hh || !checkDevProof(auth, 'computer', hh, canonical(about), mac) || parseComputerTicket(msg.link)?.via !== 'link') {
        open.failures += 1;
        if (open.failures >= MAX_FAILURES) void this.cancel();
        return refuse('That code couldn’t be checked.');
      }
      send(socket, { t: 'iv_ok' });
      socket.close(1000);
      // One device per code: it closes now, and the pairing goes on with the device's own link.
      void this.cancel();
      this.opts.onArrival({ link: msg.link, name: cleanName(msg.name), platform: msg.platform });
    });
  }

  async cancel(): Promise<void> {
    const o = this.open;
    if (!o) return;
    this.open = undefined;
    clearTimeout(o.timer);
    if (o.keyPair) this.opts.relay?.remove(o.keyPair.publicKey);
    this.opts.onChange();
    await o.server?.close().catch(() => undefined);
  }
}

export interface UseInviteOptions {
  readonly node?: Parameters<typeof dialMac>[0]['node'];
  /** What was typed: your app's code. */
  readonly typed: string;
  /** This device's own open pairing link, handed over. */
  readonly link: string;
  readonly name: string;
  readonly platform: MachinePlatform;
  readonly keyPair: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array };
  readonly openRelay: OpenRelay;
  readonly refuseDirect?: boolean;
  readonly staggerMs?: number;
}

/** On the new device: dial your app's invite with the typed code, and hand over this device's pairing link. */
export async function useInvite(opts: UseInviteOptions): Promise<void> {
  const code = readCode(opts.typed);
  if (!code) throw new Error('That isn’t a code from Beluga. It has 12 letters and numbers, like K7QM-4XPA-R2TD.');
  const secrets = await deviceSecrets({ via: 'code', code }, 'invite');
  const target = signKeyPair(secrets.seed).publicKey;
  let dialed;
  try {
    dialed = await dialMac({
      ...(opts.node ? { node: opts.node } : {}),
      target,
      keyPair: opts.keyPair,
      relays: [],
      openRelay: opts.openRelay,
      timeoutMs: 25_000,
      ...(opts.staggerMs !== undefined ? { staggerMs: opts.staggerMs } : {}),
      ...(opts.refuseDirect ? { noP2p: true } : {}),
    });
  } catch (err) {
    if (err instanceof DialError) throw new Error(NOT_FOUND);
    throw err;
  }
  const stream = dialed.stream;
  const hh = stream.handshakeHash;
  if (!hh) throw new Error(NOT_FOUND);
  const socket = fromStream(stream as unknown as Duplex, { maxBytes: MAX_INVITE_BYTES, open: true });
  socket.on('error', () => undefined);
  const about = { t: 'iv_hello' as const, link: opts.link, name: opts.name.slice(0, MAX_NAME), platform: opts.platform };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => (socket.terminate(), reject(new Error(NOT_FOUND))), 20_000);
    const settle = (fn: () => void): void => {
      clearTimeout(timer);
      fn();
    };
    socket.on('message', (text) => {
      const answer = parse(Answer, text);
      socket.close(1000);
      if (answer?.t === 'iv_ok') settle(resolve);
      else settle(() => reject(new Error(answer?.t === 'iv_refused' ? answer.reason : 'Your other device didn’t take that code.')));
    });
    socket.once('close', () => settle(() => reject(new Error(NOT_FOUND))));
    send(socket, { ...about, mac: devProof(secrets.auth, 'computer', hh, canonical(about)) });
  });
}
