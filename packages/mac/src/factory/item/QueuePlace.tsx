import { Button } from '../../components/ui.js';
import { useBeluga } from '../../lib/beluga.js';
import { queuePlaceWords } from './owner-actions.js';
import { useFactoryItem } from './use-factory-item.js';

/**
 * A waiting item on a factory says its place in the queue (BLG-1572): "3rd in line", with Open Queue,
 * from the factory's queue. Nothing anywhere else, or once it isn't waiting.
 */
export function FactoryQueuePlace() {
  const here = useFactoryItem();
  const { home } = useBeluga();
  if (!here) return null;
  const words = queuePlaceWords(here.factory.queue, here.item.item.id);
  if (!words) return null;
  const open = (): void => home.store.dispatch({ type: 'view', view: { kind: 'queue', factory: here.factory.id } });
  return (
    <span data-queue-place>
      {words}{' '}
      <Button size="small" variant="quiet" icon="rows" onClick={open}>
        Open Queue
      </Button>
    </span>
  );
}
