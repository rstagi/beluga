import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { PersonAvatar } from '../../network/Avatars.js';
import c from '../../machines/machines.module.css';
import { type FactoryMark, ME, accessTip } from './sidebar-model.js';

/**
 * A factory row's small marks (BLG-1587), never words: the factory's mark where a computer's sits,
 * someone else's avatar at the row's start, and one icon for Claimed (a hand) or Private (a lock),
 * the word in its tooltip.
 */

/** Where the computer's mark sits: the factory's. */
export function FactoryChip({ mark, offline }: { readonly mark: Pick<FactoryMark, 'factoryName'>; readonly offline?: boolean }) {
  return (
    <span className={cx(c.rowTag, offline && c.rowTagOff)} title={`On ${mark.factoryName}, your team’s factory`} data-factory-chip={mark.factoryName}>
      <Icon name="factory" size={13} />
    </span>
  );
}

/** Claimed or Private: one icon; open: nothing (it takes no room). */
export function AccessMark({ mark }: { readonly mark: Pick<FactoryMark, 'access' | 'owner'> }) {
  const tip = accessTip(mark);
  if (!tip) return null;
  return (
    <span className={c.rowTag} title={tip} aria-label={mark.access === 'claimed' ? 'Claimed' : 'Private'} data-access={mark.access}>
      <Icon name={mark.access === 'claimed' ? 'hand' : 'lock'} size={12} />
    </span>
  );
}

/** The row's start for someone else's item: their avatar. Yours keeps the row's own icon. */
export function OwnerLead({ mark }: { readonly mark: FactoryMark }) {
  if (mark.person === ME) return null;
  return (
    <span title={`${mark.owner}’s`} data-owner={mark.owner}>
      <PersonAvatar name={mark.owner} id={mark.ownerId ?? mark.person} size={14} />
    </span>
  );
}
