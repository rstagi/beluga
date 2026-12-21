import type { DeviceJob, DeviceJobResult } from '../core/gateway/devices.js';
import type { AskOutcome, AskStarted } from './ask-here.js';

/**
 * On the asking side: your agent hands a job to the agent on another device of yours (BLG-1420,
 * its ask_person). One call starts a chat of its own there (`machines.ask`); then short waits
 * (`machines.ask.wait`), each over a fresh link, until its answer is in. A link that drops while it
 * works is tried again, and only a device gone for long ends it, in plain words: its chat there
 * keeps what it did. Cancel stops the chat there too (`machines.ask.stop`).
 */

export type Call = (method: string, args: readonly unknown[], timeoutMs: number) => Promise<unknown>;
/** One link to the device for `work` (opened, said hello, closed after); `signal` closes it early. */
export type WithLink = <T>(work: (call: Call) => Promise<T>, signal?: AbortSignal) => Promise<T>;

export interface AskThereOptions {
  /** One wait there, in seconds. */
  readonly waitSec?: number;
  /** After a link that failed, try again this much later. */
  readonly retryMs?: number;
  /** A device unreachable this long, while it works, ends the job. */
  readonly giveUpMs?: number;
  readonly now?: () => number;
}

const WAIT_SEC = 120;
const START_MS = 60_000;
const GRACE_MS = 30_000;
const RETRY_MS = 15_000;
const GIVE_UP_MS = 15 * 60_000;

export async function askThere(name: string, link: WithLink, job: DeviceJob, started: (title: string) => void, signal: AbortSignal, opts: AskThereOptions = {}): Promise<DeviceJobResult> {
  const now = opts.now ?? Date.now;
  const begun = (await link((call) => call('machines.ask', [job], START_MS), signal)) as AskStarted;
  started(begun.title);
  const stopThere = (): void => void link((call) => call('machines.ask.stop', [begun.message], START_MS)).catch(() => undefined);
  signal.addEventListener('abort', stopThere, { once: true });
  const waitSec = opts.waitSec ?? WAIT_SEC;
  const giveUp = opts.giveUpMs ?? GIVE_UP_MS;
  let lostSince: number | undefined;
  try {
    while (!signal.aborted) {
      let out: AskOutcome;
      try {
        out = (await link((call) => call('machines.ask.wait', [begun.message, waitSec], waitSec * 1000 + GRACE_MS), signal)) as AskOutcome;
      } catch {
        if (signal.aborted) break;
        lostSince ??= now();
        if (now() - lostSince >= giveUp) throw new Error(`${name} went offline while its agent worked on this, and didn't come back for ${Math.round(giveUp / 60_000)} min. Its chat “${begun.title}” there keeps what it did so far.`);
        await sleep(opts.retryMs ?? RETRY_MS, signal);
        continue;
      }
      lostSince = undefined;
      if (out.state === 'answered') return { status: 'done', answer: out.answer?.trim() || `The agent on ${name} finished without words.` };
      if (out.state === 'failed') return { status: 'failed', answer: out.answer?.trim() || `The agent on ${name} stopped without an answer.` };
      if (out.state === 'lost') return { status: 'failed', answer: `${name} lost this job before it answered${out.answer ? ` (${out.answer})` : ' (Beluga may have restarted there)'}. Its chat “${begun.title}” there shows what it did.` };
    }
    throw new Error('Cancelled');
  } finally {
    signal.removeEventListener('abort', stopThere);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}
