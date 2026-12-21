import { z } from 'zod';

/**
 * Starter prompts (BLG-1510): what you would otherwise type again at the start of every new chat or
 * worktree, written once. Each is for one project, for Chats (chats outside a project), or for
 * everywhere. The first message of each new conversation there carries the ones that are on, after
 * your own words; later messages carry none. A new chat's or worktree's box shows them first, and
 * each can be left out of that one message.
 *
 * Data and pure rules only: the daemon applies them (core/workspace-controller.ts, core/board/work.ts),
 * and the screens show them (the box, the chat, Settings › Starter Prompts).
 */

export const STARTERS_MAX = 40;
export const STARTER_TITLE_MAX = 80;
export const STARTER_BODY_MAX = 8000;

/** Where a starter prompt goes: every new conversation, new chats outside a project, or one project's (by its name, as Settings keeps projects). */
export const StarterScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('chats') }),
  z.object({ kind: z.literal('project'), project: z.string().min(1).max(80) }),
]);
export type StarterScope = z.infer<typeof StarterScope>;

export const Starter = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  title: z.string().trim().min(1).max(STARTER_TITLE_MAX),
  body: z.string().max(STARTER_BODY_MAX),
  scope: StarterScope,
  /** Goes along unless you leave it out (off: kept, sent only when you switch it on in the box). */
  on: z.boolean(),
});
export type Starter = z.infer<typeof Starter>;

export const StarterList = z.array(Starter).max(STARTERS_MAX);

/** Saved settings: a bad entry is dropped, never the whole list. */
export const StarterListSetting = z
  .array(z.unknown())
  .transform((all) => all.flatMap((s) => {
    const ok = Starter.safeParse(s);
    return ok.success ? [ok.data] : [];
  }).slice(0, STARTERS_MAX))
  .catch([]);

/** Where a new conversation starts: a project (by name), or none (Chats). */
export interface StarterPlace {
  readonly project?: string | undefined;
}

/** Whether a starter prompt belongs to new conversations in `place`. */
export function startsIn(starter: Starter, place: StarterPlace): boolean {
  if (starter.scope.kind === 'all') return true;
  if (starter.scope.kind === 'chats') return !place.project;
  return starter.scope.project === place.project;
}

/** The starter prompts a new conversation in `place` can carry (with words in them), in your order. */
export function startersFor(all: readonly Starter[] | undefined, place: StarterPlace): Starter[] {
  return (all ?? []).filter((s) => s.body.trim() && startsIn(s, place));
}

/**
 * The starter prompts that go with a first message in `place`: the ones picked in the box by id, or
 * with no pick (a worktree started from a task, Slack, the phone), the ones that are on.
 */
export function pickStarters(all: readonly Starter[] | undefined, place: StarterPlace, picked?: readonly string[]): Starter[] {
  const here = startersFor(all, place);
  return picked ? here.filter((s) => picked.includes(s.id)) : here.filter((s) => s.on);
}

const OPEN = '<starter-prompts>';
const CLOSE = '</starter-prompts>';
/** A title as an attribute: one line, no quotes or angle brackets. */
const cleanTitle = (title: string): string => title.replace(/[\r\n"<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, STARTER_TITLE_MAX) || 'Starter prompt';
/** A body that can't close its block early. */
const cleanBody = (body: string): string => body.trim().replace(/<\/(prompt|starter-prompts)>/gi, '</ $1>');

/**
 * Your first message with its starter prompts after your words (so a preview, a title or a
 * notification still starts with what you wrote). A command ("/review") goes as it is: words after
 * it would be its arguments.
 */
export function withStarters(words: string, starters: readonly Pick<Starter, 'title' | 'body'>[]): string {
  const said = words.trim();
  const going = starters.filter((s) => s.body.trim());
  if (!said || said.startsWith('/') || !going.length) return words;
  const blocks = going.map((s) => `<prompt title="${cleanTitle(s.title)}">\n${cleanBody(s.body)}\n</prompt>`);
  return `${words.trimEnd()}\n\n${OPEN}\n${blocks.join('\n')}\n${CLOSE}`;
}

export interface SentStarter {
  readonly title: string;
  readonly body: string;
}

/** A message as sent, split back into your words and the starter prompts that went with them (none: as it is). */
export function splitStarters(text: string): { readonly words: string; readonly starters: readonly SentStarter[] } {
  const end = text.trimEnd();
  if (!end.endsWith(CLOSE)) return { words: text, starters: [] };
  const at = end.lastIndexOf(`\n\n${OPEN}\n`);
  if (at < 0) return { words: text, starters: [] };
  const inside = end.slice(at + OPEN.length + 3, end.length - CLOSE.length);
  const starters = [...inside.matchAll(/<prompt title="([^"\n]*)">\n([\s\S]*?)\n<\/prompt>/g)].map((m) => ({ title: m[1] ?? '', body: m[2] ?? '' }));
  return starters.length ? { words: end.slice(0, at), starters } : { words: text, starters: [] };
}

/** A new starter prompt's id (unique among `taken`). */
export function newStarterId(taken: readonly Starter[], now: number = Date.now()): string {
  const ids = new Set(taken.map((s) => s.id));
  let n = now;
  while (ids.has(`s${n.toString(36)}`)) n += 1;
  return `s${n.toString(36)}`;
}

/** What a scope is called in Settings and the box. */
export function scopeLabel(scope: StarterScope): string {
  return scope.kind === 'all' ? 'Everywhere' : scope.kind === 'chats' ? 'Chats' : scope.project;
}
