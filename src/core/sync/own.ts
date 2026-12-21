import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Body, type BodyInput, CHUNK_BYTES } from '../../protocol.js';
import type { ShareService } from '../shares.js';
import type { HashIndex } from './hashes.js';
import type { HostRequest, SyncHost } from './host.js';
import type { ShareLedger } from './ledger.js';
import { SyncLink } from './link.js';
import type { Base } from './plan.js';
import type { SyncAction } from './sync-store.js';

/**
 * A synced folder kept on several of your computers stays the same on all of them (BLG-1485). The
 * same engine as a friend's link (link.ts, host.ts), run between two computers of yours over the
 * channel between them (`share.own`): for each pair that keeps a share, the computer whose address
 * sorts first runs the link and the other answers it, with a base of its own per pair. Files are
 * only ever told apart by their content ids, never by another computer's clock. A friend's change
 * written on one computer reaches the others: its folder's watcher says `changed`, and their links
 * run.
 *
 * On the channel: `req {b}` (a request, as a friend's would be: fs_tree, fs_put, fs_op, fs_chunks,
 * fs_fetch), `res {b}` (its answer), `changed {s}` (a share changed here).
 */

export const OWN_CHANNEL = 'share.own';

/** What OwnSync needs of the network: this computer's address and a way to your other computers. */
export interface OwnPort {
  readonly self: string;
  /** To another computer of yours: false when it isn't linked now. */
  send(to: string, payload: unknown): boolean;
  /** Your other computers linked now (their addresses). */
  linked(): readonly string[];
}

export interface OwnSyncDeps {
  readonly ledger: ShareLedger;
  readonly shares: ShareService;
  readonly host: SyncHost;
  readonly selfId: () => string;
  readonly selfName: () => string;
  readonly computerName: () => string;
  readonly index: (root: string) => HashIndex;
  readonly loadBase: (key: string) => Base;
  readonly saveBase: (key: string, base: Base) => void;
  readonly dispatch: (action: SyncAction) => void;
  readonly trash?: string;
  readonly settleMs?: number;
  readonly watch?: boolean;
  /** How long an answer may take (a listing: longer, every file is hashed). */
  readonly timeoutMs?: number;
}

const Frame = z.discriminatedUnion('k', [z.object({ k: z.literal('req'), b: z.unknown() }), z.object({ k: z.literal('res'), b: z.unknown() }), z.object({ k: z.literal('changed'), s: z.string().max(64) })]);

const SERVED = new Set(['fs_tree', 'fs_put', 'fs_op', 'fs_chunks', 'fs_fetch']);
const RESULT: Record<string, string> = { fs_tree: 'fs_tree_result', fs_put: 'fs_put_result', fs_op: 'fs_op_result', fs_chunks: 'fs_chunks_result', fs_fetch: 'fs_chunk' };
const TREE_TIMEOUT_MS = 11 * 60_000;
const TIMEOUT_MS = 2 * 60_000;

type Pending = { readonly peer: string; readonly resolve: (v: unknown) => void; readonly reject: (e: Error) => void; readonly timer: NodeJS.Timeout };

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);

export class OwnSync {
  private port: OwnPort | undefined;
  private readonly links = new Map<string, SyncLink>();
  private readonly pending = new Map<string, Pending>();
  private stopped = false;

  constructor(private readonly deps: OwnSyncDeps) {}

  /** The network came up (or went: undefined). */
  attach(port: OwnPort | undefined): void {
    this.port = port;
    if (!port) this.dropPending('Not connected');
    this.refresh();
  }

  /** Another computer of yours linked: its links try now. */
  siblingUp(address: string): void {
    this.refresh();
    for (const l of this.links.values()) if (l.record.owner === address) l.schedule(0);
  }

  /** Run every link between your computers now (tests; Sync Now). */
  async syncNow(): Promise<void> {
    await Promise.all([...this.links.values()].map((l) => l.run()));
  }

  /** The links this computer runs now: `device/share` (tests, and what's shown). */
  running(): readonly string[] {
    return [...this.links.keys()];
  }

  /**
   * Run a link for each synced share this computer keeps, to each other computer of yours that keeps
   * it and whose address sorts after this one's; stop the ones no longer kept.
   */
  refresh(): void {
    if (this.stopped) return;
    const self = this.port?.self;
    const want = new Map<string, { device: string; host: string; id: string; label: string; root: string }>();
    if (self) {
      for (const { share, root } of this.deps.ledger.here()) {
        // Only one whose folder is here and shared now (a folder gone from disk isn't made again).
        if (!share.sync || !this.deps.shares.configs.some((c) => c.name === share.id && c.root === root)) continue;
        for (const h of this.deps.ledger.holders(share.id)) if (h.device !== self && self < h.device) want.set(`${h.device}/${share.id}`, { device: h.device, host: h.host, id: share.id, label: share.label, root });
      }
    }
    for (const [key, link] of [...this.links]) {
      const w = want.get(key);
      if (w && w.root === link.record.localRoot) continue;
      this.links.delete(key);
      void link.stop();
      // No longer kept on both: its base goes. (The network going down keeps it, for when it's back.)
      if (self) this.deps.saveBase(this.baseKey(key), new Map());
    }
    for (const [key, w] of want) if (!this.links.has(key)) this.open(key, w);
  }

  private baseKey(key: string): string {
    return `own:${key}`;
  }

  private open(key: string, w: { device: string; host: string; id: string; label: string; root: string }): void {
    const link = new SyncLink({ owner: w.device, ownerName: w.host || 'your other computer', share: w.id, label: w.label, localRoot: w.root }, this.deps.loadBase(this.baseKey(key)), {
      request: (to, body) => this.request(to, body),
      selfName: this.deps.selfName,
      computerName: this.deps.computerName,
      changed: () => undefined,
      // What came in from another computer of yours shows with your folder's (owner: you), from that computer.
      events: (events) => {
        const inbound = events.filter((e) => e.dir === 'in').map((e) => ({ ...e, owner: this.deps.selfId() }));
        if (inbound.length) this.deps.dispatch({ type: 'sync_events', events: inbound });
      },
      saveBase: (base) => this.deps.saveBase(this.baseKey(key), base),
      ...(this.deps.trash ? { trash: this.deps.trash } : {}),
      ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
      watchLocal: this.deps.watch !== false,
      index: this.deps.index(w.root),
      needHash: true,
    });
    this.links.set(key, link);
    link.start();
  }

  /** A synced share changed here: your other computers that keep it catch up (and links here run). */
  changedHere(share: string): void {
    for (const l of this.links.values()) if (l.record.share === share) l.schedule();
    const port = this.port;
    if (!port) return;
    const linked = new Set(port.linked());
    for (const h of this.deps.ledger.holders(share)) if (h.device !== port.self && linked.has(h.device)) port.send(h.device, { k: 'changed', s: share });
  }

  /** Ask another computer of yours, as a friend's link asks: the answer comes back on the channel. */
  request<T>(to: string, body: BodyInput & { reqId: string }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const port = this.port;
      if (!port) return reject(new Error('Not connected'));
      const ms = this.deps.timeoutMs ?? (body.kind === 'fs_tree' ? TREE_TIMEOUT_MS : TIMEOUT_MS);
      const timer = setTimeout(() => {
        this.pending.delete(body.reqId);
        reject(new Error('Peer did not respond in time'));
      }, ms);
      timer.unref?.();
      this.pending.set(body.reqId, { peer: to, resolve: resolve as (v: unknown) => void, reject, timer });
      if (!port.send(to, { k: 'req', b: body })) {
        clearTimeout(timer);
        this.pending.delete(body.reqId);
        reject(new Error('Not connected'));
      }
    });
  }

  /** A frame from another computer of yours on `share.own`. */
  async receive(from: string, payload: unknown): Promise<void> {
    const frame = Frame.safeParse(payload);
    if (!frame.success) return;
    const f = frame.data;
    if (f.k === 'changed') {
      for (const l of this.links.values()) if (l.record.owner === from && l.record.share === f.s) l.schedule();
      return;
    }
    const parsed = Body.safeParse(f.b);
    if (!parsed.success) return;
    const body = parsed.data;
    if (f.k === 'res') {
      const reqId = 'reqId' in body ? body.reqId : undefined;
      const p = reqId ? this.pending.get(reqId) : undefined;
      if (!p || p.peer !== from || !reqId) return;
      clearTimeout(p.timer);
      this.pending.delete(reqId);
      const r = body as { ok?: boolean; error?: string };
      if (r.ok) p.resolve(body);
      else p.reject(new Error(r.error ?? 'Request failed'));
      return;
    }
    if (!SERVED.has(body.kind) || !('reqId' in body) || !('share' in body)) return;
    const reply = await this.answer(from, body as HostRequest | Extract<Body, { kind: 'fs_fetch' }>);
    this.port?.send(from, { k: 'res', b: reply });
  }

  /** The answer to another computer of yours: only about a synced share you keep on both. */
  private async answer(from: string, body: HostRequest | Extract<Body, { kind: 'fs_fetch' }>): Promise<BodyInput> {
    const fail = (error: string): BodyInput => ({ kind: RESULT[body.kind], reqId: body.reqId, ok: false, error }) as BodyInput;
    const { ledger } = this.deps;
    const share = ledger.get(body.share);
    const holders = ledger.holders(body.share).map((h) => h.device);
    if (!share?.sync || !holders.includes(ledger.self) || !holders.includes(from)) return fail('That folder isn’t synced between these computers');
    if (body.kind !== 'fs_fetch') return this.deps.host.answer(this.deps.selfId(), body, { hashAll: true });
    try {
      const { data, total } = await this.deps.shares.readChunk(body.share, body.path, body.offset, body.length ?? CHUNK_BYTES, false);
      return { kind: 'fs_chunk', reqId: body.reqId, ok: true, data: data.toString('base64'), offset: body.offset, total, sha: createHash('sha256').update(data).digest('hex') };
    } catch (err) {
      return fail(errorText(err));
    }
  }

  private dropPending(why: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    this.pending.clear();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.dropPending('Session closed');
    await Promise.all([...this.links.values()].map((l) => l.stop()));
    this.links.clear();
  }
}
