import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { useFactories } from './factories.js';
import { factoryIdOfLink, factoryInviteIn } from './factory-words.js';
import { openFactoryJoin } from './join-sheet.js';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * A friend's invite to a factory, under their message (BLG-1527): one of the two quiet ways in for a
 * Beluga in no factory. Join… opens the Join sheet with the link filled in. Nothing without a link.
 */
export function FactoryInviteCard({ text }: { readonly text: string }) {
  const link = factoryInviteIn(text);
  if (!link) return null;
  return <Card link={link} />;
}

function Card({ link }: { readonly link: string }) {
  const id = factoryIdOfLink(link);
  const inIt = useFactories().find((x) => x.id === id);
  return (
    <div className={f.card} data-factory-invite="">
      <span className={f.mark}>
        <Icon name="factory" size={18} />
      </span>
      <span className={f.text}>
        <span className={f.name}>{inIt ? `You’re in ${inIt.name}` : 'An invite to a factory'}</span>
        <span className={c.kind}>A computer the team works on together.</span>
      </span>
      {inIt ? null : (
        <Button variant="primary" size="small" onClick={() => openFactoryJoin({ accept: link })}>
          Join…
        </Button>
      )}
    </div>
  );
}
