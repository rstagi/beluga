import { createHash } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { MAIL_TTL_MS, MAX_SEALED, handleMailbox } from '../../net/mailbox/handler.js';
import { type DropPass, type DropView, dropRule, passOpens } from '../../net/mesh/drop-pass.js';
import { DiskMailStore, boxName } from '../mailbox.js';

/**
 * The drop's store and rules (BLG-1565): members' boxes for their friends who are not members. Only
 * sealed mail, in its own folder: `in/<member>/` (friends' mail for a member) and
 * `out/<member>/<friend>/` (a member's mail for a friend), every name a hash.
 *
 * A friend comes in with a member's pass (drop-pass.ts `dropRule`): they put mail for that member and
 * take what that member left for them, nothing else. A member's own puts and takes come from the
 * factory's daemon (over the member's own link to the factory), never from the drop's listener.
 */

export interface DropLimits {
  /** One member's box (their friends' mail for them, and theirs for their friends). */
  readonly boxBytes: number;
  /** One friend's share of a member's box. */
  readonly friendShare: number;
  /** Links at once, from one address and in all. */
  readonly linksPerAddress: number;
  readonly links: number;
  /** Bytes a second taken in, in all. */
  readonly bytesPerSecond: number;
}

export const DEFAULT_DROP_LIMITS: DropLimits = { boxBytes: 1_000_000_000, friendShare: 0.25, linksPerAddress: 4, links: 256, bytesPerSecond: 8_000_000 };

export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const refuse = (status: number, error: string): Answer => ({ status, body: { error } });
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** Turn the handler's Request/Response into a plain answer. */
async function run(box: string, action: '' | 'take' | 'done', body: Record<string, unknown>, store: DiskMailStore, now: number): Promise<Answer> {
  const text = JSON.stringify(body);
  if (text.length > MAX_SEALED + 8_000) return refuse(413, 'Too big');
  const req = new Request(`http://drop/v1/mail/${box}${action ? `/${action}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text });
  const res = await handleMailbox(req, box, store, now);
  const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body: out };
}

export class DropCore {
  view: DropView;
  limits: DropLimits;
  private readonly stores = new Map<string, DiskMailStore>();
  private readonly now: () => number;

  constructor(
    readonly dir: string,
    opts: { readonly view?: DropView; readonly limits?: DropLimits; readonly now?: () => number; readonly log?: (line: string) => void } = {},
  ) {
    this.view = opts.view ?? { on: false, address: '', members: new Map(), takenBack: new Set() };
    this.limits = opts.limits ?? DEFAULT_DROP_LIMITS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
  }

  readonly log: (line: string) => void;

  private store(...parts: string[]): DiskMailStore {
    const dir = path.join(this.dir, ...parts);
    let s = this.stores.get(dir);
    if (!s) {
      s = new DiskMailStore(dir);
      this.stores.set(dir, s);
    }
    return s;
  }

  private inbox(member: string): DiskMailStore {
    return this.store('in', boxName(member));
  }

  private outbox(member: string, friend: string): DiskMailStore {
    return this.store('out', boxName(member), hash(`beluga-drop-friend:${friend}`));
  }

  /** Every store of a member's: their inbox and each friend's outbox. */
  private storesOf(member: string): DiskMailStore[] {
    const out = path.join(this.dir, 'out', boxName(member));
    let friends: string[] = [];
    try {
      friends = readdirSync(out).filter((n) => /^[0-9a-f]{32}$/.test(n));
    } catch {
      // None yet.
    }
    return [this.inbox(member), ...friends.map((f) => this.store('out', boxName(member), f))];
  }

  /** A member's box in use (what they see of their own). */
  usage(member: string): { readonly items: number; readonly bytes: number } {
    let items = 0;
    let bytes = 0;
    for (const s of this.storesOf(member)) {
      items += s.count();
      bytes += s.bytes();
    }
    return { items, bytes };
  }

  /** All mail in the drop: one total (what admins see). */
  total(): { readonly items: number; readonly bytes: number } {
    let items = 0;
    let bytes = 0;
    for (const member of this.memberFolders()) {
      for (const s of this.storesByFolder(member)) {
        items += s.count();
        bytes += s.bytes();
      }
    }
    return { items, bytes };
  }

  private memberFolders(): string[] {
    const names = new Set<string>();
    for (const side of ['in', 'out']) {
      try {
        for (const n of readdirSync(path.join(this.dir, side))) if (/^[0-9a-f]{32}$/.test(n)) names.add(n);
      } catch {
        // None yet.
      }
    }
    return [...names];
  }

  private storesByFolder(folder: string): DiskMailStore[] {
    let friends: string[] = [];
    try {
      friends = readdirSync(path.join(this.dir, 'out', folder)).filter((n) => /^[0-9a-f]{32}$/.test(n));
    } catch {
      // None.
    }
    return [this.store('in', folder), ...friends.map((f) => this.store('out', folder, f))];
  }

  /** Mail older than 7 days goes from every box (also from boxes nobody comes for). */
  async sweep(): Promise<void> {
    const before = this.now() - MAIL_TTL_MS;
    for (const folder of this.memberFolders()) for (const s of this.storesByFolder(folder)) await s.expire(before);
  }

  /** Before keeping mail for a member: the box and the friend's share have room, or why not. */
  private async room(member: string, from: string | undefined, bytes: number): Promise<Answer | undefined> {
    // What's past its 7 days doesn't count against them.
    for (const s of this.storesOf(member)) await s.expire(this.now() - MAIL_TTL_MS);
    const used = this.usage(member).bytes;
    if (used + bytes > this.limits.boxBytes) return refuse(507, 'Their mailbox is full: it takes more once they’ve taken what waits');
    if (from === undefined) return undefined;
    let mine = 0;
    for (const e of this.inbox(member).sorted()) if (e.from === from) mine += e.bytes;
    if (mine + bytes > this.limits.boxBytes * this.limits.friendShare) return refuse(507, 'Your share of their mailbox is full: it takes more once they’ve taken what waits');
    return undefined;
  }

  // ---- a friend, on the drop's listener (their pass already opened the door)

  /** A friend leaves mail for the member whose pass they hold. */
  async friendPut(pass: DropPass, linkAddr: string, to: string, body: Record<string, unknown>): Promise<Answer> {
    const from = typeof body.from === 'string' ? body.from : '';
    const verdict = dropRule(pass, linkAddr, { kind: 'put', to, from }, this.view, this.now());
    if (!verdict.ok) return refuse(403, verdict.why);
    const store = this.inbox(verdict.member);
    const size = typeof body.sealed === 'string' ? body.sealed.length : 0;
    if (!(await store.has(String(body.id)))) {
      const full = await this.room(verdict.member, from, size);
      if (full) return full;
    }
    return run(verdict.member, '', body, store, this.now());
  }

  /** A friend takes (or clears) what the member left for them. */
  async friendTake(pass: DropPass, linkAddr: string, action: 'take' | 'done', box: string, body: Record<string, unknown>): Promise<Answer> {
    const verdict = dropRule(pass, linkAddr, { kind: 'take', box }, this.view, this.now());
    if (!verdict.ok) return refuse(403, verdict.why);
    return run(verdict.friend, action, body, this.outbox(verdict.member, verdict.friend), this.now());
  }

  /** Whether a pass still opens the door (checked again on every request: a take-back works at once). */
  opens(pass: DropPass, linkAddr: string): boolean {
    return passOpens(pass, linkAddr, this.view, this.now()).ok;
  }

  // ---- a member, through the factory's daemon

  /** A member leaves mail for a friend of theirs (signed by the member, as all mail is). */
  async memberPut(member: string, friend: string, body: Record<string, unknown>): Promise<Answer> {
    if (!this.view.on || !this.view.members.has(member)) return refuse(403, 'Your mailbox for outside friends is off');
    if (body.from !== member) return refuse(403, 'Mail here is from the member whose link it came on');
    if (!/^[\w-]{32}$/.test(friend) || friend === member) return refuse(400, 'Not a mailbox');
    const store = this.outbox(member, friend);
    const size = typeof body.sealed === 'string' ? body.sealed.length : 0;
    if (!(await store.has(String(body.id)))) {
      const full = await this.room(member, undefined, size);
      if (full) return full;
    }
    return run(friend, '', body, store, this.now());
  }

  /** A member takes (or clears) what their friends left them. */
  async memberTake(member: string, action: 'take' | 'done', body: Record<string, unknown>): Promise<Answer> {
    if (!this.view.members.has(member) && this.inbox(member).count() === 0) return refuse(403, 'Your mailbox for outside friends is off');
    return run(member, action, body, this.inbox(member), this.now());
  }

  /** A member left, was removed, or turned their box off (after taking what was there): it's deleted. */
  dropMember(member: string): void {
    for (const side of ['in', 'out']) {
      const dir = path.join(this.dir, side, boxName(member));
      for (const key of [...this.stores.keys()]) if (key === dir || key.startsWith(`${dir}${path.sep}`)) this.stores.delete(key);
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
