import { useState } from 'react';
import { AGENTS, type FactoryAgent, type FactoryView } from '@beluga/shared/factory.js';
import { Button, IconButton } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { Select } from '../../dialogs/settings-controls.js';
import { SignInRows } from '../join/JoinFactory.js';
import { LIMIT_PRESETS, presetOf } from './page-model.js';
import { MailboxSheet } from './mailbox.js';
import { OwnSignOut, runnerLine } from './own-sign-out.js';
import { SetupSheet } from './setup.js';
import { UpkeepSheet } from './upkeep.js';
import { useFactoryCall } from './use-factory-call.js';
import s from '../../dialogs/settings.module.css';
import p from './page.module.css';

/**
 * The sheets behind the factory page's ••• (BLG-1528): for admins, Rename, Queue Limits and Its Own
 * Sign-Ins and Models; for everyone, My Sign-Ins There.
 */

export type FactorySheet = 'rename' | 'limits' | 'runners' | 'signIns' | 'upkeep' | 'setup' | 'mailbox';

export function FactorySheets({ factory, sheet, close }: { readonly factory: FactoryView; readonly sheet: FactorySheet; readonly close: () => void }) {
  switch (sheet) {
    case 'rename':
      return <RenameSheet factory={factory} close={close} />;
    case 'limits':
      return <LimitsSheet factory={factory} close={close} />;
    case 'runners':
      return <RunnersSheet factory={factory} close={close} />;
    case 'upkeep':
      return <UpkeepSheet factory={factory} close={close} />;
    case 'setup':
      return <SetupSheet factory={factory} close={close} />;
    case 'mailbox':
      return <MailboxSheet factory={factory} close={close} />;
    case 'signIns':
      return (
        <Sheet title={`My Sign-Ins on ${factory.name}`} subtitle="Work you start there can run with your own sign-in." icon="key" close={close}>
          <SignInRows factory={factory} />
        </Sheet>
      );
  }
}

function RenameSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [name, setName] = useState(factory.name);
  const save = (): void => {
    const next = name.trim();
    if (next && next !== factory.name) void call('factory.rename', [factory.id, next]);
    close();
  };
  return (
    <Sheet
      title="Rename the Factory"
      subtitle="Every member sees the new name."
      icon="pencil"
      close={close}
      onReturn={save}
      footer={
        <>
          <span />
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Rename
          </Button>
        </>
      }
    >
      <input className={s.text} aria-label="Name" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
    </Sheet>
  );
}

function LimitsSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [limits, setLimits] = useState(factory.limits);
  const preset = presetOf(limits);
  const save = (): void => {
    void call('factory.queue.limits', [factory.id, limits]);
    close();
  };
  return (
    <Sheet
      title="How Much Runs at Once"
      subtitle={`More waits in the queue when ${factory.name} is full.`}
      icon="gauge"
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
        <div className={p.presets} role="radiogroup" aria-label="Presets">
          {LIMIT_PRESETS.map((x) => (
            <label key={x.id} className={p.preset}>
              <input type="radio" name="limits" checked={preset === x.id} onChange={() => setLimits({ running: x.running, perMember: x.perMember })} />
              <span className={p.rowText}>
                <span>{x.label}</span>
                <span className={p.dim}>{x.detail}</span>
              </span>
            </label>
          ))}
        </div>
        <label className={p.slider}>
          <span>Runs at once</span>
          <input type="range" min={1} max={16} value={limits.running} onChange={(e) => setLimits({ running: Number(e.target.value), perMember: Math.min(limits.perMember, Number(e.target.value)) })} />
          <span>{limits.running}</span>
        </label>
        <label className={p.slider}>
          <span>For each person</span>
          <input type="range" min={1} max={limits.running} value={limits.perMember} onChange={(e) => setLimits({ ...limits, perMember: Number(e.target.value) })} />
          <span>{limits.perMember}</span>
        </label>
      </div>
    </Sheet>
  );
}

const AGENT_LABELS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

function RunnersSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:11434');
  const [model, setModel] = useState('');
  const [agent, setAgent] = useState<FactoryAgent>('claude');
  const addLocal = (): void => {
    if (!endpoint.trim() || !model.trim()) return;
    void call('factory.runners.add', [factory.id, { kind: 'local', endpoint: endpoint.trim(), model: model.trim() }], `${model.trim()} runs on ${factory.name} now.`);
    setModel('');
  };
  return (
    <Sheet title={`${factory.name}’s Own Sign-Ins and Models`} subtitle="What anyone’s work there can run with, besides their own sign-in." icon="key" close={close} wide>
      <div className={p.stack}>
        <div className={p.list} role="list" aria-label="Runners">
          {factory.runners.length ? (
            factory.runners.map((r) => (
              <div key={r.id} className={p.row} role="listitem">
                <span className={p.rowText}>
                  <span className={p.rowTitle}>{r.label}</span>
                  <span className={p.dim}>{runnerLine(r)}</span>
                </span>
                {r.kind === 'subscription' ? <OwnSignOut factory={factory} runner={r} /> : <IconButton icon="x" label={`Remove ${r.label}`} onClick={() => void call('factory.runners.remove', [factory.id, r.id], `Removed ${r.label}.`)} />}
              </div>
            ))
          ) : (
            <div className={p.empty}>None yet: work there runs with each person’s own sign-in.</div>
          )}
        </div>
        <div className={p.sectionTitle}>Sign in to a subscription there</div>
        <div className={p.line}>
          <Select label="Agent" value={agent} onChange={(v) => setAgent(v as FactoryAgent)} options={AGENTS.map((a) => ({ value: a, label: AGENT_LABELS[a] }))} />
          <Button onClick={() => void call('factory.runners.add', [factory.id, { kind: 'subscription', agent }], `Sign in to ${AGENT_LABELS[agent]} on ${factory.name} to finish.`)}>Sign In There…</Button>
        </div>
        <div className={p.sectionTitle}>Add a local model on {factory.name}</div>
        <div className={p.line}>
          <input className={s.text} aria-label="Endpoint" placeholder="http://127.0.0.1:11434" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
          <input className={s.text} aria-label="Model" placeholder="qwen3-coder:30b" value={model} onChange={(e) => setModel(e.target.value)} />
          <Button disabled={!endpoint.trim() || !model.trim()} onClick={addLocal}>
            Add Endpoint
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
