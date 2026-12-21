import { useEffect, useState } from 'react';
import { INSTALL_LINE } from '@beluga/shared/install-line.js';
import { Button } from '../../components/ui.js';
import { Select } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { copyText } from '../../lib/copy.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import { JoinFactory } from './JoinFactory.js';
import f from './factory.module.css';

/**
 * Set Up a Factory (BLG-1527), behind Add a Computer › •••: Beluga sets one of your ssh hosts up as
 * the factory itself (BLG-1566). Do It by Hand keeps the two lines to run there (install Beluga, then
 * `beluga factory setup`), each with Copy, and the one ssh line that does both.
 */

export const FACTORY_SETUP_LINE = 'beluga factory setup';

/** Both steps over ssh, from a Terminal here (the install script links beluga into ~/.local/bin). */
export const overSsh = (host: string): string => `ssh -t ${host} '${INSTALL_LINE} && PATH="$HOME/.local/bin:$PATH" ${FACTORY_SETUP_LINE}'`;

function CopyLine({ line, label }: { readonly line: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (): void =>
    void copyText(line).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className={f.line}>
      <code className={f.code} aria-label={label}>
        {line}
      </code>
      <Button size="small" icon="copy" onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** The admin's invite machines.ssh.factorySetup answers. */
interface SetUp {
  readonly factory: string;
  readonly link: string;
  readonly code: string;
}

/** A code as people read it: BUIL-DBOX-2468. */
const spaced = (code: string): string => (code.length === 12 ? `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}` : code);

/**
 * Set It Up over SSH (BLG-1566): one of your ssh hosts, a name, and Beluga does both steps there
 * itself (machines.ssh.factorySetup), then shows the invite with Join as Admin.
 */
export function SetUpFactory({ onBack }: { readonly onBack: () => void }) {
  const { home: client } = useBeluga();
  const [hosts, setHosts] = useState<readonly string[]>([]);
  const [host, setHost] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [made, setMade] = useState<SetUp>();
  const [joining, setJoining] = useState(false);
  const [byHand, setByHand] = useState(false);

  useEffect(() => void client.call('machines.ssh.hosts').then((h) => setHosts(h as string[]), () => setHosts([])), [client]);

  const setUp = (): void => {
    const h = host.trim();
    if (!h) return;
    setBusy(true);
    setSaid(`Reaching ${h}, installing Beluga there if it needs it, and making it a factory…`);
    void client.call('machines.ssh.factorySetup', h, name.trim() || undefined).then(
      (answer) => {
        setBusy(false);
        setSaid(undefined);
        setMade(answer as SetUp);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(err instanceof Error ? err.message : String(err));
      },
    );
  };

  if (joining && made) return <JoinFactory accept={made.link} onDone={onBack} onBack={() => setJoining(false)} />;
  if (made) {
    return (
      <div className={c.add}>
        <div className={c.addTitle}>{made.factory} is a factory</div>
        <div className={c.joinHint}>Join it first: you are its admin. Then send the team an invite from its page.</div>
        <CopyLine line={made.link} label="Invite link" />
        <CopyLine line={spaced(made.code)} label="Invite code" />
        <div className={c.addRow}>
          <span className={c.grow} />
          <Button variant="primary" onClick={() => setJoining(true)}>
            Join as Admin
          </Button>
        </div>
      </div>
    );
  }
  if (byHand) return <ByHand hosts={hosts} onBack={() => setByHand(false)} />;
  return (
    <div className={c.add}>
      <div className={c.addTitle}>Set up a factory</div>
      {/* computer-wording: mac (a factory can be a Mac) */}
      <div className={c.joinHint}>An always-on computer your team works on together: a Linux server or a Mac. Beluga sets it up over SSH, with your own keys.</div>
      <div className={c.addRow}>
        {hosts.length ? <Select label="A host from your ssh config" value={hosts.includes(host) ? host : ''} placeholder="Your hosts" onChange={setHost} options={hosts.map((h) => ({ value: h, label: h }))} /> : null}
        <input className={`${s.text} ${c.codeInput}`} aria-label="user@host" placeholder="you@host" value={host} disabled={busy} onChange={(e) => setHost(e.target.value)} />
      </div>
      <div className={c.addRow}>
        <input className={s.text} aria-label="Its name" placeholder="Its name (like build-box)" value={name} maxLength={80} disabled={busy} onChange={(e) => setName(e.target.value)} />
      </div>
      {said ? <div className={c.kind}>{said}</div> : null}
      <div className={c.addRow}>
        <Button variant="quiet" disabled={busy} onClick={() => setByHand(true)}>
          Do It by Hand
        </Button>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack}>
          Back
        </Button>
        <Button variant="primary" disabled={busy || !host.trim()} onClick={setUp}>
          {busy ? 'Setting Up…' : 'Set It Up'}
        </Button>
      </div>
    </div>
  );
}

/** The two lines to run there yourself (BLG-1527), each with Copy; with a host picked, both at once over ssh. */
function ByHand({ hosts, onBack }: { readonly hosts: readonly string[]; readonly onBack: () => void }) {
  const [host, setHost] = useState('');
  return (
    <div className={c.add}>
      <div className={c.addTitle}>Set up a factory by hand</div>
      <div className={c.joinHint}>Run these on the computer the team will share, in order.</div>
      <ol className={c.howTo}>
        <li>
          Install Beluga there.
          <CopyLine line={INSTALL_LINE} label="Install Beluga" />
        </li>
        <li>
          Make it a factory. It prints a link and a code: send them to your team.
          <CopyLine line={FACTORY_SETUP_LINE} label="Make it a factory" />
        </li>
      </ol>
      {hosts.length ? (
        <>
          <div className={c.addRow}>
            <span className={c.grow}>Or both at once over SSH, from Terminal here:</span>
            <Select label="A host from your ssh config" value={host} placeholder="Your hosts" onChange={setHost} options={hosts.map((h) => ({ value: h, label: h }))} />
          </div>
          {host ? <CopyLine line={overSsh(host)} label={`Set up ${host} over SSH`} /> : null}
        </>
      ) : null}
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
