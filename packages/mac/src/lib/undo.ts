import { useEffect } from 'react';
import { primaryKey } from './shortcuts-model.js';

/**
 * Undo without asking first: something you did that's easy to take back can be taken back
 * with ⌘Z for a few seconds. Nothing pops up (no toasts in the app).
 */
interface Undoable {
  readonly id: number;
  readonly undo: () => void;
}

const UNDO_MS = 6000;
let current: Undoable | undefined;
let nextId = 1;

/** `text` says what was done; kept so callers read the same, though nothing shows it now. */
export function showUndo(_text: string, undo: () => void): void {
  const id = nextId++;
  current = { id, undo };
  setTimeout(() => {
    if (current?.id === id) current = undefined;
  }, UNDO_MS);
}

const editing = (el: Element | null): boolean => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable);

/** ⌘Z takes back the last undoable action while it is still fresh. */
export function UndoKeys(): null {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!current || !primaryKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || editing(document.activeElement)) return;
      e.preventDefault();
      const { undo } = current;
      current = undefined;
      undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
