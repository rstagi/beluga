import { promises as fs } from 'node:fs';
import path from 'node:path';
import { formatBytes } from '../../shared/format.js';
import { ASSUMED_BYTES_PER_SEC, QUIET_BYTES, type TransferPath, decideTransfer, formatEta, offersAlways, progressLine, transferTier, transmitLabel } from '../../shared/transfer-policy.js';
import type { Store, Transfer, TransferAsk } from '../store.js';
import { type DiskCheck, checkDisk, freeBytes } from './disk.js';
import { type Journal, type Partial, PartialFiles, type Source, newTransferId } from './partial.js';
import { type FetchPiece, FatalTransferError, TransferCancelled, pull } from './pull.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';

/**
 * Every big file coming or going (BLG-1294), whichever path it takes (get_file, get_peer_file,
 * send_file): whether you're asked first, the disk check, the resumable pull, progress with speed
 * and time left on both sides, cancel from you, them or the agent, and a transfer id (x_…) the
 * agent can wait_for.
 */

export type AskAnswer = 'yes' | 'always' | 'no';
export type AskUser = (info: TransferAsk, title: string, detail: string, peer: string, conversation: string | undefined, signal: AbortSignal) => Promise<AskAnswer>;

export interface RegistryDeps {
  readonly store: Store;
  /** ~/.beluga/transfers: journals of partial files, and the people you said Always to. */
  readonly dir: string;
  readonly askUser: AskUser;
  readonly free?: (dir: string) => Promise<number>;
  readonly now?: () => number;
  /** A transfer the agent didn't wait for ended: its conversation hears it. */
  readonly ended?: (conversation: string, text: string) => void;
  /** Tests: how long the pull waits between tries. */
  readonly retryDelaysMs?: readonly number[];
  readonly stallMs?: number;
}

export interface AdmitSpec {
  readonly path: TransferPath;
  readonly peer: string;
  readonly peerName: string;
  /** The first file's name (the prompt names it), the count and the total. */
  readonly name: string;
  readonly files?: number;
  readonly size: number;
  readonly dest: string;
  readonly conversation?: string;
  /** Your own message asked for it (askedForFile). */
  readonly explicitAsk?: boolean;
  /** Ask even under the quiet line (someone you don't trust). */
  readonly alwaysAsk?: boolean;
  /** Bytes already here from an earlier try (a partial file to resume): they need no room. */
  readonly already?: number;
}

export type Admission =
  | { readonly ok: true; readonly asked: boolean }
  | {
      readonly ok: false;
      readonly reason: 'declined' | 'disk';
      readonly message: string;
      readonly disk?: DiskCheck;
    };

export interface ReceiveSpec {
  readonly peer: string;
  readonly peerName: string;
  readonly name: string;
  readonly size: number;
  readonly sha256?: string;
  readonly source: Source;
  readonly dir: string;
  readonly exact?: string;
  readonly conversation?: string;
  readonly chunk: number;
  readonly window?: number;
  readonly fetch: FetchPiece;
  /** Tell the sender it's off (you or the agent cancelled; it failed here for good). */
  readonly tellOther?: (why: 'cancelled' | 'failed') => void;
  /** Use this id (shown already, or an agent holds it). */
  readonly id?: string;
  /** Bytes good so far (for a task's own progress). */
  readonly onProgress?: (received: number) => void;
}

export interface OutSpec {
  readonly peer: string;
  readonly peerName: string;
  readonly name: string;
  readonly size: number;
  /** How the other side names it in its messages (share/path, task/ref). */
  readonly key: string;
  readonly conversation?: string;
  /** Tell the receiver you cancelled. */
  readonly tellOther?: () => void;
  /** Stop serving it (drop the offer). */
  readonly stop?: () => void;
}

export type Outcome =
  | { readonly state: 'done'; readonly savedTo?: string }
  | {
      readonly state: 'failed' | 'cancelled' | 'declined';
      readonly error: string;
    };

interface Live {
  readonly id: string;
  readonly direction: 'in' | 'out';
  readonly peer: string;
  readonly peerName: string;
  readonly name: string;
  readonly total: number;
  readonly key: string;
  readonly conversation?: string;
  readonly startedAt: number;
  received: number;
  status: Transfer['status'];
  bytesPerSec: number;
  sampleAt: number;
  sampleBytes: number;
  shownAt: number;
  /** A throttled update still to show (so the last bytes before a pause are on screen). */
  trailing?: NodeJS.Timeout;
  readonly controller: AbortController;
  readonly done: Promise<Outcome>;
  settle: (o: Outcome) => void;
  waitedFor: boolean;
  /** Its pieces are being pulled now (a second pull of it waits for this one). */
  pulling: boolean;
  readonly onCancel?: (by: 'you' | 'agent') => void;
}

const SHOW_EVERY_MS = 250;
/** Ended transfers an agent can still ask about. */
const KEEP_ENDED = 50;

export class TransferRegistry {
  private readonly live = new Map<string, Live>();
  private readonly ended = new Map<string, { readonly outcome: Outcome; readonly name: string }>();
  readonly partials: PartialFiles;
  private always: Set<string> | undefined;

  constructor(private readonly deps: RegistryDeps) {
    this.partials = new PartialFiles(deps.dir, deps.now);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  // ------------------------------------------------------------------ asking

  /** Room for it, then your yes (unless its tier, your ask or your Always says it comes as it is). */
  async admit(a: AdmitSpec, signal: AbortSignal = new AbortController().signal): Promise<Admission> {
    const disk = await checkDisk(a.dest, a.size, a.already ?? 0, this.deps.free ?? freeBytes);
    if (!disk.ok)
      return {
        ok: false,
        reason: 'disk',
        message: `${a.files && a.files > 1 ? 'These files don’t' : `${a.name} doesn’t`} fit on ${THIS_COMPUTER}: ${disk.message}`,
        disk,
      };
    const quiet = QUIET_BYTES[a.path];
    const tier = transferTier(a.size, a.alwaysAsk ? -1 : quiet);
    const decision = decideTransfer({
      size: a.size,
      quiet,
      ...(a.explicitAsk ? { explicitAsk: true } : {}),
      ...(a.alwaysAsk ? { alwaysAsk: true } : {}),
      alwaysFrom: await this.isAlways(a.peer),
    });
    if (decision === 'go' || tier === 'quiet') return { ok: true, asked: false };
    const info: TransferAsk = {
      name: a.name,
      size: a.size,
      files: a.files ?? 1,
      tier,
      peerName: a.peerName,
      dest: a.dest,
      free: disk.free,
      freeAfter: disk.freeAfter,
      etaSec: Math.round(a.size / ASSUMED_BYTES_PER_SEC),
    };
    const what = (a.files ?? 1) > 1 ? `${a.files} files (${formatBytes(a.size)})` : `${a.name} (${formatBytes(a.size)})`;
    const lines = [`To ${tildeish(a.dest)} · ${formatBytes(disk.freeAfter)} free after`, `Takes ${formatEta(info.etaSec)} at a usual speed`];
    if (tier === 'huge') lines.push('This is over 5 GB: it fills a lot of your disk and takes a long time. Cancel any time from either side.');
    const answer = await this.deps.askUser(info, `${a.peerName} wants to send you ${what}. Allow?`, lines.join('\n'), a.peer, a.conversation, signal);
    if (answer === 'no')
      return {
        ok: false,
        reason: 'declined',
        message: `Declined: your user said no to ${transmitLabel(a.size, a.files).replace(/^Transmit/, 'receiving')}`,
      };
    if (answer === 'always' && offersAlways(tier)) await this.addAlways(a.peer);
    return { ok: true, asked: true };
  }

  private alwaysFile(): string {
    return path.join(this.deps.dir, 'always.json');
  }

  async isAlways(peer: string): Promise<boolean> {
    if (!this.always) {
      const raw = await fs.readFile(this.alwaysFile(), 'utf8').catch(() => '[]');
      try {
        const list: unknown = JSON.parse(raw);
        this.always = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
      } catch {
        this.always = new Set();
      }
    }
    return this.always.has(peer);
  }

  private async addAlways(peer: string): Promise<void> {
    await this.isAlways(peer);
    this.always!.add(peer);
    await fs.mkdir(this.deps.dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(this.alwaysFile(), JSON.stringify([...this.always!]), {
      mode: 0o600,
    });
  }

  // ------------------------------------------------------------------ incoming

  /** Find a partial file of this source to carry on with (its bytes need no new room). */
  async partialOf(peer: string, source: Source): Promise<Journal | undefined> {
    return (await this.partials.list()).find((j) => j.peer === peer && JSON.stringify(j.source) === JSON.stringify(source));
  }

  /** A file starting to come: shown at once (also while you're asked), so an agent's id points at it. */
  reserve(spec: { peer: string; peerName: string; name: string; size: number; key: string; conversation?: string; id?: string }): string {
    // The same file from the same person is already coming: one transfer, never two on one partial file.
    const same = this.liveIn(spec.peer, spec.key);
    if (same) return same;
    const id = spec.id ?? newTransferId();
    if (!this.live.has(id)) this.track({ id, direction: 'in', ...spec, status: 'asking' });
    return id;
  }

  /** The id of a file coming from them under this key, if one is. */
  liveIn(peer: string, key: string): string | undefined {
    return [...this.live.values()].find((l) => l.direction === 'in' && l.peer === peer && l.key === key)?.id;
  }

  /** Where it landed once it's all there (throws the way it ended otherwise). */
  async landed(id: string): Promise<string> {
    const live = this.live.get(id);
    const outcome = live ? await live.done : this.ended.get(id)?.outcome;
    if (!outcome) throw new Error(`There is no transfer ${id}`);
    if (outcome.state === 'done') return outcome.savedTo ?? '';
    throw outcome.state === 'cancelled' ? new TransferCancelled() : new Error(outcome.error);
  }

  /** Pull a file to its place, resumably; → where it landed. Throws on cancel or failure (the partial goes then). */
  async receive(spec: ReceiveSpec): Promise<string> {
    const key = sourceKey(spec.source);
    // Given an id that is no longer live: it was cancelled (or ended) while you were asked.
    if (spec.id && !this.live.has(spec.id) && this.ended.has(spec.id)) return this.landed(spec.id);
    const id = spec.id && this.live.has(spec.id) ? spec.id : this.reserve({ ...spec, key, ...(spec.id ? { id: spec.id } : {}) });
    const live = this.live.get(id)!;
    if (live.pulling) return this.landed(id);
    // Cancelled while it was being asked or checked: it ends here.
    if (live.controller.signal.aborted) {
      const err = abortError(live.controller.signal);
      this.finish(live, { state: 'cancelled', error: err.message });
      throw err;
    }
    live.pulling = true;
    live.status = 'active';
    this.show(live, true);
    let partial: Partial | undefined;
    try {
      partial = await this.partials.open({
        id,
        peer: spec.peer,
        peerName: spec.peerName,
        source: spec.source,
        name: spec.name,
        size: spec.size,
        ...(spec.sha256 ? { sha256: spec.sha256 } : {}),
        dir: spec.dir,
        ...(spec.exact ? { exact: spec.exact } : {}),
        ...(spec.conversation ? { conversation: spec.conversation } : {}),
      });
      live.received = partial.received;
      live.sampleBytes = partial.received;
      await pull({
        partial,
        fetch: spec.fetch,
        chunk: spec.chunk,
        ...(spec.window ? { window: spec.window } : {}),
        signal: live.controller.signal,
        onProgress: (n) => {
          this.progress(live, n);
          spec.onProgress?.(n);
        },
        onWaiting: (w) => {
          live.status = w ? 'waiting' : 'active';
          this.show(live, true);
        },
        ...(this.deps.retryDelaysMs ? { retryDelaysMs: this.deps.retryDelaysMs } : {}),
        ...(this.deps.stallMs ? { stallMs: this.deps.stallMs } : {}),
        ...(this.deps.now ? { now: this.deps.now } : {}),
      });
      const saved = await partial.finish();
      this.finish(live, { state: 'done', savedTo: saved });
      return saved;
    } catch (err) {
      // Quitting: the partial file stays for the next start. Anything else (cancelled, can't be had): it goes.
      if (live.controller.signal.reason === QUITTING) {
        await partial?.pause();
        this.live.delete(id);
        throw err;
      }
      await partial?.discard();
      const cancelled = err instanceof TransferCancelled;
      if (!cancelled || (err as TransferCancelled).by !== 'them') spec.tellOther?.(cancelled ? 'cancelled' : 'failed');
      const message = err instanceof Error ? err.message : String(err);
      this.finish(live, cancelled ? { state: 'cancelled', error: message } : { state: 'failed', error: message });
      throw err;
    }
  }

  /** A transfer that never started (declined, no room): it ends with that, for whoever waits on it. */
  refuse(id: string, outcome: Outcome & { state: 'declined' | 'failed' }): void {
    const live = this.live.get(id);
    if (live) this.finish(live, outcome);
  }

  // ------------------------------------------------------------------ outgoing

  /** A file going out: progress as the other side takes pieces, and a Cancel. → its handle. */
  trackOut(spec: OutSpec): OutHandle {
    const existing = [...this.live.values()].find((l) => l.direction === 'out' && l.peer === spec.peer && l.key === spec.key);
    const live =
      existing ??
      this.track({
        id: newTransferId(),
        direction: 'out',
        peer: spec.peer,
        peerName: spec.peerName,
        name: spec.name,
        size: spec.size,
        key: spec.key,
        ...(spec.conversation ? { conversation: spec.conversation } : {}),
        status: 'active',
        onCancel: () => {
          spec.stop?.();
          spec.tellOther?.();
        },
      });
    return {
      id: live.id,
      served: (upTo) => {
        if (this.live.get(live.id) !== live) return;
        this.progress(live, Math.max(live.received, upTo));
        if (upTo >= live.total) this.finish(live, { state: 'done' });
      },
      fail: (error) => this.live.get(live.id) === live && this.finish(live, { state: 'failed', error }),
    };
  }

  /** The other side cancelled (or it ended there): find it by how they name it. */
  cancelledBy(peer: string, key: string, direction: 'in' | 'out'): boolean {
    const live = [...this.live.values()].find((l) => l.peer === peer && l.key === key && l.direction === direction);
    if (!live) return false;
    if (direction === 'in') live.controller.abort(new TransferCancelled('them'));
    else
      this.finish(live, {
        state: 'cancelled',
        error: `${live.peerName} cancelled it`,
      });
    return true;
  }

  // ------------------------------------------------------------------ cancel, wait

  /** Cancel from this side: you (the Cancel button) or the agent (cancel on its id). */
  cancel(id: string, by: 'you' | 'agent' = 'you'): boolean {
    const live = this.live.get(id);
    if (!live) return false;
    if (live.direction === 'in') {
      live.controller.abort(new TransferCancelled(by));
      // Still being asked: nothing to pull, so it ends here.
      if (live.status === 'asking') this.finish(live, { state: 'cancelled', error: 'Cancelled' });
    } else {
      live.onCancel?.(by);
      this.finish(live, {
        state: 'cancelled',
        error: by === 'agent' ? 'Cancelled by the agent' : 'Cancelled',
      });
    }
    return true;
  }

  /** The abort signal of an incoming one still being asked (its prompt goes away on cancel). */
  signalOf(id: string): AbortSignal | undefined {
    return this.live.get(id)?.controller.signal;
  }

  has(id: string): boolean {
    return this.live.has(id) || this.ended.has(id);
  }

  /** Wait up to `ms` for it to end; → its outcome, or undefined if it's still going. */
  async wait(id: string, ms: number): Promise<Outcome | undefined> {
    const end = this.ended.get(id);
    if (end) return end.outcome;
    const live = this.live.get(id);
    if (!live) throw new Error(`There is no transfer ${id}`);
    live.waitedFor = true;
    let timer: NodeJS.Timeout | undefined;
    const out = await Promise.race([live.done, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))]);
    clearTimeout(timer);
    return out;
  }

  /** Where it is, in words for an agent. */
  describe(id: string): string {
    const end = this.ended.get(id)?.outcome;
    if (end) return end.state === 'done' ? `Transfer ${id} is done${end.savedTo ? `: saved to ${end.savedTo}` : ''}.` : `Transfer ${id} ${end.state}: ${end.error}`;
    const live = this.live.get(id);
    if (!live) return `There is no transfer ${id}.`;
    const line = progressLine(live.received, live.total, live.bytesPerSec);
    if (live.status === 'asking') return `Transfer ${id} (${live.name}, ${formatBytes(live.total)}) waits for your user to allow it. Call wait_for with "${id}" to wait.`;
    if (live.status === 'waiting') return `Transfer ${id} (${live.name}) is paused: ${live.peerName} stopped answering. It carries on from ${formatBytes(live.received)} when they're back. ${line}.`;
    return `Transfer ${id} (${live.name}) is coming: ${line}. Call wait_for with "${id}" to wait, or cancel to stop it.`;
  }

  /** Beluga quits: what's coming stays on disk, to carry on at the next start. */
  stop(): void {
    for (const l of this.live.values()) if (l.direction === 'in') l.controller.abort(QUITTING);
  }

  // ------------------------------------------------------------------ inside

  private track(spec: { id: string; direction: 'in' | 'out'; peer: string; peerName: string; name: string; size: number; key: string; conversation?: string; status: Transfer['status']; onCancel?: (by: 'you' | 'agent') => void }): Live {
    let settle: (o: Outcome) => void = () => undefined;
    const done = new Promise<Outcome>((r) => (settle = r));
    const live: Live = {
      id: spec.id,
      direction: spec.direction,
      peer: spec.peer,
      peerName: spec.peerName,
      name: spec.name,
      total: spec.size,
      key: spec.key,
      ...(spec.conversation ? { conversation: spec.conversation } : {}),
      startedAt: this.now(),
      received: 0,
      status: spec.status,
      bytesPerSec: 0,
      sampleAt: this.now(),
      sampleBytes: 0,
      shownAt: 0,
      controller: new AbortController(),
      done,
      settle,
      waitedFor: false,
      pulling: false,
      ...(spec.onCancel ? { onCancel: spec.onCancel } : {}),
    };
    this.live.set(spec.id, live);
    this.show(live, true);
    return live;
  }

  private progress(live: Live, received: number): void {
    live.received = received;
    const t = this.now();
    const dt = (t - live.sampleAt) / 1000;
    // Speed over the last second or so (smoothed), so the time left doesn't jump about.
    if (dt >= 1) {
      const rate = (received - live.sampleBytes) / dt;
      live.bytesPerSec = live.bytesPerSec ? live.bytesPerSec * 0.6 + rate * 0.4 : rate;
      live.sampleAt = t;
      live.sampleBytes = received;
    }
    this.show(live, received >= live.total);
  }

  private show(live: Live, now = false): void {
    const t = this.now();
    if (!now && t - live.shownAt < SHOW_EVERY_MS) {
      if (!live.trailing) {
        live.trailing = setTimeout(() => {
          live.trailing = undefined;
          if (this.live.get(live.id) === live) this.show(live, true);
        }, SHOW_EVERY_MS);
        live.trailing.unref?.();
      }
      return;
    }
    clearTimeout(live.trailing);
    live.trailing = undefined;
    live.shownAt = t;
    const eta = live.bytesPerSec > 0 ? Math.round((live.total - live.received) / live.bytesPerSec) : undefined;
    this.deps.store.dispatch({
      type: 'transfer',
      transfer: {
        id: live.id,
        name: live.name,
        from: live.peerName,
        peer: live.peer,
        received: live.received,
        total: live.total,
        status: live.status,
        direction: live.direction,
        startedAt: live.startedAt,
        ...(live.bytesPerSec > 0 ? { bytesPerSec: Math.round(live.bytesPerSec) } : {}),
        ...(eta !== undefined && live.status === 'active' ? { etaSec: eta } : {}),
      },
    });
  }

  private finish(live: Live, outcome: Outcome): void {
    if (this.live.get(live.id) !== live) return;
    this.live.delete(live.id);
    clearTimeout(live.trailing);
    this.ended.set(live.id, { outcome, name: live.name });
    while (this.ended.size > KEEP_ENDED) this.ended.delete(this.ended.keys().next().value!);
    const status: Transfer['status'] = outcome.state === 'done' ? 'done' : outcome.state === 'cancelled' ? 'cancelled' : 'failed';
    this.deps.store.dispatch({
      type: 'transfer',
      transfer: {
        id: live.id,
        name: live.name,
        from: live.peerName,
        peer: live.peer,
        received: outcome.state === 'done' ? live.total : live.received,
        total: live.total,
        status,
        direction: live.direction,
        startedAt: live.startedAt,
        ...(outcome.state === 'done' && outcome.savedTo ? { savedTo: outcome.savedTo } : {}),
        ...(outcome.state !== 'done' ? { error: outcome.error } : {}),
      },
    });
    live.settle(outcome);
    // An agent that holds the id but isn't waiting hears the end in its conversation.
    if (!live.waitedFor && live.conversation && live.direction === 'in') this.deps.ended?.(live.conversation, this.describe(live.id));
  }
}

export interface OutHandle {
  readonly id: string;
  /** The other side took everything up to here. */
  readonly served: (upTo: number) => void;
  readonly fail: (error: string) => void;
}

function abortError(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  return r instanceof Error ? r : new TransferCancelled();
}

/** The abort reason when Beluga quits (not a cancel: the partial file stays). */
const QUITTING = new Error('Beluga quit');

export const sourceKey = (s: Source): string => (s.kind === 'gateway' ? `gw:${s.taskId}:${s.ref}` : `room:${s.share}:${s.path}`);

const tildeish = (p: string): string => {
  const home = process.env.HOME;
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
};
