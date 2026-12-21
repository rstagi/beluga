/// <reference path="../net/mesh/modules.d.ts" />
import { createHmac, hkdfSync, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import type DHT from 'hyperdht';
import type { KeyPair, NoiseSocket, Server } from 'hyperdht';
import { z } from 'zod';
import { canonical } from '../companion/device-crypto.js';
import { DeviceCert, DeviceRoster, RelayUrl } from '../companion/protocol.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type Card, type MeshKeys, type Ownership, checkOwnership, proveOwnership, verifyCard } from '../net/mesh/keys.js';
import { type MessageSocket, fromStream } from '../net/transport.js';
import type { Duplex } from 'node:stream';
import { DialError, type NoiseStream, type OpenLan, type OpenRelay, dialMac, dialTailnet } from '../companion/dial.js';
import { nodeOpenLan, tailnetProblem } from '../machines/tailnet-dial.js';
import { type RelayRoute, gatedLogin } from '../companion/relay.js';
import { INVITE_LINK_RE, type Invite, Role, normalizeJoin } from '../shared/factory.js';

/**
 * A factory's invites (BLG-1522), in ~/.beluga/factory/invites.json (0600).
 *
 * An invite is a one-time link `beluga://factory#<factory id>.<token>` (128 random bits) and a
 * 12-character code, both good for 24 hours and for one person. A request link (`kind: request`) is
 * good for many people for a week: whoever uses it waits until an admin approves them.
 *
 * The factory listens on a key pair made from the invite's secret (HKDF from the link's token; scrypt
 * from the code, as src/net/mesh/pairing.ts does). The joiner makes the same key pair from what they
 * typed and dials it with their own network key (their card's address). Then:
 *   joiner  → fj_hello {card, name, roster?, own, mac}   mac = HMAC(auth, "joiner" + handshake hash + about)
 *   factory → fj_ok {factory, role, mac} | fj_wait | fj_refused {reason}
 * `own` signs the Noise handshake hash with the joiner's identity and address keys (checkOwnership):
 * the card on the hello is theirs, on this very connection.
 */

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const JOIN_PROTO = 1;
const MAX_JOIN_BYTES = 256 * 1024;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 60_000;
const MAX_OPEN = 50;
/** Readable letters and digits (no I, O, 0, 1): what INVITE_CODE_RE takes. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

export const InviteRecord = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  kind: z.enum(['invite', 'request']),
  token: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  code: z.string().regex(/^[A-Z2-9]{12}$/).optional(),
  role: Role,
  by: z.string().max(200).optional(),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  usedBy: z.string().max(200).optional(),
});
export type InviteRecord = z.infer<typeof InviteRecord>;

const InviteFile = z.object({ v: z.literal(1), invites: z.array(InviteRecord).max(500).default([]) });

export type JoinTicket = { readonly via: 'link'; readonly factory: string; readonly token: string; readonly relay?: string; readonly tailnet?: string } | { readonly via: 'code'; readonly code: string };

/** A link or code as typed, or undefined. */
export function parseJoinTicket(typed: string): JoinTicket | undefined {
  const n = normalizeJoin(typed);
  if (!n) return undefined;
  if ('code' in n) return { via: 'code', code: n.code };
  const m = INVITE_LINK_RE.exec(n.link);
  if (!m) return undefined;
  const relay = m[3] ? safeDecode(m[3]) : undefined;
  return { via: 'link', factory: m[1]!, token: m[2]!, ...(relay && RelayUrl.safeParse(relay).success ? { relay } : {}), ...(m[4] ? { tailnet: m[4] } : {}) };
}

const safeDecode = (s: string): string | undefined => {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
};

/** The link a person is given; with the factory's relay, a joiner whose network blocks the direct way reaches it there. */
export const inviteLink = (factoryId: string, token: string, relay?: string, tailnet?: string): string =>
  `beluga://factory#${factoryId}.${token}${relay ? `?r=${encodeURIComponent(relay)}` : ''}${tailnet ? `${relay ? '&' : '?'}t=${tailnet}` : ''}`;

export interface JoinSecrets {
  readonly seed: Buffer;
  readonly auth: Buffer;
}

const scryptAsync = (pass: string, salt: string): Promise<Buffer> => new Promise((resolve, reject) => scrypt(pass, salt, 64, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))));

/** The listening key pair's seed and the proof key a ticket turns into. */
export async function joinSecrets(ticket: { readonly via: 'link'; readonly token: string } | { readonly via: 'code'; readonly code: string }): Promise<JoinSecrets> {
  if (ticket.via === 'code') {
    const key = await scryptAsync(ticket.code, 'beluga-factory-code-v1');
    return { seed: key.subarray(0, 32), auth: key.subarray(32) };
  }
  const ikm = Buffer.from(ticket.token, 'base64url');
  const derive = (info: string): Buffer => Buffer.from(hkdfSync('sha256', ikm, Buffer.from('beluga-factory-link-v1'), Buffer.from(info), 32));
  return { seed: derive('seed'), auth: derive('auth') };
}

export const joinProof = (auth: Buffer, role: 'joiner' | 'factory', handshakeHash: Buffer, about: string): string =>
  createHmac('sha256', auth).update(`beluga-factory-join-v1:${role}:`).update(handshakeHash).update(':').update(about).digest('base64');

function checkJoinProof(auth: Buffer, role: 'joiner' | 'factory', handshakeHash: Buffer, about: string, proof: string): boolean {
  const want = Buffer.from(joinProof(auth, role, handshakeHash, about), 'base64');
  const got = Buffer.from(proof, 'base64');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The invites a factory keeps: made, used once (an invite), expired. */
export class InviteBook {
  private list: InviteRecord[];
  private readonly now: () => number;

  constructor(
    private readonly file: string,
    now?: () => number,
  ) {
    this.now = now ?? Date.now;
    const parsed = InviteFile.safeParse(readJson(file));
    this.list = parsed.success ? parsed.data.invites : [];
  }

  /** The invites that still work. */
  live(): readonly InviteRecord[] {
    const now = this.now();
    return this.list.filter((r) => r.expiresAt > now && !(r.kind === 'invite' && r.usedBy));
  }

  get(id: string): InviteRecord | undefined {
    return this.list.find((r) => r.id === id);
  }

  /** A new invite (one person, 24 h, with a code) or request link (many, a week, no code). */
  create(opts: { readonly kind?: 'invite' | 'request'; readonly role?: Role; readonly by?: string } = {}): InviteRecord {
    const kind = opts.kind ?? 'invite';
    const createdAt = this.now();
    const record: InviteRecord = {
      id: randomBytes(8).toString('hex'),
      kind,
      token: randomBytes(16).toString('base64url'),
      ...(kind === 'invite' ? { code: Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('') } : {}),
      role: kind === 'request' ? 'member' : (opts.role ?? 'member'),
      ...(opts.by ? { by: opts.by } : {}),
      createdAt,
      expiresAt: createdAt + (kind === 'invite' ? INVITE_TTL_MS : REQUEST_TTL_MS),
    };
    this.list = [...this.live(), record].slice(-MAX_OPEN);
    this.save();
    return record;
  }

  /** What a person is given: the link and the code. */
  static shown(record: InviteRecord, factoryId: string, relay?: string, tailnet?: string): Invite {
    return { link: inviteLink(factoryId, record.token, relay, tailnet), code: record.code ?? '', expires: record.expiresAt };
  }

  /**
   * Use an invite: an invite works once and only before it expires; a request link works until it
   * expires. Returns the record, or why not in words.
   */
  use(id: string, peerId: string): InviteRecord | { readonly refused: string } {
    const r = this.get(id);
    if (!r) return { refused: 'That invite isn’t open any more. Ask an admin of the factory for a new one.' };
    if (r.expiresAt <= this.now()) return { refused: 'That invite has expired. Ask an admin of the factory for a new one.' };
    if (r.kind === 'invite' && r.usedBy && r.usedBy !== peerId) return { refused: 'That invite was already used. Ask an admin of the factory for a new one.' };
    if (r.kind === 'invite') {
      const used = { ...r, usedBy: peerId };
      this.list = this.list.map((x) => (x.id === id ? used : x));
      this.save();
      return used;
    }
    return r;
  }

  cancel(id: string): void {
    this.list = this.list.filter((r) => r.id !== id);
    this.save();
  }

  private save(): void {
    writeJson(this.file, { v: 1, invites: this.list });
  }
}

// ---- the handshake

const CardSchema = z.object({ peerId: z.string().max(200), publicKey: z.string().max(200), address: z.string().regex(/^[0-9a-f]{64}$/), box: z.string().regex(/^[0-9a-f]{64}$/), sig: z.string().max(200) }).strict();

/** Who the factory is, as a joiner keeps it: its own computer certificate (its own identity's) and where to dial it. */
export const FactoryAbout = z
  .object({
    id: z.string().regex(/^[0-9a-f]{64}$/),
    name: z.string().min(1).max(80),
    cert: DeviceCert,
    address: z.string().regex(/^[0-9a-f]{64}$/),
    relays: z.array(RelayUrl).max(4),
  })
  .strict();
export type FactoryAbout = z.infer<typeof FactoryAbout>;

const Hello = z
  .object({
    t: z.literal('fj_hello'),
    proto: z.number().int(),
    card: CardSchema,
    name: z.string().min(1).max(120),
    roster: DeviceRoster.optional(),
    own: z.object({ id: z.string().max(200), addr: z.string().max(200) }).strict(),
    mac: z.string().max(100),
  })
  .strict();
export type JoinHello = z.infer<typeof Hello>;

const Answer = z.discriminatedUnion('t', [
  z.object({ t: z.literal('fj_ok'), factory: FactoryAbout, role: Role, mac: z.string().max(100) }).strict(),
  z.object({ t: z.literal('fj_wait'), factory: z.string().max(80) }).strict(),
  z.object({ t: z.literal('fj_refused'), reason: z.string().max(300) }).strict(),
]);
type JoinAnswer = z.infer<typeof Answer>;

const parse = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    const r = schema.safeParse(JSON.parse(text));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
};

const helloAbout = (h: Pick<JoinHello, 'card' | 'name' | 'roster'>): string => canonical({ card: h.card, name: h.name, ...(h.roster ? { roster: h.roster } : {}) });

/** Make the hello a joiner sends on a connection (its handshake hash): their card, proven with their keys. */
export function joinHello(keys: Pick<MeshKeys, 'identity' | 'keyPair' | 'card'>, name: string, roster: DeviceRoster | undefined, auth: Buffer, handshakeHash: Buffer): JoinHello {
  const about = { card: keys.card, name, ...(roster ? { roster } : {}) };
  return { t: 'fj_hello', proto: JOIN_PROTO, ...about, own: proveOwnership(keys, handshakeHash), mac: joinProof(auth, 'joiner', handshakeHash, helloAbout(about)) };
}

export type HelloCheck = { readonly ok: true; readonly hello: JoinHello } | { readonly ok: false; readonly reason: string; readonly wrongSecret: boolean };

/**
 * The factory's check of a hello: it holds the invite's secret (mac), its card is genuine and is
 * the key that dialed (`remoteHex`), it signed this connection with the card's keys, and a roster
 * it brings is its own.
 */
export function checkHello(auth: Buffer, handshakeHash: Buffer, remoteHex: string, text: string): HelloCheck {
  const hello = parse(Hello, text);
  if (!hello || !checkJoinProof(auth, 'joiner', handshakeHash, helloAbout(hello), hello.mac)) return { ok: false, reason: 'That invite couldn’t be checked.', wrongSecret: true };
  if (hello.proto !== JOIN_PROTO) return { ok: false, reason: 'Update Beluga to join this factory.', wrongSecret: false };
  const card = hello.card as Card;
  if (!verifyCard(card) || card.address !== remoteHex || !checkOwnership(card, handshakeHash, hello.own as Ownership)) return { ok: false, reason: 'Your account couldn’t prove it is yours.', wrongSecret: false };
  if (hello.roster && (hello.roster.owner !== card.peerId || hello.roster.ownerKey !== card.publicKey)) return { ok: false, reason: 'Those devices aren’t your account’s.', wrongSecret: false };
  return { ok: true, hello };
}

export type JoinDecision = { readonly kind: 'ok'; readonly role: Role } | { readonly kind: 'wait' } | { readonly kind: 'refused'; readonly reason: string };

export interface JoinHostOptions {
  readonly node: () => Promise<DHT>;
  readonly invites: InviteBook;
  readonly about: () => FactoryAbout;
  /** A hello checked out on an invite: let them in, have them wait, or refuse. `login`: the Tailscale login it came in as, over the tailnet door. */
  readonly decide: (record: InviteRecord, hello: JoinHello, login?: string) => JoinDecision;
  readonly refuseDirect?: boolean;
  /** The device lock (BLG-1582): true while nothing outside the tailnet may come in (no DHT, no relay). */
  readonly outsideClosed?: () => boolean;
  /** The tailnet door: each invite's keys answer there too, behind its own checks. */
  readonly door?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  /** The headless relay (BLG-1570): each invite's keys answer there too, behind the same check. */
  readonly relay?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  readonly timeoutMs?: number;
  readonly log?: (line: string) => void;
}

const send = (socket: MessageSocket, msg: JoinAnswer | JoinHello): void => socket.send(JSON.stringify(msg));

/** On the factory: listens for its open invites (a link's key, and an invite's code's key). */
export class JoinHost {
  private readonly open = new Map<string, { servers: Server[]; keys: Buffer[]; timer: NodeJS.Timeout }>();
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly opts: JoinHostOptions) {}

  /** Listen for every invite that still works. */
  async start(): Promise<void> {
    await Promise.all(this.opts.invites.live().map((r) => this.listen(r)));
  }

  async listen(record: InviteRecord): Promise<void> {
    if (this.open.has(record.id)) return;
    const DHTClass = (await import('hyperdht')).default;
    const node = await this.opts.node();
    const tickets = [{ via: 'link' as const, token: record.token }, ...(record.code ? [{ via: 'code' as const, code: record.code }] : [])];
    const servers: Server[] = [];
    const keys: Buffer[] = [];
    const timer = setTimeout(() => void this.stop(record.id), Math.max(0, record.expiresAt - Date.now()));
    timer.unref();
    this.open.set(record.id, { servers, keys, timer });
    try {
      for (const ticket of tickets) {
        const secrets = await joinSecrets(ticket);
        const accept = (stream: NoiseSocket): void => this.serve(record.id, secrets.auth, stream);
        const keyPair = DHTClass.keyPair(secrets.seed) as KeyPair;
        keys.push(keyPair.publicKey);
        this.opts.door?.add({ keyPair, accept });
        // Locked to the tailnet: no DHT server and no relay for this invite at all.
        if (this.opts.outsideClosed?.()) continue;
        const closed = (): boolean => this.opts.outsideClosed?.() ?? false;
        const server = node.createServer({ firewall: this.opts.refuseDirect ? () => true : closed }, accept);
        servers.push(server);
        // The relay too: a joiner whose network blocks the direct way comes in there (ciphertext only).
        this.opts.relay?.add({ keyPair, firewall: closed, accept });
        await server.listen(keyPair);
      }
    } catch (err) {
      await this.stop(record.id);
      throw err;
    }
  }

  async stop(id: string): Promise<void> {
    const o = this.open.get(id);
    if (!o) return;
    this.open.delete(id);
    this.failures.delete(id);
    clearTimeout(o.timer);
    for (const k of o.keys) {
      this.opts.relay?.remove(k);
      this.opts.door?.remove(k);
    }
    await Promise.all(o.servers.map((s) => s.close().catch(() => undefined)));
  }

  async close(): Promise<void> {
    await Promise.all([...this.open.keys()].map((id) => this.stop(id)));
  }

  private serve(id: string, auth: Buffer, stream: NoiseSocket): void {
    const socket = fromStream(stream, { maxBytes: MAX_JOIN_BYTES, open: true });
    socket.on('error', () => undefined);
    const timer = setTimeout(() => socket.terminate(), this.opts.timeoutMs ?? 30_000);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    socket.once('message', (text) => {
      const answer = (msg: JoinAnswer): void => {
        send(socket, msg);
        socket.close(1000);
      };
      const recent = (this.failures.get(id) ?? []).filter((t) => Date.now() - t < FAILURE_WINDOW_MS);
      if (recent.length >= MAX_FAILURES) return answer({ t: 'fj_refused', reason: 'Too many tries with that invite; wait a minute and try again.' });
      const hh = stream.handshakeHash;
      const checked = hh ? checkHello(auth, hh, stream.remotePublicKey.toString('hex'), text) : ({ ok: false, reason: 'That invite couldn’t be checked.', wrongSecret: true } as const);
      if (!checked.ok) {
        if (checked.wrongSecret) this.failures.set(id, [...recent, Date.now()]);
        return answer({ t: 'fj_refused', reason: checked.reason });
      }
      const used = this.opts.invites.use(id, checked.hello.card.peerId);
      if ('refused' in used) return answer({ t: 'fj_refused', reason: used.refused });
      let decision: JoinDecision;
      try {
        const login = gatedLogin.get(stream);
        decision = this.opts.decide(used, checked.hello, ...(login ? [login] : []));
      } catch (err) {
        return answer({ t: 'fj_refused', reason: (err instanceof Error ? err.message : 'Something went wrong').slice(0, 300) });
      }
      const about = this.opts.about();
      if (used.kind === 'invite') void this.stop(id);
      if (decision.kind === 'refused') return answer({ t: 'fj_refused', reason: decision.reason.slice(0, 300) });
      if (decision.kind === 'wait') return answer({ t: 'fj_wait', factory: about.name });
      answer({ t: 'fj_ok', factory: about, role: decision.role, mac: joinProof(auth, 'factory', hh!, canonical({ factory: about, role: decision.role })) });
    });
  }
}

export type JoinResult = { readonly kind: 'joined'; readonly factory: FactoryAbout; readonly role: Role } | { readonly kind: 'waiting'; readonly name: string };

export const NOBODY_THERE = 'Nobody answers at that factory: it may be off, or the invite has closed. Check it, and ask an admin for a new one if it’s old.';
/** The link dropped mid-join (a relay that changed what it carried breaks the stream). */
export const LINK_BROKE = 'The link to the factory broke before it answered. Try again.';

/** On a member's app: dial the factory's invite with what was typed, prove your account, and learn the factory. */
export interface JoinFactoryOptions {
  readonly node?: Parameters<typeof dialMac>[0]['node'];
  readonly keys: Pick<MeshKeys, 'identity' | 'keyPair' | 'card'>;
  readonly name: string;
  readonly roster?: DeviceRoster;
  readonly typed: string;
  /** Opens the relay's WebSocket (BLG-1570): the way in when the direct dial can't get through. */
  readonly openRelay?: OpenRelay;
  /** Tests: never dial directly. */
  readonly refuseDirect?: boolean;
  readonly staggerMs?: number;
  readonly timeoutMs?: number;
  /** Opens TCP sockets: a locked factory's tailnet door (BLG-1582). */
  readonly openLan?: OpenLan;
  readonly onTailnet?: () => Promise<boolean>;
}

/**
 * On a member's app: dial the factory's invite with what was typed (directly, and through the
 * factory's relay when the link names one and the direct way fails), prove your account, and learn
 * the factory. The relay only carries the Noise stream: it can't join or read, and a frame it changes
 * breaks the stream.
 */
export async function joinFactory(opts: JoinFactoryOptions): Promise<JoinResult> {
  const ticket = parseJoinTicket(opts.typed);
  if (!ticket) throw new Error('That isn’t a factory invite. It is a beluga://factory link, or 12 letters and numbers.');
  const DHTClass = (await import('hyperdht')).default;
  const secrets = await joinSecrets(ticket);
  const target = DHTClass.keyPair(secrets.seed).publicKey;
  let dialed: { readonly stream: NoiseStream };
  try {
    // A factory locked to its company's Tailscale: only its tailnet door (BLG-1582).
    if (ticket.via === 'link' && ticket.tailnet) {
      try {
        dialed = { stream: await dialTailnet(ticket.tailnet, opts.openLan ?? nodeOpenLan, opts.keys.keyPair, target, opts.timeoutMs ?? 30_000) };
      } catch (err) {
        throw new Error(await tailnetProblem('the factory', err, opts.onTailnet));
      }
    } else dialed = await dialMac({
      ...(opts.node ? { node: opts.node } : {}),
      target,
      keyPair: opts.keys.keyPair,
      relays: ticket.via === 'link' && ticket.relay ? [ticket.relay] : [],
      ...(opts.openRelay ? { openRelay: opts.openRelay } : {}),
      computer: 'the factory',
      timeoutMs: opts.timeoutMs ?? 30_000,
      ...(opts.staggerMs !== undefined ? { staggerMs: opts.staggerMs } : {}),
      ...(opts.refuseDirect ? { noP2p: true } : {}),
    });
  } catch (err) {
    if (err instanceof DialError) throw new Error(NOBODY_THERE);
    throw err;
  }
  const stream = dialed.stream;
  const hh = stream.handshakeHash ? Buffer.from(stream.handshakeHash) : undefined;
  if (!hh || !stream.remotePublicKey || !Buffer.from(stream.remotePublicKey).equals(target)) {
    stream.destroy();
    throw new Error(NOBODY_THERE);
  }
  const socket = fromStream(stream as unknown as Duplex, { maxBytes: MAX_JOIN_BYTES, open: true });
  socket.on('error', () => undefined);
  return new Promise<JoinResult>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      socket.close(1000);
    };
    const timer = setTimeout(() => settle(() => reject(new Error(NOBODY_THERE))), opts.timeoutMs ?? 30_000);
    timer.unref();
    socket.on('message', (text) => {
      const msg = parse(Answer, text);
      if (msg?.t === 'fj_refused') return settle(() => reject(new Error(msg.reason)));
      if (msg?.t === 'fj_wait') return settle(() => resolve({ kind: 'waiting', name: msg.factory }));
      if (msg?.t !== 'fj_ok' || !checkJoinProof(secrets.auth, 'factory', hh, canonical({ factory: msg.factory, role: msg.role }), msg.mac)) return settle(() => reject(new Error('The factory answered something Beluga doesn’t understand.')));
      // A link names the factory: the answer must be that very factory.
      if (ticket.via === 'link' && msg.factory.id !== ticket.factory) return settle(() => reject(new Error('Another computer answered that invite.')));
      if (msg.factory.cert.device !== msg.factory.id) return settle(() => reject(new Error('The factory sent someone else’s certificate.')));
      settle(() => resolve({ kind: 'joined', factory: msg.factory, role: msg.role }));
    });
    socket.once('close', () => settle(() => reject(new Error(LINK_BROKE))));
    send(socket, joinHello(opts.keys, opts.name, opts.roster, secrets.auth, hh));
  });
}
