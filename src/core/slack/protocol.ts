import { z } from 'zod';

/**
 * What Belugas say to each other about Slack (docs/slack.md). Between friends (the mesh's `slack`
 * frame): a new member's code, the welcome that brings them the team's app, and a mention passed on
 * to whoever it is for. Between your own computers (channels `slack.*`): the app and your settings,
 * a mention for the computer that starts it, and a claim so it starts once. A mention carries only
 * Slack ids: its words are read from Slack by the Beluga it is for, never taken from a frame.
 */

const SlackId = z.string().regex(/^[A-Z0-9]{2,30}$/);
const Ts = z.string().regex(/^\d{1,12}\.\d{1,8}$/);
const Code = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const Token = (prefix: string): z.ZodString => z.string().regex(new RegExp(`^${prefix}-[A-Za-z0-9-]{10,250}$`));
const Name = z.string().max(120);

/** A mention, by Slack ids only. `thread`: the thread's first message (none: the mention starts one). */
export const MentionRef = z.object({ team: SlackId, channel: SlackId, ts: Ts, thread: Ts.optional(), user: SlackId });
export type MentionRef = z.infer<typeof MentionRef>;

export const mentionId = (m: Pick<MentionRef, 'channel' | 'ts'>): string => `${m.channel}:${m.ts}`;

/** The team's app, as a computer keeps it (and passes it to your others, and to a new member). */
export const TeamApp = z.object({
  team: SlackId,
  teamName: Name,
  botUser: SlackId,
  botToken: Token('xoxb'),
  appToken: Token('xapp'),
});
export type TeamApp = z.infer<typeof TeamApp>;

export const Me = z.object({ user: SlackId, name: Name });
export type Me = z.infer<typeof Me>;

export const FriendFrame = z.discriminatedUnion('k', [
  /** A new member's Beluga to the one that greeted them: the code it showed only them in Slack. */
  z.object({ k: z.literal('connect'), code: Code }),
  /** The answer: the team's app and who they are in Slack. */
  z.object({ k: z.literal('welcome'), code: Code, app: TeamApp, me: Me }),
  z.object({ k: z.literal('refused'), code: Code, why: z.string().max(300) }),
  /** A mention for this Beluga's person, passed on by a listener. */
  /** `moved`: its author clicked to move it to this Beluga (the claim in Slack says so; read again past the seen guard). */
  z.object({ k: z.literal('mention'), m: MentionRef, moved: z.literal(true).optional() }),
  /** The tokens this Beluga has stopped working (new ones were made): the listener that passed `m` on is asked for the app again. */
  z.object({ k: z.literal('stale'), m: MentionRef }),
  /** The answer: the team's app now (taken only when asked for, and only for the same workspace). */
  z.object({ k: z.literal('rekey'), app: TeamApp, me: Me }),
]);
export type FriendFrame = z.infer<typeof FriendFrame>;

export const KEYS = 'slack.keys';
export const PREFS = 'slack.prefs';
export const TAKE = 'slack.take';
export const CLAIM = 'slack.claim';

/** The app and you, to your other computers (`app` none: disconnected). `at` orders them. */
export const KeysMsg = z.object({ at: z.number().int().nonnegative(), app: TeamApp.nullable(), me: Me.nullable() });
export const PrefsMsg = z.object({ at: z.number().int().nonnegative(), channels: z.record(SlackId, z.string().min(1).max(200)), defaultProject: z.string().max(200).nullable(), pausedUntil: z.number().int().nonnegative().nullable().optional(), runOn: z.union([z.literal('mine'), z.literal('ask'), z.object({ factory: z.string().min(1).max(200) })]).optional() });
export const TakeMsg = z.object({ m: MentionRef, moved: z.literal(true).optional() });
export const ClaimMsg = z.object({ id: z.string().max(80) });
