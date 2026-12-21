import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type OutboxView, PHONE_WAITS } from './outbox-words.js';

export { type OutboxView, PHONE_WAITS } from './outbox-words.js';

/**
 * Words sent to a computer that's offline wait here and send themselves (BLG-1333). The door
 * (door.ts) answers a message-sending call made while the link is down by keeping it in this
 * outbox, kept in ~/.beluga/machine-outbox.json so a restart of the app keeps it, and sends what
 * waits, in order, when the computer says welcome again. Only those calls wait: one that changes
 * things at once (stop, approve, git) still fails fast with why. Capped per computer and in all.
 */

/** The calls that wait for a computer that's offline: a message in a conversation. */
export const WAITS: ReadonlySet<string> = new Set(['session.submit']);
const MAY_WAIT: ReadonlySet<string> = new Set([...WAITS, ...PHONE_WAITS]);

export const OUTBOX_FILE = 'machine-outbox.json';
/** At most this many wait per computer, and in all. */
export const MAX_PER_COMPUTER = 50;
export const MAX_IN_ALL = 200;
/** One call's arguments, as JSON, at most. */
export const MAX_CALL_BYTES = 64 * 1024;

const Item = z.object({
  id: z.string().uuid(),
  machine: z.string().regex(/^[0-9a-f]{16}$/),
  method: z.string().max(100),
  args: z.array(z.unknown()).max(8),
  at: z.number().int().min(0),
});
type Item = z.infer<typeof Item>;

const File = z.object({ v: z.literal(1), items: z.array(z.unknown()).max(MAX_IN_ALL * 2) });

/** A phone's ask: `{ target: { topic?, project? }, text }`. */
const askOf = (args: readonly unknown[]): { target?: { topic?: unknown }; text?: unknown } => (args[0] && typeof args[0] === 'object' ? (args[0] as { target?: { topic?: unknown }; text?: unknown }) : {});

/** The conversation a call goes to, as it said ('room' when a message named none, 'new' for a new one). */
const channelOfCall = (method: string, args: readonly unknown[]): string => {
  if (method === 'workspaces.startWorktree') return 'new';
  if (method === 'companion.ask') {
    const topic = askOf(args).target?.topic;
    return typeof topic === 'string' && topic.startsWith('conv:') ? topic.slice(5) : 'new';
  }
  const opts = args[1] as { channel?: unknown } | undefined;
  return typeof opts?.channel === 'string' ? opts.channel : 'room';
};
const textOfCall = (method: string, args: readonly unknown[]): string => {
  const text = method === 'companion.ask' ? askOf(args).text : method === 'workspaces.startWorktree' ? args[1] : args[0];
  return typeof text === 'string' ? text : '';
};

/** How one waiting call went when sent: answered (sent), refused by the computer, or the link was gone. */
export type Sent = 'sent' | 'refused' | 'unreachable';

export class MachineOutbox {
  private items: readonly Item[];
  /** The computers sending what waits now (one flush at a time each). */
  private readonly flushing = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly file: string,
    private readonly opts: { readonly now?: () => number; readonly log?: (line: string) => void } = {},
  ) {
    const parsed = File.safeParse(readJson(file));
    this.items = parsed.success ? parsed.data.items.flatMap((i) => {
      const item = Item.safeParse(i);
      return item.success ? [item.data] : [];
    }) : [];
  }

  /** Keep a call for computer `machine`; resolves its id, or throws why it can't wait. */
  add(machine: string, method: string, args: readonly unknown[]): string {
    if (!MAY_WAIT.has(method)) throw new Error(`${method} doesn’t wait for a computer`);
    if (JSON.stringify(args).length > MAX_CALL_BYTES) throw new Error('That message is too long to wait; send it when the computer is back');
    if (this.items.filter((i) => i.machine === machine).length >= MAX_PER_COMPUTER) throw new Error(`${MAX_PER_COMPUTER} messages already wait for this computer; send more when it’s back`);
    if (this.items.length >= MAX_IN_ALL) throw new Error('Too many messages wait for your computers; send more when they’re back');
    const item: Item = { id: randomUUID(), machine, method, args: [...args], at: (this.opts.now ?? Date.now)() };
    this.save([...this.items, item]);
    return item.id;
  }

  /** What waits for a computer (in a conversation, when given), oldest first. */
  list(machine: string, channel?: string): OutboxView[] {
    return this.items
      .filter((i) => i.machine === machine && (channel === undefined || channelOfCall(i.method, i.args) === channel))
      .map((i) => ({ id: i.id, channel: channelOfCall(i.method, i.args), text: textOfCall(i.method, i.args).slice(0, 2000), at: i.at }));
  }

  /** How many wait for a computer. */
  count(machine: string): number {
    return this.items.filter((i) => i.machine === machine).length;
  }

  /** Cancel: it won't be sent. */
  cancel(id: string): boolean {
    const rest = this.items.filter((i) => i.id !== id);
    if (rest.length === this.items.length) return false;
    this.save(rest);
    return true;
  }

  /**
   * Send what waits for `machine`, in order, one at a time, through `send`. A computer that refuses
   * one drops it (said in the log; the app shows the computer's own answer); a link that's gone
   * stops here, and the rest wait for the next welcome.
   */
  async flush(machine: string, send: (method: string, args: readonly unknown[]) => Promise<Sent>): Promise<number> {
    if (this.flushing.has(machine)) return 0;
    this.flushing.add(machine);
    let sent = 0;
    try {
      for (;;) {
        const next = this.items.find((i) => i.machine === machine);
        if (!next) break;
        const how = await send(next.method, next.args);
        if (how === 'unreachable') break;
        if (how === 'refused') this.opts.log?.(`machines: ${machine} refused a message that waited for it`);
        else sent += 1;
        this.save(this.items.filter((i) => i.id !== next.id));
      }
    } finally {
      this.flushing.delete(machine);
    }
    return sent;
  }

  /** What waits for a computer that's forgotten goes with it. */
  drop(machine: string): void {
    if (this.items.some((i) => i.machine === machine)) this.save(this.items.filter((i) => i.machine !== machine));
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private save(next: readonly Item[]): void {
    this.items = next;
    try {
      writeJson(this.file, { v: 1, items: next });
    } catch (err) {
      this.opts.log?.(`machines: couldn't keep the outbox: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const l of [...this.listeners]) l();
  }
}
