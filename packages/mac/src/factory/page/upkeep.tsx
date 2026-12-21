import { useState } from 'react';
import { type FactoryView, UPKEEP_DEFAULTS, type Upkeep } from '@beluga/shared/factory.js';
import { Button, Dot, Tip } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { LockNote } from './lock.js';
import { MailboxAdmin } from './mailbox-admin.js';
import { useFactoryCall } from './use-factory-call.js';
import s from '../../dialogs/settings.module.css';
import p from './page.module.css';

/**
 * How a factory looks after itself (BLG-1542): its health in one line under its name, and for admins
 * the Upkeep sheet behind the page's •••: when finished work is cleaned up, where the daily backup
 * goes, how much free disk it keeps, and automatic updates. Presets first, a slider for the rest.
 */

const TONE = { ok: 'ok', warn: 'warn', bad: 'error' } as const;

/** Its health, as one line (nothing before the first check). */
export function HealthLine({ factory }: { readonly factory: FactoryView }) {
  const h = factory.health;
  if (!h) return null;
  return (
    <Tip label={h.level === 'ok' ? 'Checked every few minutes. Admins hear about a change.' : 'What waits for this, waits in the queue with why. Nothing is lost.'}>
      <span className={p.dim} data-factory-health={h.level}>
        <Dot tone={TONE[h.level]} /> {h.line}
      </span>
    </Tip>
  );
}

export const CLEANUP_PRESETS = [
  { id: 'week', label: 'After a week', days: 7 },
  { id: 'two', label: 'After two weeks', days: 14 },
  { id: 'month', label: 'After a month', days: 30 },
] as const;

export const SPEND_PRESETS = [
  { id: 'none', label: 'No limit', limit: undefined },
  { id: 'light', label: '5 a day', limit: 5 },
  { id: 'normal', label: '20 a day', limit: 20 },
  { id: 'heavy', label: '50 a day', limit: 50 },
] as const;

const withSpend = (u: Upkeep, limit: number | undefined): Upkeep => {
  const { spendPerDay: _s, ...rest } = u;
  return limit === undefined ? rest : { ...rest, spendPerDay: limit };
};

export function UpkeepSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [upkeep, setUpkeep] = useState<Upkeep>(factory.upkeep ?? UPKEEP_DEFAULTS);
  const save = (): void => {
    const folder = upkeep.backupFolder?.trim();
    const { backupFolder: _b, ...rest } = upkeep;
    void call('factory.upkeep.set', [factory.id, folder ? { ...rest, backupFolder: folder } : rest], 'Upkeep saved.');
    close();
  };
  return (
    <Sheet
      title="Upkeep"
      subtitle={`How ${factory.name} looks after itself. Work with changes not committed or not pushed is never removed.`}
      icon="wrench"
      close={close}
      footer={
        <>
          <span />
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className={p.stack}>
        <LockNote factory={factory} />
        <span className={p.sectionTitle}>Clean up finished work</span>
        <div className={p.presets} role="radiogroup" aria-label="Clean up finished work">
          {CLEANUP_PRESETS.map((x) => (
            <label key={x.id} className={p.preset}>
              <input type="radio" name="cleanup" checked={upkeep.cleanupDays === x.days} onChange={() => setUpkeep({ ...upkeep, cleanupDays: x.days })} />
              <span>{x.label}</span>
            </label>
          ))}
        </div>
        <label className={p.slider}>
          <span>Days</span>
          <input type="range" min={1} max={90} value={upkeep.cleanupDays} onChange={(e) => setUpkeep({ ...upkeep, cleanupDays: Number(e.target.value) })} />
          <span>{upkeep.cleanupDays}</span>
        </label>
        <label className={p.slider}>
          <span>Keep free on disk</span>
          <input type="range" min={1} max={200} value={upkeep.minFreeGb} onChange={(e) => setUpkeep({ ...upkeep, minFreeGb: Number(e.target.value) })} />
          <span>{upkeep.minFreeGb} GB</span>
        </label>
        <span className={p.sectionTitle}>Daily spend on its own keys, per person</span>
        <div className={p.presets} role="radiogroup" aria-label="Daily spend per person">
          {SPEND_PRESETS.map((x) => (
            <label key={x.id} className={p.preset}>
              <input type="radio" name="spend" checked={upkeep.spendPerDay === x.limit} onChange={() => setUpkeep(withSpend(upkeep, x.limit))} />
              <span>{x.label}</span>
            </label>
          ))}
        </div>
        {upkeep.spendPerDay !== undefined ? (
          <label className={p.slider}>
            <span>Each day</span>
            <input type="range" min={1} max={200} value={upkeep.spendPerDay} onChange={(e) => setUpkeep(withSpend(upkeep, Number(e.target.value)))} />
            <span>{upkeep.spendPerDay}</span>
          </label>
        ) : null}
        <span className={p.dim}>In the key’s own currency. Past it, that person’s work on the key waits until tomorrow. Subscriptions have no price, so they aren’t counted.</span>
        <span className={p.sectionTitle}>Daily backup</span>
        <input className={s.text} aria-label="Backup folder on the factory" placeholder="A folder on the factory, like /srv/backups (empty: none)" value={upkeep.backupFolder ?? ''} maxLength={400} onChange={(e) => setUpkeep({ ...upkeep, backupFolder: e.target.value })} />
        <span className={p.dim}>Members, owners, the queue and settings. Never sign-ins or tokens: on a new computer, members sign in again.</span>
        <MailboxAdmin factory={factory} />
        <label className={p.preset}>
          <input type="checkbox" checked={upkeep.autoUpdate} onChange={(e) => setUpkeep({ ...upkeep, autoUpdate: e.target.checked })} />
          <span>Update Beluga by itself, when nothing runs</span>
        </label>
      </div>
    </Sheet>
  );
}
