import type { AgentRef } from '../protocol.js';
import type { DeviceDelivery, MessageState } from '../core/chat-links/service.js';

/**
 * On this device: a job your agent on another device of yours hands to an agent here (BLG-1420,
 * its ask_person, as `machines.ask` over your devices' link). It starts a chat of its own here, in
 * the project it names, so you see it in the sidebar and can follow or stop it; the chat's answer
 * goes back with `machines.ask.wait`. You own both devices, so nothing asks first: the link itself
 * is only open to your devices, and only while Let My Other Devices Run Work Here is on.
 */

export interface AskFrom {
  /** The asking device's id, its name, and its chat (ref and title) the answer goes back to. */
  readonly device: string;
  readonly name: string;
  readonly chat?: string;
  readonly title?: string;
  readonly agent?: string;
}

export interface DeviceAsk {
  /** The asking side's task id: the same one starts one chat. */
  readonly id: string;
  readonly ask: string;
  readonly summary?: string;
  /** One of this device's projects, by name; none: a chat of its own. */
  readonly project?: string;
  readonly from: AskFrom;
}

export interface AskHereDeps {
  readonly projects: () => readonly { readonly id: string; readonly name: string }[];
  /** A new chat here (quiet: it doesn't take this device's screen over) → its channel. */
  readonly newChat: (projectId: string, title: string) => Promise<string | undefined>;
  readonly deliver: (delivery: DeviceDelivery) => Promise<string>;
  readonly outcome: (messageId: string, ms: number, signal: AbortSignal) => Promise<{ readonly state: MessageState; readonly answer?: string }>;
  /** Everything the chat runs or has waiting ends, saying `why`. */
  readonly end: (channel: string, why: string) => Promise<void>;
}

export interface AskStarted {
  readonly message: string;
  readonly chat: string;
  readonly title: string;
}

export interface AskOutcome {
  readonly state: MessageState;
  readonly answer?: string;
}

/** A chat of its own, not in a project. */
const NO_PROJECT = 'chats';
const TITLE_MAX = 40;
const MAX_WAIT_SEC = 600;
/** Started asks, so a repeat of the same one (a retried call) starts no second chat. */
const started = new Map<string, AskStarted>();
const MAX_KEPT = 200;

export async function askHere(ask: DeviceAsk, deps: AskHereDeps): Promise<AskStarted> {
  const again = started.get(ask.id);
  if (again) return again;
  const wanted = ask.project?.trim().toLowerCase();
  const project = wanted ? deps.projects().find((p) => p.name.toLowerCase() === wanted) : undefined;
  if (wanted && !project) throw new Error(`There is no project called "${ask.project}" here. Its projects: ${deps.projects().map((p) => p.name).join(', ') || 'none'}.`);
  const title = titleOf(ask);
  const channel = await deps.newChat(project?.id ?? NO_PROJECT, title);
  if (!channel) throw new Error("Couldn't start a chat here");
  const agent: AgentRef = { runtime: 'claude', label: ask.from.agent?.trim() || `Your agent on ${ask.from.name}` };
  const message = await deps.deliver({
    from: { id: ask.from.device, ref: ask.from.chat ?? `${ask.from.device}/device`, title: ask.from.title ? `${ask.from.title} (on ${ask.from.name})` : `A chat on ${ask.from.name}`, agent },
    requestId: ask.id,
    channel,
    text: ask.ask,
  });
  const done = { message, chat: channel, title };
  started.set(ask.id, done);
  if (started.size > MAX_KEPT) started.delete(started.keys().next().value!);
  return done;
}

/** Until the chat's answer is in or `waitSec` pass: its state, and its answer once it ended. */
export async function askOutcome(message: string, waitSec: number, deps: Pick<AskHereDeps, 'outcome'>): Promise<AskOutcome> {
  const stop = new AbortController();
  return deps.outcome(message, Math.min(MAX_WAIT_SEC, Math.max(1, waitSec)) * 1000, stop.signal);
}

/** Its asker cancelled: the chat's run stops (the chat stays, with what it did). Unknown: nothing to stop. */
export async function askStop(message: string, deps: Pick<AskHereDeps, 'end'>): Promise<boolean> {
  const job = [...started.values()].find((j) => j.message === message);
  if (!job) return false;
  await deps.end(job.chat, 'Cancelled by your agent on your other device');
  return true;
}

function titleOf(ask: DeviceAsk): string {
  const words = (ask.summary?.trim() || ask.ask).replace(/\s+/g, ' ').trim();
  return words.length > TITLE_MAX ? `${words.slice(0, TITLE_MAX - 1).trimEnd()}…` : words;
}
