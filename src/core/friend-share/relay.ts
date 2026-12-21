import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Body, type BodyInput } from '../../protocol.js';
import type { ShareLedger } from '../sync/ledger.js';

/**
 * A friend's request about one of your shares reaches whichever of your computers their Mac picked
 * (BLG-1485). The computer that keeps the share answers it; one that doesn't passes it to one of
 * your computers that does, over the channel between your computers (`share.relay`), and hands the
 * answer back over its own link to the friend. So a friend's Mac, an older one too, sees one person
 * and one share, whichever computer it reached.
 *
 * A synced share kept on several computers is answered by one of them while it's up (the first by
 * address), so a friend's link sees one folder, not a different computer's copy each time.
 *
 * On the channel: `req {id, f, fid, b}` (friend `f`'s request `b`, frame `fid`), `res {id, b}` (its
 * answer), `out {f, b}` (a change to tell the friend, from a computer not linked to them).
 */

export const RELAY_CHANNEL = 'share.relay';

/** What may be passed on: a friend's file requests about a folder, and the "I caught up" after a sync. */
const PASSED = new Set<Body['kind']>(['fs_list', 'fs_read', 'fs_fetch', 'fs_search', 'fs_tree', 'fs_put', 'fs_op', 'fs_chunks', 'fs_synced']);
const RESULT: Partial<Record<Body['kind'], Body['kind']>> = { fs_list: 'fs_list_result', fs_read: 'fs_read_result', fs_fetch: 'fs_chunk', fs_search: 'fs_search_result', fs_tree: 'fs_tree_result', fs_put: 'fs_put_result', fs_op: 'fs_op_result', fs_chunks: 'fs_chunks_result' };
/** A passed request whose answer didn't come is forgotten after this long (the friend's Mac stopped waiting long before). */
const FORGET_MS = 15 * 60_000;
const MAX_OPEN = 2_000;

const Frame = z.discriminatedUnion('k', [
  z.object({ k: z.literal('req'), id: z.string().min(1).max(40), f: z.string().min(1).max(200), fid: z.string().max(200), b: z.unknown() }),
  z.object({ k: z.literal('res'), id: z.string().min(1).max(40), b: z.unknown() }),
  z.object({ k: z.literal('out'), f: z.string().min(1).max(200), b: z.unknown() }),
]);

type Passed = Extract<Body, { share: string }>;

export interface RelayDeps {
  readonly ledger: ShareLedger;
  /** Your other computers linked now (addresses). */
  readonly linked: () => readonly string[];
  /** To one of your other computers on the channel (`to`), or to all linked; → how many took it. */
  readonly sendOwn: (payload: unknown, to?: string) => number;
  /** Is the share in this computer's ShareService now (kept here, its folder there)? */
  readonly placedHere: (share: string) => boolean;
  /** May this friend open this share (it's shared with them by name)? */
  readonly granted: (share: string, friend: string) => boolean;
  /** Serve a friend's request here, as if it came over their link. */
  readonly serve: (friend: string, body: Body, frameId: string) => void;
  /** Over this computer's link to the friend: false when it isn't linked to them now. */
  readonly toFriend: (friend: string, body: BodyInput) => boolean;
}

/** Where a friend's request about `share` is answered: here, by another computer of yours, or nowhere now. */
export type Where = { readonly at: 'here' } | { readonly at: 'sibling'; readonly device: string } | { readonly at: 'none' };

export class ShareRelay {
  /** Requests passed to another computer of yours, waiting for its answer: id → the friend and their request. */
  private readonly out = new Map<string, { readonly friend: string; readonly reqId: string; readonly kind: Body['kind']; readonly at: number }>();
  /** Requests another computer of yours passed here: `friend:reqId` → that computer and its id. */
  private readonly into = new Map<string, { readonly via: string; readonly id: string; readonly at: number }>();

  constructor(private readonly deps: RelayDeps) {}

  /** Where a request about `share` is answered (undefined: not one of your account's shares, so here as before). */
  where(share: string): Where | undefined {
    const { ledger } = this.deps;
    const s = ledger.get(share);
    if (!s) return undefined;
    const self = ledger.self;
    const holders = ledger.holders(share).map((h) => h.device);
    const here = holders.includes(self) && this.deps.placedHere(share);
    const linked = new Set(this.deps.linked());
    const up = holders.filter((d) => d !== self && linked.has(d));
    // A synced one: the first of the computers up that keep it answers, so a friend sees one folder.
    if (here && (!s.sync || up.every((d) => self < d))) return { at: 'here' };
    if (up.length) return { at: 'sibling', device: up[0]! };
    return here ? { at: 'here' } : { at: 'none' };
  }

  /**
   * A friend's request, already checked (the share is theirs to open): true when it's taken care of
   * elsewhere (passed on, or answered that the computer with it is offline); false: answer it here.
   */
  forward(friend: string, body: Passed, frameId: string): boolean {
    if (!PASSED.has(body.kind)) return false;
    const where = this.where(body.share);
    if (!where || where.at === 'here') return false;
    const reqId = 'reqId' in body ? body.reqId : undefined;
    if (where.at === 'none') {
      if (reqId) this.fail(friend, body.kind, reqId, 'The computer with this folder is offline. It syncs when it’s back');
      return true;
    }
    const id = randomBytes(9).toString('base64url');
    if (reqId) this.remember(this.out, id, { friend, reqId, kind: body.kind, at: Date.now() });
    if (!this.deps.sendOwn({ k: 'req', id, f: friend, fid: frameId, b: body }, where.device) && reqId) {
      this.out.delete(id);
      this.fail(friend, body.kind, reqId, 'The computer with this folder is offline. It syncs when it’s back');
    }
    return true;
  }

  /** An answer here to a request another computer of yours passed on: it goes back there. → whether it was one. */
  answer(friend: string, body: BodyInput): boolean {
    const reqId = 'reqId' in body && typeof body.reqId === 'string' ? body.reqId : undefined;
    if (!reqId || !Object.values(RESULT).includes(body.kind)) return false;
    const key = `${friend}:${reqId}`;
    const from = this.into.get(key);
    if (!from) return false;
    this.into.delete(key);
    this.deps.sendOwn({ k: 'res', id: from.id, b: body }, from.via);
    return true;
  }

  /** A change to tell a friend this computer isn't linked to: one of your computers that is tells them. */
  tellVia(friend: string, body: BodyInput): void {
    if (body.kind === 'fs_changed') this.deps.sendOwn({ k: 'out', f: friend, b: body });
  }

  /** A frame from another computer of yours on `share.relay`. */
  receive(from: string, payload: unknown): void {
    const frame = Frame.safeParse(payload);
    if (!frame.success) return;
    const f = frame.data;
    const parsed = Body.safeParse(f.b);
    if (!parsed.success) return;
    const body = parsed.data;
    if (f.k === 'res') {
      const waiting = this.out.get(f.id);
      if (!waiting || !('reqId' in body) || body.reqId !== waiting.reqId || RESULT[waiting.kind] !== body.kind) return;
      this.out.delete(f.id);
      this.deps.toFriend(waiting.friend, body);
      return;
    }
    if (f.k === 'out') {
      if (body.kind === 'fs_changed' && this.deps.granted(body.share, f.f)) this.deps.toFriend(f.f, body);
      return;
    }
    // A friend's request another computer of yours passed here: checked again, and answered only when it's kept here.
    if (!PASSED.has(body.kind) || !('share' in body) || typeof body.share !== 'string') return;
    const reqId = 'reqId' in body && typeof body.reqId === 'string' ? body.reqId : undefined;
    if (!this.deps.granted(body.share, f.f) || !this.deps.placedHere(body.share)) {
      if (reqId && RESULT[body.kind]) this.deps.sendOwn({ k: 'res', id: f.id, b: { kind: RESULT[body.kind], reqId, ok: false, error: 'That folder isn’t on this computer' } }, from);
      return;
    }
    if (reqId) this.remember(this.into, `${f.f}:${reqId}`, { via: from, id: f.id, at: Date.now() });
    this.deps.serve(f.f, body, f.fid);
  }

  /** The friend hears at once that it can't be answered now (their Mac doesn't wait for nothing). */
  private fail(friend: string, kind: Body['kind'], reqId: string, error: string): void {
    const result = RESULT[kind];
    if (result) this.deps.toFriend(friend, { kind: result, reqId, ok: false, error } as BodyInput);
  }

  private remember<V extends { readonly at: number }>(map: Map<string, V>, key: string, value: V): void {
    const cutoff = Date.now() - FORGET_MS;
    for (const [k, v] of map) {
      if (v.at >= cutoff && map.size < MAX_OPEN) break;
      map.delete(k);
    }
    map.set(key, value);
  }
}
