import { type FactoryView, lockLine } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import p from './page.module.css';

/**
 * The device lock on a factory's page and its Upkeep sheet (BLG-1583): read-only, with no button.
 * It is set only at the device by its administrator; this says what it allows, since when, and
 * what the device should fix (a file Beluga ignores, Tailscale down).
 */

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function LockNote({ factory }: { readonly factory: FactoryView }) {
  const line = lockLine(factory.lock, day);
  if (!line) return null;
  const problem = factory.lock?.problem;
  return (
    <div className={p.lockNote} data-factory-lock={factory.lock?.state}>
      <Icon name="lock" size={16} />
      <span className={p.stack}>
        <span>{line}</span>
        {problem ? (
          <span className={p.dim} data-factory-lock-problem>
            {problem}
          </span>
        ) : null}
      </span>
    </div>
  );
}
