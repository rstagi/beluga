import { useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { nameIn, useFactoryCall } from '../page/use-factory-call.js';
import { useFactoryItem } from './use-factory-item.js';
import c from '../../machines/machines.module.css';

/**
 * Someone else's Claimed item on a factory (BLG-1529): watch-only, as work another device asked for
 * is (machines/AskedBy.tsx). One line in the box's place, <name> is working on this, and Knock: its
 * owner gets Allow or Not Now.
 */

/** Whether this page's box is watch-only: another member's item you may not work on. */
export function useFactoryWatchOnly(): boolean {
  const here = useFactoryItem();
  return Boolean(here && !here.mayWork);
}

export function FactoryWatchStrip() {
  const here = useFactoryItem();
  const call = useFactoryCall();
  const [knocked, setKnocked] = useState(false);
  if (!here) return null;
  const { factory, item } = here;
  const owner = nameIn(factory, item.owned.owner);
  const knock = (): void => {
    setKnocked(true);
    void call('factory.knock', [factory.id, item.item], `Asked ${owner} to let you in.`).then((ok) => (ok === undefined ? setKnocked(false) : undefined));
  };
  return (
    <div className={c.askedStrip} role="status" aria-label={`${owner} is working on this`}>
      <Icon name="eye" size={16} />
      <span className={c.askedWords}>
        <span className={c.askedTitle}>{owner} is working on this</span>
        <span className={c.askedSub}>{knocked ? `You knocked. ${owner} gets Allow or Not Now.` : 'You can watch it here. Knock to ask to work on it too.'}</span>
      </span>
      <Button variant="primary" icon="hand" onClick={knock} disabled={knocked}>
        {knocked ? 'Knocked' : 'Knock'}
      </Button>
    </div>
  );
}
