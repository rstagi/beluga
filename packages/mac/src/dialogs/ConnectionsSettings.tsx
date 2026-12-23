import { useState } from 'react';
import type { ConnectionRow, Standing } from '@beluga/shared/capabilities.js';
import { Alert } from '../components/Alert.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Dot, IconButton } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { useConnections } from '../lib/connections.js';
import { MCP_FROM } from '../lib/mcp.js';
import { openExternal } from '../lib/system.js';
import { Group, Row } from './settings-controls.js';
import s from './settings.module.css';
import x from './experimental.module.css';

const STATUS: Readonly<Record<ConnectionRow['status'], { readonly words: string; readonly tone: 'ok' | 'warn' | 'error' | 'muted' }>> = {
  off: { words: 'Turned off', tone: 'muted' },
  starting: { words: 'Connecting…', tone: 'muted' },
  connected: { words: 'Connected', tone: 'ok' },
  ready: { words: 'Ready', tone: 'ok' },
  'needs-auth': { words: 'Needs you to sign in', tone: 'warn' },
  failed: { words: 'Couldn’t connect', tone: 'error' },
};
// agent-wording: claude (which of the two agents has the server, by name)
const AGENT = { claude: 'Claude', codex: 'Codex' } as const;

/** Why an agent keeps its own copy of a server. */
const STAYS: Readonly<Record<NonNullable<Standing['why']>, string>> = {
  off: 'Turned off',
  kept: 'Only its agent can run it',
  accounts: 'Beluga has more than one account there. Remove all but one',
  checking: 'Not compared yet',
  'needs-auth': 'Beluga needs you to sign in',
  slow: 'It took too long to start',
  failed: 'Beluga couldn’t connect',
  'no-tools': 'It has no tools',
  differs: 'Beluga gets other tools than the agent',
};

/**
 * Settings › Agent › MCP servers through Beluga: Beluga's own connection to each of
 * your MCP servers, once, whichever agents have it (src/capabilities/own-connections.ts), and which
 * agent uses it. Sign in, add an account, name it and remove it.
 */
export function ConnectionsSettings() {
  const { client } = useBeluga();
  const { view, failed, load } = useConnections();
  const [removing, setRemoving] = useState(false);
  const kept = view?.signIns ?? 0;
  const act = (work: Promise<unknown>): void => void work.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error')).finally(() => load());
  const signIn = (row: ConnectionRow, account?: string): void => {
    act(
      client.api.capabilities.signIn({ id: row.id, ...(account ? { account } : {}) }).then(async (started) => {
        if ('error' in started) toast(client, started.error, 'error');
        else if ('url' in started) await openExternal(started.url);
      }),
    );
    // It can be canceled from now on, before there is a page.
    load();
  };

  return (
    <Group title="MCP servers through Beluga">
      {/* agent-wording: claude (the two agents whose settings are read, by name) */}
      <Row label="Your servers" detail="From your Claude and your Codex, each one once. Turned off in only one of them, a server stays on here. Turn it off in both, or deny it in one: then Beluga never uses it.">
        <Button variant="quiet" icon="refresh" disabled={view?.busy ?? true} onClick={() => load(true)}>
          {view?.busy ? 'Checking…' : 'Check Again'}
        </Button>
      </Row>
      {!view ? <div className={s.note}>{failed ? 'Beluga couldn’t list your servers. Close Settings and open it again.' : 'Looking at your servers…'}</div> : null}
      {view?.rows.length === 0 ? <div className={s.note}>None yet. Add one in Claude Code (claude mcp add) or in Codex (codex mcp add).</div> : null}
      {view?.rows.map((row) => (
            <Server
              key={row.account?.id ?? row.id}
              row={row}
              onSignIn={(account) => signIn(row, account)}
              onCancel={() => act(client.api.capabilities.cancelSignIn({ id: row.id }))}
              onRename={(name) => act(client.api.capabilities.renameAccount({ account: row.account!.id, name }))}
              onRemove={() => act(client.api.capabilities.removeAccount({ account: row.account!.id }))}
            />
          ))}
      {kept > 0 ? (
        <Row label="Beluga’s sign-ins" detail={`${kept} ${kept === 1 ? 'account' : 'accounts'} kept on this computer. Your agents’ own sign-ins are separate and stay.`}>
          <Button onClick={() => setRemoving(true)}>Remove All…</Button>
        </Row>
      ) : null}
      {removing ? (
        <Alert
          title="Remove all of Beluga’s sign-ins?"
          message="Beluga forgets each account and its tokens. To use one again, sign in again. Your agents’ own sign-ins stay."
          tone="danger"
          confirm={{ label: 'Remove All', destructive: true, onClick: () => (setRemoving(false), act(client.api.capabilities.removeSignIns())) }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
    </Group>
  );
}

interface ServerProps {
  readonly row: ConnectionRow;
  /** With an account: that one again. Without: a new one. */
  readonly onSignIn: (account?: string) => void;
  readonly onCancel: () => void;
  readonly onRename: (name: string) => void;
  readonly onRemove: () => void;
}

function Server({ row, onSignIn, onCancel, onRename, onRemove }: ServerProps) {
  const [naming, setNaming] = useState<string>();
  const { account } = row;
  const status = STATUS[row.status];
  const tools = row.tools !== undefined ? ` · ${row.tools} ${row.tools === 1 ? 'tool' : 'tools'}` : '';
  const why = row.error ?? (row.signingIn ? undefined : row.signInError);
  const rename = (): void => {
    if (naming?.trim() && naming.trim() !== account?.name) onRename(naming.trim());
    setNaming(undefined);
  };
  const menu: ActionItem[] = account
    ? [
        { label: 'Add Another Account…', icon: 'plus', onSelect: () => onSignIn() },
        { label: 'Rename…', icon: 'pencil', onSelect: () => setNaming(account.name) },
        { label: 'Remove Account', icon: 'trash', danger: true, separate: true, onSelect: onRemove },
      ]
    : [];
  return (
    <div role="group" aria-label={row.name}>
      <Row
        name
        label={row.name}
        detail={
          <>
            {sourceWords(row)}
            {account ? (
              <>
                {' · '}
                {naming === undefined ? (
                  <span translate="no">{account.name}</span>
                ) : (
                  <input className={x.name} aria-label={`Name of ${account.name}`} value={naming} autoFocus maxLength={60} onChange={(e) => setNaming(e.target.value)} onBlur={rename} onKeyDown={(e) => (e.key === 'Enter' ? rename() : e.key === 'Escape' ? (e.stopPropagation(), setNaming(undefined)) : undefined)} />
                )}
              </>
            ) : null}
            {` · ${row.denied ? 'Denied in your agent’s settings' : status.words}${tools}`}
            {why ? <div className={x.why}>{why}</div> : null}
            {row.agents.map((a) => (
              <div key={`${a.runtime}-${a.why ?? ''}-${a.words ?? ''}`}>{standingWords(a)}</div>
            ))}
          </>
        }
      >
        {row.signingIn ? (
          <>
            <span>Waiting for Browser…</span>
            <Button variant="quiet" onClick={onCancel}>
              Cancel
            </Button>
          </>
        ) : row.canSignIn && row.status === 'needs-auth' ? (
          <Button onClick={() => onSignIn(account?.id)}>Sign In…</Button>
        ) : (
          <Dot tone={status.tone} />
        )}
        {menu.length ? (
          <ActionsDropdown items={menu}>
            <IconButton icon="more" label={`More for ${row.name}`} />
          </ActionsDropdown>
        ) : null}
      </Row>
    </div>
  );
}

/** "Claude: through Beluga", or that it uses its own copy, and why. */
function standingWords(a: ConnectionRow['agents'][number]): string {
  const agent = AGENT[a.runtime];
  if (a.served) return a.alone ? `${agent}: through Beluga. Its own copy gives no tools, so there was nothing to compare.` : `${agent}: through Beluga`;
  const why = a.why ? STAYS[a.why] : '';
  // A failure's own words stand above already.
  return `${agent}: its own copy. ${why}${a.words && a.why !== 'failed' ? `: ${a.words}` : ''}`;
}

/** "Claude and Codex · Yours, in every project": who has it, and where it's set. */
function sourceWords(row: ConnectionRow): string {
  const agents = [...new Set(row.sources.map((from) => AGENT[from.runtime]))].join(' and ');
  const places = [...new Set(row.sources.map((from) => MCP_FROM[from.from](from.where)))].join(', ');
  return `${agents} · ${places}`;
}
