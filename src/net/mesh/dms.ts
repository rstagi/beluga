import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { ExtrasSchema, parseExtras } from './extras.js';
import { appendLine, readJson, readLines, safeName, writeJson } from './files.js';
import { mergeDmLog } from './moves.js';
import type { ChatExtras } from './views.js';

/**
 * Direct messages with friends: each conversation kept in ~/.beluga/dms/<peer>.jsonl, and what
 * you sent while they were offline in your outbox (~/.beluga/outbox.json) until their Mac says
 * it got it, or until it expires. The file is only ever appended to: a deleted message, an edit
 * or a cleared chat is a line of its own, applied when the file is read back (BLG-425). Deleting
 * or editing your own message for both of you also waits in ~/.beluga/dm-changes.json until their
 * Mac says it got it, like a message.
 *
 * Your computers keep the same threads (BLG-1483, dm-sync.ts): what one sent, got, edited,
 * deleted or saw reaches the others, and a message of yours waiting on one waits in the outbox
 * of each, so whichever computer meets your friend first hands it over (they keep one copy). The
 * lines that adds (`sn`, `cack`, `clr`, a message's `sig`) are ones an older Beluga skips.
 */

export const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OUTBOX = 2_000;

export interface Dm {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly ts: number;
  /** Files, a call for Claudes, or a Claude's answer (see extras.ts). */
  readonly x?: ChatExtras;
  /** When its author last changed its text. */
  readonly edited?: number;
  /** Its author's account signature, as it came (BLG-1483): kept, so it can be handed back to them. */
  readonly sig?: string;
  /** Its words before the first edit, and the author's signature of the edit (both only once edited). */
  readonly orig?: string;
  readonly esig?: string;
}

/** Deleting or editing your own message on a friend's Mac too: sent until they confirm it. */
export interface DmChange {
  readonly to: string;
  readonly id: string;
  /** The new text; none: the message is deleted. */
  readonly text?: string;
  readonly at: number;
}

const Sig = z.string().max(200).optional();

const DmLine = z.union([
  z.object({ id: z.string(), from: z.string(), to: z.string(), text: z.string(), ts: z.number(), x: ExtrasSchema.optional(), sig: Sig }),
  z.object({ ack: z.string() }),
  /** They saw your messages up to this one (BLG-798). */
  z.object({ seen: z.string() }),
  /** They saw this one message of yours (another computer of yours heard so, BLG-1483). */
  z.object({ sn: z.string() }),
  z.object({ expired: z.string() }),
  /** Gone from this conversation (deleted here, or by its author for both of you). */
  z.object({ del: z.string() }),
  z.object({ edit: z.string(), text: z.string(), at: z.number(), sig: Sig }),
  /** Cleared on this Mac: everything before is gone. */
  z.object({ cleared: z.number() }),
  /** Cleared on another computer of yours at `clr` (BLG-1483): the messages it dropped have their own `del` lines. */
  z.object({ clr: z.number() }),
  /** Their Mac got your change to this message up to `at` (BLG-1483). */
  z.object({ cack: z.string(), at: z.number() }),
]);

const Change = z.object({ to: z.string(), id: z.string(), text: z.string().optional(), at: z.number() });
const MAX_CHANGES = 2_000;

const Outgoing = z.object({ id: z.string(), from: z.string(), to: z.string(), text: z.string(), ts: z.number(), x: ExtrasSchema.optional(), expiresAt: z.number() });
type Outgoing = Dm & { readonly expiresAt: number };

/** A stored line or outbox record as a message (extras checked again: the file could be old or edited). */
function toDm(v: { id: string; from: string; to: string; text: string; ts: number; x?: unknown; sig?: string | undefined }): Dm {
  const x = parseExtras(v.x);
  return { id: v.id, from: v.from, to: v.to, text: v.text, ts: v.ts, ...(x ? { x } : {}), ...(v.sig ? { sig: v.sig } : {}) };
}

/** A message as its line in the file (what an older Beluga reads too). */
const lineOf = (dm: Dm): Record<string, unknown> => ({ id: dm.id, from: dm.from, to: dm.to, text: dm.text, ts: dm.ts, ...(dm.x ? { x: dm.x } : {}), ...(dm.sig ? { sig: dm.sig } : {}) });

/** How far one of your messages got: 0 not yet, 1 delivered, 2 seen. */
export type DmRank = 0 | 1 | 2;

/** One message as this computer holds it (BLG-1483): what your other computers compare. */
export interface DmState {
  /** The message, unless it's gone. */
  readonly dm?: Dm;
  readonly gone: boolean;
  readonly rank: DmRank;
  readonly expired: boolean;
  /** Your change to it still waiting for their Mac. */
  readonly change?: DmChange;
  /** Their Mac got your changes to it up to this. */
  readonly changeAcked?: number;
}

export interface DmStatus {
  readonly delivered: ReadonlySet<string>;
  readonly expired: ReadonlySet<string>;
  /** Your messages they saw (BLG-798). */
  readonly seen: ReadonlySet<string>;
}

interface Conversation {
  messages: Dm[];
  /** The messages by id (the same ones as `messages`). */
  readonly byId: Map<string, Dm>;
  readonly ids: Set<string>;
  readonly delivered: Set<string>;
  readonly expired: Set<string>;
  readonly seen: Set<string>;
  /** Deleted ids, so a message resent after it was deleted stays gone (with when it was written, when known). */
  readonly deleted: Map<string, number | undefined>;
  /** Their Mac got your changes to each message up to when. */
  readonly changeAcks: Map<string, number>;
  /** The latest clear another computer of yours made. */
  clearedAt: number;
}

export class DmBook {
  private readonly conversations = new Map<string, Conversation>();
  private outbox: readonly Outgoing[];
  private changes: readonly DmChange[];
  /** The changes waiting, by friend and message. */
  private changeIndex = new Map<string, DmChange>();

  constructor(private readonly dir: string) {
    const raw = readJson(path.join(dir, 'outbox.json'));
    this.outbox = (Array.isArray(raw) ? raw : []).flatMap((o) => {
      const parsed = Outgoing.safeParse(o);
      return parsed.success ? [{ ...toDm(parsed.data), expiresAt: parsed.data.expiresAt }] : [];
    });
    const changes = readJson(path.join(dir, 'dm-changes.json'));
    this.changes = (Array.isArray(changes) ? changes : []).flatMap((c) => {
      const parsed = Change.safeParse(c);
      return parsed.success ? [stripUndefined(parsed.data)] : [];
    });
    this.indexChanges();
  }

  /** A conversation's messages, oldest first. */
  history(peerId: string): readonly Dm[] {
    return this.load(peerId).messages;
  }

  status(peerId: string): DmStatus {
    return this.load(peerId);
  }

  /** Waiting in the outbox for this friend. */
  waiting(peerId: string): readonly Outgoing[] {
    return this.outbox.filter((o) => o.to === peerId && o.expiresAt > Date.now());
  }

  /** Write a message to a friend: kept in the conversation and in the outbox until they confirm. */
  compose(from: string, to: string, text: string, x?: ChatExtras): Dm {
    if (this.outbox.length >= MAX_OUTBOX) throw new Error('Your outbox is full; wait for friends to come online');
    const dm: Dm = { id: randomBytes(12).toString('base64url'), from, to, text, ts: Date.now(), ...(x ? { x } : {}) };
    this.record(to, dm);
    this.saveOutbox([...this.outbox, { ...dm, expiresAt: dm.ts + OUTBOX_TTL_MS }]);
    return dm;
  }

  /** A message from a friend; false when it's one we already have (or deleted). */
  receive(dm: Dm): boolean {
    const c = this.load(dm.from);
    if (c.ids.has(dm.id) || c.deleted.has(dm.id)) return false;
    this.record(dm.from, dm);
    return true;
  }

  /** This message is known here (in the thread, or deleted from it). */
  knows(peerId: string, id: string): boolean {
    const c = this.load(peerId);
    return c.ids.has(id) || c.deleted.has(id);
  }

  /** They got it: off the outbox. Returns the message when it was ours and waiting. */
  delivered(peerId: string, id: string): Dm | undefined {
    const waiting = this.outbox.find((o) => o.id === id && o.to === peerId);
    if (!waiting) return undefined;
    this.saveOutbox(this.outbox.filter((o) => o !== waiting));
    const c = this.load(peerId);
    c.delivered.add(id);
    appendLine(this.file(peerId), { ack: id });
    return c.messages.find((m) => m.id === id);
  }

  /**
   * They saw your messages up to `id` (one of yours): each of yours before it is seen too. Returns the
   * ones that just became seen (none when `id` isn't yours here, or they all were).
   */
  seenBy(peerId: string, id: string): Dm[] {
    const c = this.load(peerId);
    const fresh = this.markSeen(c, peerId, id);
    if (fresh.length) appendLine(this.file(peerId), { seen: id });
    return fresh;
  }

  private markSeen(c: Conversation, peerId: string, id: string): Dm[] {
    const at = c.messages.findIndex((m) => m.id === id);
    if (at < 0 || c.messages[at]!.from === peerId) return [];
    const fresh = c.messages.slice(0, at + 1).filter((m) => m.from !== peerId && !c.seen.has(m.id));
    for (const m of fresh) {
      c.seen.add(m.id);
      c.delivered.add(m.id);
    }
    return fresh;
  }

  /** Drop what waited too long; returns what expired. */
  expire(now = Date.now()): Dm[] {
    const gone = this.outbox.filter((o) => o.expiresAt <= now);
    if (!gone.length) return [];
    this.saveOutbox(this.outbox.filter((o) => o.expiresAt > now));
    return gone.map((o) => {
      const c = this.load(o.to);
      c.expired.add(o.id);
      appendLine(this.file(o.to), { expired: o.id });
      return toDm(o);
    });
  }

  /** A message in this conversation, by id. */
  find(peerId: string, id: string): Dm | undefined {
    return this.load(peerId).byId.get(id);
  }

  /**
   * Delete a message from this conversation here. `everyone`: it's yours and goes from their Mac
   * too (one still in the outbox never leaves). Returns the change to send them, if any.
   */
  delete(peerId: string, id: string, everyone: boolean): DmChange | undefined {
    const c = this.load(peerId);
    const dm = c.messages.find((m) => m.id === id);
    if (!dm) throw new Error('No such message');
    if (everyone && dm.from === peerId) throw new Error('You can only delete your own messages for everyone');
    this.drop(c, id);
    appendLine(this.file(peerId), { del: id });
    if (!everyone) return undefined;
    const waiting = this.outbox.some((o) => o.id === id);
    if (waiting) this.saveOutbox(this.outbox.filter((o) => o.id !== id));
    return this.queue({ to: peerId, id, at: Date.now() });
  }

  /** Change the text of a message you sent: here, and on their Mac. Returns the change to send. */
  edit(peerId: string, id: string, text: string): { dm: Dm; change: DmChange } {
    const c = this.load(peerId);
    const dm = c.messages.find((m) => m.id === id);
    if (!dm) throw new Error('No such message');
    if (dm.from === peerId) throw new Error('You can only edit your own messages');
    const at = Date.now();
    const next = this.rewrite(c, id, text, at)!;
    appendLine(this.file(peerId), { edit: id, text, at });
    // Not sent yet: it goes with its new text (the change still follows, for a copy already in a mailbox).
    if (this.outbox.some((o) => o.id === id)) this.saveOutbox(this.outbox.map((o) => (o.id === id ? { ...o, text } : o)));
    return { dm: next, change: this.queue({ to: peerId, id, text, at }) };
  }

  /**
   * A friend deleted or edited a message of theirs. Returns the message as it is now (undefined
   * once deleted), or null when there was nothing to change (not theirs, an older edit, already gone).
   */
  changed(peerId: string, change: { id: string; text?: string; at: number; sig?: string }): Dm | undefined | null {
    const c = this.load(peerId);
    const dm = c.messages.find((m) => m.id === change.id);
    if (dm && dm.from !== peerId) return null;
    if (change.text === undefined) {
      if (c.deleted.has(change.id)) return null;
      this.drop(c, change.id);
      appendLine(this.file(peerId), { del: change.id });
      return undefined;
    }
    if (!dm || (dm.edited ?? 0) >= change.at) return null;
    appendLine(this.file(peerId), { edit: change.id, text: change.text, at: change.at, ...(change.sig ? { sig: change.sig } : {}) });
    return this.rewrite(c, change.id, change.text, change.at, change.sig) ?? null;
  }

  /** They got a change: stop sending it. → whether that's news here. */
  changeDelivered(peerId: string, id: string, at: number): boolean {
    const next = this.changes.filter((c) => !(c.to === peerId && c.id === id && c.at <= at));
    if (next.length !== this.changes.length) this.saveChanges(next);
    const c = this.load(peerId);
    if ((c.changeAcks.get(id) ?? -1) >= at) return false;
    c.changeAcks.set(id, at);
    appendLine(this.file(peerId), { cack: id, at });
    return true;
  }

  /** Changes still waiting for this friend. */
  pendingChanges(peerId: string): readonly DmChange[] {
    return this.changes.filter((c) => c.to === peerId);
  }

  /** Clear this conversation on this Mac (theirs keeps its copy). Returns how many messages went. */
  clear(peerId: string): number {
    const c = this.load(peerId);
    const gone = c.messages.length;
    for (const m of c.messages) c.deleted.set(m.id, m.ts);
    c.messages = [];
    c.byId.clear();
    const at = Date.now();
    c.clearedAt = Math.max(c.clearedAt, at);
    appendLine(this.file(peerId), { cleared: at });
    return gone;
  }

  /** Forget a friend's conversation in memory and drop what waits for them (the file stays). */
  forget(peerId: string): void {
    this.conversations.delete(peerId);
    this.saveOutbox(this.outbox.filter((o) => o.to !== peerId));
    this.saveChanges(this.changes.filter((c) => c.to !== peerId));
  }

  /**
   * A friend moved to another identity (moves.ts): their conversation folds into the one with the new
   * id (the old log kept beside as `.moved`), and what waits for them goes to the new id.
   */
  movePeer(from: string, to: string): void {
    mergeDmLog(this.file(from), this.file(to), { [from]: to });
    this.conversations.delete(from);
    this.conversations.delete(to);
    this.saveOutbox(this.outbox.map((o) => (o.to === from ? { ...o, to } : o.from === from ? { ...o, from: to } : o)));
    this.saveChanges(this.changes.map((c) => (c.to === from ? { ...c, to } : c)));
  }

  private file(peerId: string): string {
    return path.join(this.dir, 'dms', `${safeName(peerId)}.jsonl`);
  }

  private record(peerId: string, dm: Dm): void {
    const c = this.load(peerId);
    c.messages.push(dm);
    c.byId.set(dm.id, dm);
    c.ids.add(dm.id);
    appendLine(this.file(peerId), lineOf(dm));
  }

  private drop(c: Conversation, id: string): void {
    const was = c.byId.get(id);
    if (was) {
      c.messages = c.messages.filter((m) => m.id !== id);
      c.byId.delete(id);
    }
    c.deleted.set(id, was?.ts ?? c.deleted.get(id));
  }

  private rewrite(c: Conversation, id: string, text: string, at: number, esig?: string): Dm | undefined {
    const m = c.byId.get(id);
    if (!m) return undefined;
    const { esig: _old, ...rest } = m;
    const next: Dm = { ...rest, text, edited: at, orig: m.orig ?? m.text, ...(esig ? { esig } : {}) };
    c.messages = c.messages.map((x) => (x.id === id ? next : x));
    c.byId.set(id, next);
    return next;
  }

  // ---- your other computers (BLG-1483): one message at a time, merged the same whatever the order

  /** Every message id this thread knows (in it, or deleted from it). */
  allIds(peerId: string): string[] {
    const c = this.load(peerId);
    return [...c.ids, ...[...c.deleted.keys()].filter((id) => !c.ids.has(id))];
  }

  /** The newest clear another computer of yours (or this one) made. */
  clearedAt(peerId: string): number {
    return this.load(peerId).clearedAt;
  }

  /** When each known message was written (deleted ones too, when known): the window friends compare (dm-fill.ts). */
  written(peerId: string): Map<string, number> {
    const c = this.load(peerId);
    const out = new Map<string, number>();
    for (const [id, ts] of c.deleted) if (ts !== undefined) out.set(id, ts);
    for (const m of c.messages) out.set(m.id, m.ts);
    return out;
  }

  /** One message as this computer holds it (undefined: never heard of here). */
  stateOf(peerId: string, id: string): DmState | undefined {
    const c = this.load(peerId);
    const dm = c.byId.get(id);
    const gone = c.deleted.has(id) || (c.ids.has(id) && !dm);
    if (!dm && !gone) return undefined;
    const change = this.changeIndex.get(`${peerId}\u0000${id}`);
    const changeAcked = c.changeAcks.get(id);
    return {
      ...(dm ? { dm } : {}),
      gone: !dm,
      rank: c.seen.has(id) ? 2 : c.delivered.has(id) ? 1 : 0,
      expired: c.expired.has(id),
      ...(change ? { change } : {}),
      ...(changeAcked !== undefined ? { changeAcked } : {}),
    };
  }

  /**
   * A message from another computer of yours (or handed back by a friend). `outbox`: one of yours
   * not delivered yet, to send from here too. False when it's known here already.
   */
  adopt(peerId: string, dm: Dm, outbox = false): boolean {
    const c = this.load(peerId);
    if (c.ids.has(dm.id) || c.deleted.has(dm.id)) return false;
    const { edited, orig, esig, ...plain } = dm;
    this.record(peerId, orig !== undefined ? { ...plain, text: orig } : plain);
    if (edited !== undefined) {
      appendLine(this.file(peerId), { edit: dm.id, text: dm.text, at: edited, ...(esig ? { sig: esig } : {}) });
      this.rewrite(c, dm.id, dm.text, edited, esig);
    }
    const expiresAt = dm.ts + OUTBOX_TTL_MS;
    const now = c.byId.get(dm.id)!;
    if (outbox && expiresAt > Date.now() && this.outbox.length < MAX_OUTBOX && !this.outbox.some((o) => o.id === dm.id)) this.saveOutbox([...this.outbox, { id: now.id, from: now.from, to: now.to, text: now.text, ts: now.ts, ...(now.x ? { x: now.x } : {}), expiresAt }]);
    return true;
  }

  /** One of yours got further on another computer (delivered, seen). → the message when that's news here. */
  raise(peerId: string, id: string, rank: DmRank): Dm | undefined {
    const c = this.load(peerId);
    const dm = c.byId.get(id);
    if (!dm || rank === 0) return undefined;
    const had: DmRank = c.seen.has(id) ? 2 : c.delivered.has(id) ? 1 : 0;
    if (had >= rank) return undefined;
    if (this.outbox.some((o) => o.id === id)) this.saveOutbox(this.outbox.filter((o) => o.id !== id));
    c.delivered.add(id);
    if (rank === 2) {
      c.seen.add(id);
      appendLine(this.file(peerId), { sn: id });
    } else appendLine(this.file(peerId), { ack: id });
    return dm;
  }

  /** One of yours gave up waiting on another computer: here too. → the message when that's news. */
  expireOne(peerId: string, id: string): Dm | undefined {
    const c = this.load(peerId);
    const dm = c.byId.get(id);
    if (!dm || c.expired.has(id) || c.delivered.has(id)) return undefined;
    if (this.outbox.some((o) => o.id === id)) this.saveOutbox(this.outbox.filter((o) => o.id !== id));
    c.expired.add(id);
    appendLine(this.file(peerId), { expired: id });
    return dm;
  }

  /** Deleted on another computer of yours: here too. → whether it was in the thread here. */
  tombstone(peerId: string, id: string): boolean {
    const c = this.load(peerId);
    if (c.deleted.has(id)) return false;
    const was = c.byId.has(id);
    this.drop(c, id);
    appendLine(this.file(peerId), { del: id });
    if (this.outbox.some((o) => o.id === id)) this.saveOutbox(this.outbox.filter((o) => o.id !== id));
    return was;
  }

  /** An edit from another computer of yours (or a friend's own): the later one wins. → the message now, when it changed. */
  applyEdit(peerId: string, id: string, text: string, at: number, esig?: string): Dm | undefined {
    const c = this.load(peerId);
    const dm = c.byId.get(id);
    if (!dm || (dm.edited ?? 0) >= at) return undefined;
    appendLine(this.file(peerId), { edit: id, text, at, ...(esig ? { sig: esig } : {}) });
    if (this.outbox.some((o) => o.id === id)) this.saveOutbox(this.outbox.map((o) => (o.id === id ? { ...o, text } : o)));
    return this.rewrite(c, id, text, at, esig);
  }

  /** A change of yours another computer still sends: this one sends it too (unless their Mac has it already). */
  queueChange(change: DmChange): void {
    if ((this.load(change.to).changeAcks.get(change.id) ?? -1) >= change.at) return;
    const had = this.changeIndex.get(`${change.to}\u0000${change.id}`);
    if (had && had.at >= change.at) return;
    // A full queue leaves it to the computer that made it.
    if (this.changes.length < MAX_CHANGES) this.queue(change);
  }

  /** Cleared on another computer of yours at `at`: what was written by then goes here too. → the ids that went. */
  clearUpTo(peerId: string, at: number): string[] {
    const c = this.load(peerId);
    if (at <= c.clearedAt) return [];
    const gone = c.messages.filter((m) => m.ts <= at);
    c.messages = c.messages.filter((m) => m.ts > at);
    for (const m of gone) {
      c.byId.delete(m.id);
      c.deleted.set(m.id, m.ts);
      appendLine(this.file(peerId), { del: m.id });
    }
    if (gone.length) this.saveOutbox(this.outbox.filter((o) => !(o.to === peerId && gone.some((m) => m.id === o.id))));
    c.clearedAt = at;
    appendLine(this.file(peerId), { clr: at });
    return gone.map((m) => m.id);
  }

  /** One change per message waits: a newer one replaces what's queued. */
  private queue(change: DmChange): DmChange {
    const rest = this.changes.filter((c) => !(c.to === change.to && c.id === change.id));
    if (rest.length >= MAX_CHANGES) throw new Error('Too many changes waiting; wait for friends to come online');
    this.saveChanges([...rest, change]);
    return change;
  }

  private load(peerId: string): Conversation {
    const known = this.conversations.get(peerId);
    if (known) return known;
    const c: Conversation = { messages: [], byId: new Map(), ids: new Set(), delivered: new Set(), expired: new Set(), seen: new Set(), deleted: new Map(), changeAcks: new Map(), clearedAt: 0 };
    for (const raw of readLines(this.file(peerId))) {
      const line = DmLine.safeParse(raw);
      if (!line.success) continue;
      const v = line.data;
      if ('ack' in v) c.delivered.add(v.ack);
      else if ('seen' in v) this.markSeen(c, peerId, v.seen);
      else if ('sn' in v) {
        c.seen.add(v.sn);
        c.delivered.add(v.sn);
      } else if ('expired' in v) c.expired.add(v.expired);
      else if ('del' in v) this.drop(c, v.del);
      else if ('edit' in v) this.rewrite(c, v.edit, v.text, v.at, v.sig);
      else if ('cleared' in v) {
        for (const m of c.messages) c.deleted.set(m.id, m.ts);
        c.messages = [];
        c.byId.clear();
        c.clearedAt = Math.max(c.clearedAt, v.cleared);
      } else if ('clr' in v) c.clearedAt = Math.max(c.clearedAt, v.clr);
      else if ('cack' in v) c.changeAcks.set(v.cack, Math.max(v.at, c.changeAcks.get(v.cack) ?? 0));
      else if (!c.ids.has(v.id) && !c.deleted.has(v.id)) {
        const dm = toDm(v);
        c.messages.push(dm);
        c.byId.set(dm.id, dm);
        c.ids.add(v.id);
      }
    }
    this.conversations.set(peerId, c);
    return c;
  }

  private saveOutbox(next: readonly Outgoing[]): void {
    this.outbox = next;
    writeJson(path.join(this.dir, 'outbox.json'), next);
  }

  private saveChanges(next: readonly DmChange[]): void {
    this.changes = next;
    this.indexChanges();
    writeJson(path.join(this.dir, 'dm-changes.json'), next);
  }

  private indexChanges(): void {
    this.changeIndex = new Map(this.changes.map((c) => [`${c.to}\u0000${c.id}`, c]));
  }
}

const stripUndefined = (c: { to: string; id: string; text?: string | undefined; at: number }): DmChange => ({ to: c.to, id: c.id, at: c.at, ...(c.text !== undefined ? { text: c.text } : {}) });
