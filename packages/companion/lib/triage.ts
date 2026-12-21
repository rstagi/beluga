import { inInboxOrder } from '../../../src/shared/inbox-order';
import type { ConvSummary, WorkView } from './link/protocol';

/** Work's categories as the phone draws them (the daemon decides each chat's: src/core/triage). Pure. */

type Project = WorkView['projects'][number];
export type TriageOption = 'settle' | 'snooze' | 'wake' | 'unsettle';

export interface CategorySections {
  /** Still by project, as Work is without categories, each project's newest first or in the Mac's Inbox order (`inboxNewChats`). What has no category (the room) stays here. */
  readonly active: readonly Project[];
  readonly working: readonly ConvSummary[];
  readonly snoozed: readonly ConvSummary[];
  readonly settled: readonly ConvSummary[];
}

const OPTIONS: Record<NonNullable<ConvSummary['category']>, readonly TriageOption[]> = {
  active: ['settle', 'snooze'],
  // A running turn can't settle: the daemon refuses, so the sheet doesn't offer it.
  working: ['snooze'],
  snoozed: ['wake'],
  settled: ['unsettle'],
};

const SETTLED_WORDS: Record<NonNullable<ConvSummary['settledWhy']>, string> = {
  you: 'Settled by you',
  pr_merged: 'PR merged',
  merged_here: 'Merged here',
  idle: 'Idle for days',
};

export function categorySections(projects: readonly Project[], inboxNewChats?: WorkView['inboxNewChats']): CategorySections {
  const all = projects.flatMap((p) => p.conversations);
  const inCategory = (category: ConvSummary['category']) => all.filter((c) => c.category === category).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
  const isActive = (c: ConvSummary) => !c.category || c.category === 'active';
  return {
    // A project that only had others moves out; one with nothing in it yet stays, for its first worktree.
    active: projects.filter((p) => !p.conversations.length || p.conversations.some(isActive)).map((p) => ({ ...p, conversations: inInboxOrder(p.conversations.filter(isActive), inboxNewChats) })),
    working: inCategory('working'),
    snoozed: inCategory('snoozed'),
    settled: inCategory('settled'),
  };
}

/** What a chat's sheet offers; nothing for what has no category. */
export const triageOptions = (c: Pick<ConvSummary, 'category'>): readonly TriageOption[] => (c.category ? OPTIONS[c.category] : []);

export const settledWords = (why: ConvSummary['settledWhy']): string => (why ? SETTLED_WORDS[why] : 'Settled');

/** A time to come: its hour today, with its day after that. */
export function whenWords(at: number, now = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return when.toDateString() === new Date(now).toDateString() ? time : `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** The four lists of Chats, in order (Later is the daemon's `snoozed`). */
export const CATEGORY_TABS = [
  { key: 'active', label: 'Inbox' },
  { key: 'working', label: 'Working' },
  { key: 'snoozed', label: 'Later' },
  { key: 'settled', label: 'Settled' },
] as const;
export type CategoryKey = (typeof CATEGORY_TABS)[number]['key'];

/**
 * The Inbox split by what it asks of you (BLG-1446): what needs you, then what's new since you
 * looked (unread, back from Later or Settled, new outputs), then the rest, each newest first.
 */
export function inboxSections(chats: readonly ConvSummary[]): { readonly needs: readonly ConvSummary[]; readonly fresh: readonly ConvSummary[]; readonly rest: readonly ConvSummary[] } {
  const newest = (l: readonly ConvSummary[]) => [...l].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
  const needs = chats.filter((c) => c.needsYou);
  const fresh = chats.filter((c) => !c.needsYou && (c.unread || c.back || c.fresh));
  const rest = chats.filter((c) => !needs.includes(c) && !fresh.includes(c));
  return { needs: newest(needs), fresh: newest(fresh), rest: newest(rest) };
}

/** A swipe on a row: to the left (its trailing action) and to the right (its leading one), by category. */
export const SWIPES: Record<CategoryKey, { readonly left?: TriageOption; readonly right?: TriageOption }> = {
  active: { left: 'settle', right: 'snooze' },
  working: { right: 'snooze' },
  snoozed: { left: 'wake' },
  settled: { left: 'unsettle' },
};

/** A chat's category with what you just did applied, until the Mac's view says the same (a swipe moves the row at once). */
export function movedCategory(c: Pick<ConvSummary, 'topic' | 'category'>, moves: ReadonlyMap<string, { readonly to: CategoryKey; readonly at: number }>, now = Date.now()): ConvSummary['category'] {
  const m = moves.get(c.topic);
  return m && now - m.at < 8000 && m.to !== c.category ? m.to : c.category;
}
