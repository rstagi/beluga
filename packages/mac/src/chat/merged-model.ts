// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { LogItem, MergedMark, ShippedMark } from '../../../../src/core/store.js';

/** The chat's merge lines: a merge as it happened, and Continue After Merge's divider (see ShippedDivider.tsx). */
export type ShippedItem = Extract<LogItem, { type: 'system' }> & { readonly shipped: ShippedMark };

export const isShippedItem = (l: LogItem): l is ShippedItem => l.type === 'system' && Boolean((l as { shipped?: ShippedMark }).shipped);

export type MergedItem = Extract<LogItem, { type: 'system' }> & { readonly merged: MergedMark };

export const isMergedItem = (l: LogItem): l is MergedItem => l.type === 'system' && Boolean((l as { merged?: MergedMark }).merged);

/**
 * A conversation's items without a merged line that Continue After Merge's divider for the same PR
 * follows straight away: that one says the same and more, so one line is drawn, not two.
 */
export function withoutDoubleMerge<T extends LogItem>(items: readonly T[]): readonly T[] {
  const doubled = items.filter((l, i) => {
    const next: LogItem | undefined = items[i + 1];
    return isMergedItem(l) && l.merged.number !== undefined && next !== undefined && isShippedItem(next) && next.shipped.number === l.merged.number;
  });
  return withMergesFolded(doubled.length ? items.filter((l) => !doubled.includes(l)) : items);
}

/** "a", "a and b", "a, b and c". */
const joinInto = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** One mark for a run of merges: every place it went, and the PR one of them was through. */
function foldMarks(marks: readonly MergedMark[]): MergedMark {
  const pr = marks.find((m) => m.number !== undefined) ?? marks[0]!;
  return { ...pr, into: joinInto([...new Set(marks.map((m) => m.into))]) };
}

/** Push main's line from before it wrote a merged line ("Pushed 6 commits to origin/main"): where it went. */
const PUSHED = /^Pushed \d+ commits? to (\S+)$/;
function pushedInto(l: LogItem): string | undefined {
  return l.type === 'system' && !isMergedItem(l) && l.level === 'info' ? PUSHED.exec(l.text)?.[1] : undefined;
}

/**
 * A push of an already merged worktree (MergedMark.pushed) goes right after the merged line above it,
 * whatever was said between: the push changes that line ("…the main folder and origin/main"), it
 * isn't a line of its own. With no merged line above, it stays where it is.
 */
function withPushesMovedUp<T extends LogItem>(items: readonly T[]): readonly T[] {
  if (!items.some((l) => isMergedItem(l) && l.merged.pushed)) return items;
  return items.reduce<readonly T[]>((out, l) => {
    if (!isMergedItem(l) || !l.merged.pushed) return [...out, l];
    const above = out.reduce((at, o, i) => (isMergedItem(o) ? i : at), -1);
    return above < 0 ? [...out, l] : [...out.slice(0, above + 1), l, ...out.slice(above + 1)];
  }, []);
}

/**
 * Merged lines that come one right after another (into the main folder, then into origin/main) are
 * one line: "Above was merged into the main folder and origin/main". It keeps the first line's id.
 */
export function withMergesFolded<T extends LogItem>(given: readonly T[]): readonly T[] {
  const items = withPushesMovedUp(given);
  if (!items.some((l, i) => isMergedItem(l) && i + 1 < items.length && (isMergedItem(items[i + 1]!) || pushedInto(items[i + 1]!)))) return items;
  const out: T[] = [];
  let run: MergedItem[] = [];
  const flush = () => {
    if (!run.length) return;
    const first = run[0]!;
    if (run.length === 1) out.push(first as unknown as T);
    else {
      const merged = foldMarks(run.map((l) => l.merged));
      out.push({ ...first, merged, text: `Above was merged into ${merged.into}.` } as unknown as T);
    }
    run = [];
  };
  for (const l of items) {
    const pushed = run.length ? pushedInto(l) : undefined;
    if (isMergedItem(l)) run = [...run, l];
    else if (pushed) run = [...run, { ...l, merged: { into: pushed } } as MergedItem];
    else {
      flush();
      out.push(l);
    }
  }
  flush();
  return out;
}
