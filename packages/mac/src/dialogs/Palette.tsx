import { useEffect, useMemo, useState } from 'react';
import { startsFrom } from '@beluga/shared/copy-choice.js';
import { Command, defaultFilter } from 'cmdk';
import * as Dialog from '@radix-ui/react-dialog';
import { findWorkspace, workspaceButtons } from '@beluga/ui/workspace-models.js';
import { macTabs } from '../lib/go.js';
import { groupChatOpen } from '../lib/group-chat.js';
import { worktreeOrigin } from '@beluga/workspaces/origin.js';
import { Icon, type IconName } from '../components/Icon.js';
import { useActions } from '../lib/actions.js';
import { useAskChats } from '../lib/ask-chats.js';
import { asksBeforeWork } from '../lib/work-confirm.js';
import { useApi, useApp, useBeluga, useUi } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { Marked, MarkedPlace } from '../components/Marked.js';
import { type ChatTarget, type SidebarResult, MESSAGE_SEARCH_DEBOUNCE_MS, matchChats, searchesMessages, sidebarResults } from '../layout/sidebar-search-model.js';
import { pickTheme, setPrefs, usePrefs, zoom } from '../lib/prefs.js';
import { THEMES } from '../lib/themes.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { showPanelTab, tabsOf, togglePanel, toggleTerminal } from '../lib/panel.js';
import { PANEL_LABELS, panelFits } from '../lib/panel-model.js';
import { paletteCommands } from './palette-commands.js';
import { newChatProject } from '../lib/project-home.js';
import { networkPaletteItems } from '../network/net-palette.js';
import { computerWord } from '../lib/os-words.js';
import { splitItems } from '../layout/split/split-palette.js';
import { openChatBeside } from '../layout/split/split-actions.js';
import s from './palette.module.css';

interface Item {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly keys?: string;
  readonly icon: IconName;
  readonly run: () => void;
  readonly keywords?: string[];
}

/** A shortcut's keys for an item, when it has some (yours: Settings › Keyboard). */
const keysOf = (id: string): { keys?: string } => {
  const keys = shortcutKeys(id);
  return keys ? { keys } : {};
};

/** How many chats the overlay lists for a query. */
const MAX_CHATS = 8;
/** cmdk's fuzzy score under which a command is noise: letters scattered far apart ("tamarind" in "Connect Earnings"). */
const MIN_SCORE = 0.05;

type ChatRow = Extract<SidebarResult, { type: 'chat' | 'message' }>;

const VIEW_ICONS: Record<string, IconName> = { files: 'folder', overview: 'grid', search: 'search', usage: 'gauge', terminal: 'terminal', tasks: 'task' };

/**
 * ⌘K: find a chat by its name or by what was said in it (ranked by the daemon's search, as you type),
 * and everything you can do, one keystroke away: go anywhere, act on what's open, start something
 * new, any /command, people, and this window's settings.
 */
export function Palette() {
  const open = useUi((u) => u.palette);
  return open ? <Overlay /> : null;
}

function Overlay() {
  const { ui, client } = useBeluga();
  const actions = useActions();
  const state = useApp((st) => st);
  const prefs = usePrefs();
  const [query, setQuery] = useState(() => ui.get().paletteQuery ?? '');
  const [selected, setSelected] = useState('');
  const q = query.trim();
  const chats = useFoundChats(q);
  // Picking a chat to open beside the one on screen (BLG-1498): only chats, each opening in a pane of its own.
  const [beside] = useState(() => ui.get().paletteBeside === true);
  const close = (): void => ui.patch({ palette: false, paletteQuery: undefined, paletteBeside: undefined });
  const openWs = (id: string): void => (beside ? openChatBeside(client, actions, { kind: 'workspace', id, tab: 'chat' }) : actions.run({ type: 'open_ws', id }));
  const go = (fn: () => void) => () => {
    close();
    fn();
  };

  const nav: Item[] = macTabs(state).map((t) => ({ id: `view:${t.kind}`, label: t.label, hint: t.hint.split(' · ')[0], ...keysOf(`go-${t.kind}`), icon: VIEW_ICONS[t.kind] ?? 'grid', run: () => actions.run({ type: 'view', view: { kind: t.kind } }) }));
  const places: Item[] = [
    // Each project's home (its main folder: Update main, its worktrees and chats).
    ...state.projects.filter((p) => p.root).map((p) => ({ id: `project:${p.id}`, label: p.name, hint: 'project home', icon: 'folder' as IconName, run: () => actions.run({ type: 'view', view: { kind: 'project', id: p.id } }) })),
    ...state.projects.flatMap((p) =>
      p.workspaces
        // A project's main checkout is no conversation (BLG-70): the project itself is listed instead.
        .filter((w) => !w.archived && w.kind !== 'main' && worktreeOrigin(w) !== 'agent')
        .map((w) => ({ id: `ws:${w.id}`, label: p.root ? `${p.name} › ${w.name}` : w.name, hint: w.branch ?? (w.kind === 'chat' ? 'chat' : ''), icon: (w.kind === 'chat' ? 'chat' : 'branch') as IconName, run: () => openWs(w.id) })),
    ),
    ...state.shared.map((w) => ({ id: `shared:${w.id}`, label: w.name, hint: `shared by ${state.peers.find((p) => p.peerId === w.owner)?.name ?? 'someone'}`, icon: 'share' as IconName, run: () => actions.run({ type: 'open_shared', owner: w.owner, id: w.id, tab: 'chat' }) })),
  ];
  const ws = state.view.kind === 'workspace' ? findWorkspace(state.projects, state.view.id) : undefined;
  const here: Item[] = ws
    ? [
        // The right panel's tabs (the center stays on the conversation).
        ...tabsOf(state).map((tab) => ({ id: `panel:${tab}`, label: `Show ${PANEL_LABELS[tab]}`, hint: 'in the panel', ...keysOf(`panel-${tab}`), icon: (tab === 'changes' ? 'diff' : tab === 'files' ? 'folder' : tab === 'terminal' ? 'terminal' : tab === 'history' ? 'clock' : tab === 'scratch' ? 'pulse' : tab === 'background' ? 'play' : tab === 'phone' ? 'phone' : tab === 'sources' ? 'link' : 'inspector') as IconName, run: () => void showPanelTab(state, tab) })),
        ...workspaceButtons(state, ws)
          .filter((b) => !b.disabled)
          .map((b) => ({ id: `ws-action:${b.action}`, label: asksBeforeWork(b.action) ? `${b.label}…` : b.label, hint: b.hint, icon: (b.action === 'merge' ? 'merge' : b.action === 'pr' ? 'pr' : b.action === 'run' ? 'play' : b.action === 'archive' ? 'archive' : b.action === 'share' ? 'share' : b.action === 'review_claude' ? 'review' : b.action === 'commit' ? 'commit' : 'claude') as IconName, run: () => actions.run({ type: 'ws', id: ws.id, action: b.action }) })),
      ]
    : [];
  const chatHere = newChatProject(state);
  const create: Item[] = [
    { id: 'new-chat', label: 'New chat', hint: chatHere === 'chats' ? 'Talk to your agent about anything' : `in ${state.projects.find((p) => p.id === chatHere)?.name ?? 'this project'}`, ...keysOf('new-chat'), icon: 'chat', run: () => actions.run({ type: 'new_chat', projectId: chatHere }) },
    ...state.projects.filter((p) => p.root).flatMap((p) => [
      { id: `new-wt:${p.id}`, label: `New worktree (no chat) in ${p.name}`, hint: startsFrom(p), icon: 'branch' as IconName, run: () => actions.run({ type: 'new_worktree', projectId: p.id }) },
      { id: `new-chat:${p.id}`, label: `New chat in ${p.name}`, hint: 'a new one, in its main folder', icon: 'chat' as IconName, run: () => actions.run({ type: 'new_chat', projectId: p.id }) },
    ]),
    { id: 'add-project', label: 'Add a project…', icon: 'plus', run: () => actions.run({ type: 'add_project' }) },
    { id: 'new-project', label: 'New project…', hint: 'A new folder with git, ready for worktrees', icon: 'folder', keywords: ['create project', 'start project', 'git init'], run: () => ui.patch({ addProject: 'new' }) },
    { id: 'clone-project', label: 'Clone a project…', hint: 'From its git address, https or ssh', icon: 'download', keywords: ['git clone', 'git url', 'github', 'repository'], run: () => ui.patch({ addProject: 'clone' }) },
    { id: 'share-folder', label: 'Share a folder…', icon: 'share', run: () => ui.openMenu({ kind: 'share_folder', launchDir: state.home, mine: state.myShares }) },
    // One entry for inviting and adding a friend (BLG-203): /invite does the same.
    { id: 'invite', label: 'Add a friend…', hint: 'Invite someone: a link, a code or a QR code, no server', icon: 'people', keywords: ['invite', 'invite someone', 'friend', 'code', 'link'], run: () => document.dispatchEvent(new CustomEvent('beluga:invite')) },
  ];
  const people: Item[] = [
    ...(groupChatOpen(state) ? [{ id: 'view:room', label: 'Group chat', hint: 'everyone in the room and their agents', icon: 'chat' as IconName, run: () => actions.run({ type: 'view', view: { kind: 'room' } }) }] : []),
    ...state.peers
      .map((p, index) => ({ p, index }))
      .filter(({ p }) => p.peerId !== state.selfId)
      .map(({ p, index }) => ({ id: `person:${p.peerId}`, label: p.name, hint: 'trust, follow, run a command, share…', icon: 'person' as IconName, run: () => ui.openMenu({ kind: 'person', index }) })),
  ];
  // Friends and groups (the Beluga network), and adding a friend or a group.
  const net = networkPaletteItems(state, client);
  // The /commands as things to do (no `<arg>` syntax); the ones that need more open their sheet.
  const commands: Item[] = paletteCommands({ client, ui, actions, state });
  const window: Item[] = [
    { id: 'settings', label: 'Settings…', ...keysOf('settings'), icon: 'gear', run: () => ui.patch({ settings: 'general' }) },
    { id: 'shortcuts', label: 'Keyboard Shortcuts…', hint: 'Change any key', keywords: ['keys', 'shortcuts', 'remap', 'hotkeys', 'keyboard'], ...keysOf('help-keys'), icon: 'command', run: () => ui.patch({ settings: 'keyboard' }) },
    { id: 'inbox', label: 'Notifications', hint: 'What happened while you were elsewhere', ...keysOf('inbox'), icon: 'bell', run: () => ui.patch({ notices: true }) },
    { id: 'appearance', label: `Appearance: ${prefs.appearance === 'dark' ? 'light' : prefs.appearance === 'light' ? 'system' : 'dark'}`, icon: 'eye', run: () => setPrefs({ appearance: prefs.appearance === 'dark' ? 'light' : prefs.appearance === 'light' ? 'system' : 'dark' }) },
    ...THEMES.map((th) => ({ id: `theme:${th.id}`, label: `Theme: ${th.name}`, hint: th.base === 'dark' ? 'A dark theme' : 'A light theme', keywords: ['theme', 'colours', 'colors', 'appearance'], icon: 'eye' as IconName, run: () => pickTheme(th.id) })),
    { id: 'sidebar', label: prefs.sidebar ? 'Hide the sidebar' : 'Show the sidebar', ...keysOf('toggle-sidebar'), icon: 'sidebar', run: () => setPrefs({ sidebar: !prefs.sidebar }) },
    ...(panelFits(state.view)
      ? [{ id: 'inspector', label: prefs.inspector ? 'Hide the panel' : 'Show the panel', hint: 'Changes, files, terminal, info', ...keysOf('toggle-inspector'), icon: 'panelRight' as IconName, run: () => togglePanel(state.view) }]
      : state.view.kind === 'plan'
        ? [{ id: 'inspector', label: 'Show or hide the plan’s chat', ...keysOf('toggle-inspector'), icon: 'claude' as IconName, run: () => togglePanel(state.view) }]
        : []),
    ...splitItems(state, client, ui),
    { id: 'terminal-toggle', label: 'Show or hide the terminal', hint: prefs.termIn === 'drawer' ? 'under the chat' : 'in the panel', ...keysOf('toggle-dock'), icon: 'terminal', run: () => void toggleTerminal(client.store.getState()) },
    { id: 'bigger', label: 'Bigger text', ...keysOf('zoom-in'), icon: 'plus', run: () => zoom('in') },
    { id: 'smaller', label: 'Smaller text', ...keysOf('zoom-out'), icon: 'x', run: () => zoom('out') },
    { id: 'copy-answer', label: "Copy the agent's last answer", ...keysOf('conv-copy'), icon: 'copy', run: () => void client.api.session.copyLastAnswer() },
    { id: 'stop', label: 'Stop your agent everywhere', icon: 'stop', run: () => void client.api.session.stopAgent() },
  ];
  const openChat = (row: ChatRow): void => {
    // Beside: the chat the words were said in (at its newest; ↩ alone opens it at them).
    if (row.type === 'message' && beside && row.hit.channel.startsWith('ws:')) return openWs(row.hit.channel.slice(3));
    if (row.type === 'message') return actions.run({ type: 'search_hit', index: row.index });
    const t: ChatTarget = row.chat.target;
    if (t.kind === 'workspace') openWs(t.id);
    else if (t.kind === 'shared') actions.run({ type: 'open_shared', owner: t.owner, id: t.id, tab: 'chat' });
    else actions.run({ type: 'view', view: { kind: 'plan', id: t.id } });
  };
  const here_ = state.view.kind === 'workspace' ? `ws:${state.view.id}` : undefined;
  const yourMac: Item = { id: 'view:assistant', label: `Your ${computerWord()}`, hint: 'your agent for this whole computer', icon: 'laptop', run: () => openChatBeside(client, actions, { kind: 'assistant' }) };
  const groups: Array<[string, Item[]]> = beside
    ? [['Open beside', [...(state.view.kind === 'assistant' ? [] : [yourMac]), ...places.filter((it) => it.id.startsWith('ws:') && it.id !== here_)]]]
    : [
    ['Here', here],
    ['Go to', nav],
    // While you type, the chats are in Chats above (ranked); the project homes stay here.
    ['Workspaces', q ? places.filter((it) => it.id.startsWith('project:')) : places],
    ['New', [...create, ...net.create]],
    ['Friends and groups', net.friends],
    ['In this room', people],
    ['Window', window],
    ['Commands', commands],
  ];
  // The commands that match, best first in each group (cmdk's own score); the chats keep the search's order.
  const shown = groups.map(([heading, items]) => [heading, q ? filtered(items, q) : items] as const).filter(([, items]) => items.length);
  const values = [...chats.rows.map((r) => r.key), ...shown.flatMap(([, items]) => items.map((it) => it.id))];
  const first = values[0] ?? '';
  // A new query, or chats that came in, select the first row again.
  useEffect(() => setSelected(first), [q, first]);
  // Ask (BLG-63): a new Ask chat answers the query from your chats; it opens at once.
  const askChats = useAskChats();
  const ask = (): void => {
    close();
    askChats(q);
  };
  const none = q && !values.length && !chats.looking && !beside;
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.palette} aria-describedby={undefined}>
          <Dialog.Title className="visually-hidden">{beside ? 'Open a chat beside this one' : 'Find or do anything'}</Dialog.Title>
          <Command label="Find or do anything" loop shouldFilter={false} value={selected} onValueChange={setSelected}>
            <div className={s.inputRow}>
              <Icon name="search" size={16} />
              <Command.Input
                className={s.input}
                value={query}
                onValueChange={setQuery}
                placeholder={beside ? 'Open a chat beside this one…' : 'Find a chat, or go to, do or start anything…'}
                autoFocus
                onKeyDown={(e) => {
                  // Tab with a query asks about it; Enter does too when nothing matches.
                  if (!beside && ((e.key === 'Tab' && q && !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey) || (e.key === 'Enter' && none))) {
                    e.preventDefault();
                    ask();
                  }
                }}
              />
            </div>
            <Command.List className={s.list}>
              {none ? (
                <div className={s.none}>
                  <Icon name="search" size={26} />
                  <h3>No chat says “{q}”</h3>
                  <p>Your agent can try other words and read the chats that come close.</p>
                  <button type="button" className={s.ask} onClick={ask}>
                    Ask <kbd>↩</kbd>
                  </button>
                </div>
              ) : null}
              {chats.rows.length ? (
                <Command.Group heading="Chats" className={s.group}>
                  {chats.rows.map((row) => (
                    <Command.Item key={row.key} value={row.key} className={s.chat} onSelect={go(() => openChat(row))}>
                      <Icon name={row.type === 'message' ? (row.hit.channel.startsWith('ws:') ? 'branch' : 'chat') : row.chat.target.kind === 'workspace' ? 'branch' : 'chat'} size={15} className={s.itemIcon} />
                      <FoundRow row={row} />
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : chats.looking && q ? (
                <div className={s.looking}>Looking in your chats…</div>
              ) : null}
              {shown.map(([heading, items]) => (
                <Command.Group key={heading} heading={heading} className={s.group}>
                  {items.map((it) => (
                    <Command.Item key={it.id} value={it.id} className={s.item} onSelect={go(it.run)}>
                      <Icon name={it.icon} size={14} className={s.itemIcon} />
                      <span className={s.label}>{it.label}</span>
                      {it.hint ? <span className={s.hint}>{it.hint}</span> : null}
                      {it.keys ? <kbd className={s.keys}>{it.keys}</kbd> : null}
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
            <div className={s.foot}>
              <span>
                <b>↑↓</b>Select
              </span>
              <span>
                <b>↩</b>
                {beside ? 'Open Beside' : 'Open'}
              </span>
              {q && !beside ? (
                <span>
                  <b>tab</b>Ask your agent
                </span>
              ) : null}
              {beside ? (
                <span>
                  <b>⌥ click</b>a chat in the sidebar does this too
                </span>
              ) : null}
              <span>
                <b>esc</b>Close
              </span>
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** One chat found for the query: its place (the words its title matched marked), when, and its best excerpt. */
function FoundRow({ row }: { row: ChatRow }) {
  if (row.type === 'chat') {
    return (
      <span className={s.chatText}>
        <span className={s.chatHead}>
          <b className={s.chatTitle}>{row.chat.label}</b>
          {row.chat.archived ? <span className={s.tag}>archived</span> : null}
          <span className={s.when}>{row.chat.detail}</span>
        </span>
      </span>
    );
  }
  const { hit } = row;
  const best = hit.excerpts[0];
  return (
    <span className={s.chatText}>
      <span className={s.chatHead}>
        <b className={s.chatTitle}>
          <MarkedPlace place={hit.place} title={hit.title} ranges={hit.titleRanges} />
        </b>
        {hit.archived ? <span className={s.tag}>archived</span> : null}
        <span className={s.when}>{dayOf(hit.ts)}</span>
      </span>
      {best ? (
        <span className={s.excerpt}>
          <Marked text={best.text} ranges={best.ranges} />
          {hit.count > 1 ? ` · +${hit.count - 1} more` : ''}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The chats for a query, as the sidebar's field finds them: by name at once, then (after a pause) by
 * what was said in them, ranked by the daemon's search. `looking`: that search hasn't answered yet.
 */
function useFoundChats(q: string): { rows: readonly ChatRow[]; looking: boolean } {
  const api = useApi();
  const sources = useApp((st) => (q ? { projects: st.projects, plans: st.plans, shared: st.shared, prs: st.prs } : undefined), sameDeep);
  const search = useApp((st) => (q ? st.search : undefined));
  useEffect(() => {
    if (!searchesMessages(q)) return;
    const t = setTimeout(() => void api.workbench.search(q), MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, api]);
  const rows = useMemo(() => {
    if (!sources || !search) return [];
    const all = sidebarResults(q, matchChats(q, sources), search).filter((r): r is ChatRow => r.type === 'chat' || r.type === 'message');
    // A chat found by its words opens at them: the same chat by name alone is left out.
    const said = new Set(all.flatMap((r) => (r.type === 'message' ? [r.hit.channel] : [])));
    return all.filter((r) => r.type === 'message' || !said.has(r.chat.key)).slice(0, MAX_CHATS);
  }, [q, sources, search]);
  return { rows, looking: searchesMessages(q) && search?.query !== q };
}

/** The items whose label, hint or keywords match the query well enough, best first (cmdk's own score). */
function filtered(items: readonly Item[], q: string): Item[] {
  return items
    .map((it) => ({ it, score: defaultFilter(`${it.label} ${it.hint ?? ''} ${it.id}`, q, it.keywords) }))
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.it);
}

/** "Today", "Yesterday", "Dec 3": when a chat last spoke. */
function dayOf(ts: number): string {
  const day = new Date(ts).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  if (day === today) return 'Today';
  if (today - day <= 86_400_000) return 'Yesterday';
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
