import type { MouseEvent } from 'react';

/**
 * Double-click on an inline code span selects the span, all of it and nothing more, so
 * `localhost:3000` copies whole: WebKit's word selection stops at the colon or runs on
 * to the rest of the line. A triple click still takes the line, a drag still selects freely.
 */
export function selectWholeOnDoubleClick(e: MouseEvent<HTMLElement>): void {
  if (e.detail !== 2) return;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(e.currentTarget);
  sel.removeAllRanges();
  sel.addRange(range);
}
