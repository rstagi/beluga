/**
 * Where a Slack mention runs (docs/slack.md, Where mentions run): on the author's own computers, on
 * a factory they are a member of, or ask them. One pure function, no agent run; the first match wins:
 *
 * 1. Place words at the start of the mention: "on build-box", "on the factory", "on my Mac",
 *    "on Mia's MacBook Pro", "here". They are taken out of the ask the agent gets. A place named
 *    later in the sentence ("look at the crash on build-box") chooses nothing.
 * 2. The thread: a later mention goes where the thread's chat is.
 * 3. The author's own setting, Run Mentions On: My Computers (the default), a factory, or Ask Me.
 * 4. My Computers with none of them on: the factory they used last takes it, by itself.
 *
 * With nowhere to go (no computer on, no factory), it waits for their computers (the DM mailbox).
 */

/** A computer of the author's. */
export interface WhereComputer {
  /** Its address among their computers. */
  readonly address: string;
  readonly name: string;
  readonly on: boolean;
}

/** A factory the author is a member of. */
export interface WhereFactory {
  readonly id: string;
  readonly name: string;
  /** When they last used it (ms), for "the factory" and the fallback. */
  readonly usedAt?: number | undefined;
}

/** The setting, as kept: your computers, a factory, or ask each time. */
export type RunOn = 'mine' | 'ask' | { readonly factory: string };

/** Where the thread's chat is now, when it has one. */
export type ThreadPlace = 'mine' | { readonly factory: string };

export interface WhereInput {
  /** The ask, as plain words, without the bot's mention. */
  readonly ask: string;
  readonly setting: RunOn;
  readonly computers: readonly WhereComputer[];
  readonly factories: readonly WhereFactory[];
  readonly thread?: ThreadPlace | undefined;
}

export type Place =
  /** On the author's computers (`computer`: that one). */
  | { readonly to: 'mine'; readonly computer?: string }
  | { readonly to: 'factory'; readonly factory: WhereFactory }
  /** Ask them, offering `factory` beside their computers. */
  | { readonly to: 'ask'; readonly factory: WhereFactory }
  /** Wait for their computers (`computer`: that one), offering `offer` meanwhile. */
  | { readonly to: 'wait'; readonly computer?: string; readonly offer?: WhereFactory };

export interface Where {
  readonly place: Place;
  /** The ask without its place words. */
  readonly ask: string;
  /** What chose: the mention's words, the thread, the setting, or that their computers are off. */
  readonly by: 'words' | 'thread' | 'setting' | 'off';
}

/** Words that mean the author's own computers. */
const MINE_WORDS = ['my computers', 'my computer', 'my mac', 'my laptop', 'my pc', 'my desktop', 'my machine'];
const THE_FACTORY = 'the factory';

/** The factory used last (then by name), for "the factory" and when their computers are off. */
export function lastFactory(factories: readonly WhereFactory[]): WhereFactory | undefined {
  return [...factories].sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0) || a.name.localeCompare(b.name))[0];
}

type Named = { readonly words: string; readonly place: (on: boolean) => Place };

/** The place words the mention starts with, and the ask without them. */
function placeWords(input: WhereInput): { place: Place; ask: string } | undefined {
  const anyOn = input.computers.some((c) => c.on);
  const last = lastFactory(input.factories);
  const mine = (): Place => (anyOn ? { to: 'mine' } : { to: 'wait', ...(last ? { offer: last } : {}) });
  const names: Named[] = [
    ...input.factories.map((f): Named => ({ words: f.name, place: () => ({ to: 'factory', factory: f }) })),
    ...input.computers.map((c): Named => ({ words: c.name, place: () => (c.on ? { to: 'mine', computer: c.address } : { to: 'wait', computer: c.address, ...(last ? { offer: last } : {}) }) })),
    ...(last ? [{ words: THE_FACTORY, place: (): Place => ({ to: 'factory', factory: last }) }] : []),
    ...MINE_WORDS.map((w): Named => ({ words: w, place: mine })),
  ]
    .filter((n) => n.words.trim().length > 0)
    // The longest name first: "build-box 2" before "build-box".
    .sort((a, b) => b.words.length - a.words.length);
  const text = input.ask.trimStart();
  const lower = text.toLowerCase();
  for (const lead of ['run it on ', 'run this on ', 'run on ', 'on ', 'in ']) {
    if (!lower.startsWith(lead)) continue;
    const rest = lower.slice(lead.length);
    for (const n of names) {
      const w = n.words.toLowerCase();
      if (!rest.startsWith(w) || !isEnd(rest.charAt(w.length))) continue;
      return { place: n.place(true), ask: tidy(text.slice(lead.length + w.length)) };
    }
  }
  if (/^here(?![\w-])/i.test(text)) return { place: mine(), ask: tidy(text.slice(4)) };
  return undefined;
}

/** A name ends at the end, a space or punctuation (not inside a longer word). */
const isEnd = (ch: string): boolean => ch === '' || !/[\p{L}\p{N}_'’-]/u.test(ch);

/** The ask after the place words, without the comma or colon that followed them. */
const tidy = (rest: string): string => rest.replace(/^[\s,:;.–—-]+/, '').trim();

export function whereMention(input: WhereInput): Where {
  const words = placeWords(input);
  if (words) return { place: words.place, ask: words.ask, by: 'words' };
  const ask = input.ask.trim();
  const anyOn = input.computers.some((c) => c.on);
  const last = lastFactory(input.factories);
  const thread = input.thread;
  if (thread === 'mine' && anyOn) return { place: { to: 'mine' }, ask, by: 'thread' };
  if (thread && thread !== 'mine') {
    const f = input.factories.find((x) => x.id === thread.factory);
    if (f) return { place: { to: 'factory', factory: f }, ask, by: 'thread' };
  }
  const setting = input.setting;
  if (typeof setting === 'object') {
    const f = input.factories.find((x) => x.id === setting.factory);
    if (f) return { place: { to: 'factory', factory: f }, ask, by: 'setting' };
  } else if (setting === 'ask' && last && anyOn) {
    return { place: { to: 'ask', factory: last }, ask, by: 'setting' };
  }
  if (anyOn) return { place: { to: 'mine' }, ask, by: 'setting' };
  if (last) return { place: { to: 'factory', factory: last }, ask, by: 'off' };
  return { place: { to: 'wait' }, ask, by: 'off' };
}
