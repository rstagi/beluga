import type { AppState } from '@beluga/core/store.js';

/**
 * Your name, from one place for every screen (BLG-1469): the one you chose, as friends on the
 * network see it. The room's name for you comes second only: a room makes names unique ("Theo-2"
 * while an old connection of yours is still there), and that must never become your own.
 */
export function ownNameOf(state: Pick<AppState, 'network' | 'self'>): string {
  return state.network.self?.name || state.self?.name || '';
}

/**
 * What a name field should save: only what you typed (`draft`; undefined while untouched), tidied,
 * and only when it's not your name already. A field that was never edited saves nothing, so a value
 * it was filled with before your name arrived (the room's) can't overwrite the one you chose.
 */
export function nameToSave(draft: string | undefined, current: string): string | undefined {
  const next = draft?.trim();
  return next && next !== current ? next : undefined;
}
