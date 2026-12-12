import * as Popover from '@radix-ui/react-popover';
import { useMemo, useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { Checkbox } from '../components/Alert.js';
import { Icon } from '../components/Icon.js';
import { Tip, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { sameDeep } from '../lib/stable.js';
import { conversationEntries } from './attention-model.js';
import { type ChatFilter, FILTER_GROUPS, type FilterOptions, NO_FILTER, entryFacts, filterCount, filterOptions, filterView } from './chat-filter.js';
import { Row } from './sidebar-parts.js';
import side from './Sidebar.module.css';
import s from './ChatFilter.module.css';

/**
 * The sidebar's chat filter: a button beside the search field opens its groups (Type, Status,
 * Project, Agent and model, Started by), and the options on show as chips under the field. It
 * hides the conversation rows that don't pass (chat-filter.ts), never Your Mac, the places, Friends
 * or Groups. Saved on this Mac only.
 */

type Group = (typeof FILTER_GROUPS)[number];
const GROUP_TITLES: Readonly<Record<Group, string>> = { type: 'Type', status: 'Status', project: 'Project', agent: 'Agent and model', started: 'Started by' };

/** The filter, whether it's on, and how to change it. */
export function useChatFilter(): { readonly filter: ChatFilter; readonly on: boolean } {
  const filter = usePrefs().chatFilter;
  return { filter, on: filterCount(filter) > 0 };
}

/** Which rows show: every one while the filter is off. Only what the lists need, drawn again when that changes (KLD-48). */
export function useFilterView(): { readonly on: boolean; readonly shows: (channel: string) => boolean; readonly hasProject: (id: string) => boolean; readonly none: boolean } {
  const { filter, on } = useChatFilter();
  const view = useApp((st) => (on ? viewOf(st, filter) : undefined), sameDeep);
  return useMemo(() => {
    if (!view) return { on: false, shows: () => true, hasProject: () => true, none: false };
    const channels = new Set(view.channels);
    const projects = new Set(view.projects);
    return { on: true, shows: (c) => channels.has(c), hasProject: (id) => projects.has(id), none: view.matches === 0 };
  }, [view]);
}

const viewOf = (st: AppState, filter: ChatFilter) => {
  const v = filterView(st, filter);
  return { channels: [...v.channels].sort(), projects: [...v.projects].sort(), matches: v.matches };
};

const toggle = (filter: ChatFilter, group: Group, key: string, on: boolean): ChatFilter => ({ ...filter, [group]: on ? [...filter[group], key] : filter[group].filter((k) => k !== key) });
const clear = (): void => setPrefs({ chatFilter: NO_FILTER });

/** The button beside the search field, with how many options are on. */
export function FilterButton() {
  const { filter, on } = useChatFilter();
  const [open, setOpen] = useState(false);
  const count = filterCount(filter);
  const label = on ? `Filter chats, ${count} on` : 'Filter chats';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={label}>
        <Popover.Trigger asChild>
          <button type="button" className={cx(s.button, on && s.buttonOn)} aria-label={label} data-filter-count={count || undefined}>
            <Icon name="filter" size={14} />
            {on ? <span className={s.count}>{count}</span> : null}
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content className={s.card} side="bottom" align="end" sideOffset={6} collisionPadding={10} aria-label="Filter chats">
          <FilterGroups filter={filter} />
          {on ? (
            <button type="button" className={s.clearAll} onClick={clear}>
              Clear Filters
            </button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function useOptions(filter: ChatFilter): FilterOptions {
  return useApp((st) => filterOptions(st, conversationEntries(st).map((e) => entryFacts(st, e)), filter, st.prefs.chatCategories), sameDeep);
}

/** Each group with the options some row has now (and those you picked). */
function FilterGroups({ filter }: { filter: ChatFilter }) {
  const options = useOptions(filter);
  const set = (group: Group, key: string) => (on: boolean) => setPrefs({ chatFilter: toggle(filter, group, key, on) });
  const plain = (group: Exclude<Group, 'agent'>) =>
    options[group].length ? (
      <fieldset key={group} className={s.group}>
        <legend className={s.legend}>{GROUP_TITLES[group]}</legend>
        {options[group].map((o) => (
          <Checkbox key={o.key || 'none'} checked={(filter[group] as readonly string[]).includes(o.key)} onChange={set(group, o.key)} label={o.label} />
        ))}
      </fieldset>
    ) : null;
  return (
    <div className={s.groups}>
      {plain('type')}
      {plain('status')}
      {plain('project')}
      {options.agent.length ? (
        <fieldset className={s.group}>
          <legend className={s.legend}>{GROUP_TITLES.agent}</legend>
          {options.agent.map((a) => (
            <div key={a.key}>
              <Checkbox checked={filter.agent.includes(a.key)} onChange={set('agent', a.key)} label={a.label} />
              <div className={s.models}>
                {a.models.map((m) => (
                  <Checkbox key={m.key} checked={filter.agent.includes(m.key)} onChange={set('agent', m.key)} label={m.label} />
                ))}
              </div>
            </div>
          ))}
        </fieldset>
      ) : null}
      {plain('started')}
    </div>
  );
}

/** The options on, as chips under the search field: × takes one off, Clear takes them all. */
export function FilterChips() {
  const { filter, on } = useChatFilter();
  const options = useApp((st) => (on ? filterOptions(st, [], filter, st.prefs.chatCategories) : undefined), sameDeep);
  const agents = useApp((st) => (on ? agentLabels(st, filter) : {}), sameDeep);
  if (!on || !options) return null;
  const chips = FILTER_GROUPS.flatMap((group) =>
    filter[group].map((key) => {
      const label = group === 'agent' ? (agents[key] ?? key) : ((options[group] as ReadonlyArray<{ key: string; label: string }>).find((o) => o.key === key)?.label ?? key);
      return { group, key, label };
    }),
  );
  return (
    <div className={s.chips} role="group" aria-label="Filters on">
      {chips.map((c) => (
        <span key={`${c.group}:${c.key}`} className={s.chip}>
          <span className={s.chipLabel}>{c.label}</span>
          <button type="button" className={s.chipX} aria-label={`Remove the filter ${c.label}`} onClick={() => setPrefs({ chatFilter: toggle(filter, c.group, c.key, false) })}>
            <Icon name="x" size={9} />
          </button>
        </span>
      ))}
      <button type="button" className={s.clear} onClick={clear}>
        Clear
      </button>
    </div>
  );
}

/** "Claude", "Claude · Opus 5.5": what an agent key says, from the rows that have it. */
function agentLabels(st: AppState, filter: ChatFilter): Record<string, string> {
  const options = filterOptions(st, conversationEntries(st).map((e) => entryFacts(st, e)), filter, st.prefs.chatCategories);
  return Object.fromEntries(options.agent.flatMap((a) => [[a.key, a.label] as const, ...a.models.map((m) => [m.key, `${a.label} · ${m.label}`] as const)]));
}

/** No row passes: one quiet row that says so, and clears. */
export function NoMatchRow() {
  return <Row className={side.hintRow} icon={<Icon name="filter" size={13} />} label="No chats match. Clear filters" data-no-match="" onClick={clear} />;
}
