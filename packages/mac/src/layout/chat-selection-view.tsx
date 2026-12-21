import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useActions } from '../lib/actions.js';
import { openSideBySide } from './split/split-actions.js';
import type { AppState } from '@beluga/core/store.js';
import { triageFacts } from '@beluga/core/triage/facts.js';
import { categoryOf, settleRefusal, triageKey } from '@beluga/core/triage/model.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { batchCalls } from '../lib/thread-family.js';
import { openSheet } from '../lib/sheets.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { type BulkActionId, type ClickHow, type PickedKinds, type PickedTriage, bulkMessage, bulkTriage, chatBulkActions, chatCount, chatJoins, chatSelectionStore, joinValue, pickedWords, retainVisibleChats, visibleChatIds } from './chat-selection.js';
import { laterTimes } from './row-triage-actions.js';
import { toolbarActions } from './toolbar-actions.js';
import s from './Sidebar.module.css';

interface SidebarSelection {
  readonly ids: readonly string[];
  /** How many picked rows are chats and how many worktrees. */
  readonly kinds: PickedKinds;
  readonly busy: boolean;
  /** → true when the click picked (Shift or Cmd), so the row doesn't open. */
  readonly click: (id: string, how: ClickHow) => boolean;
  readonly items: () => readonly ActionItem[];
  readonly clear: () => void;
}

/** The picked chats' Regenerate Titles, in its messages: "Regenerate titles failed for…", "Regenerated titles of 3 chats." */
const REGENERATE = { label: 'Regenerate titles', done: 'Regenerated titles of' } as const;

/** The picked chats' triage actions, in their messages: "Settle failed for…", "Settled 3 chats." */
const TRIAGE = {
  later: { label: 'Remind Me Later', done: 'Will remind you about' },
  showAgain: { label: 'Show Again Now', done: 'Brought back' },
  settle: { label: 'Settle', done: 'Settled' },
  unsettle: { label: 'Un-settle', done: 'Un-settled' },
} as const;

const SelectionContext = createContext<SidebarSelection | undefined>(undefined);

/** The rows the sidebar picks: your own chats and worktrees, not archived or still being made. */
export const pickable = (ws: Workspace): boolean => (ws.kind === 'chat' || ws.kind === 'worktree') && !ws.archived && !ws.pending;

const kindsOf = (list: readonly Workspace[]): PickedKinds => ({ chats: list.filter((w) => w.kind === 'chat').length, worktrees: list.filter((w) => w.kind === 'worktree').length });

/** Whether the row's own menu has this action, and it is on. */
function offers(state: AppState, ws: Workspace, action: BulkActionId): boolean {
  const menu = toolbarActions(state, ws);
  return [...(menu.primary ? [menu.primary] : []), ...menu.icons, ...menu.more.flat()].some((item) => item.action === action && !item.disabled);
}

/** One selection for chats and worktrees, in any section of the sidebar. It stays in this window. */
export function SidebarChatSelection({ children }: { children: ReactNode }) {
  const { client } = useBeluga();
  const actions = useActions();
  const root = useRef<HTMLDivElement>(null);
  const [store] = useState(chatSelectionStore);
  const { selection, busy } = useSyncExternalStore(store.subscribe, store.get);
  // Read the rendered rows so plan task chats and custom project ordering use the same order as the screen.
  const visible = useCallback((): string[] => visibleChatIds(Array.from(root.current?.querySelectorAll<HTMLElement>('[data-chat-id]') ?? [], (row) => ({
    id: row.dataset.chatId!,
    folded: Boolean(row.closest('[data-chats-folded="true"]')),
  }))), []);
  // Selected rows that touch on screen become one box (Sidebar.module.css): each row says which sides go on.
  // Set on the rows themselves, so joining doesn't draw every row again.
  const join = useCallback((): void => {
    const rows = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-chat-id]') ?? []);
    const chosen = new Set(store.get().selection.ids);
    // By the row, not the chat: the chat you're in can show twice (its category, and Projects).
    const joins = chatJoins(rows.flatMap((row, at) => {
      if (!chosen.has(row.dataset.chatId!)) return [];
      const box = row.getBoundingClientRect();
      return [{ id: String(at), top: box.top, bottom: box.bottom }];
    }));
    for (const [at, row] of rows.entries()) {
      const value = joinValue(joins.get(String(at)));
      if ((row.dataset.chatJoin ?? '') === value) continue;
      if (value) row.dataset.chatJoin = value;
      else delete row.dataset.chatJoin;
    }
  }, [store]);
  useLayoutEffect(join, [selection.ids, join]);
  useEffect(() => {
    const click = (event: MouseEvent): void => {
      const target = event.target;
      // Menu, alert and selection bar clicks belong to the batch.
      if (target instanceof Element && target.closest('[role="menu"], [role="alertdialog"], [data-selection-bar]')) return;
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey) store.clear();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') store.clear();
    };
    const observer = new MutationObserver(() => {
      store.retain(visible());
      join();
    });
    if (root.current) observer.observe(root.current, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-chat-id', 'data-chats-folded'] });
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [store, visible, join]);

  const items = useCallback((): readonly ActionItem[] => {
    const current = retainVisibleChats(store.get().selection, visible());
    const state = client.store.getState();
    const all = state.projects.flatMap((p) => p.workspaces);
    const picked = current.ids.flatMap((id) => all.filter((w) => w.id === id && pickable(w)));
    const kinds = kindsOf(picked);
    const count = picked.length;
    const busy = store.get().busy;
    // `targets`: the picked rows the action goes to (all of them, or those a triage action applies to).
    const run = async (what: { readonly label: string; readonly done: string }, apply: (ws: Workspace) => Promise<boolean>, targets: readonly Workspace[] = picked): Promise<void> => {
      const result = await store.run(targets, async (ws) => {
        // A chat can become a worktree while the confirmation is open: it is no longer what you picked.
        const latest = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === ws.id);
        if (!latest || latest.kind !== ws.kind || !pickable(latest)) throw new Error(`This ${ws.kind === 'worktree' ? 'worktree' : 'chat'} is no longer available.`);
        return apply(ws);
      });
      if (!result) return;
      store.retain(visible());
      const words = (list: readonly Workspace[]): string => pickedWords(kindsOf(list));
      if (result.failed.length) {
        const message = result.failed.map((ws) => `${ws.name}: ${ws.reason}`).join('\n');
        toast(client, `${what.label} failed for ${result.failed.length} of ${words(targets)}. ${message}`, 'error');
        openSheet({ kind: 'confirm', title: `${chatCount(result.failed.length, 'item')} failed`, message, confirm: 'OK', run: () => undefined });
      } else toast(client, `${what.done} ${words(targets)}.`, 'success');
    };
    const remove = async (action: BulkActionId, ws: Workspace, told: readonly string[]): Promise<boolean> => {
      // Quiet: one message for the whole batch, not one per row.
      if (action === 'archive') return await client.api.workspaces.archive(ws.id, false, { quiet: true }) === true;
      return (await client.api.workspaces.remove(ws.id, { quiet: true, told })) === true;
    };
    // Only what every picked row can do: a worktree has no Regenerate Title.
    const regenerate: ActionItem[] = kinds.worktrees
      ? []
      : [{
        label: `Regenerate ${chatCount(count, 'Title')}`,
        icon: 'refresh',
        disabled: busy || count === 0,
        // As on one chat's menu: nothing to confirm, a name is easy to change again.
        onSelect: () => void run(REGENERATE, async (ws) => (await client.api.workspaces.regenerateTitle(ws.id), true)),
      }];
    // The row's Remind Me Later, Show Again Now, Settle and Un-settle, each for the picked rows it applies to.
    const triage = bulkTriage(picked.map((ws) => pickedTriage(state, ws)), state.prefs.chatCategories);
    const to = (channels: readonly string[]): Workspace[] => picked.filter((ws) => channels.includes(`ws:${ws.id}`));
    const triageWords = (channels: readonly string[]): string => pickedWords(kindsOf(to(channels)), true);
    const triageItem = (label: (rows: string) => string, icon: ActionItem['icon'], channels: readonly string[], what: (typeof TRIAGE)[keyof typeof TRIAGE], call: (channel: string) => Promise<unknown>): ActionItem[] =>
      channels.length ? [{ label: label(triageWords(channels)), icon, disabled: busy, onSelect: () => void run(what, async (ws) => (await call(`ws:${ws.id}`), true), to(channels)) }] : [];
    const triageItems: ActionItem[] = [
      ...(triage.later.length
        ? [{ label: `Remind Me Later About ${triageWords(triage.later)}`, icon: 'clock' as const, disabled: busy, submenu: laterTimes((until) => void run(TRIAGE.later, async (ws) => (await client.api.triage.snooze(`ws:${ws.id}`, until), true), to(triage.later))), onSelect: () => undefined }]
        : []),
      ...triageItem((n) => `Show ${n} Again Now`, 'eye', triage.showAgain, TRIAGE.showAgain, (channel) => client.api.triage.wake(channel)),
      ...triageItem((n) => `Settle ${n}`, 'check', triage.settle, TRIAGE.settle, (channel) => client.api.triage.settle(channel)),
      ...triageItem((n) => `Un-settle ${n}`, 'inbox', triage.unsettle, TRIAGE.unsettle, (channel) => client.api.triage.unsettle(channel)),
    ].map((item, i) => (i === 0 && regenerate.length ? { ...item, separate: true } : item));
    // Archive and Delete show only when every picked row has them on its own menu.
    const bulk = chatBulkActions.filter((action) => count > 0 && picked.every((ws) => offers(state, ws, action.id))).map((action, i): ActionItem => ({
      label: `${action.label} ${pickedWords(kinds, true)}…`,
      icon: action.icon,
      danger: true,
      ...(i === 0 && (regenerate.length || triageItems.length) ? { separate: true } : {}),
      disabled: busy,
      onSelect: () => openSheet({
        kind: 'confirm',
        title: `${action.label} ${pickedWords(kinds)}?`,
        message: bulkMessage(action.id, kinds),
        confirm: `${action.label} ${pickedWords(kinds, true)}`,
        destructive: action.id === 'delete',
        // `own`: the picked worktrees' own losses are named too, not only their threads'.
        family: { ids: picked.map((ws) => ws.id), action: action.id, own: true },
        // A picked thread under a picked chat goes with it.
        run: (told) => void run(action, (ws) => remove(action.id, ws, told), picked.filter((ws) => batchCalls(client.store.getState(), picked.map((c) => c.id)).includes(ws.id))),
      }),
    }));
    // Chats side by side (BLG-1498): the picked ones, each in a pane, live (as many as fit).
    const together: ActionItem[] = count >= 2 ? [{ label: `Open ${pickedWords(kinds, true)} Side by Side`, icon: 'splitView', disabled: busy, onSelect: () => {
      openSideBySide(client, actions, picked.map((ws) => ({ kind: 'workspace', id: ws.id, tab: 'chat' })));
      store.clear();
    } }] : [];
    const rest = [...regenerate, ...triageItems, ...bulk];
    return together.length && rest.length ? [...together, { ...rest[0]!, separate: true }, ...rest.slice(1)] : [...together, ...rest];
  }, [client, store, visible, actions]);

  const click = useCallback((id: string, how: ClickHow): boolean => {
    const order = visible();
    if (!order.includes(id)) return false;
    store.click(order, id, how);
    return how !== 'open';
  }, [store, visible]);

  const kinds = useMemo(() => {
    const all = client.store.getState().projects.flatMap((p) => p.workspaces);
    return kindsOf(selection.ids.flatMap((id) => all.find((w) => w.id === id) ?? []));
  }, [client, selection.ids]);

  // Every chat row reads this: a new value only when what they show changes (KLD-48).
  const value = useMemo<SidebarSelection>(() => ({ ids: selection.ids, kinds, busy, clear: store.clear, items, click }), [selection.ids, kinds, busy, store, items, click]);
  return (
    <SelectionContext.Provider value={value}>
      <div ref={root} style={{ display: 'contents' }}>{children}</div>
    </SelectionContext.Provider>
  );
}

/** A picked chat's category, and why Settle refuses it, as its own menu reads them. */
function pickedTriage(state: AppState, chat: Workspace): PickedTriage {
  const channel = `ws:${chat.id}`;
  const key = triageKey(state, channel) ?? channel;
  const record = state.triage[key];
  const facts = triageFacts(state, key);
  const refusal = settleRefusal(record, facts, 'you');
  return { channel, category: categoryOf(record, facts), ...(refusal ? { refusal } : {}) };
}

export const useChatSelection = (): SidebarSelection | undefined => useContext(SelectionContext);

export function ChatSelectionCount() {
  const selection = useChatSelection();
  const count = selection?.ids.length ?? 0;
  // The last words stay while the bar folds away.
  const [shown, setShown] = useState<PickedKinds>({ chats: 0, worktrees: 0 });
  const kinds = selection?.kinds;
  if (count && kinds && (kinds.chats !== shown.chats || kinds.worktrees !== shown.worktrees)) setShown(kinds);
  if (!selection) return null;
  return (
    <div className={s.chatSelection} data-open={count > 0} role="status" aria-live="polite" aria-hidden={!count}>
      <div className={s.chatSelectionFold}>
        <div className={s.chatSelectionBar} data-selection-bar="">
          {/* A mix says only the count, so Clear and Actions keep their room: the kinds are in the tooltip. */}
          <span className={s.chatSelectionWords} title={`${pickedWords(shown)} selected`}>
            {shown.chats && shown.worktrees ? `${shown.chats + shown.worktrees} selected` : `${pickedWords(shown)} selected`}
            {selection.busy ? ' · Working…' : ''}
          </span>
          <span className={s.chatSelectionButtons}>
            <button type="button" onClick={selection.clear} disabled={selection.busy || !count} tabIndex={count ? 0 : -1} aria-label="Clear selection">Clear</button>
            {count ? (
              <ActionsDropdown items={selection.items()}>
                <button type="button" disabled={selection.busy} aria-label="Actions for the selection">Actions</button>
              </ActionsDropdown>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
}
