import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BodyInput } from '../src/protocol.js';
import { RoomFiles } from '../src/core/room-files.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { AVG_CHUNK, chunkFile, segments, sentBytes } from '../src/core/sync/chunks.js';
import { treeDigest } from '../src/core/sync/hashes.js';
import { behindOf } from '../src/core/sync/host.js';
import { planSync } from '../src/core/sync/plan.js';
import { FolderSync } from '../src/core/sync/service.js';
import { type SyncAction, type SyncPeerHas, isBehind } from '../src/core/sync/sync-store.js';

const OWNER = 'owner-peer';
const FRIEND = 'friend-peer';
const SHARE = 'Plans';

/**
 * Two Macs in one process, counting what goes over the network (BLG-1373): file bytes in pieces both
 * ways, and tree entries listed. `old`: the owner's Mac is an older Beluga (no caps, no ids).
 */
function pair(opts: { old?: boolean } = {}) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'beluga-lean-'));
  const ownerRoot = path.join(tmp, 'owner', SHARE);
  const friendRoot = path.join(tmp, 'friend', SHARE);
  mkdirSync(ownerRoot, { recursive: true });
  const shares = new ShareService([{ name: SHARE, root: ownerRoot, writable: false, private: true, allowed: [FRIEND], sync: true }]);
  const store = new Store(initialState('room', 'ask'));
  const traffic = { bytes: 0, entries: 0, kinds: [] as string[] };
  const ownerActions: SyncAction[] = [];
  let ownerSync: FolderSync;
  const ask = async <T,>(to: string, body: BodyInput & { reqId: string }): Promise<T> => {
    if (to !== OWNER) throw new Error('Peer did not respond in time');
    traffic.kinds.push(body.kind === 'fs_op' ? `fs_op:${(body as { op: string }).op}` : body.kind);
    if (body.kind === 'fs_put') traffic.bytes += Buffer.from((body as { data: string }).data, 'base64').length;
    let reply: Record<string, unknown> | undefined;
    if (opts.old && (body.kind === 'fs_chunks' || (body.kind === 'fs_op' && (body as { op: string }).op === 'copy'))) throw new Error('Peer did not respond in time');
    if (body.kind === 'fs_tree' || body.kind === 'fs_put' || body.kind === 'fs_op' || body.kind === 'fs_chunks') {
      const b = (opts.old ? { ...body, hashes: undefined, known: undefined } : body) as never;
      reply = (await ownerSync.host.answer(FRIEND, b)) as unknown as Record<string, unknown>;
      if (opts.old && reply?.kind === 'fs_tree_result') {
        const { caps: _c, digest: _d, ...rest } = reply as { caps?: unknown; digest?: unknown };
        reply = { ...rest, entries: ((rest as { entries?: Array<Record<string, unknown>> }).entries ?? []).map(({ hash: _h, ...e }) => e) };
      }
    } else {
      const files = new RoomFiles({ store, selfId: () => OWNER, send: (b) => ((reply = b as never), true), shares, toast: () => undefined, system: () => undefined });
      const asked = opts.old ? { ...body, length: undefined } : body;
      await files.serveFs(FRIEND, asked as never);
    }
    if (reply?.kind === 'fs_chunk' && typeof reply.data === 'string') traffic.bytes += Buffer.from(reply.data, 'base64').length;
    if (reply?.kind === 'fs_tree_result') traffic.entries += ((reply.entries as unknown[]) ?? []).length;
    const r = reply as { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? 'Request failed');
    return reply as T;
  };
  ownerSync = new FolderSync({ dispatch: (a) => ownerActions.push(a), request: ask, send: () => true, shares, selfId: () => OWNER, selfName: () => 'Kayra', nameOf: () => 'Theo', folders: () => [], trash: path.join(tmp, 'trash'), watch: false, settleMs: 0 });
  const friendSync = new FolderSync({
    dispatch: () => undefined,
    request: ask,
    // The friend's Mac says what it has (fs_synced): straight to the owner's host, as the network would.
    send: (body) => {
      if (body.kind === 'fs_synced' && !opts.old) ownerSync.host.peerHas(FRIEND, body.share, body.digest);
      return true;
    },
    shares: new ShareService([]),
    selfId: () => FRIEND,
    selfName: () => 'Theo',
    nameOf: () => 'Kayra',
    folders: () => [{ owner: OWNER, ownerName: 'Kayra', share: SHARE, label: SHARE, sync: true }],
    trash: path.join(tmp, 'trash'),
    watch: false,
    settleMs: 0,
  });
  const run = async (): Promise<void> => {
    traffic.bytes = 0;
    traffic.entries = 0;
    traffic.kinds = [];
    await friendSync.syncNow(OWNER, SHARE);
  };
  const has = (): SyncPeerHas | undefined => [...ownerActions].reverse().find((a): a is Extract<SyncAction, { type: 'sync_peer_has' }> => a.type === 'sync_peer_has')?.has;
  return { tmp, ownerRoot, friendRoot, ownerSync, friendSync, traffic, run, has, link: () => friendSync.link(OWNER, SHARE, friendRoot) };
}

let ctx: ReturnType<typeof pair> | undefined;
afterEach(async () => {
  if (!ctx) return;
  await ctx.friendSync.stop();
  await ctx.ownerSync.stop();
  rmSync(ctx.tmp, { recursive: true, force: true });
  ctx = undefined;
});

const MB2 = 2 * 1024 * 1024;
const read = (p: string): Buffer => readFileSync(p);

describe('content-defined chunks (BLG-1373)', () => {
  it('cut a file the same way twice, and an insert near the start only changes the chunks around it', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'beluga-cdc-'));
    try {
      const data = randomBytes(MB2);
      const a = path.join(tmp, 'a.bin');
      const b = path.join(tmp, 'b.bin');
      writeFileSync(a, data);
      writeFileSync(b, Buffer.concat([data.subarray(0, 5000), Buffer.from('inserted text'), data.subarray(5000)]));
      const one = await chunkFile(a);
      expect((await chunkFile(a)).chunks).toEqual(one.chunks);
      expect(one.size).toBe(MB2);
      expect(one.chunks.reduce((n, c) => n + c.l, 0)).toBe(MB2);
      // About the average size: not one chunk per file, nor thousands.
      expect(one.chunks.length).toBeGreaterThan(MB2 / AVG_CHUNK / 4);
      const two = await chunkFile(b);
      const plan = segments(two.chunks, one.chunks);
      expect(sentBytes(plan)).toBeLessThan(300 * 1024);
      expect(plan.reduce((n, s) => n + s.length, 0)).toBe(two.size);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('planning with content ids (BLG-1373)', () => {
  it('a file only touched is the same; the same size with other content is a conflict, not the same file', () => {
    const base = new Map([['a.txt', { dir: false, size: 3, local: 1, remote: 1, hash: 'a'.repeat(32) }]]);
    const touched = planSync(base, new Map([['a.txt', { dir: false, size: 3, mtime: 99, hash: 'a'.repeat(32) }]]), new Map([['a.txt', { dir: false, size: 3, mtime: 1, hash: 'a'.repeat(32) }]]));
    expect(touched[0]!.kind).toBe('same');
    const first = planSync(new Map(), new Map([['b.txt', { dir: false, size: 3, mtime: 1, hash: 'b'.repeat(32) }]]), new Map([['b.txt', { dir: false, size: 3, mtime: 1, hash: 'c'.repeat(32) }]]));
    expect(first[0]!.kind).toBe('conflict');
  });

  it('a folder digest is the same on two Macs with the same files, whatever their times', () => {
    const at = (mtime: number) => new Map([['a', { dir: true, size: 0, mtime }], ['a/b.txt', { dir: false, size: 3, mtime, hash: 'd'.repeat(32) }]]);
    expect(treeDigest(at(1))).toBe(treeDigest(at(2)));
    expect(behindOf(at(1), new Map([...at(1), ['c.txt', { dir: false, size: 1, mtime: 1, hash: 'e'.repeat(32) }]]))).toEqual([{ path: 'c.txt', what: 'new' }]);
  });
});

describe('synced folders move only what changed (BLG-1373)', () => {
  it('a file only touched on the owner’s Mac is not sent again, and an unchanged folder is not listed again', async () => {
    ctx = pair();
    writeFileSync(path.join(ctx.ownerRoot, 'notes.txt'), 'hello');
    await ctx.link();
    await ctx.run();
    expect(read(path.join(ctx.friendRoot, 'notes.txt')).toString()).toBe('hello');
    await ctx.run();
    expect(ctx.traffic.entries).toBe(0);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(ctx.ownerRoot, 'notes.txt'), later, later);
    await ctx.run();
    expect(ctx.traffic.bytes).toBe(0);
  });

  it('a rename on either Mac is a copy on the other: no file bytes go', async () => {
    ctx = pair();
    const big = randomBytes(600 * 1024);
    writeFileSync(path.join(ctx.ownerRoot, 'deck.pdf'), big);
    writeFileSync(path.join(ctx.ownerRoot, 'photo.jpg'), randomBytes(300 * 1024));
    await ctx.link();
    await ctx.run();
    renameSync(path.join(ctx.friendRoot, 'deck.pdf'), path.join(ctx.friendRoot, 'deck final.pdf'));
    await ctx.run();
    expect(ctx.traffic.bytes).toBe(0);
    expect(ctx.traffic.kinds).toContain('fs_op:copy');
    expect(read(path.join(ctx.ownerRoot, 'deck final.pdf')).equals(big)).toBe(true);
    renameSync(path.join(ctx.ownerRoot, 'photo.jpg'), path.join(ctx.ownerRoot, 'photo 2.jpg'));
    await ctx.run();
    expect(ctx.traffic.bytes).toBe(0);
    expect(read(path.join(ctx.friendRoot, 'photo 2.jpg')).length).toBe(300 * 1024);
  });

  it('a big file edited in the middle sends only the chunks around the edit, both ways', async () => {
    ctx = pair();
    const data = randomBytes(MB2);
    writeFileSync(path.join(ctx.ownerRoot, 'video.mov'), data);
    await ctx.link();
    await ctx.run();
    expect(ctx.traffic.bytes).toBe(MB2);
    const edited = Buffer.from(data);
    randomBytes(2000).copy(edited, 900_000);
    writeFileSync(path.join(ctx.ownerRoot, 'video.mov'), edited);
    await ctx.run();
    expect(read(path.join(ctx.friendRoot, 'video.mov')).equals(edited)).toBe(true);
    expect(ctx.traffic.bytes).toBeLessThan(400 * 1024);
    const again = Buffer.from(edited);
    randomBytes(2000).copy(again, 1_500_000);
    writeFileSync(path.join(ctx.friendRoot, 'video.mov'), again);
    await ctx.run();
    expect(read(path.join(ctx.ownerRoot, 'video.mov')).equals(again)).toBe(true);
    expect(ctx.traffic.bytes).toBeLessThan(400 * 1024);
    expect(ctx.traffic.kinds).toContain('fs_chunks');
  });

  it('with an older Mac on the other side, whole files still sync both ways', async () => {
    ctx = pair({ old: true });
    const data = randomBytes(MB2);
    writeFileSync(path.join(ctx.ownerRoot, 'video.mov'), data);
    await ctx.link();
    await ctx.run();
    expect(read(path.join(ctx.friendRoot, 'video.mov')).equals(data)).toBe(true);
    const edited = Buffer.from(data);
    edited[10] = edited[10]! ^ 0xff;
    writeFileSync(path.join(ctx.friendRoot, 'video.mov'), edited);
    renameSync(path.join(ctx.friendRoot, 'video.mov'), path.join(ctx.friendRoot, 'clip.mov'));
    await ctx.run();
    expect(read(path.join(ctx.ownerRoot, 'clip.mov')).equals(edited)).toBe(true);
    expect(ctx.traffic.kinds).not.toContain('fs_chunks');
    expect(ctx.traffic.kinds).not.toContain('fs_op:copy');
  });
});

describe('who has your latest (BLG-1375)', () => {
  it('a friend who caught up is up to date; after a change here, what they lack is named', async () => {
    ctx = pair();
    mkdirSync(path.join(ctx.ownerRoot, 'drafts'));
    writeFileSync(path.join(ctx.ownerRoot, 'drafts', 'one.md'), 'one');
    await ctx.link();
    await ctx.run();
    await ctx.ownerSync.host.look(SHARE);
    expect(ctx.has()?.upToDate).toBe(true);
    writeFileSync(path.join(ctx.ownerRoot, 'drafts', 'two.md'), 'two');
    await ctx.ownerSync.host.look(SHARE);
    const has = ctx.has();
    expect(has?.upToDate).toBe(false);
    expect(has?.behind).toEqual([{ path: 'drafts/two.md', what: 'new' }]);
    expect(isBehind(has, 'drafts')).toBe(true);
    expect(isBehind(has, 'drafts/one.md')).toBe(false);
    await ctx.run();
    expect(ctx.has()?.upToDate).toBe(true);
  });

  it('an older Mac that never says stays unknown, not behind', async () => {
    ctx = pair({ old: true });
    writeFileSync(path.join(ctx.ownerRoot, 'a.txt'), 'a');
    await ctx.link();
    await ctx.run();
    await ctx.ownerSync.host.look(SHARE);
    expect(ctx.has()).toBeUndefined();
  });
});
