import { usePrefs } from '../lib/prefs.js';
import { unreadEntries } from './attention-model.js';
import { EntryRow, useEntryList } from './EntryRow.js';
import { Section } from './sidebar-parts.js';
import { useFilterView } from './ChatFilter.js';
import m from './signal.module.css';

/**
 * The top of the sidebar, like Slack's Unreads: every conversation that finished, got a
 * message, or needs you, one click away. Nothing waiting: it isn't there at all. The one you
 * open from here stays (plain, selected) while you're in it, so the list doesn't jump under you.
 */

export function UnreadSection() {
  const prefs = usePrefs();
  const list = useEntryList((state) => (prefs.unreadSection ? unreadEntries(state) : []));
  // The chat filter (ChatFilter.tsx), before the early return: a hook runs on every render.
  const filter = useFilterView();
  if (!prefs.unreadSection) return null;
  // In the place it had, so nothing moves under the pointer.
  const rows = (list.kept ? [...list.entries.slice(0, list.kept.at), list.kept.entry, ...list.entries.slice(list.kept.at)] : list.entries).filter((e) => filter.shows(e.channel));
  if (!rows.length) return null;
  return (
    <div role="region" aria-label="Unread" className={m.section}>
      <Section id="unread" title="Unread">
        {rows.map((e, at) => (
          <EntryRow key={e.channel} e={e} list={list} at={at} />
        ))}
      </Section>
    </div>
  );
}

