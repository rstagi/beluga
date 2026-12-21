import { type KeyboardEvent, useState } from 'react';
import { type FactoryAgent, type FactoryView, joinTailnet, joinTailnetLine, normalizeJoin } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import type { IconName } from '../../components/Icon.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useBeluga } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { AvatarStack } from '../../network/Avatars.js';
import { refreshFactories, useFactories } from './factories.js';
import { factoryLine, roleWord } from './factory-words.js';
import { closeFactoryJoin, useFactoryJoin } from './join-sheet.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';
import f from './factory.module.css';

/**
 * Join a Factory (BLG-1527): paste the link or type the code a teammate sent, Join, and then Sign In
 * There: work you start on the factory runs with your own Claude, Codex or OpenCode sign-in there.
 * Drawn as a sheet (a link, an invite card) and inside Settings › Your Computers › Add a Computer.
 */

const AGENT_ROWS: ReadonlyArray<{ readonly agent: FactoryAgent; readonly label: string; readonly icon: IconName }> = [
  { agent: 'claude', label: 'Claude', icon: 'claudeCode' },
  { agent: 'codex', label: 'Codex', icon: 'codex' },
  { agent: 'opencode', label: 'OpenCode', icon: 'opencode' },
];

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

type JoinAnswer = { readonly ok: true; readonly factory: FactoryView } | { readonly ok: false; readonly error: string };

/** The sheet, while one is asked for (mounted once, beside the other sheets). */
export function FactoryJoinSheet() {
  const ask = useFactoryJoin();
  if (!ask) return null;
  return (
    <Sheet title="Join a Factory" subtitle="A computer your team works on together." icon="factory" close={closeFactoryJoin}>
      <JoinFactory {...(ask.accept ? { accept: ask.accept } : {})} onDone={closeFactoryJoin} />
    </Sheet>
  );
}

/** Paste or type, Join, then Sign In There. */
export function JoinFactory({ accept, onDone, onBack }: { readonly accept?: string; readonly onDone: () => void; readonly onBack?: () => void }) {
  const { home: client } = useBeluga();
  const [typed, setTyped] = useState(accept ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [joinedId, setJoinedId] = useState<string>();
  const joined = useFactories().find((x) => x.id === joinedId);

  const join = (): void => {
    const what = normalizeJoin(typed);
    if (!what) return setSaid('That isn’t a factory link or code. A code is 12 letters and digits, like BUIL-DBOX-2468.');
    setBusy(true);
    setSaid(undefined);
    void client.call('factory.join', 'link' in what ? what.link : what.code).then(
      async (answer) => {
        const a = answer as JoinAnswer;
        if (!a.ok) {
          setBusy(false);
          return setSaid(a.error);
        }
        await refreshFactories(client);
        setJoinedId(a.factory.id);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };
  const enter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && typed.trim()) join();
  };

  if (joined) return <SignInThere factory={joined} onDone={onDone} />;
  return (
    <div className={c.add}>
      <div className={c.addTitle}>Join a factory</div>
      <div className={c.joinHint}>Paste the link a teammate sent, or type its code. You see the team’s chats, plans and queue there, and your work can run on it.</div>
      <div className={c.addRow}>
        <input
          className={`${s.text} ${c.codeInput}`}
          aria-label="The factory’s link or code"
          placeholder="beluga://factory#… or BUIL-DBOX-2468"
          value={typed}
          disabled={busy}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={enter}
          autoFocus
        />
      </div>
      {joinTailnet(typed) ? (
        <div className={c.joinHint} data-join-tailnet>
          {joinTailnetLine(joinTailnet(typed)!)}
        </div>
      ) : null}
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack ?? onDone}>
          {onBack ? 'Back' : 'Cancel'}
        </Button>
        <Button variant="primary" disabled={busy || !typed.trim()} onClick={join}>
          {busy ? 'Joining…' : 'Join'}
        </Button>
      </div>
    </div>
  );
}

/** Joined: who's there, and your own sign-ins on the factory. */
function SignInThere({ factory, onDone }: { readonly factory: FactoryView; readonly onDone: () => void }) {
  return (
    <div className={c.add}>
      <div className={f.joined}>
        <span className={f.mark}>
          <Icon name="factory" size={18} />
        </span>
        <span className={f.text}>
          <span className={f.name}>You’re in {factory.name}</span>
          <span className={c.kind}>
            {roleWord(factory.you.role)} · {factoryLine(factory)}
          </span>
        </span>
        <AvatarStack people={factory.members} size={22} />
      </div>
      <div className={c.addTitle}>Sign In There</div>
      <div className={c.joinHint}>Work you start on {factory.name} runs with your own sign-in there. Its own subscription or a local model can run it too.</div>
      <SignInRows factory={factory} />
      <div className={c.addRow}>
        <span className={c.grow} />
        <Button variant="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** Your sign-ins on a factory: Claude, Codex and OpenCode, each signed in or with Sign In…. */
export function SignInRows({ factory }: { readonly factory: FactoryView }) {
  return (
    <div className={f.signIns}>
      {AGENT_ROWS.map((row) => (
        <SignInRow key={row.agent} factory={factory} {...row} />
      ))}
    </div>
  );
}

/** One agent: signed in there (with Sign Out…), or Sign In… (a page opens; paste the code it gives). */
function SignInRow({ factory, agent, label, icon }: { readonly factory: FactoryView; readonly agent: FactoryAgent; readonly label: string; readonly icon: IconName }) {
  const { home: client } = useBeluga();
  const [pasting, setPasting] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [signingOut, setSigningOut] = useState(false);
  const signedIn = factory.you.signIns.includes(agent);

  const settle = (p: Promise<unknown>, after?: (v: unknown) => void): void => {
    setBusy(true);
    setSaid(undefined);
    void p.then(
      async (v) => {
        after?.(v);
        await refreshFactories(client);
        setBusy(false);
      },
      (err: unknown) => {
        setBusy(false);
        setSaid(words(err));
      },
    );
  };
  const start = (): void =>
    settle(client.call('factory.signIn.start', factory.id, agent), (v) => {
      const link = (v as { link?: unknown; url?: unknown } | undefined)?.link ?? (v as { url?: unknown } | undefined)?.url;
      if (typeof link === 'string') {
        void openExternal(link);
        setPasting(true);
      }
    });
  const paste = (): void =>
    settle(client.call('factory.signIn.paste', factory.id, agent, code.trim()), () => {
      setPasting(false);
      setCode('');
    });
  const signOut = (): void => {
    setSigningOut(false);
    settle(client.call('factory.signIn.remove', factory.id, agent));
  };

  return (
    <div className={f.signIn}>
      <div className={c.addRow}>
        <Icon name={icon} size={16} />
        <span className={c.grow}>{label}</span>
        {signedIn ? (
          <>
            <span className={c.kind}>Signed in there</span>
            <Button size="small" disabled={busy} onClick={() => setSigningOut(true)}>
              {busy ? 'Signing Out…' : 'Sign Out…'}
            </Button>
          </>
        ) : (
          <Button size="small" disabled={busy} onClick={start}>
            {busy && !pasting ? 'Opening…' : 'Sign In…'}
          </Button>
        )}
      </div>
      {pasting && !signedIn ? (
        <div className={c.addRow}>
          <input className={`${s.text} ${c.codeInput}`} aria-label={`The code ${label} gave`} placeholder="Paste the code the page gives" value={code} disabled={busy} onChange={(e) => setCode(e.target.value)} />
          <Button size="small" variant="primary" disabled={busy || !code.trim()} onClick={paste}>
            Sign In
          </Button>
        </div>
      ) : null}
      {said ? (
        <div className={c.joinHint} role="alert">
          {said}
        </div>
      ) : null}
      {signingOut ? (
        <Alert
          title={`Sign out of ${label} on ${factory.name}?`}
          message={`Your ${label} sign-in is deleted from ${factory.name}. Work there that runs with it waits until you sign in again or pick another account.`}
          tone="danger"
          confirm={{ label: 'Sign Out', destructive: true, onClick: signOut }}
          onCancel={() => setSigningOut(false)}
        />
      ) : null}
    </div>
  );
}
