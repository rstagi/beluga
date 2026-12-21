import { WorkspaceWithAgents } from './SubAgents.js';
import { RemoteWorkRows } from '../machines/RemoteRows.js';
import { StartingRows } from '../machines/StartingRows.js';
import { useEffect, useRef, useState } from 'react';
import { isPlanOwned } from '@beluga/core/plans/owner.js';
import { usageFor } from '@beluga/agent/usage.js';
import { windowsOf } from '@beluga/ui/usage-cards.js';
import { appDropScale } from '../chat/drop-model.js';
import { myRuntime } from '../chat/ModelPicker.js';
import { IconButton, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { inApp } from '../lib/boot.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { RoomRow, RoomSection } from '../dialogs/native/RoomPopover.js';
import { ChatsMenu } from './ChatsMenu.js';
import { Projects, ProjectsAddMenu } from './ProjectTree.js';
import { SharedProjects } from './SharedProjects.js';
import { useChatDrag } from './chat-drag.js';
import { rowHolders } from '@beluga/core/threads/holder.js';
import { WorkspaceRow } from './workspace-row.js';
import { ChatSelectionCount, SidebarChatSelection } from './chat-selection-view.js';
import { UnreadSection } from './UnreadSection.js';
import { CategorySections } from './CategorySections.js';
import { SnoozeCustomSheet } from './row-triage-actions.js';
import { NewChatRow, Section } from './sidebar-parts.js';
import { PlanRow } from './plan-row.js';
import { projectPlans } from './attention-model.js';
import { SidebarSearch } from './SidebarSearch.js';
import { FriendsSection, GroupsSection } from '../network/NetworkSidebar.js';
import { GroupedWork } from '../factory/sidebar/GroupedWork.js';
import { usePlaceFilter } from '../factory/sidebar/place-filter.js';
import { useSidebarWork } from '../factory/sidebar/use-sidebar-work.js';
import { remoteChats } from '../machines/remote-work.js';
import { FactoriesSection } from '../factory/sidebar/FactoriesSection.js';
import { RequestsNav } from '../gateway/RequestsNav.js';
import { PlanSideRows } from '../plans/PlansNav.js';
import { SplitRows } from './split/SplitRows.js';
import { OverviewRow, PlacesBar, useSidebarMode } from './PlacesBar.js';
import { WorkSidebar } from '../work/WorkSidebar.js';
import { SentinelSidebar } from '../sentinel/SentinelSidebar.js';
import { FilesSidebar } from '../views/files-page/FilesSidebar.js';
import { NoMatchRow, useFilterView } from './ChatFilter.js';
import { AssistantNav } from './AssistantNav.js';
import { LaterRows, laterOf, notLater, useLater } from './later-rows.js';
import { footerStatus } from '../views/room/connection-model.js';
import { WorktreesNav } from '../views/worktrees/WorktreesNav.js';
import { SelfBar } from '../network/StatusMenu.js';
import { UpdatePill } from '../components/UpdatePill.js';
import s from './Sidebar.module.css';
import { shortcutKeys } from '../lib/shortcuts.js';
import { CallPill } from '../call/CallLayer.js';
import { AppMenu, hasAppMenuButton } from './AppMenu.js';

/** Chats outside a project: your computers' go here too (BLG-1426). */
const CHATS_PROJECT = { name: 'Chats' } as const;

/**
 * The sidebar lists what the tile picked in its bar of places (PlacesBar.tsx) is for: Chats (the
 * conversations: Your Mac, pinned at the top, then yours, then the Overview), Work's plans and boards,
 * Sentinel's runs, or Files' folders. The rest are a click away:
 * Search in the toolbar (⇧⌘F), Usage as an icon in the same card, the terminal in the right panel (⌘J),
 * folders friends share under Files (projects they share are in Projects); Requests shows up only while there's something
 * in it, in the Inbox when the categories are on. Activity (Claude Code outside Beluga) is in ⌘K and opens from a chat's live strip. Everything is also in ⌘K and the Go menu (⌘1…7). The room's group chat is no place
 * here (BLG-871): it's the first of Channels while someone else is in the room.
 */

export { workspaceItems } from './workspace-row.js';

/**
 * Folders dragged from Finder onto the sidebar become projects (a git project, or a folder of
 * them). The Add Projects sheet takes drops itself while it's open.
 */
function useFolderDrop(): { ref: React.RefObject<HTMLElement | null>; over: boolean } {
  const api = useApi();
  const { ui } = useBeluga();
  const ref = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!inApp()) return;
    let off: (() => void) | undefined;
    let alive = true;
    const inside = (x: number, y: number): boolean => {
      const r = ref.current?.getBoundingClientRect();
      const scale = appDropScale();
      return !!r && x / scale >= r.left && x / scale <= r.right && y / scale >= r.top && y / scale <= r.bottom;
    };
    void import('../lib/file-drop.js').then(async ({ onFileDrop }) => {
      const un = await onFileDrop((p) => {
        if (ui.get().addProject) return setOver(false);
        if (p.type === 'leave') return setOver(false);
        const here = inside(p.position.x, p.position.y);
        if (p.type === 'drop') {
          setOver(false);
          if (here) for (const path of p.paths) void api.projects.add(path);
        } else setOver(here);
      });
      if (alive) off = un;
      else un();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return { ref, over };
}

export function Sidebar() {
  const drop = useFolderDrop();
  // A chat's row picked up: what's carried, and the chat that would take it.
  const chatDrag = useChatDrag();
  // What the sidebar lists: the tile picked in the bar of places, or the place whose page is open (Workbench.tsx).
  const mode = useSidebarMode();
  return (
    <SidebarChatSelection>
    {chatDrag}
    <nav ref={drop.ref} className={cx(s.sidebar, drop.over && s.dropping)} aria-label="Sidebar" data-sidebar-mode={mode}>
      <div className={s.titlebar} data-tauri-drag-region>
        {/* The traffic lights' place; in a browser and on Windows, which show no menu bar, the menu bar's button (Settings and the rest). */}
        {!hasAppMenuButton() ? (
          <span className={s.trafficSpace} data-tauri-drag-region />
        ) : (
          <span className={s.appMenu}>
            <AppMenu />
          </span>
        )}
        {/* Only the sidebar's own toggle up here: Usage and Settings are in the card at the bottom. */}
        <span className={s.titleEnd}>
          <IconButton size="large" icon="sidebar" label="Hide sidebar" keys={shortcutKeys('toggle-sidebar')} onClick={() => setPrefs({ sidebar: false })} />
        </span>
      </div>
      {mode === 'chats' ? (
        <ChatsSidebar />
      ) : mode === 'files' ? (
        <FilesSidebar />
      ) : (
        <div className={s.scroll}>{mode === 'work' ? <WorkSidebar /> : <SentinelSidebar />}</div>
      )}
      {/* Remind Me Later ▸ Custom…, from any row's menu, with the categories on or off. */}
      <SnoozeCustomSheet />
      {/* Below the lists, so the rows being Shift-clicked stay where they are as it opens. */}
      <ChatSelectionCount />
      {/* The call you're in, while you look at something else (BLG-706). */}
      <CallPill />
      <UpdatePill />
      {/* One card at the bottom: the places, then you (and the room, in your card) and Usage. Settings is ⌘, and the menu bar's. */}
      <Dock />
    </nav>
    </SidebarChatSelection>
  );
}

/** The sidebar in Chats mode: the conversations, projects, friends and channels, then the Overview. */
function ChatsSidebar() {
  const actions = useActions();
  // Only what the sidebar itself shows: drawn again when that changes, not on every streamed event (KLD-48).
  // With `yourMacInChats` on (#831), Your Mac's chats are plain chats in the lists: no row of its own.
  const macInChats = useApp((state) => state.prefs.yourMacInChats);
  const { liveChats, chatPlans, categories } = useApp((state) => {
    const chats = state.projects.find((p) => !p.root);
    return {
      // A plan opened in a chat is that chat's row (as under a project). A thread has no row of its own here: it sits under its chat's row, which stands for it.
      // A chat another of your devices asked for is here too, its row marked with a laptop (BLG-1342).
      liveChats: chats?.workspaces.filter((w) => !w.archived && !isPlanOwned(state, w.id) && !rowHolders(state).has(w.id)) ?? [],
      chatPlans: chats ? projectPlans(state, chats) : [],
      categories: state.prefs.chatCategories,
    };
  }, sameDeep);
  const later = useLater();
  // The chat filter (ChatFilter.tsx): the rows of Chats and the Projects tree that don't pass go too.
  const filter = useFilterView();
  const chatsShown = liveChats.filter((w) => filter.shows(`ws:${w.id}`));
  const plansShown = chatPlans.filter((x) => filter.shows(`plan:${x.id}`));
  // Group By place or person (BLG-1587): the same rows under a section per place or person.
  const grouped = usePlaceFilter().group !== 'none';
  const { sources } = useSidebarWork();
  const remoteChatsShown = remoteChats(sources).length;
  const newChat = (): void => actions.run({ type: 'new_chat', projectId: 'chats' });
  return (
      <SidebarSearch>
      <div className={s.scroll}>
        <section className={s.section}>
          {/* Your Mac's chats are in Chats (the `yourMacInChats` proposal): no row of its own. Running plans and Requests stay here. */}
          {macInChats ? null : <AssistantNav />}
          <PlanSideRows categories={categories} />
          {/* Chats side by side (BLG-1498): each split, to come back to as one. */}
          <SplitRows />
          {/* With the categories on, Requests is in the Inbox. */}
          {categories ? null : <RequestsNav />}
          {filter.none ? <NoMatchRow /> : null}
        </section>

        {grouped ? (
          <GroupedWork />
        ) : categories ? (
          <CategorySections />
        ) : (
          <>
            <UnreadSection />

            {filter.on && !chatsShown.length && !plansShown.length && !remoteChatsShown ? null : (
            <Section
              id="chats"
              title="Chats"
              action={
                <>
                  <ChatsMenu />
                  <IconButton icon="plus" label="New chat (not tied to a project)" onClick={newChat} />
                </>
              }
            >
              {plansShown.map((plan) => <PlanRow key={plan.id} plan={plan} indent={0} tall />)}
              {/* A chat's threads and sub-agents fold under it, as in a project. */}
              {chatsShown.filter((w) => notLater(later, w)).map((w) => (
                <WorkspaceWithAgents key={w.id} ws={w} indent={0} tall />
              ))}
              {/* Put off till later (Remind Me Later): folded at the bottom. */}
              <LaterRows list={laterOf(later, chatsShown)} indent={0} foldKey="later:chats" tall />
              {/* Chats on your other computers, tagged with each (BLG-1426). */}
              <RemoteWorkRows project={CHATS_PROJECT} indent={0} chats />
              <StartingRows chats indent={0} />
              {/* The header's "+" shows only on hover: this one is always there, also with no chats yet. */}
              <NewChatRow onClick={newChat} />
            </Section>
            )}
          </>
        )}

        {/* A factory's work is under Factories; with "Show factory work with my own" also here, marked (BLG-1587, BLG-1629). Grouped, the projects are in the groups. */}
        {grouped ? null : (
          <Section id="projects" title="Projects" action={<ProjectsAddMenu />}>
            <Projects />
            {/* Housekeeping for every project's worktrees: after the projects, out of the daily places above. */}
            <WorktreesNav />
          </Section>
        )}

        {/* Each factory you're in, with its work: yours, then others' folded (BLG-1629). Not a friend. */}
        <FactoriesSection />

        {/* What friends shared with you: a section each, "Ata's conversations", apart from your own. */}
        <SharedProjects />

        <FriendsSection />
        <GroupsSection />

        {/* The Overview, out of the places bar: under Channels. */}
        <section className={s.section}>
          <OverviewRow />
        </section>
      </div>
      </SidebarSearch>
  );
}

/**
 * Usage as an icon in the sidebar's bottom card: how much of your agent's plan you've used (BLG-507: your
 * default agent's, Codex's when it's Codex: its week, else its tightest window), and the Usage page.
 */
function UsageButton() {
  const actions = useActions();
  const week = useApp((st) => {
    const u = usageFor(st.self, myRuntime(st.prefs));
    if (u?.week) return u.week.pct;
    const windows = windowsOf(u);
    return windows.length ? Math.max(...windows.map((w) => w.pct)) : undefined;
  });
  const selected = useApp((st) => st.view.kind === 'usage');
  return (
    <span className={s.usage} data-level={week === undefined ? undefined : week >= 90 ? 'high' : week >= 70 ? 'mid' : 'low'}>
      <IconButton size="large" icon="gauge" label="Usage" className={s.dockButton} keys={shortcutKeys('go-usage')} active={selected} onClick={() => actions.run({ type: 'view', view: { kind: 'usage' } })} />
    </span>
  );
}

/**
 * The sidebar's bottom card: the places, then you (your card holds your status and the room) and Usage. While the
 * Beluga network is off there's no you to click, so the room has a row of its own.
 */
function Dock() {
  const netOn = useApp((st) => st.network.enabled && st.network.self !== undefined);
  return (
    <div className={s.dock}>
      <PlacesBar />
      <div className={s.dockRow}>
        {netOn ? <SelfBar extra={<RoomSection />} /> : <RoomFallback />}
        <span className={s.dockTools}>
          <UsageButton />
        </span>
      </div>
    </div>
  );
}

function RoomFallback() {
  const status = useApp((st) => st.status);
  const people = useApp((st) => st.peers.length);
  // Your own room is "your room" ("4 people in your room"), never your name back to you.
  const room = useApp((st) => (st.self?.host ? 'your room' : st.room));
  const ready = useApp((st) => st.hosting?.phase === 'ready');
  const reconnecting = useApp((st) => st.connection?.state === 'reconnecting');
  return <RoomRow label={footerStatus({ status, room, people, ready, reconnecting }).label} />;
}
