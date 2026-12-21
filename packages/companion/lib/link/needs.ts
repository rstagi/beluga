import type { NeedStep, NeedsYou } from './protocol';

/**
 * Needs You across your Mac and your computers (BLG-810, BLG-857). A computer's item is listed
 * under `<computer id>|<its id>`, so the id itself says where its answer goes; your Mac's ids
 * never hold a `|`. Pure: lib/store.ts and lib/hooks.ts use it, tests/companion-friends-nudges.test.ts
 * runs it.
 */

/** A computer's items, under ids that route back to it, each saying which computer. */
export function placeNeeds(on: string, name: string | undefined, items: readonly NeedsYou[] | undefined): NeedsYou[] {
  return (items ?? []).map((n) => ({ ...n, id: `${on}|${n.id}`, from: [name, n.from].filter(Boolean).join(' · ').slice(0, 200) }));
}

/** Which computer an item is from, and its own id there; none: your Mac's. */
export function needRoute(id: string): { readonly on: string; readonly id: string } | undefined {
  const m = /^([0-9a-f]{16})\|(.+)$/.exec(id);
  return m ? { on: m[1]!, id: m[2]! } : undefined;
}

/**
 * Your Mac's items and every computer's, each thing once. The same item on your Mac and on another
 * computer: with the Mac's link open its copy is kept (as before); with it closed, the computer's,
 * so the answer goes where it can be taken now instead of waiting for the Mac (BLG-857).
 */
export function mergeNeeds(mac: readonly NeedsYou[] | undefined, theirs: readonly NeedsYou[], macOpen: boolean): NeedsYou[] {
  const mine = mac ?? [];
  if (!theirs.length) return [...mine];
  if (macOpen) {
    const macIds = new Set(mine.map((n) => n.id));
    return [...mine, ...theirs.filter((n) => !macIds.has(needRoute(n.id)?.id ?? n.id))];
  }
  const theirIds = new Set(theirs.map((n) => needRoute(n.id)?.id ?? n.id));
  return [...mine.filter((n) => !theirIds.has(n.id)), ...theirs];
}

/**
 * What the phone hid, by id: the title you answered, or `null` for an item hidden whatever it says
 * (dismissed). An agent's questions of one prompt share an id, so an answered one hides only that
 * question; the next one comes under the same id with a new title and shows at once (BLG-1191).
 */
export type HiddenNeeds = ReadonlyMap<string, string | null>;

export function isNeedHidden(hidden: HiddenNeeds, n: Pick<NeedsYou, 'id' | 'title'>): boolean {
  if (!hidden.has(n.id)) return false;
  const title = hidden.get(n.id);
  return title === null || title === n.title;
}

/** A needs-you item as its card shows it: at one question of its group (`at`), with your answer there. */
export type ShownNeed = NeedsYou & Omit<NeedStep, keyof NeedsYou> & { readonly at?: number };

/** A group's item at the question you went back to; none, or further than the group is: where it stands on the Mac. */
export function needAt(n: NeedsYou, at: number | undefined): ShownNeed {
  const last = (n.group?.steps.length ?? 0) - 1;
  if (last < 0) return n;
  const here = at === undefined ? last : Math.min(at, last);
  const { title: _title, detail: _detail, choices: _choices, multi: _multi, freeText: _freeText, actions: _actions, answer: _answer, ...rest } = n;
  return { ...rest, ...n.group!.steps[here]!, at: here };
}
