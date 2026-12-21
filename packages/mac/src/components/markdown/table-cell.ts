/**
 * How a Markdown table cell may wrap (chat.module.css, `[data-wrap]`). A cell wraps only between
 * words, so a column is never narrower than its longest word. Two kinds of cell get more:
 * - `prose`: a few words. It keeps a readable width, so a sentence does not go one word per line.
 * - `long`: it holds a token too long to keep whole (a URL, a path, a hash). That token may break,
 *   so it does not make the table very wide, and the cell keeps a width that fits normal words.
 */
export type CellWrap = 'prose' | 'long';

/** A run of characters without a space at least this long may break inside. */
export const LONG_TOKEN = 24;
/** Text with a space at least this long is prose. */
const PROSE = 16;

export function cellWrap(text: string): CellWrap | undefined {
  const t = text.trim();
  if (t.split(/\s+/).some((token) => token.length >= LONG_TOKEN)) return 'long';
  if (t.length >= PROSE && /\s/.test(t)) return 'prose';
  return undefined;
}
