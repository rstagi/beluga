import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { isolationLine, boxWords } from './mailbox-words.js';
import { useFactoryCall } from './use-factory-call.js';
import p from './page.module.css';

/**
 * The mailbox for members' outside friends, for admins (BLG-1577), on the Upkeep sheet: the switch
 * for everyone, New Address (every outside friend cut off at once), one total for all the sealed
 * mail there (never per member), and a line when the drop is kept apart less strongly.
 */
export function MailboxAdmin({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const drop = factory.drop;
  const [sure, setSure] = useState(false);
  const weaker = isolationLine(drop);
  return (
    <div className={p.stack}>
      <span className={p.sectionTitle}>Mailbox for outside friends</span>
      <label className={p.preset}>
        <input type="checkbox" checked={drop?.on === true} disabled={drop?.held !== undefined} onChange={(e) => void call('factory.drop.set', [factory.id, e.target.checked], e.target.checked ? 'Members can keep a mailbox for outside friends.' : 'The mailbox for outside friends is off.')} />
        <span>Let Members Keep a Mailbox for Outside Friends</span>
      </label>
      {drop?.held ? (
        <span className={p.dim} data-drop-held>
          {drop.held}
        </span>
      ) : null}
      <span className={p.dim} data-drop-total>
        Waiting there for all members: {boxWords(factory.mail)}
      </span>
      {weaker ? <span className={p.dim} data-drop-isolation="process">{weaker}</span> : null}
      {drop?.on ? (
        sure ? (
          <div className={p.row}>
            <span className={p.dim}>Every outside friend is cut off until members share the new address.</span>
            <Button size="small" onClick={() => setSure(false)}>
              Keep It
            </Button>
            <Button size="small" variant="primary" onClick={() => void call('factory.drop.newAddress', [factory.id], 'The mailbox has a new address.').then(() => setSure(false))}>
              New Address
            </Button>
          </div>
        ) : (
          <Button size="small" onClick={() => setSure(true)}>
            New Address…
          </Button>
        )
      ) : null}
    </div>
  );
}
