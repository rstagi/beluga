import { useState } from 'react';
import type { SentStarter } from '@beluga/shared/starters.js';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { Markdown } from './Markdown.js';
import s from './sent-starters.module.css';

/**
 * The starter prompts that went with a first message (BLG-1510), inside its bubble under your
 * words, as attachments do: one small chip per prompt. A chip opens that prompt's text in place.
 */
export function SentStarters({ starters }: { starters: readonly SentStarter[] }) {
  const [open, setOpen] = useState<number | undefined>();
  if (!starters.length) return null;
  const shown = open === undefined ? undefined : starters[open];
  return (
    <div className={s.wrap}>
      <div className={s.chips}>
        {starters.map((x, i) => (
          <button
            key={`${i}-${x.title}`}
            type="button"
            className={cx(s.chip, open === i && s.chipOpen)}
            aria-expanded={open === i}
            title={open === i ? 'Hide' : 'Starter prompt sent with this message'}
            onClick={() => setOpen(open === i ? undefined : i)}
          >
            <span className={s.tile} aria-hidden="true">
              <Icon name="fileText" size={10} />
            </span>
            <span className={s.name}>{x.title}</span>
          </button>
        ))}
      </div>
      {shown ? (
        <div className={s.card} key={open}>
          <div className={s.cardHead}>
            <Icon name="fileText" size={11} />
            {shown.title}
          </div>
          <div className={s.cardBody}>
            <Markdown text={shown.body} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
