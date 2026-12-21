import { useEffect, useState } from 'react';
import type { OlderChatView } from '@beluga/net/mesh/views.js';
import { Button } from '../components/ui.js';
import { Sheet } from '../dialogs/native/parts.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { timeAgo } from '../views/history/history-model.js';
import { PersonAvatar } from './Avatars.js';
import { closeNet } from './net-sheets.js';
import { errorText, useSay } from './use-net.js';
import s from './network.module.css';

/** How an older chat reads in the list: the name it had, else what was said last. */
const olderName = (c: OlderChatView): string => c.name ?? 'Someone no longer a friend';

/**
 * Merge an older chat into a friend (BLG-1480): a friend's old identity whose signed move never came
 * (their computer joined their account before moves existed). Pick the chat, confirm, and its messages,
 * unread count, trust and team links join this friend's, on this Mac only. Nothing is sent.
 */
export function MergeChatSheet({ peerId }: { peerId: string }) {
  const { client } = useBeluga();
  const say = useSay();
  const friend = useApp((st) => st.network.friends.find((f) => f.peerId === peerId));
  const [chats, setChats] = useState<readonly OlderChatView[]>();
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    client.api.network['friends.olderChats']().then(
      (list) => live && setChats(list),
      (err: unknown) => live && (setChats([]), setError(errorText(err))),
    );
    return () => {
      live = false;
    };
  }, [client]);
  if (!friend) return null;
  const merge = async (): Promise<void> => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.api.network['friends.mergeChat'](chosen, friend.peerId);
      closeNet();
      say(`Merged into your chat with ${friend.name}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Sheet
      title="Merge an Older Chat"
      subtitle={`Pick a chat that was ${friend.name}’s before. It joins this one on ${thisComputer()} only, and nothing is sent to anyone.`}
      icon="people"
      close={closeNet}
      onReturn={() => void merge()}
      footer={
        <>
          <span className={s.chosen}>{error ? <span style={{ color: 'var(--error)' }}>{error}</span> : ''}</span>
          <Button onClick={closeNet}>Cancel</Button>
          <Button variant="primary" disabled={!chosen || busy} onClick={() => void merge()}>
            Merge
          </Button>
        </>
      }
    >
      <div className={s.formRow}>
        {!chats ? (
          <div className={`${s.picker} ${s.pickEmpty}`}>Looking for older chats…</div>
        ) : !chats.length ? (
          <div className={`${s.picker} ${s.pickEmpty}`}>There are no chats with people who are no longer friends.</div>
        ) : (
          <div className={s.picker} role="radiogroup" aria-label="Older chats">
            {chats.map((c) => (
              <label key={c.peerId} className={s.pick}>
                <input type="radio" name="older-chat" checked={chosen === c.peerId} onChange={() => setChosen(c.peerId)} />
                <PersonAvatar name={olderName(c)} id={c.peerId} size={26} />
                <span className={s.pickText}>
                  <span>{olderName(c)}</span>
                  <span className={s.dim}>
                    {c.messages === 1 ? '1 message' : `${c.messages} messages`}
                    {c.last ? ` · ${timeAgo(c.last.ts)} · ${c.last.mine ? 'You: ' : ''}${c.last.text}` : ''}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
