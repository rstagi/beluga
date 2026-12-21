import type { DeviceJob, DevicePort, DeviceRunAsk, OwnDevice } from '../core/gateway/devices.js';
import { type AskThereOptions, askThere } from './device-ask.js';
import type { ShellReply } from '../core/gateway/serve.js';
import { IPC_VERSION, encodeFrame, parseDaemonFrame } from '../ipc/protocol.js';
import type { MessageSocket } from '../net/transport.js';
import type { MachineRecord } from './book.js';
import { LINK_TOKEN } from './door.js';
import type { MachineView } from './machines.js';
import { pullTo } from './uploads.js';
import { when } from './words.js';

/**
 * Your own devices for your agent's run_on and get_file (BLG-1414): who_can lists them by the name
 * the app shows, and a command or a file goes over the link your devices already use, as an app of
 * yours driving that device (a screen of its own, like the door's, closed when it's done). The
 * device runs it as you, unless you turned off Let My Other Devices Run Work Here there: then it
 * says so, in words.
 */

/** What this needs of Machines (tests pass a pretend one). */
export interface DeviceLinks {
  readonly book: { get(id: string): MachineRecord | undefined };
  drives(r: MachineRecord): boolean;
  openLink(r: MachineRecord): Promise<MessageSocket>;
  list(): MachineView[];
}

export interface OwnDevicesOptions {
  readonly version: string;
  /** How long the hello may take (tests make it short). */
  readonly helloMs?: number;
  /** How long one file piece may take. */
  readonly pieceMs?: number;
  readonly now?: () => number;
  /** How a job's waits go (tests make them short). */
  readonly ask?: AskThereOptions;
}

const HELLO_MS = 20_000;
const PIECE_MS = 60_000;
/** A command's answer may take its own time limit and this much more (the link, the shell starting). */
const RUN_GRACE_MS = 30_000;
const CALL = 'own:';
/** One call over a link made for a move (a piece, or making the worktree there). */
const LINK_CALL_MS = 10 * 60_000;

export function ownDevicesPort(machines: DeviceLinks, opts: OwnDevicesOptions): DevicePort {
  const now = () => opts.now?.() ?? Date.now();
  const viewOf = (id: string): MachineView | undefined => machines.list().find((m) => m.id === id);
  const withLink = async <T>(id: string, work: (call: Call) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const record = machines.book.get(id);
    const name = viewOf(id)?.name ?? record?.name ?? 'That device';
    if (!record || !machines.drives(record)) throw new Error(`${name} isn't one of your devices here any more`);
    let socket: MessageSocket;
    try {
      socket = await machines.openLink(record);
    } catch {
      throw new Error(offlineWords(name, viewOf(id), now()));
    }
    const link = new LinkClient(socket, name);
    const close = (): void => link.close();
    signal?.addEventListener('abort', close, { once: true });
    try {
      await link.hello(opts.version, opts.helloMs ?? HELLO_MS);
      return await work((method, args, ms) => link.call(method, args, ms));
    } finally {
      signal?.removeEventListener('abort', close);
      link.close();
    }
  };
  return {
    list: () => machines.list().filter((m) => machines.book.get(m.id) && machines.drives(machines.book.get(m.id)!)).map((m) => deviceOf(m, now())),
    run: (id: string, ask: DeviceRunAsk) => withLink(id, async (call) => (await call('machines.exec', [ask.command, { ...(ask.cwd ? { cwd: ask.cwd } : {}), timeoutSec: ask.timeoutSec }], ask.timeoutSec * 1000 + RUN_GRACE_MS)) as ShellReply).catch((err: unknown) => Promise.reject(older(err, viewOf(id)?.name ?? 'That device', 'run commands'))),
    fetch: (id: string, file: string, to: string, signal: AbortSignal) => withLink(id, (call) => pullTo((method, args) => call(method, args, opts.pieceMs ?? PIECE_MS), file, to, signal)),
    // Each call on it may take a while (a move's pieces, its landing there).
    link: <T>(id: string, work: (remote: { call(method: string, ...args: unknown[]): Promise<unknown> }) => Promise<T>) => withLink(id, (call) => work({ call: (method, ...args) => call(method, args, LINK_CALL_MS) })),
    ask: (id: string, job: DeviceJob, started: (title: string) => void, signal: AbortSignal) => {
      const name = viewOf(id)?.name ?? machines.book.get(id)?.name ?? 'That device';
      return askThere(name, (work, stop) => withLink(id, work, stop), job, started, signal, opts.ask ?? {}).catch((err: unknown) => Promise.reject(older(err, name, 'take a job')));
    },
  };
}

/** One of your devices as who_can lists it. */
export function deviceOf(m: MachineView, now = Date.now()): OwnDevice {
  const online = m.status === 'online';
  const status = online ? 'online' : m.status === 'unknown' ? 'not reached yet' : m.lastSeen ? `offline since ${when(m.lastSeen, now)}` : 'offline';
  const cannot = m.closed
    ? `${m.name} doesn't run work from your other devices: turn on Let My Other Devices Run Work Here in its Settings.`
    : m.readOnly
      ? (m.note ?? `${m.name} runs another version of Beluga: update ${m.update === 'app' ? 'this app' : m.name} first.`)
      : undefined;
  return {
    id: m.id,
    name: m.name,
    online,
    status,
    platform: m.platform,
    projects: (m.info?.projects ?? []).map((p) => p.name),
    ...(cannot ? { cannot } : {}),
    ...(m.version ? { beluga: m.version } : {}),
  };
}

/** Why a device couldn't be reached, in plain words. */
export function offlineWords(name: string, view: MachineView | undefined, now = Date.now()): string {
  const since = view?.lastSeen ? ` (last seen ${when(view.lastSeen, now)})` : '';
  return `${name} is offline${since}, so it can't take this now. Try again once it's on and Beluga runs there.`;
}

/** A device from before this (BLG-1414) doesn't know the method: said in words. */
function older(err: unknown, name: string, what: string): Error {
  const text = err instanceof Error ? err.message : String(err);
  return new Error(/Unknown method/.test(text) ? `${name} runs an older Beluga that can't ${what} for your other devices: update Beluga there.` : text);
}

type Call = (method: string, args: readonly unknown[], timeoutMs: number) => Promise<unknown>;

/** The app protocol on one link, for calls of this install's own (never a screen's). */
class LinkClient {
  private welcomed = false;
  private seq = 0;
  private ended?: string;
  private readonly waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private onWelcome?: { resolve: () => void; reject: (e: Error) => void };

  constructor(
    private readonly socket: MessageSocket,
    private readonly name: string,
  ) {
    socket.on('message', (text: string) => this.frame(text));
    socket.once('close', () => this.fail(this.ended ?? `The link to ${name} dropped before it answered`));
  }

  hello(version: string, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name} didn't answer in time`)), timeoutMs);
      timer.unref();
      this.onWelcome = {
        resolve: () => (clearTimeout(timer), resolve()),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      this.socket.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'mac', version, caps: [] }));
    });
  }

  call(method: string, args: readonly unknown[], timeoutMs: number): Promise<unknown> {
    if (!this.welcomed || !this.socket.isOpen) return Promise.reject(new Error(this.ended ?? `${this.name} can't be reached right now`));
    const id = `${CALL}${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${this.name} didn't answer in time`));
      }, timeoutMs);
      timer.unref();
      this.waiting.set(id, { resolve, reject, timer });
      this.socket.send(encodeFrame({ t: 'call', id, method, args: [...args] }));
    });
  }

  close(): void {
    if (this.socket.isOpen) this.socket.close(1000);
  }

  private frame(text: string): void {
    let frame: ReturnType<typeof parseDaemonFrame>;
    try {
      frame = parseDaemonFrame(text);
    } catch {
      return;
    }
    if (frame.t === 'welcome') {
      this.welcomed = true;
      this.onWelcome?.resolve();
      return;
    }
    if (frame.t === 'bye') {
      // It turned this app away (closed to your devices, another version): its own words.
      this.ended = frame.reason;
      this.fail(frame.reason);
      return;
    }
    if (frame.t === 'cap_call') {
      this.socket.send(encodeFrame({ t: 'cap_result', id: frame.id, ok: false, error: 'Not over this link' }));
      return;
    }
    if (frame.t !== 'result') return;
    const waiting = this.waiting.get(frame.id);
    if (!waiting) return;
    this.waiting.delete(frame.id);
    clearTimeout(waiting.timer);
    if (frame.ok) waiting.resolve(frame.value);
    else waiting.reject(new Error(frame.error ?? 'It failed'));
  }

  private fail(why: string): void {
    this.onWelcome?.reject(new Error(why));
    for (const [id, w] of this.waiting) {
      clearTimeout(w.timer);
      w.reject(new Error(why));
      this.waiting.delete(id);
    }
  }
}
