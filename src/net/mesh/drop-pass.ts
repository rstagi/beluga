import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type Identity, peerIdFor } from '../crypto.js';
import { signText, verifyText } from './keys.js';

/**
 * A pass to a member's box at a factory's drop (BLG-1565): a short statement signed by the member's
 * identity key: "this friend (their peer id, and the address key their computer links with) may use
 * my box at this drop's address for mail with me, until then". The drop takes it only on a link whose
 * Noise key is that address key, so a pass someone copied or leaked works for nobody else.
 *
 * A member takes passes back with a signed list (newest wins); the drop refuses those at once. The
 * drop keeps no list of anyone's friends: only what a pass shows it.
 *
 * `dropRule` is the whole rule, checked on every put and take: one end is always the member.
 */

export const PASS_LABEL = 'beluga-drop-pass-v1';
export const TAKE_BACK_LABEL = 'beluga-drop-takeback-v1';
/** A pass lasts this long; the member's Beluga gives a new one before it ends. */
export const PASS_TTL_MS = 30 * 86_400_000;
/** A pass is given again once it has less than this left. */
export const RENEW_BEFORE_MS = 7 * 86_400_000;

const PEER = z.string().regex(/^[\w-]{32}$/);
const HEX32 = z.string().regex(/^[0-9a-f]{64}$/);
/** An Ed25519 key as SPKI DER (44 bytes) and a signature (64 bytes), each in its one canonical base64. */
const KEY = z.string().regex(/^[A-Za-z0-9+/]{59}=$/);
const SIG = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
/** Base64 that decodes and encodes back to itself (no other spelling of the same bytes). */
const canonical = (s: string): boolean => Buffer.from(s, 'base64').toString('base64') === s;
/** How far a pass may reach: its life, and a day of clocks that disagree. */
const MAX_REACH_MS = 30 * 86_400_000 + 86_400_000;

/** A pass, of fixed shape and size. */
export const DropPass = z
  .object({
    v: z.literal(1),
    member: PEER,
    /** The member's identity key (base64 SPKI DER): its hash is `member`. */
    key: KEY,
    friend: PEER,
    /** The friend's computer's address key (hex), the Noise key its link to the drop must have. */
    addr: HEX32,
    /** The drop's address (hex). */
    drop: HEX32,
    until: z.number().int().positive(),
    sig: SIG,
  })
  .strict();
export type DropPass = z.infer<typeof DropPass>;

/** The passes a member took back (their ids), signed by them. */
export const TakeBack = z
  .object({
    v: z.literal(1),
    member: PEER,
    key: KEY,
    ids: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(500),
    at: z.number().int().positive(),
    sig: SIG,
  })
  .strict();
export type TakeBack = z.infer<typeof TakeBack>;

const passText = (p: Omit<DropPass, 'sig' | 'v' | 'key'>): string => `${p.member}:${p.friend}:${p.addr}:${p.drop}:${p.until}`;
const takeBackText = (t: Pick<TakeBack, 'member' | 'ids' | 'at'>): string => `${t.member}:${t.at}:${t.ids.join(',')}`;

/** A pass's id (what a take-back names). */
export const passId = (p: Pick<DropPass, 'sig'>): string => createHash('sha256').update(Buffer.from(p.sig, 'base64')).digest('hex').slice(0, 32);

/** A member gives a friend a pass. */
export function makePass(member: Identity, to: { readonly friend: string; readonly addr: string; readonly drop: string; readonly until: number }): DropPass {
  const body = { member: member.peerId, friend: to.friend, addr: to.addr, drop: to.drop, until: to.until };
  return DropPass.parse({ v: 1, ...body, key: member.publicKey, sig: signText(member, PASS_LABEL, passText(body)) });
}

/** A member takes passes back (the whole list each time: the newest wins). */
export function makeTakeBack(member: Identity, ids: readonly string[], at = Date.now()): TakeBack {
  const body = { member: member.peerId, ids: [...ids].slice(-500), at };
  return TakeBack.parse({ v: 1, ...body, key: member.publicKey, sig: signText(member, TAKE_BACK_LABEL, takeBackText(body)) });
}

/** A pass that is shaped right and signed by its member; nothing in it is used before this. */
export function signedPass(raw: unknown): DropPass | undefined {
  const parsed = DropPass.safeParse(raw);
  if (!parsed.success) return undefined;
  const p = parsed.data;
  if (!canonical(p.sig) || !canonical(p.key) || !verifyText(p.key, PASS_LABEL, passText(p), p.sig)) return undefined;
  return peerIdFor(p.key) === p.member ? p : undefined;
}

/** A take-back list signed by its member. */
export function signedTakeBack(raw: unknown): TakeBack | undefined {
  const parsed = TakeBack.safeParse(raw);
  if (!parsed.success) return undefined;
  const t = parsed.data;
  if (!canonical(t.sig) || !canonical(t.key) || !verifyText(t.key, TAKE_BACK_LABEL, takeBackText(t), t.sig)) return undefined;
  return peerIdFor(t.key) === t.member ? t : undefined;
}

/** What the drop knows when it checks a pass: given by the factory's daemon, nothing else. */
export interface DropView {
  /** The admins' switch: off, nothing is reachable. */
  readonly on: boolean;
  /** The drop's own address (hex). */
  readonly address: string;
  /** Each member with their switch on: their identity key. A member not here has no box. */
  readonly members: ReadonlyMap<string, string>;
  /** Passes taken back, by id. */
  readonly takenBack: ReadonlySet<string>;
}

/** What a friend asks on their link: leave mail (to, from), or take theirs. */
export type DropAsk = { readonly kind: 'put'; readonly to: string; readonly from: string } | { readonly kind: 'take'; readonly box: string };

export type DropVerdict = { readonly ok: true; readonly member: string; readonly friend: string } | { readonly ok: false; readonly why: string };

/** Whether `pass` (already signed, see signedPass) opens the door on a link with Noise key `linkAddr`. */
export function passOpens(pass: DropPass, linkAddr: string, view: DropView, now: number): DropVerdict {
  if (!view.on) return { ok: false, why: 'This mailbox is off' };
  if (pass.drop !== view.address) return { ok: false, why: 'That pass is for another mailbox' };
  if (pass.addr !== linkAddr) return { ok: false, why: 'That pass isn’t for this computer' };
  if (pass.until <= now) return { ok: false, why: 'That pass has ended' };
  if (pass.until > now + MAX_REACH_MS) return { ok: false, why: 'That pass reaches too far' };
  if (view.takenBack.has(passId(pass))) return { ok: false, why: 'That pass was taken back' };
  if (view.members.get(pass.member) !== pass.key) return { ok: false, why: 'Nobody keeps a mailbox here for that pass' };
  if (pass.friend === pass.member) return { ok: false, why: 'A member uses their own link' };
  return { ok: true, member: pass.member, friend: pass.friend };
}

/**
 * The rule (one end is always the member): a put goes only to the member whose pass it is, from the
 * friend it names; a take is only of the mail that member left for that friend. Mail between two
 * outsiders, or for another member, is refused whatever passes anyone holds.
 */
export function dropRule(pass: DropPass, linkAddr: string, ask: DropAsk, view: DropView, now: number): DropVerdict {
  const door = passOpens(pass, linkAddr, view, now);
  if (!door.ok) return door;
  if (ask.kind === 'put') {
    if (ask.from !== pass.friend) return { ok: false, why: 'Mail here is from the friend the pass names' };
    if (ask.to !== pass.member) return { ok: false, why: 'This mailbox keeps mail for its member only' };
    return door;
  }
  if (ask.box !== pass.friend) return { ok: false, why: 'Not yours' };
  return door;
}
