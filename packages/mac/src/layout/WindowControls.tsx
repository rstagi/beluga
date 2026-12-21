import { useEffect, useState } from 'react';
import { windowsApp } from '../lib/boot.js';
import { type WindowAction, windowControl } from '../lib/native.js';
import s from './WindowControls.module.css';

/**
 * Windows: minimize, maximize and close at the window's top right, drawn by the app, because the
 * window has no title bar of its own there (tauri.windows.conf.json). What sits under them keeps
 * clear with --window-controls-w (styles/tokens.css). A Mac has its traffic lights, Linux its own
 * title bar, and a browser its tab: there this shows nothing.
 */
export function WindowControls() {
  const shown = windowsApp();
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const read = (): void => void windowControl('is-maximized').then((m) => m !== undefined && setMax(m));
    read();
    // Once the size settles, not on every frame of a drag.
    let wait: ReturnType<typeof setTimeout> | undefined;
    const settle = (): void => {
      clearTimeout(wait);
      wait = setTimeout(read, 150);
    };
    window.addEventListener('resize', settle);
    return () => {
      clearTimeout(wait);
      window.removeEventListener('resize', settle);
    };
  }, [shown]);
  if (!shown) return null;
  // A failure is logged by windowControl (and by the app, in Beluga's log), never swallowed.
  const run = (act: WindowAction) => (): void => void windowControl(act).then((m) => m !== undefined && setMax(m));
  return (
    // A press here is not an outside click for an open menu or dialog: Minimize keeps it as it was.
    <div className={s.controls} onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" className={s.button} aria-label="Minimize" onClick={run('minimize')}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5h10" />
        </svg>
      </button>
      <button type="button" className={s.button} aria-label={max ? 'Restore' : 'Maximize'} onClick={run('toggle-maximize')}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          {max ? <path d="M2.5 2.5v-2h7v7h-2M0.5 2.5h7v7h-7z" /> : <path d="M0.5 0.5h9v9h-9z" />}
        </svg>
      </button>
      <button type="button" className={`${s.button} ${s.close}`} aria-label="Close" onClick={run('close')}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 0l10 10M10 0L0 10" />
        </svg>
      </button>
    </div>
  );
}
