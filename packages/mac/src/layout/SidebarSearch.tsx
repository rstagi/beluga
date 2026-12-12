import { useEffect, useMemo, useRef, useState } from 'react';
import { snippet } from '@beluga/core/search.js';
import { Icon } from '../components/Icon.js';
import { IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { sameDeep } from '../lib/stable.js';
import { type ChatTarget, FOCUS_SIDEBAR_SEARCH, MESSAGE_SEARCH_DEBOUNCE_MS, type RemoteMatch, type SidebarResult, matchChats, matchRemoteChats, moveSelection, searchesMessages, sidebarResults } from './sidebar-search-model.js';
import { onMachine } from '../machines/pane-model.js';
import { machineClientOf } from '../machines/pane-clients.js';
import type { RemoteSource } from '../machines/remote-work.js';
import { useRemoteSources } from '../machines/use-remote.js';
import { FilterButton, FilterChips, useFilterView } from './ChatFilter.js';
import s from './SidebarSearch.module.css';

/**
 * The field at the top of the sidebar: finds a conversation by name, branch, PR or project at once,
 * and a message (through the same search as the Search page). While it has a query its results take
 * the place of `children`, which stay mounted, so their folds and scroll come back as they were.
 */
export function SidebarSearch({ children }: { children: React.ReactNode }) {
  const api = useApi();
  const actions = useActions();
  const { ui } = useBeluga();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim();
  const sources = useApp((st) => (q ? { projects: st.projects, plans: st.plans, shared: st.shared, prs: st.prs } : undefined), sameDeep);
  const search = useApp((st) => (q ? st.search : undefined));
  // Your computers too (BLG-785): their chats by name from what they have, their messages asked of each.
  const remote = useRemoteSources();
  const remoteChats = useMemo(() => (q ? matchRemoteChats(q, remote) : []), [q, remote]);
  const remoteMessages = useRemoteMessages(q, remote);
  const results = useMemo(() => (sources && search ? sidebarResults(q, matchChats(q, sources), search, { chats: remoteChats, messages: remoteMessages }) : []), [q, sources, search, remoteChats, remoteMessages]);
  const looking = searchesMessages(q) && search?.query !== q;
  // The chat filter narrows the results too: chats and messages in conversations it hides go.
  const view = useFilterView();
  const shown = useMemo(() => (view.on ? results.filter((r) => (r.type === 'chat' ? view.shows(targetChannel(r.chat.target)) : r.type === 'message' && /^(ws|plan):/.test(r.hit.channel) ? view.shows(r.hit.channel) : true)) : results), [results, view]);

  useEffect(() => {
    const focus = (): void => input.current?.select();
    document.addEventListener(FOCUS_SIDEBAR_SEARCH, focus);
    return () => document.removeEventListener(FOCUS_SIDEBAR_SEARCH, focus);
  }, []);
  useEffect(() => {
    if (!searchesMessages(q)) return;
    const t = setTimeout(() => {
      void api.workbench.search(q);
      ui.patch({ searchQuery: q });
    }, MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, api, ui]);
  useEffect(() => setSelected(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const clear = (): void => setQuery('');
  const openChat = (target: ChatTarget): void => {
    if (target.kind === 'workspace') actions.run({ type: 'open_ws', id: target.id });
    else if (target.kind === 'shared') actions.run({ type: 'open_shared', owner: target.owner, id: target.id, tab: 'chat' });
    else actions.run({ type: 'view', view: { kind: 'plan', id: target.id } });
  };
  const seeAll = (): void => {
    ui.patch({ searchQuery: q });
    actions.run({ type: 'view', view: { kind: 'search' } });
  };
  const open = (result: SidebarResult): void => {
    if (result.type === 'chat') openChat(result.chat.target);
    else if (result.type === 'message') actions.run({ type: 'search_hit', index: result.index });
    else if (result.type === 'remote') actions.run({ type: 'view', view: onMachine(result.match.machine.id, { kind: 'workspace', id: result.match.id, tab: 'chat' }) });
    else seeAll();
  };

  return (
    <>
      <div className={s.top}>
      <div className={s.field}>
        <Icon name="search" size={13} className={s.fieldIcon} />
        <input
          ref={input}
          className={cx(s.input, 'selectable')}
          value={query}
          placeholder="Search chats and messages"
          aria-label="Search chats and messages"
          title={shortcutKeys('sidebar-search')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setSelected((at) => moveSelection(at, shown.length, e.key === 'ArrowDown' ? 1 : -1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const result = shown[selected];
              if (result) open(result);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              if (query) clear();
              else input.current?.blur();
            }
          }}
        />
        {query ? <IconButton icon="x" label="Clear search" className={s.clear} onClick={clear} /> : null}
      </div>
        <FilterButton />
      </div>
      <FilterChips />
      {q ? <Results list={list} results={shown} selected={selected} looking={looking} open={open} /> : null}
      <div className={q ? s.kept : s.shown}>{children}</div>
    </>
  );
}

function Results({ list, results, selected, looking, open }: { list: React.RefObject<HTMLDivElement | null>; results: readonly SidebarResult[]; selected: number; looking: boolean; open: (result: SidebarResult) => void }) {
  const firstMessage = results.findIndex((r) => r.type === 'message');
  const firstRemoteMessage = results.findIndex((r) => r.type === 'remote' && r.match.hit);
  const onlyAll = results.length === 1;
  return (
    <div ref={list} className={s.results} role="listbox" aria-label="Search results">
      {onlyAll && !looking ? <div className={s.note}>No chats match.</div> : null}
      {results.map((r, i) => (
        <div key={r.key}>
          {i === firstMessage || (firstMessage < 0 && i === firstRemoteMessage) ? <div className={s.heading}>Messages</div> : null}
          {r.type === 'all' && looking ? <div className={s.note}>Searching messages…</div> : null}
          <div role="option" aria-selected={i === selected} className={cx(s.result, i === selected && s.resultOn)} onClick={() => open(r)}>
            {r.type === 'chat' ? <ChatResult label={r.chat.label} detail={r.chat.detail} /> : r.type === 'message' ? <MessageResult result={r} /> : r.type === 'remote' ? <RemoteResult match={r.match} /> : <span className={s.all}>See All in Search</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function ChatResult({ label, detail }: { label: string; detail: string }) {
  return (
    <>
      <span className={s.line}>{label}</span>
      {detail ? <span className={s.detail}>{detail}</span> : null}
    </>
  );
}

function MessageResult({ result }: { result: Extract<SidebarResult, { type: 'message' }> }) {
  const { before, match, after } = snippet(result.hit, 80);
  return (
    <>
      <span className={s.detail}>{result.hit.place}</span>
      <span className={s.excerpt}>
        {before}
        <mark>{match}</mark>
        {after}
      </span>
    </>
  );
}

/** A chat or a message on one of your computers: as this Mac's, with where it is. */
function RemoteResult({ match }: { match: RemoteMatch }) {
  if (!match.hit) return <ChatResult label={match.label} detail={match.detail} />;
  const { before, match: found, after } = snippet(match.hit, 80);
  return (
    <>
      <span className={s.detail}>
        {match.hit.place} · {match.machine.name}
      </span>
      <span className={s.excerpt}>
        {before}
        <mark>{found}</mark>
        {after}
      </span>
    </>
  );
}

/** How long a computer has to answer a message search. */
const REMOTE_SEARCH_MS = 6000;
const REMOTE_HITS = 10;

/**
 * The query's messages on each of your computers that's there now: asked of each (the same search
 * as this Mac's), the first few of each kept, each opening its worktree there.
 */
function useRemoteMessages(q: string, sources: readonly RemoteSource[]): readonly RemoteMatch[] {
  const [found, setFound] = useState<readonly RemoteMatch[]>([]);
  const live = sources.filter((x) => x.live).map((x) => x.machine.id).join(',');
  useEffect(() => {
    setFound([]);
    if (!searchesMessages(q)) return;
    let alive = true;
    const offs: Array<() => void> = [];
    const t = setTimeout(() => {
      for (const src of sources) {
        const client = src.live ? machineClientOf(src.machine.id) : undefined;
        if (!client) continue;
        const take = (): boolean => {
          const st = client.store.getState().search;
          if (st.query !== q) return false;
          // Only what's in a worktree or chat it lists (a demo computer is this daemon: only its own work).
          const ids = new Set(src.snapshot?.projects.flatMap((p) => p.workspaces.map((w) => `ws:${w.id}`)) ?? []);
          const hits = st.hits.filter((h) => ids.has(h.channel)).slice(0, REMOTE_HITS);
          if (alive) setFound((had) => [...had.filter((m) => m.machine.id !== src.machine.id), ...hits.map((hit) => ({ machine: { id: src.machine.id, name: src.machine.name }, id: hit.channel.slice(3), label: hit.place, detail: src.machine.name, hit }))]);
          return true;
        };
        void client.api.workbench.search(q).catch(() => undefined);
        const off = client.store.subscribe(() => {
          if (take()) off();
        });
        const stop = setTimeout(off, REMOTE_SEARCH_MS);
        offs.push(() => (off(), clearTimeout(stop)));
      }
    }, MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
      for (const off of offs) off();
    };
  }, [q, live]);
  return found;
}

/** The channel a chat result is (the filter's word for it). */
function targetChannel(target: ChatTarget): string {
  return target.kind === 'plan' ? `plan:${target.id}` : `ws:${target.id}`;
}
