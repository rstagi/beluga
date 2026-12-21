import { useState } from 'react';
import type { AccountView } from '@beluga/account/views.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Button } from '../components/ui.js';
import { NO_PASSWORD, useSignInWithFile } from '../dialogs/AccountSettings.js';
import { takeAccount, useAccount, whenWords } from '../lib/account.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { JoinYourDevices } from '../machines/JoinYourDevices.js';
import s from './signed-out.module.css';

/**
 * Signed out (BLG-1346): the window shows the accounts kept on this computer to pick, Sign In with
 * a File…, and Start a New Account. Your projects and running work wait behind it, untouched.
 * I Already Use Beluga (BLG-1402) joins your other devices as the welcome's does: no new account.
 */
export function SignedOut() {
  const { client } = useBeluga();
  const account = useAccount(client);
  const file = useSignInWithFile();
  const [busy, setBusy] = useState<string>();
  // Getting ready signs this device in (an identity only to pair), so the sheet outlives this screen.
  const [joining, setJoining] = useState(false);
  const joinSheet = joining ? (
    <JoinYourDevices
      onJoined={(by) => {
        setJoining(false);
        toast(client, `Added to your devices from ${by}.`, 'success');
      }}
      onAccountFile={() => {
        setJoining(false);
        void file.start();
      }}
      onClose={() => setJoining(false)}
    />
  ) : null;
  if (!account || account.signedIn) return joinSheet;
  const run = async (key: string, work: () => Promise<unknown>, said: (done: unknown) => string): Promise<void> => {
    setBusy(key);
    try {
      const done = await work();
      takeAccount(done);
      toast(client, said(done), 'success');
    } catch (err) {
      toast(client, err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(undefined);
    }
  };
  const signIn = (a: AccountView): Promise<void> => run(a.peerId, () => client.api.account.signIn({ peerId: a.peerId }), () => `Signed in as ${a.name}.`);
  const startNew = (): Promise<void> => run('new', () => client.api.account.startNew(), () => 'Started a new account. Add friends to begin.');
  const join = async (): Promise<void> => {
    setBusy('join');
    try {
      takeAccount(await client.api.account.startToJoin());
      setJoining(true);
    } catch (err) {
      toast(client, err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className={s.screen} role="dialog" aria-label="Signed out" data-signed-out="">
      <div className={s.panel}>
        <div className={s.head}>
          <Icon name="person" size={22} />
          <h1 className={s.title}>Signed out</h1>
        </div>
        <p className={s.lead}>Pick an account kept on {thisComputer()}, or sign in with an account file. Your projects and running work are still here.</p>
        {account.accounts.length ? (
          <ul className={s.list} aria-label="Accounts on this computer">
            {account.accounts.map((a, i) => (
              <li key={a.peerId} className={s.item}>
                <Avatar name={a.name} id={a.peerId} size={32} />
                <div className={s.itemText}>
                  <div className={s.itemName}>{a.name}</div>
                  <div className={s.itemDetail}>Last used {whenWords(a.lastUsed)}</div>
                </div>
                {/* One main action: the account used last. */}
                <Button variant={i === 0 ? 'primary' : 'plain'} disabled={busy !== undefined} onClick={() => void signIn(a)}>
                  {busy === a.peerId ? 'Signing In…' : 'Sign In'}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className={s.actions}>
          <Button variant={account.accounts.length ? 'plain' : 'primary'} icon="link" disabled={busy !== undefined} onClick={() => void join()}>
            {busy === 'join' ? 'Getting Ready…' : 'I Already Use Beluga'}
          </Button>
          <Button icon="key" disabled={busy !== undefined} onClick={() => void file.start()}>
            Sign In with a File…
          </Button>
          <Button variant="quiet" icon="plus" disabled={busy !== undefined} onClick={() => void startNew()}>
            {busy === 'new' ? 'Starting…' : 'Start a New Account'}
          </Button>
        </div>
        <p className={s.note}>{NO_PASSWORD}</p>
      </div>
      {file.sheet}
      {joinSheet}
    </div>
  );
}
