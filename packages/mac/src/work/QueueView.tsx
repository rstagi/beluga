import { useFactories } from '../factory/join/factories.js';
import { QueueTab } from '../factory/page/QueueTab.js';
import { youIn } from '../factory/page/page-model.js';
import { useApp } from '../lib/beluga.js';
import { Select } from '../dialogs/settings-controls.js';
import { useActions } from '../lib/actions.js';
import { WorkFrame } from './WorkNav.js';
import p from '../factory/page/page.module.css';

/**
 * Work › Queue (BLG-1588): what runs now and what waits on a factory you're in, with why, inside Work.
 * Its owner or an admin moves or cancels an item behind •••. With several factories, one is picked.
 */
export function QueueView({ factory: id }: { readonly factory?: string | undefined }) {
  const factories = useFactories();
  const actions = useActions();
  const factory = factories.find((f) => f.id === id) ?? factories[0];
  const self = useApp((st) => st.network.self?.peerId);
  const you = factory ? youIn(factory, self) : undefined;
  return (
    <WorkFrame page="queue">
      <div className={p.page} data-factory-queue={factory?.id}>
        <div className={p.inner}>
          {factories.length > 1 && factory ? (
            <div className={p.bar}>
              <Select label="Factory" value={factory.id} onChange={(v) => actions.run({ type: 'view', view: { kind: 'queue', factory: v } })} options={factories.map((f) => ({ value: f.id, label: f.name }))} />
            </div>
          ) : null}
          {factory ? <QueueTab factory={factory} you={you} /> : <div className={p.empty}>You aren’t in a factory.</div>}
        </div>
      </div>
    </WorkFrame>
  );
}
