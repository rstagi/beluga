import { useState } from 'react';
import { type Starter, type StarterPlace, startersFor } from '@beluga/shared/starters.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { cx } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { openStarters } from '../dialogs/StartersSettings.js';
import { ChipPeek } from './ChipPeek.js';
import s from './starter-line.module.css';

/**
 * Starter prompts in a new chat's or worktree's box (BLG-1510): one slim line over your words that
 * says what goes along with the first message. Click a prompt to leave it out of this message (or
 * put back one that is off), hover it to read it; ••• has Send None / All and Edit. Settings stays
 * as it is. No line where there are none.
 */

/** The prompts you switched from their Settings state, per box (kept while the app runs, like the box's words). */
const flipped = new Map<string, ReadonlySet<string>>();

const isOn = (starter: Starter, flips: ReadonlySet<string> | undefined): boolean => starter.on !== Boolean(flips?.has(starter.id));

/** The ids that go with this box's first message (what the daemon sends along). */
export function startersPicked(box: string, all: readonly Starter[], place: StarterPlace): string[] {
  const flips = flipped.get(box);
  return startersFor(all, place).filter((x) => isOn(x, flips)).map((x) => x.id);
}

/** Sent: the next first message here starts from Settings again. */
export function forgetStarters(box: string): void {
  flipped.delete(box);
}

export function StarterLine({ box, place, command }: { box: string; place: StarterPlace; /** A "/command" goes as it is, without them. */ command: boolean }) {
  const { ui } = useBeluga();
  const all = useApp((st) => st.prefs.starters);
  const [, redraw] = useState(0);
  const here = startersFor(all, place);
  if (!here.length) return null;
  const flips = flipped.get(box);
  const going = here.filter((x) => isOn(x, flips));
  const set = (ids: ReadonlySet<string>): void => {
    if (ids.size) flipped.set(box, ids);
    else flipped.delete(box);
    redraw((n) => n + 1);
  };
  const flip = (id: string): void => {
    const next = new Set(flipped.get(box));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    set(next);
  };
  const scope = place.project ? { kind: 'project' as const, project: place.project } : { kind: 'chats' as const };
  return (
    <div className={cx(s.line, command && s.paused)} data-starters="" aria-label="Starter prompts" title={command ? 'A command goes as it is, without starter prompts' : undefined}>
      <div className={s.chips}>
        {here.map((x) => {
          const on = isOn(x, flips);
          return (
            <ChipPeek key={x.id} text={x.body.trim()} label={on ? `${x.title} · sent with your first message · click to leave it out` : `${x.title} · left out · click to send it`} prose>
              {(hover) => (
                <button type="button" className={cx(s.chip, on ? s.on : s.off)} aria-pressed={on} aria-label={on ? `${x.title}: sent. Click to leave it out` : `${x.title}: left out. Click to send it`} onClick={() => flip(x.id)} {...hover}>
                  <span className={s.tick} aria-hidden="true">
                    {on ? <Icon name="check" size={9} /> : null}
                  </span>
                  <span className={s.name}>{x.title}</span>
                </button>
              )}
            </ChipPeek>
          );
        })}
      </div>
      <ActionsDropdown
        items={[
          ...(here.length > 1 ? [{ label: going.length ? 'Send None' : 'Send All', onSelect: () => set(new Set(here.filter((x) => x.on === (going.length > 0)).map((x) => x.id))) }] : []),
          { label: 'Edit Starter Prompts…', icon: 'pencil' as const, separate: here.length > 1, onSelect: () => openStarters((p) => ui.patch(p), { scope }) },
        ]}
      >
        <button type="button" className={s.more} aria-label="Starter prompts: more">
          <Icon name="more" size={12} />
        </button>
      </ActionsDropdown>
    </div>
  );
}
