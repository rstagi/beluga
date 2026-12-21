import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Identity } from '../crypto.js';
import { type Dm, type DmBook, OUTBOX_TTL_MS } from './dms.js';
import { parseExtras } from './extras.js';
import { canonical } from './files.js';
import { signText, verifyText } from './keys.js';
import type { MeshLink } from './link.js';
import { PeerIdSchema } from './schemas.js';
import type { ChatExtras } from './views.js';
import type { LinkMessage } from './wire.js';

/**
 * A friend fills your gaps (BLG-1483). When a computer of yours links to a friend, the two compare
 * the thread they share, recent part only: one digest first (`dm_sum`), the ids when it differs
 * (`dm_have`), then each sends what the other lacks (`dm_fill`). So a computer of yours that was
 * off while the others talked catches up from the friend, with none of your other computers on.
 *
 * A friend's own messages need nothing more: they come over their link, which is theirs. A message
 * handed back as written by you counts only with your account's signature on it: each `dm` (and
 * each edit) you send carries one, the friend's Beluga keeps it with the message and hands it back.
 * Without one that checks out, it isn't taken as yours.
 */

/** How far back two computers compare a thread. */
export const FILL_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** Ids compared at most (the newest). */
export const FILL_IDS = 2_000;
const FILL_BATCH = 200;
const FILL_BYTES = 512 * 1024;

const DM_LABEL = 'beluga-dm-v1';
const EDIT_LABEL = 'beluga-dm-edit-v1';

/** What your signature on a message covers: who, to whom, when, and its words and extras. */
const dmText = (dm: { id: string; from: string; to: string; ts: number; text: string; x?: ChatExtras | undefined }): string => canonical({ id: dm.id, from: dm.from, to: dm.to, ts: dm.ts, text: dm.text, x: dm.x ?? null });

export const signDm = (identity: Identity, dm: Parameters<typeof dmText>[0]): string => signText(identity, DM_LABEL, dmText(dm));
export const verifyDm = (publicKey: string, dm: Parameters<typeof dmText>[0], sig: string): boolean => verifyText(publicKey, DM_LABEL, dmText(dm), sig);
export const signEdit = (identity: Identity, id: string, at: number, text: string): string => signText(identity, EDIT_LABEL, canonical({ id, at, text }));
export const verifyEdit = (publicKey: string, id: string, at: number, text: string, sig: string): boolean => verifyText(publicKey, EDIT_LABEL, canonical({ id, at, text }), sig);

/**
 * The ids a thread knows written since `since` (messages and deleted ones), newest first, at most
 * FILL_IDS; `since` moves up to the oldest kept when there are more.
 */
export function windowOf(written: ReadonlyMap<string, number>, since: number): { readonly since: number; readonly ids: string[] } {
  const inside = [...written].filter(([, ts]) => ts >= since).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (inside.length <= FILL_IDS) return { since, ids: inside.map(([id]) => id) };
  const kept = inside.slice(0, FILL_IDS);
  const oldest = kept.at(-1)![1];
  // Never cut between two messages written at the same moment: both sides must agree on the window.
  return { since: oldest + 1, ids: kept.filter(([, ts]) => ts > oldest).map(([id]) => id) };
}

export const digestOf = (ids: readonly string[]): string => createHash('sha256').update([...ids].sort().join(',')).digest('base64url').slice(0, 22);

const MsgId = z.string().regex(/^[\w-]{8,64}$/);
const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** One message handed over: `a` wrote it; `text` its first words, `ed` its latest edit. */
export const FillItem = z.object({
  id: MsgId,
  a: PeerIdSchema,
  ts: Ts,
  text: z.string().max(8_000),
  x: z.unknown().optional(),
  sig: z.string().max(200).optional(),
  ed: z.object({ text: z.string().max(8_000), at: Ts, sig: z.string().max(200).optional() }).optional(),
});
export type FillItem = z.infer<typeof FillItem>;

export interface DmFillHost {
  readonly me: string;
  /** Your account's identity key (base64): what your signatures are checked with. */
  readonly myKey: string;
  readonly dms: DmBook;
  /** Messages a friend handed over that are new here (they go to screens and your other computers). */
  took(peerId: string, dms: readonly Dm[]): void;
  readonly now?: () => number;
}

/** A message as it's handed over. */
export function fillItemOf(dm: Dm): FillItem {
  return {
    id: dm.id,
    a: dm.from,
    ts: dm.ts,
    text: dm.orig ?? dm.text,
    ...(dm.x ? { x: dm.x } : {}),
    ...(dm.sig ? { sig: dm.sig } : {}),
    ...(dm.edited !== undefined ? { ed: { text: dm.text, at: dm.edited, ...(dm.esig ? { sig: dm.esig } : {}) } } : {}),
  };
}

/**
 * A message a friend (`peerId`) handed over, as this computer may keep it: theirs as it came; yours
 * only when your signature checks out (an edit only with its own). Undefined: not taken.
 */
export function takeFillItem(item: FillItem, peerId: string, me: string, myKey: string): Dm | undefined {
  const x = parseExtras(item.x);
  const theirs = item.a === peerId;
  if (!theirs && item.a !== me) return undefined;
  const dm: Dm = { id: item.id, from: item.a, to: theirs ? me : peerId, text: item.text, ts: item.ts, ...(x ? { x } : {}), ...(item.sig ? { sig: item.sig } : {}) };
  if (!theirs && (!item.sig || !verifyDm(myKey, dm, item.sig))) return undefined;
  const ed = item.ed;
  if (!ed || (!theirs && (!ed.sig || !verifyEdit(myKey, item.id, ed.at, ed.text, ed.sig)))) return dm;
  return { ...dm, text: ed.text, orig: item.text, edited: ed.at, ...(ed.sig ? { esig: ed.sig } : {}) };
}

export class DmFill {
  /** Links a comparison started on (once each). */
  private readonly started = new WeakSet<MeshLink>();

  constructor(private readonly host: DmFillHost) {}

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  /** A friend's computer linked and said it does this: compare the thread once on that link. */
  start(link: MeshLink): void {
    if (this.started.has(link)) return;
    this.started.add(link);
    const since = this.now() - FILL_WINDOW_MS;
    const win = windowOf(this.host.dms.written(link.peerId), since);
    link.send({ t: 'dm_sum', s: win.since, h: digestOf(win.ids) });
  }

  /** A frame of the comparison from a friend; false when it isn't one. */
  handle(link: MeshLink, msg: LinkMessage): boolean {
    switch (msg.t) {
      case 'dm_sum': {
        const win = windowOf(this.host.dms.written(link.peerId), msg.s);
        if (win.since !== msg.s || digestOf(win.ids) !== msg.h) link.send({ t: 'dm_have', s: win.since, ids: win.ids, ask: true });
        return true;
      }
      case 'dm_have': {
        const theirs = new Set(msg.ids);
        this.send(link, msg.s, theirs);
        if (msg.ask) {
          const win = windowOf(this.host.dms.written(link.peerId), msg.s);
          link.send({ t: 'dm_have', s: win.since, ids: win.ids, ask: false });
        }
        return true;
      }
      case 'dm_fill': {
        const fresh: Dm[] = [];
        for (const raw of msg.m) {
          const item = FillItem.safeParse(raw);
          if (!item.success) continue;
          const dm = takeFillItem(item.data, link.peerId, this.host.me, this.host.myKey);
          if (!dm || !this.host.dms.adopt(link.peerId, dm)) continue;
          // Yours, handed back: their Mac has it, so it's delivered.
          if (dm.from === this.host.me) this.host.dms.raise(link.peerId, dm.id, 1);
          fresh.push(this.host.dms.find(link.peerId, dm.id) ?? dm);
        }
        if (fresh.length) this.host.took(link.peerId, fresh);
        return true;
      }
      default:
        return false;
    }
  }

  /** What this computer has of the thread since `since` that they don't, in bounded frames. */
  private send(link: MeshLink, since: number, theirs: ReadonlySet<string>): void {
    const missing = this.host.dms
      .history(link.peerId)
      .filter((m) => m.ts >= since && !theirs.has(m.id) && m.ts > this.now() - Math.max(FILL_WINDOW_MS, OUTBOX_TTL_MS))
      .slice(-FILL_IDS);
    let batch: FillItem[] = [];
    let bytes = 0;
    for (const dm of missing) {
      const item = fillItemOf(dm);
      const size = JSON.stringify(item).length;
      if (batch.length && (batch.length >= FILL_BATCH || bytes + size > FILL_BYTES)) {
        link.send({ t: 'dm_fill', m: batch });
        batch = [];
        bytes = 0;
      }
      batch.push(item);
      bytes += size;
    }
    if (batch.length) link.send({ t: 'dm_fill', m: batch });
  }
}
