import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { MAIL_TTL_MS, type MailItem, type MailStore, handleMailbox } from '../net/mailbox/handler.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { MailAction, MailRoute } from '../net/mesh/mailbox.js';
import type { MessageSocket } from '../net/transport.js';

/**
 * The factory keeps mail for its members (BLG-1561): the rules of src/net/mailbox/handler.ts (mail
 * sealed to the receiver's box key and signed by its sender, kept 7 days, taken and deleted only by
 * its owner), with a store on disk under ~/.beluga/factory/mail/ and two more rules:
 *
 * - Only members: mail comes in over a member's own link (the `mail` hello below), from that member
 *   only, for another member only. Anyone else's is refused before it is read.
 * - Caps: each member's box and all boxes together; when one is full, its oldest mail goes first.
 *
 * The factory reads nothing: it stores sealed text. A box's folder and its files are named by hashes
 * (of the receiver's id, of the mail's id), so the names hold no sender's id or address, and the log
 * says only how much. Admins see one total for all mail, never anything per member. A removed
 * member's box is deleted.
 */

/** One member's box: at most this much; past it, its oldest mail goes. */
export const BOX_MAX_BYTES = 32_000_000;
/** All boxes together. */
export const ALL_MAX_BYTES = 512_000_000;

const PEER = /^[\w-]{32}$/;
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
/** A box's folder name: not the member's id itself. */
export const boxName = (peerId: string): string => hash(`beluga-factory-box:${peerId}`).slice(0, 32);
const fileName = (item: Pick<MailItem, 'id' | 'at'>): string => `${String(item.at).padStart(15, '0')}-${hash(`beluga-factory-mail:${item.id}`).slice(0, 24)}.json`;

interface Entry {
  readonly id: string;
  readonly from: string;
  readonly at: number;
  readonly bytes: number;
  readonly file: string;
}

/** One member's box on disk. */
export class DiskMailStore implements MailStore {
  private index: Map<string, Entry> | undefined;

  constructor(readonly dir: string) {}

  private entries(): Map<string, Entry> {
    if (this.index) return this.index;
    const index = new Map<string, Entry>();
    let files: string[] = [];
    try {
      files = readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      // No box yet.
    }
    for (const file of files) {
      const m = readJson(path.join(this.dir, file)) as Partial<MailItem> | undefined;
      if (typeof m?.id !== 'string' || typeof m.from !== 'string' || typeof m.sealed !== 'string' || typeof m.at !== 'number') continue;
      index.set(m.id, { id: m.id, from: m.from, at: m.at, bytes: m.sealed.length, file });
    }
    this.index = index;
    return index;
  }

  /** Oldest first. */
  sorted(): Entry[] {
    return [...this.entries().values()].sort((a, b) => a.at - b.at || a.file.localeCompare(b.file));
  }

  bytes(): number {
    let n = 0;
    for (const e of this.entries().values()) n += e.bytes;
    return n;
  }

  count(): number {
    return this.entries().size;
  }

  has = async (id: string): Promise<boolean> => this.entries().has(id);

  put = async (given: MailItem): Promise<void> => {
    // Each box's times only go up, so "oldest first" is one order, even for mail kept in the same millisecond.
    let last = 0;
    for (const e of this.entries().values()) last = Math.max(last, e.at);
    const item = { ...given, at: Math.max(given.at, last + 1) };
    const file = fileName(item);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeJson(path.join(this.dir, file), item);
    this.entries().set(item.id, { id: item.id, from: item.from, at: item.at, bytes: item.sealed.length, file });
  };

  usage = async (from: string) => {
    let items = 0;
    let bytes = 0;
    let fromOne = 0;
    for (const e of this.entries().values()) {
      items++;
      bytes += e.bytes;
      if (e.from === from) fromOne++;
    }
    return { items, bytes, fromOne };
  };

  list = async (limit: number): Promise<readonly MailItem[]> =>
    this.sorted()
      .slice(0, limit)
      .flatMap((e) => {
        try {
          return [JSON.parse(readFileSync(path.join(this.dir, e.file), 'utf8')) as MailItem];
        } catch {
          return [];
        }
      });

  remove = async (ids: readonly string[]): Promise<void> => {
    const index = this.entries();
    for (const id of ids) {
      const e = index.get(id);
      if (!e) continue;
      rmSync(path.join(this.dir, e.file), { force: true });
      index.delete(id);
    }
  };

  expire = async (before: number): Promise<void> => {
    await this.remove(this.sorted().filter((e) => e.at < before).map((e) => e.id));
  };
}

/** A request over the mail link: the first frame, and the only one. */
interface MailRequest {
  readonly t: 'mail';
  readonly v: 1;
  readonly action: MailAction;
  readonly box: string;
  readonly body: Record<string, unknown>;
  /** For the drop (BLG-1565): mail with a friend who isn't a member, or the member's take-back list. */
  readonly drop?: 'mail' | 'takeback';
}

/** The answer, then the link closes. */
interface MailAnswer {
  readonly t: 'mail_res';
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const parseRequest = (text: string): MailRequest | undefined => {
  try {
    const v = JSON.parse(text) as Partial<MailRequest>;
    if (v?.t !== 'mail' || v.v !== 1 || (v.action !== '' && v.action !== 'take' && v.action !== 'done')) return undefined;
    if (typeof v.box !== 'string' || !PEER.test(v.box) || !v.body || typeof v.body !== 'object' || Array.isArray(v.body)) return undefined;
    if (v.drop !== undefined && v.drop !== 'mail' && v.drop !== 'takeback') return undefined;
    return v as MailRequest;
  } catch {
    return undefined;
  }
};

/** Whether a member's link opened for mail (its first frame). */
export const isMailHello = (text: string): boolean => text.startsWith('{"t":"mail"');

export interface FactoryMailboxOptions {
  /** ~/.beluga/factory/mail */
  readonly dir: string;
  /** Whether `peerId` is a member now. */
  readonly isMember: (peerId: string) => boolean;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  readonly boxMaxBytes?: number;
  readonly allMaxBytes?: number;
  /** The drop, for members' mail with friends who aren't members (BLG-1565). */
  readonly drop?: () => { call(asker: string, action: MailAction, box: string, body: Record<string, unknown>): Promise<{ readonly status: number; readonly body: Record<string, unknown> }>; takeBack(asker: string, raw: unknown): boolean } | undefined;
}

export class FactoryMailbox {
  private readonly boxes = new Map<string, DiskMailStore>();
  private readonly now: () => number;

  constructor(private readonly opts: FactoryMailboxOptions) {
    this.now = opts.now ?? Date.now;
  }

  private box(peerId: string): DiskMailStore {
    const name = boxName(peerId);
    let store = this.boxes.get(name);
    if (!store) {
      store = new DiskMailStore(path.join(this.opts.dir, name));
      this.boxes.set(name, store);
    }
    return store;
  }

  /** Every box on disk (a restart finds them by their folders). */
  private all(): DiskMailStore[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.opts.dir).filter((n) => /^[0-9a-f]{32}$/.test(n) && statSync(path.join(this.opts.dir, n)).isDirectory());
    } catch {
      // No mail yet.
    }
    for (const n of names) if (!this.boxes.has(n)) this.boxes.set(n, new DiskMailStore(path.join(this.opts.dir, n)));
    return [...this.boxes.values()];
  }

  /**
   * One request from a member over their own link (`asker`: whose link it is). Mail may only come
   * from the asker and go to a member; a box is taken or cleared only by its owner (the handler checks
   * their signature too).
   */
  async handle(asker: string, action: MailAction, to: string, body: Record<string, unknown>): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
    if (!this.opts.isMember(asker)) return { status: 403, body: { error: 'Only members of this factory leave or take mail here' } };
    if (!PEER.test(to) || !this.opts.isMember(to)) return { status: 403, body: { error: 'That person isn’t a member of this factory' } };
    if (action === '' && body.from !== asker) return { status: 403, body: { error: 'Mail here is from the member whose link it came on' } };
    if (action !== '' && to !== asker) return { status: 403, body: { error: 'Not yours' } };
    const store = this.box(to);
    const now = this.now();
    if (action === '' && typeof body.sealed === 'string' && !(await store.has(String(body.id)))) this.makeRoom(store, body.sealed.length, now);
    const req = new Request(`http://factory/v1/mail/${to}${action ? `/${action}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const res = await handleMailbox(req, to, store, now);
    const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (action === '' && res.ok && !out.kept) this.opts.log?.(`factory mail: kept one (${this.total().items} waiting in all)`);
    if (!res.ok) this.opts.log?.(`factory mail: refused a request (${res.status})`);
    return { status: res.status, body: out };
  }

  /** Before keeping `bytes` more in `store`: its oldest mail goes past its cap, the oldest of all past the cap for all. */
  private makeRoom(store: DiskMailStore, bytes: number, now: number): void {
    const boxMax = this.opts.boxMaxBytes ?? BOX_MAX_BYTES;
    const allMax = this.opts.allMaxBytes ?? ALL_MAX_BYTES;
    void store.expire(now - MAIL_TTL_MS);
    for (const e of store.sorted()) {
      if (store.bytes() + bytes <= boxMax) break;
      void store.remove([e.id]);
    }
    let total = this.total().bytes;
    if (total + bytes <= allMax) return;
    const oldest = this.all()
      .flatMap((s) => s.sorted().map((e) => ({ s, e })))
      .sort((a, b) => a.e.at - b.e.at);
    for (const { s, e } of oldest) {
      if (total + bytes <= allMax) break;
      void s.remove([e.id]);
      total -= e.bytes;
    }
  }

  /** All mail waiting here, one total (what admins see). */
  total(): { readonly items: number; readonly bytes: number } {
    let items = 0;
    let bytes = 0;
    for (const s of this.all()) {
      items += s.count();
      bytes += s.bytes();
    }
    return { items, bytes };
  }

  /** A member was removed (or left): their box is deleted. */
  drop(peerId: string): void {
    const name = boxName(peerId);
    this.boxes.delete(name);
    rmSync(path.join(this.opts.dir, name), { recursive: true, force: true });
  }

  private async route(asker: string, req: MailRequest): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
    if (!req.drop) return this.handle(asker, req.action, req.box, req.body);
    const drop = this.opts.drop?.();
    if (!drop || !this.opts.isMember(asker)) return { status: 403, body: { error: 'This factory doesn’t keep mail for outside friends' } };
    if (req.drop === 'takeback') return drop.takeBack(asker, req.body.list) ? { status: 200, body: { ok: true } } : { status: 400, body: { error: 'Not a take-back list of yours' } };
    if (req.action === '' && req.body.from !== asker) return { status: 403, body: { error: 'Mail here is from the member whose link it came on' } };
    return drop.call(asker, req.action, req.box, req.body);
  }

  /** A member's link opened for mail: answer its one request, then close. */
  serve(socket: MessageSocket, asker: string, first: string): void {
    const req = parseRequest(first);
    if (!req) return socket.close(4001, 'Not a mail request');
    void this.route(asker, req)
      .catch(() => ({ status: 500, body: { error: 'It failed' } }))
      .then((answer) => {
        if (!socket.isOpen) return;
        socket.send(JSON.stringify({ t: 'mail_res', ...answer } satisfies MailAnswer));
        socket.close(1000);
      });
  }
}

/** A member's side: one request on a fresh link to the factory (its first frame), and its answer. */
export function mailOverLink(socket: MessageSocket, action: MailAction, box: string, body: Record<string, unknown>, timeoutMs = 20_000, drop?: MailRequest['drop']): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: Record<string, unknown> | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
      if (socket.isOpen) socket.close(1000);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    timer.unref?.();
    socket.on('message', (text) => {
      try {
        const v = JSON.parse(text) as Partial<MailAnswer>;
        if (v?.t !== 'mail_res') return;
        const body = v.body && typeof v.body === 'object' ? v.body : {};
        if (typeof v.status !== 'number') return finish(undefined);
        finish(v.status < 300 ? body : { refused: v.status, error: typeof body.error === 'string' ? body.error : 'Refused' });
      } catch {
        finish(undefined);
      }
    });
    socket.once('close', () => finish(undefined));
    socket.send(JSON.stringify({ t: 'mail', v: 1, action, box, body, ...(drop ? { drop } : {}) } satisfies MailRequest));
  });
}

/**
 * A factory you're a member of, as a way to friends' mailboxes: for friends who are members there too,
 * or (`drop`, BLG-1565) for friends who aren't, through your box at its drop (messages only).
 */
export function factoryRoute(opts: { readonly members: () => readonly string[]; readonly open: () => Promise<MessageSocket>; readonly drop?: () => boolean }): MailRoute {
  const drop = opts.drop;
  return {
    name: drop ? 'factory-drop' : 'factory',
    serves: (to) => (drop ? drop() && !opts.members().includes(to) : opts.members().includes(to)),
    ...(drop ? { channels: new Set(['dm'] as const) } : {}),
    call: async (box, action, body) => {
      if (drop && !drop()) return undefined;
      try {
        return await mailOverLink(await opts.open(), action, box, body, 20_000, drop ? 'mail' : undefined);
      } catch {
        // The factory couldn't be reached: tried again later.
        return undefined;
      }
    },
  };
}
