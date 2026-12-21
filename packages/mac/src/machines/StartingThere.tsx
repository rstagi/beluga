import { type FormEvent, type KeyboardEvent, useState } from 'react';
import { imageLinksAsWords } from '@beluga/shared/attachment-links.js';
import { chatMentionsAsTitles } from '@beluga/shared/chat-ref.js';
import { Icon } from '../components/Icon.js';
import { Button, IconButton } from '../components/ui.js';
import side from '../layout/Sidebar.module.css';
import { GettingReady } from './GettingReady.js';
import { MachineMark } from './MachineMark.js';
import { dismissStarting } from './start-there.js';
import { type Starting, dropQueuedOnStart, hideStart, queueOnStart } from './starts.js';
import c from './machines.module.css';

/**
 * New work on its way to one of your computers (BLG-788): reaching it, getting the project ready
 * there step by step (BLG-787), then making it; it opens in the pane as soon as it's made. What you
 * sent shows at once as yours, and what you add meanwhile waits under it and goes to the new chat
 * in order (BLG-1419). When it can't start, it says why in plain words, with Try Again (BLG-1325),
 * and keeps your messages.
 */
export function StartingThere({ start }: { start: Starting }) {
  const where = start.machine.name;
  const chatty = start.first !== undefined;
  return (
    <div className={c.starting} aria-label={`Starting on ${where}`}>
      <div className={c.startingHead}>
        <MachineMark machine={start.machine} size={16} />
        <span>
          Starting {start.what} on {where}
        </span>
      </div>
      <div className={c.startingBody}>
        {chatty ? <Waiting start={start} /> : null}
        <Progress start={start} />
      </div>
      {chatty ? <AddBox id={start.id} where={where} /> : null}
    </div>
  );
}

/** One line of words for a message (an image or chat it names, by its words). */
const words = (text: string): string => imageLinksAsWords(chatMentionsAsTitles(text));

/** Your messages, as they'll show in the chat, each waiting until it's there. */
function Waiting({ start }: { start: Starting }) {
  const failed = start.phase === 'failed';
  return (
    <ol className={c.startMine} aria-label="Your messages">
      <li className={c.startMsg}>
        <div className={c.startBubble}>{words(start.first ?? '')}</div>
      </li>
      {start.queued.map((text, i) => (
        <li key={`${i}:${text}`} className={c.startMsg}>
          <span className={c.startDrop}>
            <IconButton icon="x" label="Take it back (it isn’t sent yet)" size="small" onClick={() => dropQueuedOnStart(start.id, i)} />
          </span>
          <div className={c.startBubble}>{words(text)}</div>
        </li>
      ))}
      <li className={c.startNote}>
        <Icon name="clock" size={11} />
        {failed ? 'Kept here. Try Again sends them when it starts.' : `Waiting. It goes to the agent as soon as ${start.machine.name} is ready.`}
      </li>
    </ol>
  );
}

/** How it's going there: the steps, a line while it's reached or made, or why it couldn't start. */
function Progress({ start }: { start: Starting }) {
  const where = start.machine.name;
  if (start.phase === 'failed') {
    return (
      <section className={c.startFailed} role="alert">
        <div className={c.startFailedTitle}>
          <Icon name="alert" size={13} />
          Couldn’t start {start.what} on {where}
        </div>
        {start.error ? <div className={c.startFailedWhy}>{start.error}</div> : null}
        <div className={c.startFailedActions}>
          {/* Try Again reaches the computer first (BLG-1325): a Mac that slept may answer now. */}
          {start.retry ? (
            <Button size="small" variant="primary" icon="refresh" onClick={start.retry}>
              Try Again
            </Button>
          ) : null}
          {/* Back keeps it in its sidebar row (BLG-1435); Discard lets it go, with its messages. */}
          <Button size="small" onClick={() => hideStart(start.id)}>
            Back
          </Button>
          <Button size="small" variant="quiet" onClick={() => dismissStarting(start.id)}>
            Discard
          </Button>
        </div>
      </section>
    );
  }
  if (start.phase === 'ready' && start.run && start.client) return <GettingReady client={start.client} run={start.run} />;
  return (
    <div className={c.startingLine} role="status">
      <span className={side.making} aria-hidden="true" />
      {start.phase === 'connecting' ? `Reaching ${where}…` : `Making it on ${where}…`}
    </div>
  );
}

/** The box: what you type waits with the rest, and goes once it's there. */
function AddBox({ id, where }: { id: string; where: string }) {
  const [text, setText] = useState('');
  const add = (e?: FormEvent): void => {
    e?.preventDefault();
    if (!text.trim()) return;
    queueOnStart(id, text.trim());
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) add(e);
  };
  return (
    <form className={c.startBox} onSubmit={add}>
      <textarea
        className={c.startInput}
        value={text}
        rows={1}
        placeholder={`Add more. It waits until ${where} is ready`}
        aria-label="Add a message"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        autoFocus
      />
      <IconButton icon="send" label="Add" type="submit" disabled={!text.trim()} />
    </form>
  );
}
