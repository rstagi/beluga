import { type KeyboardEvent, useEffect, useState } from 'react';
import type { ComputerOffer } from '@beluga/machines/enroll.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { NearbyView } from '@beluga/machines/nearby.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Button, IconButton } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import { everyWhileShown } from '../lib/window-active.js';
import { addingHere } from './adding-here.js';
import { ShowCode } from './AddDeviceCode.js';
import { AddOverSsh } from './AddDeviceSsh.js';
import { JoinFactory } from '../factory/join/JoinFactory.js';
import { SetUpFactory } from '../factory/join/SetUpFactory.js';
import s from '../dialogs/settings.module.css';
import c from './machines.module.css';

/**
 * Add a Computer (BLG-1404): plain steps first. Install Beluga on the other Mac or PC and click I Already
 * Use Beluga there; on the same Wi-Fi it is listed here by itself, else its code is typed here, or this
 * app shows a code typed there. Every way ends the same: the four pictures, Allow there, Join here.
 * Over SSH and a server without the app sit behind •••.
 */

export const DOWNLOAD_URL = 'https://github.com/beluga-labs/beluga/releases/latest';
const NEARBY_MS = 3_000;

export type AddStage =
  | { readonly at: 'guide' }
  | { readonly at: 'show' }
  | { readonly at: 'ssh' }
  | { readonly at: 'server' }
  /** A factory (BLG-1527): join one with its link or code, or set one up. */
  | { readonly at: 'factory-join' }
  | { readonly at: 'factory-setup' }
  /** Found nearby: pick the pictures it shows out of three sets. */
  | { readonly at: 'pick'; readonly offer: ComputerOffer }
  /** Its code typed here, this app's code typed there, or over SSH: check its pictures. */
  | { readonly at: 'check'; readonly offer: ComputerOffer; readonly ssh?: boolean }
  | { readonly at: 'finishing'; readonly name: string };

export const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');
const kindWord = (p: NearbyView['platform']): string => (p === 'macos' ? 'Mac' : p === 'windows' ? 'PC' : 'Linux computer');

export function AddDevice({ onAdded, onClose }: { readonly onAdded: (name: string, added?: MachineView) => void; readonly onClose: () => void }) {
  const { client } = useBeluga();
  const [stage, setStage] = useState<AddStage>({ at: 'guide' });
  const [said, setSaid] = useState<string>();

  useEffect(() => addingHere.enter(), []);

  const cancel = (): void => void client.call('machines.join.cancel').catch(() => undefined);
  const back = (problem?: string): void => {
    cancel();
    setSaid(problem);
    setStage({ at: 'guide' });
  };
  const join = (name: string): void => {
    setStage({ at: 'finishing', name });
    void client.call('machines.join.approve').then(
      (added) => onAdded((added as MachineView).name ?? name, added as MachineView),
      (err: unknown) => back(words(err)),
    );
  };

  switch (stage.at) {
    case 'show':
      return <ShowCode onOffer={(offer) => setStage({ at: 'check', offer })} onBack={() => setStage({ at: 'guide' })} />;
    case 'ssh':
      return <AddOverSsh onOffer={(offer) => setStage({ at: 'check', offer, ssh: true })} onBack={() => setStage({ at: 'guide' })} />;
    case 'server':
      return <ServerHelp onBack={() => setStage({ at: 'guide' })} />;
    case 'factory-join':
      return <JoinFactory onDone={onClose} onBack={() => setStage({ at: 'guide' })} />;
    case 'factory-setup':
      return <SetUpFactory onBack={() => setStage({ at: 'guide' })} />;
    case 'finishing':
      return (
        <div className={c.add}>
          <div className={c.addTitle}>Adding {stage.name}…</div>
          <div className={c.joinHint}>If {stage.name} asks, click Allow there to finish.</div>
          <div className={c.addRow}>
            <span className={c.grow} />
            <Button variant="quiet" onClick={() => back()}>
              Cancel
            </Button>
          </div>
        </div>
      );
    case 'pick': {
      const { offer } = stage;
      const choose = (pictures: string): void => (pictures === offer.fingerprint ? join(offer.name) : back(`Those aren’t the pictures ${offer.name} shows, so it wasn’t added.`));
      return (
        <div className={c.add}>
          <div className={c.addTitle}>Which pictures does {offer.name} show?</div>
          <div className={c.joinHint}>Look at {offer.name}’s screen, and pick the same four pictures.</div>
          <div className={c.choices}>
            {(offer.choices ?? [offer.fingerprint]).map((pictures) => (
              <button key={pictures} type="button" className={c.choice} aria-label={`Fingerprint ${pictures}`} onClick={() => choose(pictures)}>
                {pictures}
              </button>
            ))}
          </div>
          <div className={c.addRow}>
            <span className={c.grow} />
            <Button variant="quiet" onClick={() => back()}>
              Cancel
            </Button>
          </div>
        </div>
      );
    }
    case 'check': {
      const { offer } = stage;
      return (
        <div className={c.add}>
          <div className={c.addTitle}>Add {offer.name}?</div>
          <div className={c.joinHint}>{stage.ssh ? `${offer.name} printed these same four pictures over SSH.` : `Check that ${offer.name} shows these same four pictures.`}</div>
          <div className={c.pictures} aria-label={`Fingerprint ${offer.fingerprint}`}>
            {offer.fingerprint}
          </div>
          <div className={c.addRow}>
            <span className={c.grow} />
            <Button variant="quiet" onClick={() => back()}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => join(offer.name)}>
              Join
            </Button>
          </div>
        </div>
      );
    }
    case 'guide':
      return <Guide said={said} onClose={onClose} onStage={(next) => (setSaid(undefined), setStage(next))} onProblem={setSaid} />;
  }
}

/** The steps, the devices nearby, and a box for the code the other device shows. */
function Guide({ said, onClose, onStage, onProblem }: { readonly said?: string; readonly onClose: () => void; readonly onStage: (s: AddStage) => void; readonly onProblem: (p: string) => void }) {
  const { client } = useBeluga();
  const [nearby, setNearby] = useState<readonly NearbyView[]>([]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string>();

  useEffect(
    () =>
      everyWhileShown(() => {
        void client.call('machines.nearby.list').then((list) => setNearby(list as NearbyView[]), () => undefined);
      }, NEARBY_MS),
    [client],
  );

  const add = (how: 'nearby' | 'code', what: string, label: string): void => {
    setBusy(label);
    void client.call(how === 'nearby' ? 'machines.nearby.add' : 'machines.join.start', what).then(
      (o) => {
        const offer = o as ComputerOffer;
        onStage(how === 'nearby' ? { at: 'pick', offer } : { at: 'check', offer });
      },
      (err: unknown) => {
        setBusy(undefined);
        onProblem(words(err));
      },
    );
  };
  const typedCode = (): void => {
    const what = typed.trim();
    if (what) add('code', what, 'code');
  };
  const enter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') typedCode();
  };

  return (
    <div className={c.add}>
      <div className={c.addHead}>
        <div className={c.addTitle}>Add your other Mac or PC</div>
        <ActionsDropdown
          items={[
            { label: 'Add Over SSH…', icon: 'terminal', onSelect: () => onStage({ at: 'ssh' }) },
            { label: 'A Server Without the App…', icon: 'server', onSelect: () => onStage({ at: 'server' }) },
            { label: 'Join a Factory…', icon: 'factory', separate: true, onSelect: () => onStage({ at: 'factory-join' }) },
            { label: 'Set Up a Factory…', icon: 'factory', onSelect: () => onStage({ at: 'factory-setup' }) },
          ]}
        >
          <IconButton icon="more" label="More ways to add a computer" />
        </ActionsDropdown>
      </div>
      <ol className={c.howTo}>
        <li>
          Install Beluga on it.{' '}
          <button type="button" className={c.textLink} onClick={() => void openExternal(DOWNLOAD_URL)}>
            Get Beluga
          </button>
        </li>
        <li>
          Open Beluga there and click <b>I Already Use Beluga</b> (already signed in there? Sign out in its Settings › Account first).
        </li>
        <li>On the same Wi-Fi, it shows up below. Otherwise, type the code it shows.</li>
      </ol>
      {nearby.length ? (
        <div className={c.nearby}>
          {nearby.map((n) => (
            <div key={n.id} className={c.nearbyRow}>
              <span className={c.grow}>
                {n.name} <span className={c.kind}>{kindWord(n.platform)} on this network</span>
              </span>
              <Button variant="primary" disabled={busy !== undefined} onClick={() => add('nearby', n.id, n.id)}>
                {busy === n.id ? 'Adding…' : 'Add…'}
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <div className={c.kind}>Looking for your other devices on this network…</div>
      )}
      <div className={c.addRow}>
        <input className={`${s.text} ${c.codeInput}`} aria-label="The code your other device shows" placeholder="K7QM-4XPA-R2TD" value={typed} disabled={busy !== undefined} onChange={(e) => setTyped(e.target.value)} onKeyDown={enter} />
        <Button variant="primary" disabled={busy !== undefined || !typed.trim()} onClick={typedCode}>
          {busy === 'code' ? 'Looking…' : 'Add'}
        </Button>
      </div>
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      <div className={c.addRow}>
        <Button variant="quiet" icon="key" onClick={() => onStage({ at: 'show' })}>
          Show a Code Here Instead
        </Button>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** A server or computer without the app: Beluga's command there prints a code for the box on the first screen. */
function ServerHelp({ onBack }: { readonly onBack: () => void }) {
  return (
    <div className={c.add}>
      <div className={c.addTitle}>A server without the app</div>
      <ol className={c.howTo}>
        <li>
          Install Beluga there (the <b>Beluga on a server</b> guide shows how).
        </li>
        <li>
          Run <code>beluga pair --computer</code>. It prints a code.
        </li>
        <li>Type that code on the first screen of Add a Computer, and click Add.</li>
      </ol>
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
