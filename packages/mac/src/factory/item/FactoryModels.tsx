import { useSyncExternalStore } from 'react';
import type { FactoryView, RunsWith } from '@beluga/shared/factory.js';
import type { PickerGroup } from '@beluga/shared/agent-picker.js';
import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { ModelList } from '../../chat/ModelList.js';
import { useApp } from '../../lib/beluga.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { AGENT_OF, type AccountGroup, accountGroups, accountWords, localRows } from './account-model.js';
import { chosenChoice, runsWithChoices } from './runs-with-model.js';
import { keepPick, readPick, subscribePick } from './runs-with-pick.js';
import s from '../../chat/picker.module.css';

/**
 * The model selector on a factory (BLG-1589): the shown agent's models under each account they'd use
 * there (Mine, the factory's own), and the factory's local models as one more entry of the rail.
 * Picking a row picks its model and its account together; a greyed group says why, with Sign In…
 * where your sign-in is what's missing.
 */

/** The account picked for new work on `factory` (kept per factory on this Mac), as a RunsWith. */
export function useFactoryAccount(factory: FactoryView | undefined): RunsWith | undefined {
  const stored = useSyncExternalStore(subscribePick, () => (factory ? readPick(factory.id) : null));
  return factory ? chosenChoice(runsWithChoices(factory), stored)?.runsWith : undefined;
}

const keyOfPick = (factory: FactoryView, stored: string | null): string | undefined => chosenChoice(runsWithChoices(factory), stored)?.key;

/** The rail's entry for its local models: a runtime id no agent has. */
export const LOCAL_RAIL = 'factory-local';

/** An agent's models under each account on the factory. */
export function FactoryAccountModels({ factory, group, onPick, onSignIn }: { readonly factory: FactoryView; readonly group: PickerGroup; readonly onPick: (value: string) => void; readonly onSignIn: () => void }) {
  const stored = useSyncExternalStore(subscribePick, () => readPick(factory.id));
  const chosen = keyOfPick(factory, stored);
  const agent = AGENT_OF[group.runtime];
  if (!agent) return <ModelList group={group} onPick={onPick} />;
  return (
    <div className={s.accounts} data-factory-accounts={factory.id}>
      {accountGroups(factory, agent).map((g) => (
        <AccountSection key={g.key} factory={factory} account={g} group={group} on={g.key === chosen} onPick={onPick} onSignIn={onSignIn} />
      ))}
    </div>
  );
}

function AccountSection({ factory, account, group, on, onPick, onSignIn }: { readonly factory: FactoryView; readonly account: AccountGroup; readonly group: PickerGroup; readonly on: boolean; readonly onPick: (value: string) => void; readonly onSignIn: () => void }) {
  const models = group.models.map((m) => ({ ...m, on: on && m.on, ...(account.why ? { why: account.why } : {}) }));
  return (
    <div className={s.section} role="group" aria-label={account.label} data-account={account.key} data-account-off={account.why ? '' : undefined}>
      <div className={s.sectionHead}>
        {account.account === 'mine' ? <MyMark /> : <Icon name="factory" size={11} />} {account.label}
        {account.why ? <span className={s.modelDesc}> · {account.why}</span> : null}
        {account.signIn ? (
          <button type="button" className={s.addLink} onClick={onSignIn}>
            Sign In…
          </button>
        ) : null}
      </div>
      {account.why ? null : <ModelList group={{ ...group, models }} onPick={(value) => (keepPick(factory.id, account.key), onPick(value))} />}
    </div>
  );
}

/** The factory's local models: one row each; picking one is the model and the account at once. */
export function FactoryLocalModels({ factory, onPicked }: { readonly factory: FactoryView; readonly onPicked: () => void }) {
  const stored = useSyncExternalStore(subscribePick, () => readPick(factory.id));
  const chosen = keyOfPick(factory, stored);
  const rows = localRows(factory);
  return (
    <div className={s.models} role="radiogroup" aria-label={`Local models on ${factory.name}`} data-factory-local={factory.id}>
      <div className={s.sectionHead}>
        <Icon name="factory" size={11} /> On {factory.name}
      </div>
      {rows.length ? (
        rows.map((r) => (
          <button key={r.key} type="button" role="radio" aria-checked={r.key === chosen} className={cx(s.model, r.key === chosen && s.modelOn)} onClick={() => (keepPick(factory.id, r.key), onPicked())}>
            <span className={s.radio}>{r.key === chosen ? <Icon name="check" size={9} /> : null}</span>
            <span className={s.modelName}>{r.label}</span>
            <span className={s.modelDesc}>Runs on {factory.name}’s own computer</span>
          </button>
        ))
      ) : (
        <div className={s.why}>{factory.name} has no local models. Its admins add them in its settings.</div>
      )}
    </div>
  );
}

/** Your avatar, as small as the selector's icons. */
function MyMark() {
  const self = useApp((st) => st.network.self);
  return self ? <PersonAvatar name={self.name || 'You'} id={self.peerId} size={12} /> : <Icon name="person" size={11} />;
}

/** The chip's small account mark: your avatar or the factory's mark, its words in the tooltip. */
export function AccountMark({ factory, runsWith }: { readonly factory: FactoryView; readonly runsWith: RunsWith | undefined }) {
  const words = accountWords(factory, runsWith);
  if (!words) return null;
  return (
    <span title={words.words} aria-label={words.words} data-account-mark={words.mine ? 'mine' : 'factory'} style={{ display: 'inline-flex' }}>
      {words.mine ? <MyMark /> : <Icon name="factory" size={11} />}
    </span>
  );
}
