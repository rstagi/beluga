import { z } from 'zod';
import { roleOf, verifyForget, verifyRoster } from '../companion/device-crypto.js';
import { type DeviceCert, DeviceRoster, Forget, MAX_FORGOTTEN } from '../companion/protocol.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type Card, verifyCard } from '../net/mesh/keys.js';
import { Role } from '../shared/factory.js';

/**
 * A factory's member book (BLG-1522), in ~/.beluga/factory/members.json (0600): who its members are
 * (each one's account, proven by their card), their role, when they joined or were removed, and each
 * member's newest device roster, signed by that member's identity.
 *
 * The factory's firewall asks `admit`: a link key comes in only when it is an app of a live member's
 * newest roster, never forgotten. Forgets only add up, as in a device set; a removed member's devices
 * are cut off at once. The last admin can't be removed, leave, or be made a member.
 */

const CardSchema = z.object({
  peerId: z.string().min(1).max(200),
  publicKey: z.string().min(1).max(200),
  address: z.string().regex(/^[0-9a-f]{64}$/),
  box: z.string().regex(/^[0-9a-f]{64}$/),
  sig: z.string().min(1).max(200),
});

export const MemberRecord = z.object({
  peerId: z.string().min(1).max(200),
  card: CardSchema,
  name: z.string().min(1).max(120),
  role: Role,
  joinedAt: z.number().int().nonnegative(),
  removedAt: z.number().int().nonnegative().optional(),
  roster: DeviceRoster.optional(),
  forgotten: z.array(Forget).max(MAX_FORGOTTEN).default([]),
});
export type MemberRecord = z.infer<typeof MemberRecord>;

export const JoinRequestRecord = z.object({
  peerId: z.string().min(1).max(200),
  card: CardSchema,
  name: z.string().min(1).max(120),
  at: z.number().int().nonnegative(),
  roster: DeviceRoster.optional(),
});
export type JoinRequestRecord = z.infer<typeof JoinRequestRecord>;

const BookFile = z.object({
  v: z.literal(1),
  members: z.array(MemberRecord).max(1000).default([]),
  requests: z.array(JoinRequestRecord).max(200).default([]),
});
type BookFile = z.infer<typeof BookFile>;

/** Who a link belongs to at the firewall: a live member, and which device of theirs. */
export interface Admitted {
  readonly member: MemberRecord;
  readonly cert: DeviceCert;
}

export class FactoryError extends Error {}

const MAX_NAME = 120;
const cleanName = (raw: string): string =>
  raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, MAX_NAME) || 'Member';

const covers = (f: Forget, cert: Pick<DeviceCert, 'device' | 'issuedAt'>): boolean => f.device === cert.device && f.at >= cert.issuedAt;

export interface MemberBookOptions {
  readonly file: string;
  readonly now?: () => number;
}

export class MemberBook {
  private state: BookFile;
  private readonly now: () => number;
  private readonly listeners = new Set<(cutOff: readonly DeviceCert[]) => void>();

  constructor(private readonly opts: MemberBookOptions) {
    this.now = opts.now ?? Date.now;
    const parsed = BookFile.safeParse(readJson(opts.file));
    this.state = parsed.success ? parsed.data : { v: 1, members: [], requests: [] };
  }

  /** Every member ever, removed ones too. */
  all(): readonly MemberRecord[] {
    return this.state.members;
  }

  /** The members now (not removed). */
  live(): readonly MemberRecord[] {
    return this.state.members.filter((m) => m.removedAt === undefined);
  }

  get(peerId: string): MemberRecord | undefined {
    return this.live().find((m) => m.peerId === peerId);
  }

  /** A live member by peer id or by name (the CLI's `remove <name>`), names compared without case. */
  find(which: string): MemberRecord | undefined {
    const lower = which.trim().toLowerCase();
    return this.get(which) ?? this.live().find((m) => m.name.toLowerCase() === lower);
  }

  isAdmin(peerId: string): boolean {
    return this.get(peerId)?.role === 'admin';
  }

  admins(): readonly MemberRecord[] {
    return this.live().filter((m) => m.role === 'admin');
  }

  requests(): readonly JoinRequestRecord[] {
    return this.state.requests;
  }

  /** Listen for changes; `cutOff`: devices that may no longer come in (close their links). */
  onChange(listener: (cutOff: readonly DeviceCert[]) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  // ---- joining

  /**
   * Someone proved their card with an invite: they are a member now (again, if they were removed),
   * with `role`. Their roster comes along when their app sent it. A member already in keeps their role.
   */
  join(card: Card, name: string, role: Role, roster?: DeviceRoster): MemberRecord {
    if (!verifyCard(card)) throw new FactoryError('That account’s card doesn’t check out');
    const current = this.get(card.peerId);
    const record: MemberRecord = current
      ? { ...current, card, name: cleanName(name) }
      : { peerId: card.peerId, card, name: cleanName(name), role, joinedAt: this.now(), forgotten: [] };
    const members = [...this.state.members.filter((m) => m.peerId !== card.peerId), record];
    const requests = this.state.requests.filter((r) => r.peerId !== card.peerId);
    this.state = { ...this.state, members, requests };
    if (roster) this.applyRoster(card.peerId, roster);
    this.save([]);
    return this.get(card.peerId)!;
  }

  /** Someone used a request link: they wait for an admin. A member already in is let in as they are. */
  request(card: Card, name: string, roster?: DeviceRoster): JoinRequestRecord {
    if (!verifyCard(card)) throw new FactoryError('That account’s card doesn’t check out');
    const req: JoinRequestRecord = { peerId: card.peerId, card, name: cleanName(name), at: this.now(), ...(roster ? { roster } : {}) };
    this.state = { ...this.state, requests: [...this.state.requests.filter((r) => r.peerId !== card.peerId), req].slice(-200) };
    this.save([]);
    return req;
  }

  /** An admin lets a request in (as a member). */
  approve(by: string, peerId: string): MemberRecord {
    this.mustBeAdmin(by);
    const req = this.state.requests.find((r) => r.peerId === peerId);
    if (!req) throw new FactoryError('Nobody is waiting with that id');
    return this.join(req.card as Card, req.name, 'member', req.roster);
  }

  decline(by: string, peerId: string): void {
    this.mustBeAdmin(by);
    this.state = { ...this.state, requests: this.state.requests.filter((r) => r.peerId !== peerId) };
    this.save([]);
  }

  // ---- roles

  /** An admin changes a member's role. The last admin can't be made a member. */
  setRole(by: string, peerId: string, role: Role): MemberRecord {
    this.mustBeAdmin(by);
    const target = this.mustBeMember(peerId);
    if (target.role === role) return target;
    if (role === 'member' && this.isLastAdmin(peerId)) throw new FactoryError('The factory needs an admin: make someone else an admin first');
    this.replace({ ...target, role });
    this.save([]);
    return this.get(peerId)!;
  }

  /** An admin removes a member (or a member leaves: `by` is themselves). The last admin can't go. */
  remove(by: string, peerId: string): MemberRecord {
    if (by !== peerId) this.mustBeAdmin(by);
    const target = this.mustBeMember(peerId);
    if (this.isLastAdmin(peerId)) throw new FactoryError('The factory needs an admin: make someone else an admin first');
    const cutOff = this.devicesOf(target);
    this.replace({ ...target, removedAt: this.now() });
    this.save(cutOff);
    return target;
  }

  leave(peerId: string): MemberRecord {
    return this.remove(peerId, peerId);
  }

  private isLastAdmin(peerId: string): boolean {
    const admins = this.admins();
    return admins.length === 1 && admins[0]!.peerId === peerId;
  }

  private mustBeAdmin(peerId: string): void {
    if (!this.isAdmin(peerId)) throw new FactoryError('Only an admin of this factory can do that');
  }

  private mustBeMember(peerId: string): MemberRecord {
    const m = this.get(peerId);
    if (!m) throw new FactoryError('That person isn’t a member of this factory');
    return m;
  }

  // ---- each member's devices

  /**
   * A member's app tells their roster: kept when their identity signed it and it's newer than the one
   * kept; forgets signed by them (or a device of theirs) add up. Returns the devices newly cut off.
   */
  takeRoster(peerId: string, roster: DeviceRoster | undefined, forgotten: readonly Forget[] = []): DeviceCert[] {
    const before = this.get(peerId);
    if (!before) return [];
    const was = this.devicesOf(before);
    const changed = this.applyRoster(peerId, roster, forgotten);
    if (!changed) return [];
    const now = new Set(this.devicesOf(this.get(peerId)!).map((c) => c.device));
    const cutOff = was.filter((c) => !now.has(c.device));
    this.save(cutOff);
    return cutOff;
  }

  private applyRoster(peerId: string, roster: DeviceRoster | undefined, forgotten: readonly Forget[] = []): boolean {
    const m = this.get(peerId);
    if (!m) return false;
    const genuine = roster !== undefined && roster.owner === m.peerId && roster.ownerKey === m.card.publicKey && verifyRoster(roster);
    const newer = genuine && roster.seq > (m.roster?.seq ?? 0);
    const kept = newer ? roster : m.roster;
    const signers = new Set((kept?.devices ?? []).filter((c) => roleOf(c) !== 'phone').map((c) => c.device));
    const known = new Set(m.forgotten.map((f) => `${f.device}:${f.at}`));
    const incoming = [...forgotten, ...(newer ? roster.forgotten : [])];
    const fresh = incoming.filter((f) => !known.has(`${f.device}:${f.at}`) && (f.by === 'identity' || signers.has(f.by)) && verifyForget(f, m.card.publicKey));
    if (!newer && !fresh.length) return false;
    const seen = new Map<string, Forget>();
    for (const f of [...m.forgotten, ...fresh]) seen.set(`${f.device}:${f.at}`, f);
    const all = [...seen.values()].sort((a, b) => a.at - b.at).slice(-MAX_FORGOTTEN);
    this.replace({ ...m, ...(kept ? { roster: kept } : {}), forgotten: all });
    return true;
  }

  /** A member's devices that still hold: in their newest roster, never forgotten. */
  devicesOf(m: MemberRecord): DeviceCert[] {
    if (m.removedAt !== undefined) return [];
    return (m.roster?.devices ?? []).filter((c) => !m.forgotten.some((f) => covers(f, c)));
  }

  /**
   * The firewall's question: an app (or peer) of a live member, by its link key (hex). A phone, a
   * headless computer, a device not in any roster, a forgotten one or a removed member's: refused.
   */
  admit(linkHex: string): Admitted | undefined {
    for (const member of this.live()) {
      const cert = this.devicesOf(member).find((c) => c.link === linkHex && roleOf(c) === 'app');
      if (cert) return { member, cert };
    }
    return undefined;
  }

  /** A phone of a live member, by its link key: it comes in as a phone of theirs (BLG-1570). */
  admitPhone(linkHex: string): Admitted | undefined {
    for (const member of this.live()) {
      const cert = this.devicesOf(member).find((c) => c.link === linkHex && roleOf(c) === 'phone');
      if (cert) return { member, cert };
    }
    return undefined;
  }

  // ---- inside

  private replace(record: MemberRecord): void {
    this.state = { ...this.state, members: this.state.members.map((m) => (m.peerId === record.peerId ? record : m)) };
  }

  private save(cutOff: readonly DeviceCert[]): void {
    writeJson(this.opts.file, this.state);
    for (const l of [...this.listeners]) l(cutOff);
  }
}
