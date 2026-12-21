import { createHash } from 'node:crypto';
import { z } from 'zod';
import { EmojiSchema, type ReactionEvent } from '../../shared/reactions.js';
import type { SyncStore } from './account-sync.js';
import type { DmReactions } from './dm-reactions.js';
import { type Dm, type DmBook, type DmState, OUTBOX_TTL_MS } from './dms.js';
import { parseExtras } from './extras.js';
import { PeerIdSchema } from './schemas.js';

/**
 * Your direct messages on all your computers (BLG-1483): the "dms" store your computers keep in
 * step (account-sync.ts). Each message is one key, `<friend>:<id>`, so a thread of thousands costs
 * little to compare: only the ones that differ go over. A message's state merges the same in any
 * order and however often:
 *
 *  - the message itself is kept once, by its id; deleted (here, or by its author) it stays deleted;
 *  - an edit: the later one wins (`at`);
 *  - one of yours: delivered and seen only go up, on every computer once on one;
 *  - your edit or delete their Mac hasn't confirmed waits on each computer, until one hears it did;
 *  - reactions: the newest per emoji and person wins (shared/reactions.ts).
 *
 * One of yours not delivered yet waits in each computer's outbox, so whichever meets your friend
 * first hands it over (their Mac keeps one copy). The thread's own key, `<friend>`, says when it was
 * last cleared: what was written by then goes on every computer.
 */

export const DMS_STORE = 'dms';

/** New messages one batch shows on screens, per conversation (the rest are in its history). */
const SHOWN_PER_BATCH = 50;

const MsgId = z.string().regex(/^[\w-]{8,64}$/);
const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Text = z.string().max(8_000);
const Sig = z.string().max(200);

const MessageItem = z.object({ from: PeerIdSchema, to: PeerIdSchema, text: Text, ts: Ts, x: z.unknown().optional(), sig: Sig.optional(), orig: Text.optional(), ed: Ts.optional(), esig: Sig.optional() });

export const DmItem = z.object({
  /** Whose thread (your friend). */
  p: PeerIdSchema,
  /** The message (none: the thread itself). */
  id: MsgId.optional(),
  /** The thread was cleared then. */
  clr: Ts.optional(),
  m: MessageItem.optional(),
  gone: z.literal(true).optional(),
  /** One of yours: 1 delivered, 2 seen. */
  r: z.union([z.literal(1), z.literal(2)]).optional(),
  e: z.literal(true).optional(),
  /** Your change waiting for their Mac (no text: deleted for both of you). */
  pc: z.object({ at: Ts, text: Text.optional() }).optional(),
  /** Their Mac got your changes to it up to then. */
  ca: Ts.optional(),
  re: z.array(z.object({ e: EmojiSchema, by: PeerIdSchema, on: z.boolean(), at: Ts })).max(400).optional(),
});
export type DmItem = z.infer<typeof DmItem>;

export interface DmSyncHost {
  readonly me: string;
  /** Your friends: the threads your computers keep in step. */
  friends(): readonly string[];
  isFriend(peerId: string): boolean;
  /** A message is new here, or changed (an edit, a status): screens follow. */
  message(peerId: string, dm: Dm): void;
  /** A message went from a thread here. */
  unsent(peerId: string, id: string): void;
  /** A message's reactions changed here. */
  reacted(peerId: string, id: string): void;
  /** These keys changed here (they go on to your other computers linked now; screens redraw). */
  changed(keys: readonly string[]): void;
  /**
   * These messages of a thread changed here from another computer of yours (BLG-1503): whatever of
   * theirs waits for your friend now (a message, your edit or delete, a reaction) goes on the links
   * to them at once, instead of when the resend timer next looks.
   */
  goNow?(peerId: string, ids: ReadonlySet<string>): void;
}

export const dmKey = (peerId: string, id: string): string => `${peerId}:${id}`;

/** A message's reactions, short (equal reactions: equal digest). */
function reactionsDigest(events: readonly ReactionEvent[]): string {
  if (!events.length) return '';
  const lines = events.map((e) => `${e.emoji}|${e.by}|${e.on ? 1 : 0}|${e.at}`).sort();
  return createHash('sha256').update(lines.join('\n')).digest('base64url').slice(0, 12);
}

/**
 * The version of one message as a computer holds it: equal state, equal version. A deleted message
 * keeps only what still matters (a change waiting, reactions): its status stops counting.
 */
export function dmVersion(st: DmState | undefined, reactions: readonly ReactionEvent[]): string {
  const re = reactionsDigest(reactions);
  if (!st) return `?.${re}`;
  const change = st.change ? `c${st.change.at}${st.change.text === undefined ? 'd' : ''}` : '';
  const acked = st.changeAcked ?? '';
  if (st.gone || !st.dm) return `x.${change}.${acked}.${re}`;
  const expired = st.rank === 0 && st.expired ? 'e' : '';
  return `m${st.dm.edited ?? 0}.${st.rank}${expired}.${change}.${acked}.${re}`;
}

/** One message as an item for your other computers. */
export function dmItemOf(peerId: string, id: string, st: DmState | undefined, reactions: readonly ReactionEvent[]): DmItem {
  const dm = st?.dm;
  return {
    p: peerId,
    id,
    ...(dm
      ? {
          m: {
            from: dm.from,
            to: dm.to,
            text: dm.text,
            ts: dm.ts,
            ...(dm.x ? { x: dm.x } : {}),
            ...(dm.sig ? { sig: dm.sig } : {}),
            ...(dm.orig !== undefined ? { orig: dm.orig } : {}),
            ...(dm.edited !== undefined ? { ed: dm.edited } : {}),
            ...(dm.esig ? { esig: dm.esig } : {}),
          },
        }
      : {}),
    ...(st?.gone ? { gone: true as const } : {}),
    ...(dm && st?.rank ? { r: st.rank as 1 | 2 } : {}),
    ...(dm && st?.rank === 0 && st.expired ? { e: true as const } : {}),
    ...(st?.change ? { pc: { at: st.change.at, ...(st.change.text !== undefined ? { text: st.change.text } : {}) } } : {}),
    ...(st?.changeAcked !== undefined ? { ca: st.changeAcked } : {}),
    ...(reactions.length ? { re: reactions.map((e) => ({ e: e.emoji, by: e.by, on: e.on, at: e.at })) } : {}),
  };
}

export class DmSync implements SyncStore {
  readonly name = DMS_STORE;

  constructor(
    private readonly dms: DmBook,
    private readonly reacts: DmReactions,
    private readonly host: DmSyncHost,
    private readonly now: () => number = Date.now,
  ) {}

  versions(): Map<string, string> {
    const out = new Map<string, string>();
    for (const p of this.host.friends()) {
      const cleared = this.dms.clearedAt(p);
      if (cleared) out.set(p, `c${cleared}`);
      const reactions = this.reacts.all(p);
      for (const id of new Set([...this.dms.allIds(p), ...reactions.keys()])) out.set(dmKey(p, id), dmVersion(this.dms.stateOf(p, id), reactions.get(id) ?? []));
    }
    return out;
  }

  /** The thread item or message items for these keys (`<friend>` or `<friend>:<id>`). */
  items(keys: readonly string[]): DmItem[] {
    return keys.flatMap((key): DmItem[] => {
      const [p = '', id] = key.split(':');
      if (!this.host.isFriend(p)) return [];
      if (id === undefined) {
        const cleared = this.dms.clearedAt(p);
        return cleared ? [{ p, clr: cleared }] : [];
      }
      const st = this.dms.stateOf(p, id);
      const reactions = this.reacts.events(p, id);
      return st || reactions.length ? [dmItemOf(p, id, st, reactions)] : [];
    });
  }

  /** Items from another computer of yours: each checked, then merged (nothing lost, nothing twice). */
  take(raw: readonly unknown[]): void {
    const changed = new Set<string>();
    const fresh = new Map<string, Dm[]>();
    const moved = new Map<string, Set<string>>();
    for (const one of raw) {
      const parsed = DmItem.safeParse(one);
      if (!parsed.success || !this.host.isFriend(parsed.data.p)) continue;
      const item = parsed.data;
      if (item.id === undefined) {
        if (item.clr !== undefined) this.takeClear(item.p, item.clr, changed);
        continue;
      }
      if (this.takeOne(item.p, item.id, item, changed, fresh)) moved.set(item.p, (moved.get(item.p) ?? new Set()).add(item.id));
    }
    // A long catch-up shows its newest messages at once; the rest are in the history.
    for (const [p, list] of fresh) for (const dm of [...list].sort((a, b) => a.ts - b.ts).slice(-SHOWN_PER_BATCH)) this.host.message(p, dm);
    if (changed.size) this.host.changed([...changed]);
    for (const [p, ids] of moved) this.host.goNow?.(p, ids);
  }

  private takeClear(p: string, at: number, changed: Set<string>): void {
    const was = this.dms.clearedAt(p);
    const gone = this.dms.clearUpTo(p, at);
    if (this.dms.clearedAt(p) !== was) changed.add(p);
    for (const id of gone) {
      changed.add(dmKey(p, id));
      this.host.unsent(p, id);
    }
  }

  /** → whether the message changed here. */
  private takeOne(p: string, id: string, item: DmItem, changed: Set<string>, fresh: Map<string, Dm[]>): boolean {
    const me = this.host.me;
    const key = dmKey(p, id);
    const before = dmVersion(this.dms.stateOf(p, id), this.reacts.events(p, id));
    const m = item.m && ((item.m.from === me && item.m.to === p) || (item.m.from === p && item.m.to === me)) ? item.m : undefined;
    const mine = m ? m.from === me : this.dms.find(p, id)?.from === me;
    const recent = (at: number): boolean => at > this.now() - OUTBOX_TTL_MS;
    let shown: Dm | undefined;
    if (item.gone) {
      if (this.dms.tombstone(p, id)) this.host.unsent(p, id);
    } else if (m && !this.dms.knows(p, id)) {
      const x = parseExtras(m.x);
      const dm: Dm = { id, from: m.from, to: m.to, text: m.text, ts: m.ts, ...(x ? { x } : {}), ...(m.sig ? { sig: m.sig } : {}), ...(m.orig !== undefined ? { orig: m.orig } : {}), ...(m.ed !== undefined ? { edited: m.ed } : {}), ...(m.esig ? { esig: m.esig } : {}) };
      // Yours and still on its way: it waits here too.
      if (this.dms.adopt(p, dm, mine && !item.r && !item.e)) fresh.set(p, [...(fresh.get(p) ?? []), this.dms.find(p, id) ?? dm]);
    } else if (m?.ed !== undefined) {
      shown = this.dms.applyEdit(p, id, m.text, m.ed, m.esig) ?? shown;
    }
    if (mine && !item.gone) {
      if (item.r) shown = this.dms.raise(p, id, item.r) ?? shown;
      else if (item.e) shown = this.dms.expireOne(p, id) ?? shown;
    }
    if (item.ca !== undefined) this.dms.changeDelivered(p, id, item.ca);
    // Only your own messages have changes waiting (deleting or editing for both of you); their Mac keeps one of each.
    if (item.pc) this.dms.queueChange({ to: p, id, at: item.pc.at, ...(item.pc.text !== undefined ? { text: item.pc.text } : {}) });
    let reacted = false;
    for (const r of item.re ?? []) {
      if (r.by !== me && r.by !== p) continue;
      if (this.reacts.merge(p, { id, emoji: r.e, by: r.by, on: r.on, at: r.at }, r.by === me && recent(r.at))) reacted = true;
    }
    if (shown && !fresh.get(p)?.some((d) => d.id === id)) this.host.message(p, shown);
    if (reacted && this.dms.find(p, id)) this.host.reacted(p, id);
    if (dmVersion(this.dms.stateOf(p, id), this.reacts.events(p, id)) === before) return false;
    changed.add(key);
    return true;
  }
}
