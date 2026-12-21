import { useState } from 'react';
import type { FactoryView, Runner } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Button } from '../../components/ui.js';
import { useFactoryCall } from './use-factory-call.js';

/** The factory's own sign-ins and models (admins): what each is, and whose account a sign-in is. */

const AGENT_LABELS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

/** One runner's line: a subscription says whether it's signed in, and as whom. */
export function runnerLine(r: Runner): string {
  switch (r.kind) {
    case 'local':
      return `${r.model} · ${r.endpoint}`;
    case 'key':
      return `${AGENT_LABELS[r.agent]} with a key`;
    case 'github':
      return 'Clones and pushes';
    case 'subscription':
      if (r.signedIn === false) return `${AGENT_LABELS[r.agent]} · Not signed in`;
      return r.account ? `${AGENT_LABELS[r.agent]} · Signed in as ${r.account}` : `${AGENT_LABELS[r.agent]} subscription`;
  }
}

/** Sign Out… on one of the factory's own sign-ins, with a confirm first. Nothing for the others, or one signed out. */
export function OwnSignOut({ factory, runner }: { readonly factory: FactoryView; readonly runner: Runner }) {
  const call = useFactoryCall();
  const [asking, setAsking] = useState(false);
  if (runner.kind !== 'subscription' || runner.signedIn === false) return null;
  const signOut = (): void => {
    setAsking(false);
    void call('factory.runners.remove', [factory.id, runner.id], `${runner.label} is signed out.`);
  };
  return (
    <>
      <Button size="small" onClick={() => setAsking(true)}>
        Sign Out…
      </Button>
      {asking ? (
        <Alert
          title={`Sign out of ${runner.label}?`}
          message={`${runner.account ? `${runner.account} is signed out` : 'It’s signed out'} on ${factory.name}. Work there that runs with it waits until someone signs it in again or picks another account.`}
          tone="danger"
          confirm={{ label: 'Sign Out', destructive: true, onClick: signOut }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}
