import type { DesktopStatus } from '@beluga/machines/desktop/model.js';

/** The Desktop view's words and settings (BLG-1535), without React. */

export type DesktopLook = 'sharp' | 'smooth';

/**
 * Sharp: text first (Tight with near-lossless JPEG, light compression), as calls' Sharp share.
 * Smooth: motion first (more JPEG, more compression), as calls' Smooth share.
 */
export const LOOKS: Readonly<Record<DesktopLook, { readonly label: string; readonly hint: string; readonly quality: number; readonly compression: number }>> = {
  sharp: { label: 'Sharp', hint: 'Text stays crisp', quality: 9, compression: 2 },
  smooth: { label: 'Smooth', hint: 'Motion stays fluid on a slow link', quality: 5, compression: 6 },
};

/** "You control it", "Ana controls it", "Bo asked to take control". */
export function controlWords(st: Pick<DesktopStatus, 'controller' | 'asking' | 'control'>): string {
  const asking = st.asking?.by;
  if (asking) return st.control ? `${asking.name} asked to take control` : `${asking.name} is taking control…`;
  if (st.control) return 'You control it';
  return st.controller ? `${st.controller.name} controls it` : 'Nobody controls it';
}

/** What the view shows when the desktop isn't on. */
export function offWords(st: DesktopStatus | undefined, name: string): { readonly title: string; readonly detail: string; readonly setUp: boolean } {
  if (!st) return { title: `${name}’s desktop`, detail: 'Asking how it is…', setUp: false };
  const setUp = Boolean(st.missing?.length);
  if (setUp) return { title: `${name} needs a desktop`, detail: `Set Up installs ${st.missing!.join(', ')} there, the system’s own way.`, setUp };
  if (st.state === 'failed') return { title: 'The desktop stopped', detail: st.error ?? 'Start it again.', setUp };
  if (st.state === 'starting') return { title: 'Starting the desktop…', detail: 'It takes a few seconds.', setUp };
  if (st.error) return { title: `${name}’s desktop`, detail: st.error, setUp };
  return { title: `${name}’s desktop`, detail: 'Start a desktop there to watch Claude’s browser and apps, or use them yourself. It stops after 2 hours unused.', setUp };
}
