import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { BELUGA } from '../components/beluga-path.js';
import { IconButton, Tip } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { APP_MENU, type AppMenuRow, appearanceOf } from '../lib/app-menu-model.js';
import { useEffect, useRef, useState } from 'react';
import { inApp, windowsApp } from '../lib/boot.js';
import { useBeluga } from '../lib/beluga.js';
import { popupAppMenu, runMenuItem } from '../lib/native.js';
import { usePrefs } from '../lib/prefs.js';
import { useShortcutKeys } from '../lib/shortcuts.js';
import s from './AppMenu.module.css';

/** Whether the window shows the menu button: a browser has no menu bar, and Windows keeps its own hidden. */
export const hasAppMenuButton = (): boolean => !inApp() || windowsApp();

/**
 * The menu bar in a browser (lib/app-menu-model.ts): one button where the Mac's traffic lights
 * would be, Settings first. On Windows the app shows the beluga with three dots there instead of a
 * menu bar across the window: it opens the menu bar's own menus (src-tauri popup_app_menu). On a
 * Mac and on Linux the app has its menu bar, so there it shows nothing.
 */
export function AppMenu() {
  const { client, ui } = useBeluga();
  const actions = useActions();
  const keysOf = useShortcutKeys();
  const { appearance } = usePrefs();
  const button = useRef<HTMLButtonElement>(null);
  // Windows: the page's own copy of the menus is open (only once the app's native menu failed).
  const [own, setOwn] = useState(false);
  const ownMenu = useRef(false);
  // F10 opens the menus, as it opens a menu bar elsewhere on Windows.
  useEffect(() => {
    if (!windowsApp()) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'F10' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      button.current?.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const toItem = (r: AppMenuRow): ActionItem => {
    const picks = appearanceOf(r.id);
    const keys = r.id ? keysOf(r.id) : undefined;
    return {
      label: r.label,
      ...(r.separate ? { separate: true } : {}),
      ...(keys ? { keys } : {}),
      ...(picks ? { checked: picks === appearance } : {}),
      ...(r.submenu ? { submenu: r.submenu.map(toItem) } : {}),
      onSelect: () => (r.id ? runMenuItem(r.id, client, ui, actions) : undefined),
    };
  };
  if (windowsApp()) {
    return (
      // The app's native menu; the page's own copy once that didn't open (why is in Beluga's log).
      <ActionsDropdown items={APP_MENU.map(toItem)} align="start" open={own} onOpenChange={(o) => setOwn(o && ownMenu.current)}>
        <Tip label="Menu">
          <button
            ref={button}
            type="button"
            className={s.button}
            aria-label="Menu"
            aria-haspopup="menu"
            onClick={(e) => {
              if (ownMenu.current) return setOwn((o) => !o);
              const r = e.currentTarget.getBoundingClientRect();
              void popupAppMenu(r.left, r.bottom + 2).then((opened) => {
                if (opened) return;
                ownMenu.current = true;
                setOwn(true);
              });
            }}
          >
            <svg width="22" height="18" viewBox="56 147 912 730" aria-hidden="true">
              <path d={BELUGA} fill="currentColor" fillRule="evenodd" />
            </svg>
            <svg width="4" height="14" viewBox="0 0 4 14" aria-hidden="true" fill="currentColor">
              <circle cx="2" cy="2" r="1.4" />
              <circle cx="2" cy="7" r="1.4" />
              <circle cx="2" cy="12" r="1.4" />
            </svg>
          </button>
        </Tip>
      </ActionsDropdown>
    );
  }
  if (inApp()) return null;
  return (
    <ActionsDropdown items={APP_MENU.map(toItem)} align="start">
      <IconButton size="large" icon="gear" label="Settings and menus" />
    </ActionsDropdown>
  );
}
