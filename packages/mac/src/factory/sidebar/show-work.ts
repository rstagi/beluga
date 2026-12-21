import { getPrefs, setPrefs } from '../../lib/prefs.js';
import { FACTORIES_SECTION, factoryFoldKey } from './factory-groups.js';

/**
 * Show a factory's work (BLG-1629): its group under Factories in the sidebar. This closes Settings,
 * shows the sidebar's chats and opens the section and the factory's group.
 */
export function showFactoryWork(ui: { patch: (p: { settings: undefined }) => void } | undefined, id: string): void {
  ui?.patch({ settings: undefined });
  const shut = new Set([FACTORIES_SECTION, factoryFoldKey(id)]);
  setPrefs({ sidebar: true, sidebarMode: 'chats', folded: getPrefs().folded.filter((k) => !shut.has(k)) });
}
