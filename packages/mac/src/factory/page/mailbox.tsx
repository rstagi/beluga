import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { isolationLine, boxWords } from './mailbox-words.js';
import { useFactoryCall } from './use-factory-call.js';
import p from './page.module.css';

/**
 * Your mailbox at the factory for outside friends (BLG-1577), behind the factory page's •••: your own
 * switch, Keep My Messages on <factory> While I'm Offline (off by default), your box's use (only
 * yours), and a line when the drop is kept apart less strongly. Turning it off: your Beluga takes
 * what's in the box first, then the factory deletes it.
 */
export function MailboxSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const drop = factory.drop;
  const [busy, setBusy] = useState(false);
  const set = (on: boolean): void => {
    setBusy(true);
    void call('factory.drop.mine', [factory.id, on], on ? `Your messages wait on ${factory.name} while you’re offline.` : 'Took what was there, and deleted your box.').finally(() => setBusy(false));
  };
  const weaker = isolationLine(drop);
  return (
    <Sheet title="Mailbox for Outside Friends" subtitle={`Friends who aren’t members of ${factory.name} can leave you messages there while you’re offline.`} icon="inbox" close={close}>
      <div className={p.stack}>
        {!drop?.on ? (
          <div className={p.dim}>{factory.name}’s admins haven’t turned this on.</div>
        ) : (
          <>
            <label className={p.preset}>
              <input type="checkbox" checked={drop.mine} disabled={busy} onChange={(e) => set(e.target.checked)} aria-label={`Keep My Messages on ${factory.name} While I’m Offline`} />
              <span className={p.rowText}>
                <span>Keep My Messages on {factory.name} While I’m Offline</span>
                <span className={p.dim}>They are sealed for you: {factory.name} and its admins can’t read them. Off takes what’s there first, then deletes your box.</span>
              </span>
            </label>
            {drop.mine ? <div className={p.dim} data-drop-use="mine">Your box: {boxWords(drop.use)}</div> : null}
          </>
        )}
        {weaker ? <div className={p.dim} data-drop-isolation="process">{weaker}</div> : null}
      </div>
    </Sheet>
  );
}
