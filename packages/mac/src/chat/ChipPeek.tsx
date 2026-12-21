import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { peekOf } from '../lib/terminal-selection.js';
import s from './chip-peek.module.css';

/**
 * A text chip in the message box (a terminal selection, a long paste) shows its text on hover
 * (BLG-1236): in a panel over the box that scrolls, with a huge text cut so it never draws whole.
 * You can move into the panel to scroll it or select from it.
 */

const OPEN_MS = 250;
const CLOSE_MS = 150;
const WIDTH = 520;
const MARGIN = 8;

interface Place {
  readonly left: number;
  readonly bottom: number;
}

export interface ChipPeekProps {
  readonly text: string;
  readonly label: string;
  /** Words to read (a starter prompt), wrapped in the app's font; unset: text as it is, in mono (a terminal's). */
  readonly prose?: boolean;
  /** The chip, drawn as it is; the panel opens over it. */
  readonly children: (hover: { readonly onMouseEnter: () => void; readonly onMouseLeave: () => void }) => ReactNode;
}

export function ChipPeek({ text, label, prose = false, children }: ChipPeekProps) {
  const [place, setPlace] = useState<Place | undefined>();
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const open = (): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = anchor.current?.firstElementChild?.getBoundingClientRect();
      if (!r) return;
      const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - WIDTH - MARGIN));
      setPlace({ left, bottom: window.innerHeight - r.top + 6 });
    }, place ? 0 : OPEN_MS);
  };
  const close = (): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPlace(undefined), CLOSE_MS);
  };
  const hover = { onMouseEnter: open, onMouseLeave: close };

  return (
    <span ref={anchor} className={s.anchor}>
      {children(hover)}
      {place ? createPortal(<Peek text={text} label={label} prose={prose} place={place} hover={hover} />, document.body) : null}
    </span>
  );
}

function Peek({ text, label, prose, place, hover }: { readonly text: string; readonly label: string; readonly prose: boolean; readonly place: Place; readonly hover: { readonly onMouseEnter: () => void; readonly onMouseLeave: () => void } }) {
  // Cut once per text: a huge one is never drawn whole.
  const { shown, moreLines } = useState(() => peekOf(text))[0];
  return (
    <div className={s.peek} role="tooltip" aria-label={label} style={{ left: place.left, bottom: place.bottom, maxWidth: WIDTH }} data-no-selection-bar="" {...hover}>
      <div className={s.head}>{label}</div>
      <pre className={prose ? s.prose : s.text}>{shown}</pre>
      {moreLines ? (
        <div className={s.more}>
          … {moreLines.toLocaleString('en-US')} more {moreLines === 1 ? 'line' : 'lines'}, all sent with the message
        </div>
      ) : null}
    </div>
  );
}
