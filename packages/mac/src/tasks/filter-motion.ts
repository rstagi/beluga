import { useEffect, useMemo, useRef, useState } from 'react';
import type { Issue } from '@beluga/core/board/model.js';

/**
 * Tasks coming and going as a filter changes (a label ticked, someone picked, another tab): the new
 * ones open in one after another, top to bottom, and the ones going fold away, kept on screen until
 * they have. A change on the board itself (a task added, synced) just shows.
 */

/** How long one task takes to come in or go, and how far apart they start (see .filterIn, .filterOut). */
export const FILTER_MS = 200;
export const FILTER_STEP_MS = 24;
/** Past this many, the rest start together: a long list doesn't take long. */
export const FILTER_MAX_STEPS = 10;

export interface FilterMotion {
  /** The tasks to show: the filter's, with the ones going still in their places. */
  readonly issues: readonly Issue[];
  readonly entering: ReadonlySet<string>;
  readonly leaving: ReadonlySet<string>;
}

interface Change {
  readonly n: number;
  readonly entering: ReadonlySet<string>;
  readonly leaving: readonly Issue[];
  /** What showed before, for where the going ones sit. */
  readonly before: readonly Issue[];
}

const NOTHING: Change = { n: 0, entering: new Set(), leaving: [], before: [] };

/**
 * `now` with the `leaving` ones put back where they were in `before`. A filter keeps the order of the
 * tasks it keeps, so each going one goes back in just before the next one kept after it.
 */
export function withLeaving(now: readonly Issue[], leaving: readonly Issue[], before: readonly Issue[]): Issue[] {
  if (!leaving.length) return [...now];
  const going = new Set(leaving.map((i) => i.id));
  const was = new Set(before.map((i) => i.id));
  const out: Issue[] = [];
  let b = 0;
  const flushTo = (id?: string): void => {
    while (b < before.length && before[b]!.id !== id) {
      if (going.has(before[b]!.id)) out.push(before[b]!);
      b++;
    }
  };
  for (const issue of now) {
    if (was.has(issue.id)) {
      flushTo(issue.id);
      b++;
    }
    out.push(issue);
  }
  flushTo();
  return out;
}

/** The time a change takes, the last task's start included. */
export const filterMs = (n: number): number => FILTER_MS + (Math.min(n, FILTER_MAX_STEPS + 1) - 1) * FILTER_STEP_MS;

/**
 * `issues` as a filter changes: `filter` names the filter (it changing is what plays), `place` what's
 * looked at (another board just shows). `still`: reduced motion, nothing plays.
 */
export function useFilterMotion(issues: readonly Issue[], filter: string, place: string, still: boolean): FilterMotion {
  const [seen, setSeen] = useState({ filter, place });
  const [change, setChange] = useState<Change>(NOTHING);
  // What showed last (the going ones included), read when the filter changes.
  const shown = useRef<readonly Issue[]>(issues);

  if (seen.filter !== filter || seen.place !== place) {
    setSeen({ filter, place });
    if (still || seen.place !== place) setChange(NOTHING);
    else {
      const before = shown.current;
      const was = new Set(before.map((i) => i.id));
      const is = new Set(issues.map((i) => i.id));
      setChange({ n: change.n + 1, entering: new Set(issues.filter((i) => !was.has(i.id)).map((i) => i.id)), leaving: before.filter((i) => !is.has(i.id)), before });
    }
  }

  const merged = useMemo(() => withLeaving(issues, change.leaving, change.before), [issues, change]);
  useEffect(() => {
    shown.current = merged;
  }, [merged]);

  useEffect(() => {
    if (!change.n || (!change.entering.size && !change.leaving.length)) return;
    const done = setTimeout(() => setChange((c) => (c.n === change.n ? { ...NOTHING, n: c.n } : c)), filterMs(Math.max(change.entering.size, change.leaving.length)) + 40);
    return () => clearTimeout(done);
  }, [change]);

  return useMemo(() => ({ issues: merged, entering: change.entering, leaving: new Set(change.leaving.map((i) => i.id)) }), [merged, change]);
}
