import { useEffect, useState } from 'react';
import type { FactoryView, Invite } from '@beluga/shared/factory.js';
import { Avatar, Button, IconButton } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { SharePicker } from '../../dialogs/native/SharePicker.js';
import { toast, useApp, useBeluga } from '../../lib/beluga.js';
import { copyText } from '../../lib/copy.js';
import { inviteMessage } from './page-model.js';
import p from './page.module.css';

/**
 * Invite People (BLG-1528): pick friends (the share sheets' picker), and each gets a message with the
 * invite card. Copy Invite Link and the code, for someone who isn't a friend yet.
 */
export function InviteSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const { home: client } = useBeluga();
  const network = useApp((st) => st.network);
  const [invite, setInvite] = useState<Invite>();
  const [said, setSaid] = useState<string>();
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    void client.call('factory.invite', factory.id).then(
      (v) => setInvite(v as Invite),
      (err: unknown) => setSaid(err instanceof Error ? err.message : String(err)),
    );
  }, [client, factory.id]);

  const members = new Set(factory.members.map((m) => m.peerId));
  const candidates = network.friends
    .filter((f) => !members.has(f.peerId) && !chosen.includes(f.peerId))
    .map((f) => ({ peerId: f.peerId, name: f.name }));
  const nameOf = (peerId: string): string => network.friends.find((f) => f.peerId === peerId)?.name ?? 'A friend';
  const none = !network.enabled ? 'Turn on the Beluga network in Settings to invite friends.' : network.friends.length ? 'All your friends are in it, or chosen.' : 'No friends yet: copy the link or the code instead.';

  const send = async (): Promise<void> => {
    if (!invite || !chosen.length) return;
    setSending(true);
    const text = inviteMessage(factory.name, invite.link, invite.code);
    const sent = await Promise.allSettled(chosen.map((peerId) => client.call('network.dm.send', peerId, text)));
    const failed = chosen.filter((_, i) => sent[i]!.status === 'rejected');
    setSending(false);
    if (failed.length) return setSaid(`Couldn’t reach ${failed.map(nameOf).join(', ')}. Copy the link and send it another way.`);
    toast(client, chosen.length === 1 ? `Invited ${nameOf(chosen[0]!)}.` : `Invited ${chosen.length} people.`, 'success');
    close();
  };
  const copy = (what: string, label: string): void => void copyText(what).then(() => toast(client, `${label} copied.`, 'success'));

  return (
    <Sheet
      title={`Invite People to ${factory.name}`}
      subtitle="Each one gets a message with the invite. They join with one click."
      icon="factory"
      close={close}
      footer={
        <>
          <span />
          <Button variant="primary" disabled={!invite || !chosen.length || sending} onClick={() => void send()}>
            {sending ? 'Sending…' : chosen.length > 1 ? `Invite ${chosen.length} People` : 'Invite'}
          </Button>
        </>
      }
    >
      <div className={p.stack}>
        <SharePicker candidates={candidates} onAdd={(peerId) => setChosen((c) => [...c, peerId])} none={none} />
        {chosen.length ? (
          <div className={p.list} role="list" aria-label="Chosen">
            {chosen.map((peerId) => (
              <div key={peerId} className={p.row} role="listitem">
                <Avatar name={nameOf(peerId)} id={peerId} size={22} />
                <span className={p.grow}>{nameOf(peerId)}</span>
                <IconButton icon="x" label={`Don’t invite ${nameOf(peerId)}`} onClick={() => setChosen((c) => c.filter((x) => x !== peerId))} />
              </div>
            ))}
          </div>
        ) : null}
        {invite ? (
          <>
            <div className={p.line}>
              <code className={p.code} aria-label="Invite link">
                {invite.link}
              </code>
              <Button size="small" icon="copy" onClick={() => copy(invite.link, 'Invite link')}>
                Copy Invite Link
              </Button>
            </div>
            <div className={p.line}>
              <code className={p.code} aria-label="Invite code">
                {invite.code}
              </code>
              <Button size="small" icon="copy" onClick={() => copy(invite.code, 'Code')}>
                Copy Code
              </Button>
            </div>
          </>
        ) : null}
        {said ? (
          <div className={p.dim} role="alert">
            {said}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
