import { type KeyboardEvent, useEffect, useState } from 'react';
import type { ComputerOffer } from '@beluga/machines/enroll.js';
import { Button } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { Select } from '../dialogs/settings-controls.js';
import s from '../dialogs/settings.module.css';
import c from './machines.module.css';

/**
 * Add a Computer › ••• › Add Over SSH (BLG-781, behind ••• since BLG-1404): a host from your ssh config, or
 * you@host. Beluga is put on and started there when it needs it, with your own ssh and keys.
 */
export function AddOverSsh({ onOffer, onBack }: { readonly onOffer: (offer: ComputerOffer) => void; readonly onBack: () => void }) {
  const { client } = useBeluga();
  const [hosts, setHosts] = useState<readonly string[]>([]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();

  useEffect(() => void client.call('machines.ssh.hosts').then((h) => setHosts(h as string[]), () => setHosts([])), [client]);

  const find = (): void => {
    const host = typed.trim();
    if (!host) return;
    setBusy(true);
    setSaid(`Reaching ${host} over SSH (Beluga is put on and started there if it needs it)…`);
    void client.call('machines.ssh.pair', host).then(
      (o) => onOffer(o as ComputerOffer),
      (err: unknown) => {
        setBusy(false);
        setSaid(err instanceof Error ? err.message : String(err));
      },
    );
  };
  const enter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') find();
  };
  const back = (): void => {
    if (busy) void client.call('machines.join.cancel').catch(() => undefined);
    onBack();
  };

  return (
    <div className={c.add}>
      <div className={c.addTitle}>Add over SSH</div>
      <div className={c.addRow}>
        {hosts.length ? <Select label="A host from your ssh config" value={hosts.includes(typed) ? typed : ''} placeholder="Your hosts" onChange={(v) => setTyped(v)} options={hosts.map((h) => ({ value: h, label: h }))} /> : null}
        <input className={`${s.text} ${c.codeInput}`} aria-label="user@host" placeholder="you@host" value={typed} disabled={busy} onChange={(e) => setTyped(e.target.value)} onKeyDown={enter} autoFocus />
      </div>
      {said ? <div className={c.kind}>{said}</div> : null}
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={back}>
          Back
        </Button>
        <Button variant="primary" disabled={busy || !typed.trim()} onClick={find}>
          {busy ? 'Reaching…' : 'Add'}
        </Button>
      </div>
    </div>
  );
}
