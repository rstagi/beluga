import { z } from 'zod';
import type { MentionRef } from './protocol.js';
import { STARTED } from './roster.js';
import type { SlackMessage } from './web.js';

/**
 * Moving a mention between the author's computers and a factory (docs/slack.md, Where mentions
 * run): the buttons the bot's replies carry ("Run on build-box instead", "Move to my Mac"), the
 * Ask Me buttons, and how a mention is claimed so it starts once.
 *
 * The bot's started reply (beluga_started) is the claim. A click marks that claim `moving` to the
 * place chosen (or posts one): only that place may start the mention again, once, and it takes the
 * claim over. Everything is read back from Slack, never from what brought the mention.
 */

export const MOVE_ACTION = 'beluga_move';

/** Where a mention goes, as a claim says it: the author's computers, or one factory. */
export type PlaceToken = 'mine' | `factory:${string}`;

const Token = z.union([z.literal('mine'), z.string().regex(/^factory:[\w-]{1,128}$/)]);
const Ts = z.string().regex(/^\d{1,12}\.\d{1,8}$/);

export const MoveValue = z.object({ ts: Ts, thread: Ts.optional(), to: Token }).strict();
export type MoveValue = z.infer<typeof MoveValue>;

export const factoryToken = (id: string): PlaceToken => `factory:${id}`;
export const factoryOfToken = (to: string | undefined): string | undefined => (to?.startsWith('factory:') ? to.slice('factory:'.length) : undefined);

/** A button that moves (or sends) mention `m` to `to`. */
export function moveButton(m: Pick<MentionRef, 'ts' | 'thread'>, to: PlaceToken, label: string, primary = false): Record<string, unknown> {
  const value: MoveValue = { ts: m.ts, ...(m.thread ? { thread: m.thread } : {}), to };
  return { type: 'button', text: { type: 'plain_text', text: label.slice(0, 75) }, action_id: `${MOVE_ACTION}:${to}`.slice(0, 255), value: JSON.stringify(value), ...(primary ? { style: 'primary' } : {}) };
}

/** A message's blocks: its words, then its buttons. */
export const withButtons = (text: string, buttons: readonly Record<string, unknown>[]): unknown[] => [{ type: 'section', text: { type: 'mrkdwn', text } }, ...(buttons.length ? [{ type: 'actions', elements: buttons }] : [])];

/** What the thread says of mention `ts`: nothing yet, started somewhere, or moving to one place. */
export type Claim =
  | { readonly kind: 'none' }
  | { readonly kind: 'started'; readonly on?: string }
  | { readonly kind: 'moving'; readonly to: PlaceToken; readonly msg: { readonly channel: string; readonly ts: string } };

/** The bot's claim of mention `m` in its thread (the newest one wins). */
export function claimOf(thread: readonly SlackMessage[], m: Pick<MentionRef, 'ts' | 'channel'>, botUser: string): Claim {
  for (const x of [...thread].reverse()) {
    if (!(x.user === botUser || x.bot_id) || x.metadata?.event_type !== STARTED || x.metadata.event_payload['ts'] !== m.ts) continue;
    const moving = Token.safeParse(x.metadata.event_payload['moving']);
    if (moving.success) return { kind: 'moving', to: moving.data as PlaceToken, msg: { channel: m.channel, ts: x.ts } };
    const on = x.metadata.event_payload['on'];
    return { kind: 'started', ...(typeof on === 'string' ? { on } : {}) };
  }
  return { kind: 'none' };
}

/** A click on one of the bot's buttons, as Socket Mode brings it (`interactive`). */
export const BlockAction = z
  .object({
    type: z.literal('block_actions'),
    team: z.object({ id: z.string() }).passthrough(),
    user: z.object({ id: z.string().regex(/^[A-Z0-9]{2,30}$/) }).passthrough(),
    channel: z.object({ id: z.string().regex(/^[A-Z0-9]{2,30}$/) }).passthrough().optional(),
    container: z.object({ message_ts: z.string().optional(), is_ephemeral: z.boolean().optional() }).passthrough().optional(),
    actions: z.array(z.object({ action_id: z.string(), value: z.string().max(2000).optional() }).passthrough()).min(1),
  })
  .passthrough();

/** A move a click asks for: the mention, where to, and the bot's message clicked (none: an only-you message). */
export interface MoveAsk {
  readonly m: MentionRef;
  readonly to: PlaceToken;
  readonly clicked?: { readonly channel: string; readonly ts: string };
}

/** The move a click asks for, or undefined when it isn't one of ours. */
export function moveAskOf(raw: unknown, team: string): MoveAsk | undefined {
  const p = BlockAction.safeParse(raw);
  if (!p.success || p.data.team.id !== team || !p.data.channel) return undefined;
  const action = p.data.actions[0]!;
  if (!action.action_id.startsWith(MOVE_ACTION)) return undefined;
  let value: MoveValue;
  try {
    const parsed = MoveValue.safeParse(JSON.parse(action.value ?? ''));
    if (!parsed.success) return undefined;
    value = parsed.data;
  } catch {
    return undefined;
  }
  const channel = p.data.channel.id;
  const m: MentionRef = { team, channel, ts: value.ts, ...(value.thread ? { thread: value.thread } : {}), user: p.data.user.id };
  const at = p.data.container?.message_ts;
  return { m, to: value.to as PlaceToken, ...(at && !p.data.container?.is_ephemeral ? { clicked: { channel, ts: at } } : {}) };
}
