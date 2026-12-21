import path from 'node:path';
import { z } from 'zod';
import type { SyncStore } from './account-sync.js';
import { readJson, writeJson } from './files.js';

/**
 * What you've read, per conversation (BLG-1483): the newest message read, as a mark, kept in
 * ~/.beluga/read-marks.json and the same on all your computers ("reads", account-sync.ts). Reading
 * on one reads on all: a mark only moves forward, by its order key then its id, so two computers
 * that marked apart end on the same one. The order key is the group log's position (`lamport`,
 * the same on every computer) in a group, and when the message was written in a direct chat.
 *
 * The unread count is worked out on each computer, by position in the conversation as it is here:
 * what comes after the mark's message, or after the last message read on this computer (`local`,
 * kept here only), whichever is further on. So reading here always leaves nothing unread, and a
 * message that arrives later counts as unread even if its writer's clock is behind. Only when
 * neither message is here does the order key decide. reads.json keeps the count too, as before marks.
 */

export const READS_STORE = 'reads';

const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Conversation = z.string().regex(/^(dm:[\w-]{32}|group:[0-9a-f]{32})$/);
const MarkSchema = z.object({ ts: Ts, id: z.string().regex(/^[\w-]{8,64}$/) });
export type ReadMark = z.infer<typeof MarkSchema>;

const MarksFile = z.object({ v: z.literal(1), marks: z.record(z.string(), z.unknown()), local: z.record(z.string(), z.string().max(64)).optional() });
const ReadItem = z.object({ c: Conversation, ts: Ts, id: MarkSchema.shape.id });

/** The mark that's further on (by when the message was written, then its id): the same answer on every computer. */
export const later = (a: ReadMark, b: ReadMark | undefined): boolean => !b || a.ts > b.ts || (a.ts === b.ts && a.id > b.id);

/** A message as unread counting sees it. */
export interface Readable {
  readonly id: string;
  readonly ts: number;
  readonly mine: boolean;
}

/**
 * Messages from others not read: after the mark's message or the last one read here (`local`),
 * whichever comes later in this conversation's order. Neither here (deleted, or not come yet):
 * those after the mark by its order key.
 */
export function unreadAfter(mark: ReadMark | undefined, messages: readonly Readable[], local?: string): number {
  const at = Math.max(mark ? messages.findIndex((m) => m.id === mark.id) : -1, local ? messages.findIndex((m) => m.id === local) : -1);
  if (at >= 0) return messages.slice(at + 1).filter((m) => !m.mine).length;
  if (!mark) return messages.filter((m) => !m.mine).length;
  return messages.filter((m) => !m.mine && later(m, mark)).length;
}

/** The mark for having read everything in a conversation: its furthest message from someone else. */
export function markOf(messages: readonly Readable[]): ReadMark | undefined {
  let best: ReadMark | undefined;
  for (const m of messages) if (!m.mine && later(m, best)) best = { ts: m.ts, id: m.id };
  return best;
}

/** The last message from someone else in a conversation's order here. */
function lastTheirs(messages: readonly Readable[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (!messages[i]!.mine) return messages[i]!.id;
  return undefined;
}

export interface ReadMarksHost {
  /** Another computer of yours read further in a conversation. */
  readonly onRead: (conversation: string) => void;
  /** These conversations changed here (they go on to your other computers linked now). */
  readonly changed: (conversations: readonly string[]) => void;
}

export class ReadMarks implements SyncStore {
  readonly name = READS_STORE;
  private marks: Map<string, ReadMark>;
  /** The last message read on this computer, per conversation (not passed on). */
  private locals: Map<string, string>;
  /** Read counts from before marks (reads.json): used until a conversation has a mark. */
  private counts: Record<string, number>;
  host: ReadMarksHost | undefined;

  constructor(private readonly dir: string) {
    const parsed = MarksFile.safeParse(readJson(this.marksFile));
    this.marks = new Map(
      Object.entries(parsed.success ? parsed.data.marks : {}).flatMap(([c, raw]) => {
        const m = MarkSchema.safeParse(raw);
        return m.success && Conversation.safeParse(c).success ? [[c, m.data] as const] : [];
      }),
    );
    this.locals = new Map(Object.entries(parsed.success ? (parsed.data.local ?? {}) : {}));
    const counts = readJson(this.countsFile);
    this.counts = counts && typeof counts === 'object' ? Object.fromEntries(Object.entries(counts).filter(([, v]) => typeof v === 'number' && Number.isInteger(v) && v >= 0)) : {};
  }

  get(conversation: string): ReadMark | undefined {
    return this.marks.get(conversation);
  }

  /** Messages from others not read yet in a conversation. */
  unread(conversation: string, messages: readonly Readable[]): number {
    const mark = this.marks.get(conversation);
    const local = this.locals.get(conversation);
    if (mark || local || !(conversation in this.counts)) return unreadAfter(mark, messages, local);
    return Math.max(0, messages.filter((m) => !m.mine).length - (this.counts[conversation] ?? 0));
  }

  /** Everything in a conversation is read now. → whether the mark moved (it went to your other computers). */
  read(conversation: string, messages: readonly Readable[]): boolean {
    const mark = markOf(messages);
    const local = lastTheirs(messages);
    const count = messages.filter((m) => !m.mine).length;
    const moved = mark !== undefined && later(mark, this.marks.get(conversation));
    if (moved) this.marks.set(conversation, mark);
    const here = local !== undefined && this.locals.get(conversation) !== local;
    if (here) this.locals.set(conversation, local);
    if (moved || here || this.counts[conversation] !== count) {
      this.counts = { ...this.counts, [conversation]: count };
      this.save();
    }
    if (moved) this.host?.changed([conversation]);
    return moved;
  }

  /** A conversation went from this Mac (a group deleted): its mark and count go too. */
  drop(conversation: string): void {
    if (!this.marks.has(conversation) && !this.locals.has(conversation) && !(conversation in this.counts)) return;
    this.marks.delete(conversation);
    this.locals.delete(conversation);
    const { [conversation]: _gone, ...rest } = this.counts;
    this.counts = rest;
    this.save();
  }

  /** A conversation was emptied here: nothing is unread. */
  cleared(conversation: string): void {
    if (!this.counts[conversation]) return;
    this.counts = { ...this.counts, [conversation]: 0 };
    this.save();
  }

  /** A friend moved to another id: what you read with the old one counts for the new one. */
  move(from: string, to: string): void {
    const mark = this.marks.get(from);
    const local = this.locals.get(from);
    const count = this.counts[from];
    if (!mark && !local && count === undefined) return;
    this.marks.delete(from);
    this.locals.delete(from);
    if (mark && later(mark, this.marks.get(to))) this.marks.set(to, mark);
    if (local && !this.locals.has(to)) this.locals.set(to, local);
    const { [from]: _old, ...rest } = this.counts;
    this.counts = count === undefined ? rest : { ...rest, [to]: count + (rest[to] ?? 0) };
    this.save();
  }

  // ---- your other computers

  versions(): Map<string, string> {
    return new Map([...this.marks].map(([c, m]) => [c, `${m.ts}.${m.id}`]));
  }

  items(keys: readonly string[]): unknown[] {
    return keys.flatMap((c) => {
      const m = this.marks.get(c);
      return m ? [{ c, ts: m.ts, id: m.id }] : [];
    });
  }

  take(raw: readonly unknown[]): void {
    const moved: string[] = [];
    for (const one of raw) {
      const item = ReadItem.safeParse(one);
      if (!item.success) continue;
      const { c, ts, id } = item.data;
      if (!later({ ts, id }, this.marks.get(c))) continue;
      this.marks.set(c, { ts, id });
      moved.push(c);
    }
    if (!moved.length) return;
    this.save();
    for (const c of moved) this.host?.onRead(c);
    this.host?.changed(moved);
  }

  private get marksFile(): string {
    return path.join(this.dir, 'read-marks.json');
  }

  private get countsFile(): string {
    return path.join(this.dir, 'reads.json');
  }

  private save(): void {
    writeJson(this.marksFile, { v: 1, marks: Object.fromEntries(this.marks), local: Object.fromEntries(this.locals) });
    writeJson(this.countsFile, this.counts);
  }
}
