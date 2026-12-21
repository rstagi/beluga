import type { OutputView } from './link/protocol';

/** At most this many pictures under an answer; the rest are one tap away. */
export const TURN_PICS = 3;

const base = (name: string): string => name.split('/').pop() ?? name;

/**
 * What an answer shows of the files it made (BLG-1446): the pictures it names in its words (at
 * most `TURN_PICS`), else its newest picture. Every other file (logs, notes, scratch) is only
 * counted, behind one chip. An answer that made only text files shows the ones it names, as chips.
 */
export function turnFiles(outputs: readonly OutputView[], words: string): { readonly pics: readonly OutputView[]; readonly named: readonly OutputView[]; readonly hidden: number } {
  const mentioned = (o: OutputView): boolean => words.includes(base(o.name));
  const pictures = outputs.filter((o) => o.kind === 'image' || o.kind === 'video');
  const namedPics = pictures.filter(mentioned);
  // Named: up to three of those. Not named: its newest picture alone (the rest are a tap away).
  const pics = namedPics.length ? namedPics.slice(0, TURN_PICS) : [...pictures].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, 1);
  const named = pics.length ? [] : outputs.filter((o) => o.kind !== 'image' && o.kind !== 'video' && mentioned(o)).slice(0, 2);
  return { pics, named, hidden: outputs.length - pics.length - named.length };
}
