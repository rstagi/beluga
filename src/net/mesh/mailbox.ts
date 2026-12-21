import { createHash, randomBytes } from 'node:crypto';
import { MAIL_LABEL, type MailItem } from '../mailbox/handler.js';
import { type Card, type MeshKeys, type Sealed, openSealed, sealTo, signText, verifyText } from './keys.js';
import { MAX_MAIL_FILE, type MailedFile, sealFile } from './mail-files.js';

/**
 * Your Mac's side of the mailbox (src/net/mailbox/handler.ts): for when a friend and you are never
 * online at the same time. A frame nobody acknowledged for a while (`afterMs`) is sealed to their box
 * key, signed, and left in their mailbox; their Mac takes its mail when it starts, when it wakes, and
 * every `checkMs` while any friend is offline, opens it and hands it on as if it came over the link.
 * Its acknowledgement comes back the same way.
 *
 * A mailbox is reached by a route: over HTTP (a Cloudflare Worker, packages/mailbox), or over your
 * own link to a factory you are a member of (src/factory/mailbox.ts, BLG-1561), which keeps mail
 * only for its members. Mail goes by every route that serves its receiver, with one mail id; the
 * receiver hands on what came twice only once (each frame's own id).
 *
 * Only friends' mail is opened: a stranger's (or anything that doesn't check out) is deleted
 * unread. A mailbox sees who wrote to whom and how much, never what.
 */

/** The mailbox anyone's Mac uses unless told otherwise (packages/mailbox, deployed on Cloudflare); none until it is. */
export const DEFAULT_MAILBOX_URL: string | undefined = undefined;
/** A frame nobody took for this long goes to the mailbox. */
export const MAIL_AFTER_MS = 2 * 60_000;
/** How often to look for mail while some friend is offline. */
export const CHECK_MS = 3 * 60_000;

export interface MailboxOptions {
  /** The HTTP mailbox; empty: only the routes a factory gives. */
  readonly url: string;
  readonly afterMs?: number;
  readonly checkMs?: number;
  /** Tests: an in-memory mailbox. */
  readonly fetch?: typeof fetch;
}

/** What a route is asked: leave mail (''), take a page of yours, or say which you have. */
export type MailAction = '' | 'take' | 'done';

/** One way to a mailbox. */
export interface MailRoute {
  /** For logs only. */
  readonly name: string;
  /** Whether mail for `to` may go here (a factory's: they are a member of it, as you are). */
  serves(to: string): boolean;
  /** The kinds of frame it carries (none said: all). A drop carries messages only (BLG-1565). */
  readonly channels?: ReadonlySet<MailChannel>;
  /** One request; undefined when the mailbox couldn't be reached, `{ refused, error }` when it said no. */
  call(box: string, action: MailAction, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
}

/** The kinds of frame that may go by mail (the link's `t`; `dm`: a direct message or its receipt). */
export type MailChannel = 'gw' | 'share' | 'team' | 'dm';
const CHANNELS = new Set<string>(['gw', 'share', 'team', 'dm']);

interface Inside {
  readonly v: 1;
  readonly from: string;
  readonly to: string;
  readonly t: MailChannel;
  readonly p: unknown;
}

const TIMEOUT_MS = 15_000;
const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A mailbox over HTTP (the Worker's paths). */
export function httpRoute(url: string, fetchFn: typeof fetch = fetch): MailRoute {
  const base = url.replace(/\/+$/, '');
  return {
    name: 'http',
    serves: () => true,
    call: async (box, action, body) => {
      try {
        const res = await fetchFn(`${base}/v1/mail/${box}${action ? `/${action}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
        const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return res.ok ? answer : { refused: res.status, error: typeof answer.error === 'string' ? answer.error : 'Refused' };
      } catch {
        // Offline, or the mailbox is down: it's tried again later.
        return undefined;
      }
    },
  };
}

export interface MailboxDeps {
  /** A friend's card (undefined: not a friend, their mail isn't opened). */
  readonly cardOf: (peerId: string) => Card | undefined;
  /** Mail that checked out, handed on as if it came over their link. */
  readonly deliver: (from: string, t: MailChannel, p: unknown) => void;
  /** More routes, asked each time (the factories you are a member of). */
  readonly routes?: () => readonly MailRoute[];
  /** Something worth a line in the log (mail a route doesn't carry, dropped). */
  readonly note?: (line: string) => void;
}

/** Why a file didn't go by mail. */
export type FilePost = { readonly ok: true; readonly file: MailedFile } | { readonly ok: false; readonly why: string };

export class Mailbox {
  readonly afterMs: number;
  readonly checkMs: number;
  private readonly http: MailRoute | undefined;
  private checking: Promise<number> | undefined;
  /** Why the last put was refused, as the mailbox said (a full box). */
  lastRefusal: string | undefined;
  /** Files part-way into a friend's mailbox: the pieces each one took (so a dropped link goes on where it stopped). */
  private readonly filesSent = new Map<string, { readonly file: MailedFile; readonly done: Set<number> }>();

  constructor(
    private readonly keys: Pick<MeshKeys, 'identity' | 'card' | 'boxPrivate'>,
    opts: Partial<MailboxOptions> | undefined,
    private readonly deps: MailboxDeps,
  ) {
    this.http = opts?.url ? httpRoute(opts.url, opts.fetch) : undefined;
    this.afterMs = opts?.afterMs ?? MAIL_AFTER_MS;
    this.checkMs = opts?.checkMs ?? CHECK_MS;
  }

  private get me(): string {
    return this.keys.identity.peerId;
  }

  /** Every route there is now. */
  routes(): readonly MailRoute[] {
    return [...(this.http ? [this.http] : []), ...(this.deps.routes?.() ?? [])];
  }

  /** Whether there is any mailbox at all. */
  get active(): boolean {
    return this.routes().length > 0;
  }

  /** Whether mail for `to` has somewhere to go. */
  reaches(to: string): boolean {
    return this.routes().some((r) => r.serves(to));
  }

  /** Leave a frame in a friend's mailbox (each one that serves them); true once one has it. */
  async post(to: string, t: MailChannel, p: unknown): Promise<boolean> {
    const card = this.deps.cardOf(to);
    const routes = this.routes().filter((r) => r.serves(to) && (!r.channels || r.channels.has(t)));
    if (!card || !routes.length) return false;
    const inside: Inside = { v: 1, from: this.me, to, t, p };
    const sealed = JSON.stringify(sealTo(card.box, Buffer.from(JSON.stringify(inside)), `${MAIL_LABEL}:${to}`));
    const id = randomBytes(12).toString('base64url');
    const sig = signText(this.keys.identity, MAIL_LABEL, `put:${to}:${id}:${sha256Hex(sealed)}`);
    const body = { id, from: this.me, key: this.keys.identity.publicKey, sealed, sig };
    const answers = await Promise.all(routes.map((r) => r.call(to, '', body)));
    const took = answers.some((a) => Boolean(a?.ok));
    this.lastRefusal = took ? undefined : answers.map((a) => (typeof a?.error === 'string' ? a.error.slice(0, 200) : undefined)).find(Boolean);
    return took;
  }

  /**
   * Put a file in a friend's mailbox, piece by piece (BLG-1565): sealed with a key of its own that the
   * message carries (`file`). A dropped link goes on where it stopped the next time. Over
   * MAX_MAIL_FILE it isn't mailed; a full box says why.
   */
  async postFile(to: string, bytes: Buffer): Promise<FilePost> {
    if (bytes.length > MAX_MAIL_FILE) return { ok: false, why: 'Too big to mail: it goes when you’re both online' };
    const { file, pieces } = sealFile(bytes);
    const key = `${to}:${file.sha}`;
    const sent = this.filesSent.get(key) ?? { file, done: new Set<number>() };
    this.filesSent.delete(key);
    this.filesSent.set(key, sent);
    // Files that never finished aren't kept for ever (their keys among them): the oldest go first.
    while (this.filesSent.size > 50) this.filesSent.delete(this.filesSent.keys().next().value!);
    // The same file again: the same key and pieces as before, so the pieces already there count.
    const { pieces: same } = sent.file === file ? { pieces } : sealFile(bytes, Buffer.from(sent.file.key, 'base64'));
    for (const piece of same) {
      if (sent.done.has(piece.n)) continue;
      if (!(await this.post(to, 'dm', piece))) return { ok: false, why: this.lastRefusal ?? 'Their mailbox couldn’t be reached' };
      sent.done.add(piece.n);
    }
    this.filesSent.delete(key);
    return { ok: true, file: sent.file };
  }

  /** Take everything in your mailboxes (one check at a time); how many frames were handed on. */
  check(): Promise<number> {
    this.checking ??= this.takeEvery().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async takeEvery(): Promise<number> {
    let handed = 0;
    for (const route of this.routes()) handed += await this.takeAll(route);
    return handed;
  }

  /** Files part-way into mailboxes (tests). */
  filesPartWay(): number {
    return this.filesSent.size;
  }

  private async takeAll(route: MailRoute): Promise<number> {
    let handed = 0;
    for (let page = 0; page < 20; page++) {
      const at = Date.now();
      const res = await route.call(this.me, 'take', { key: this.keys.identity.publicKey, at, sig: signText(this.keys.identity, MAIL_LABEL, `take:${this.me}:${at}`) });
      const mail = Array.isArray(res?.mail) ? (res.mail as MailItem[]) : [];
      if (!mail.length) break;
      const done: string[] = [];
      for (const m of mail) {
        if (typeof m?.id !== 'string') continue;
        done.push(m.id);
        const opened = this.open(m);
        if (!opened) continue;
        // A route that carries messages only: anything else found there is dropped, and noted.
        if (route.channels && !route.channels.has(opened.t)) {
          this.deps.note?.(`mail: dropped a ${opened.t} frame from a mailbox that carries messages only`);
          continue;
        }
        try {
          this.deps.deliver(opened.from, opened.t, opened.p);
          handed++;
        } catch {
          // A frame its part couldn't take is still gone from the mailbox: it would fail again.
        }
      }
      const at2 = Date.now();
      await route.call(this.me, 'done', { key: this.keys.identity.publicKey, at: at2, ids: done, sig: signText(this.keys.identity, MAIL_LABEL, `done:${this.me}:${at2}:${done.join(',')}`) });
      if (!res?.more) break;
    }
    return handed;
  }

  /** Mail from a friend, signed by them and sealed to you; undefined for anything else. */
  private open(m: MailItem): Inside | undefined {
    const card = this.deps.cardOf(m.from);
    if (!card || card.publicKey !== m.key || typeof m.sealed !== 'string' || typeof m.sig !== 'string') return undefined;
    if (!verifyText(m.key, MAIL_LABEL, `put:${this.me}:${m.id}:${sha256Hex(m.sealed)}`, m.sig)) return undefined;
    let sealed: Sealed;
    try {
      sealed = JSON.parse(m.sealed) as Sealed;
    } catch {
      return undefined;
    }
    const plain = openSealed(this.keys, sealed, `${MAIL_LABEL}:${this.me}`);
    if (!plain) return undefined;
    try {
      const inside = JSON.parse(plain.toString('utf8')) as Inside;
      if (inside.v !== 1 || inside.from !== m.from || inside.to !== this.me || !CHANNELS.has(inside.t)) return undefined;
      return inside;
    } catch {
      return undefined;
    }
  }
}
