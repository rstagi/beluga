import type { AppState } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { IconName } from '../../components/Icon.js';
import type { UiStore } from '../../lib/beluga.js';
import { shortcutKeys } from '../../lib/shortcuts.js';
import { besideable, splitShowing } from './split-model.js';
import { closeFocused, endSplit, evenPanes, pickBeside, stepFocus, toggleFull } from './split-actions.js';
import { getSplit } from './split-store.js';

interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly keys?: string;
  readonly icon: IconName;
  readonly run: () => void;
  readonly keywords?: string[];
}

const KEYWORDS = ['split', 'side by side', 'beside', 'panes', 'columns', 'two chats'];

const keysOf = (id: string): { keys?: string } => {
  const keys = shortcutKeys(id);
  return keys ? { keys } : {};
};

/** ⌘K's Window rows for chats side by side (BLG-1498): what fits where you are. */
export function splitItems(state: AppState, client: SocketClient, ui: UiStore): PaletteItem[] {
  const split = getSplit();
  const showing = splitShowing(split, state.view);
  if (!showing && !besideable(state.view)) return [];
  const open: PaletteItem = { id: 'split-open', label: showing ? 'Open another chat beside these…' : 'Open a chat beside this one…', hint: 'Chats side by side', ...keysOf('split-open'), icon: 'splitView', keywords: KEYWORDS, run: () => setTimeout(() => pickBeside(ui), 0) };
  if (!showing) return [open];
  return [
    open,
    { id: 'split-full', label: split.full ? 'Exit Full Screen' : 'Full Screen chats', hint: 'The chats fill the window', ...keysOf('split-full'), icon: split.full ? 'collapse' : 'expand', keywords: KEYWORDS, run: () => void toggleFull(client) },
    { id: 'split-next', label: 'Next pane', ...keysOf('split-next'), icon: 'forward', keywords: KEYWORDS, run: () => void stepFocus(client, 1) },
    { id: 'split-prev', label: 'Previous pane', ...keysOf('split-prev'), icon: 'back', keywords: KEYWORDS, run: () => void stepFocus(client, -1) },
    { id: 'split-even', label: 'Make the panes the same width', icon: 'columns', keywords: KEYWORDS, run: evenPanes },
    { id: 'split-close', label: 'Close this pane', ...keysOf('split-close'), icon: 'x', keywords: KEYWORDS, run: () => void closeFocused(client) },
    { id: 'split-end', label: 'Back to one chat', hint: 'The focused one', icon: 'square', keywords: KEYWORDS, run: endSplit },
  ];
}
