import { imageLinksAsWords } from '@beluga/shared/attachment-links.js';
import { chatMentionsAsTitles } from '@beluga/shared/chat-ref.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { Row } from '../layout/sidebar-parts.js';
import { DotMark } from '../layout/signal-marks.js';
import side from '../layout/Sidebar.module.css';
import o from '../layout/other-worktrees.module.css';
import { useBeluga } from '../lib/beluga.js';
import { MachineChip } from './RemoteRows.js';
import { dismissStarting, useStarts } from './start-there.js';
import { type Starting, showStart } from './starts.js';

/**
 * Work starting on one of your computers, in the sidebar (BLG-1435): as a worktree being made here
 * has its "Being made" row, so does one being made there, under its project (or in Chats), while
 * you're elsewhere. Clicking it opens its page again: its steps, or why it couldn't start with Try
 * Again and your messages, kept.
 */

/** Its name for now: what you sent (one line), else what it is. */
const title = (s: Starting): string => {
  const words = s.first ? imageLinksAsWords(chatMentionsAsTitles(s.first)).replace(/\s+/g, ' ').trim() : '';
  return words ? (words.length > 48 ? `${words.slice(0, 47)}…` : words) : s.what;
};

function StartingRow({ s, indent }: { s: Starting; indent: number }) {
  const { client } = useBeluga();
  const failed = s.phase === 'failed';
  const where = s.machine.name;
  const state = failed ? `Couldn’t start on ${where}` : `Being made on ${where}`;
  const open = (): void => showStart(s.id, client.store.getState().view);
  const items = (): ActionItem[] => [
    { label: 'Open', icon: 'chevronRight', onSelect: open },
    ...(failed && s.retry ? [{ label: 'Try Again', icon: 'refresh' as const, onSelect: s.retry }] : []),
    ...(failed ? [{ label: 'Discard', icon: 'trash' as const, separate: true, onSelect: () => dismissStarting(s.id) }] : []),
  ];
  return (
    <ActionsContext items={items}>
      <Row
        indent={indent}
        selected={s.shown}
        className={failed ? undefined : side.pendingRow}
        aria-label={`${title(s)}: ${state}`}
        aria-busy={!failed}
        data-starting-row={s.id}
        icon={<Icon name={s.kind === 'chat' ? 'chat' : s.kind === 'worktree' ? 'branch' : s.kind === 'plan' ? 'flag' : 'sentinel'} size={13} />}
        label={
          <>
            {title(s)}
            <span className={o.where}>{failed ? `couldn’t start on ${where}` : `being made on ${where}`}</span>
          </>
        }
        detail={failed ? `${state}: ${s.error ?? ''} Open it to Try Again; your messages are kept.` : `${state}: ${s.what}`}
        onClick={open}
        trailing={
          <>
            {failed ? <DotMark tone="error" /> : <span className={side.making} role="progressbar" aria-label={state} />}
            <MachineChip machine={s.machine} />
          </>
        }
      />
    </ActionsContext>
  );
}

/** The starts in a project (by this Mac's name), or with `chats` those outside any project. */
export function StartingRows({ project, chats = false, indent }: { project?: string; chats?: boolean; indent: number }) {
  const starts = useStarts().filter((s) => (chats ? !s.project : s.project !== undefined && s.project === project));
  return (
    <>
      {starts.map((s) => (
        <StartingRow key={s.id} s={s} indent={indent} />
      ))}
    </>
  );
}
