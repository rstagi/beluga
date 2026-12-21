import { BOT_SCOPES } from './manifest.js';
import type { SlackWeb } from './web.js';

/**
 * The bot's progress on a mention, as one reaction on its message (docs/slack.md): heard, working,
 * needs you, then done or failed. Each one replaces the one before, so a message shows only the
 * bot's current state. Other people's reactions stay.
 */

export const REACTION = {
  heard: 'eyes',
  working: 'hourglass_flowing_sand',
  needsYou: 'raising_hand',
  done: 'white_check_mark',
  failed: 'x',
} as const;

export type Progress = keyof typeof REACTION;

/** A message in Slack. */
export interface SlackMsg {
  readonly channel: string;
  readonly ts: string;
}

/** Messages whose reaction is remembered at most (older ones go first). */
const KEEP = 500;

export class Reactions {
  /** Each message's reaction now (`<channel>:<ts>`). */
  private readonly on = new Map<string, Progress>();
  /** One message's changes run in order, so a quick "working" never lands after "done". */
  private readonly queue = new Map<string, Promise<void>>();

  constructor(
    private readonly web: () => SlackWeb | undefined,
    private readonly log: (line: string) => void = () => undefined,
  ) {}

  /** What a message shows now (this Beluga's memory: empty after a restart). */
  state(msg: SlackMsg): Progress | undefined {
    return this.on.get(keyOf(msg));
  }

  /** Show `next` on `msg`, in place of the bot's reaction before it. */
  set(msg: SlackMsg, next: Progress): Promise<void> {
    const key = keyOf(msg);
    const was = this.on.get(key);
    if (was === next) return this.queue.get(key) ?? Promise.resolve();
    this.on.delete(key);
    this.on.set(key, next);
    if (this.on.size > KEEP) this.on.delete(this.on.keys().next().value!);
    return this.after(key, () => this.swap(msg, was, next));
  }

  /** Run `step` after the message's earlier changes. */
  private after(key: string, step: () => Promise<void>): Promise<void> {
    const done: Promise<void> = (this.queue.get(key) ?? Promise.resolve()).then(step).finally(() => {
      if (this.queue.get(key) === done) this.queue.delete(key);
    });
    this.queue.set(key, done);
    return done;
  }

  /** Take the bot's reaction off `msg` (an ask a later mention in its thread answered). */
  clear(msg: SlackMsg): Promise<void> {
    const key = keyOf(msg);
    const was = this.on.get(key);
    if (!was) return Promise.resolve();
    this.on.delete(key);
    return this.after(key, async () => {
      try {
        await this.web()?.unreact(msg.channel, msg.ts, REACTION[was]);
      } catch (e) {
        this.log(`reaction: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  }

  /** From "needs you" back to "working", once you answered (any other state stays). */
  resume(msg: SlackMsg): Promise<void> {
    return this.on.get(keyOf(msg)) === 'needsYou' ? this.set(msg, 'working') : Promise.resolve();
  }

  private async swap(msg: SlackMsg, was: Progress | undefined, next: Progress): Promise<void> {
    const web = this.web();
    if (!web) return;
    try {
      // The new one first, so the message is never without one.
      await web.react(msg.channel, msg.ts, REACTION[next]);
      // Unknown before (a restart): any of the bot's others may still be there.
      const old = was ? [was] : next === 'heard' ? [] : (Object.keys(REACTION) as Progress[]).filter((p) => p !== next);
      for (const p of old) await web.unreact(msg.channel, msg.ts, REACTION[p]);
    } catch (e) {
      // Without reactions:write (an app made before it) the replies still say how it went.
      this.log(`reaction: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

const keyOf = (msg: SlackMsg): string => `${msg.channel}:${msg.ts}`;

/** The permissions Beluga's manifest asks for that a token doesn't have (empty: none missing, or not known yet). */
export function missingScopes(granted: readonly string[] | undefined): string[] {
  if (!granted) return [];
  return BOT_SCOPES.filter((s) => !granted.includes(s));
}
