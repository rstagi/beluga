import { Shimmer } from '../chat/steps/StepRow.js';
import { useNow } from '../chat/Items.js';
import { Dot } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import { FamilyEnd, FamilyMark } from './FamilyRow.js';
import { type ThreadFamilyRow, awaitedIn, awaitedWords } from './threads-model.js';
import s from './thread-wait.module.css';

/** How many threads show by name; the rest are "+N more" (the Threads panel has them all). */
const SHOWN = 3;

/**
 * At the bottom of a chat whose agent ended its turn while threads or task worktrees it started
 * still work, and will wake it when they end: the chat is not over. One live line says what it waits on, with a chip for each that opens
 * it. It goes when the last one settles (each reports back here and the agent picks it up).
 */
export function ThreadWait({ channel }: { channel: string }) {
  const rows = useApp((st) => awaitedIn(st, channel), sameDeep);
  if (!rows.length) return null;
  const { lead, needs } = awaitedWords(rows);
  // One that needs you has its card right above (ThreadAsks): here it's only counted.
  const working = rows.filter((r) => r.state !== 'needs_you');
  return (
    <div className={s.wrap}>
      <div className={s.strip} role="status" aria-label={lead} data-testid="thread-wait" title="Each one reports back to this chat, and your agent picks it up from there.">
        <Dot tone="claude" live />
        <span className={s.lead}>
          <Shimmer>{lead}</Shimmer>
          {needs ? <span className={s.needs}> · {needs === 1 ? '1 needs you' : `${needs} need you`}</span> : null}
        </span>
        {working.length ? (
          <span className={s.chips}>
            {working.slice(0, SHOWN).map((row) => (
              <Chip key={row.id} row={row} />
            ))}
            <More count={working.length - SHOWN} narrow={working.length - 1} />
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** "+N more" for what has no chip: the wide strip has SHOWN chips, a narrow one only the first. */
function More({ count, narrow }: { count: number; narrow: number }) {
  return (
    <>
      {count > 0 ? <span className={s.more}>+{count} more</span> : null}
      {narrow > 0 ? <span className={s.moreNarrow}>+{narrow} more</span> : null}
    </>
  );
}

/** One thread: its mark with how it's doing, its name and its timer. A click opens it. */
function Chip({ row }: { row: ThreadFamilyRow }) {
  const actions = useActions();
  const now = useNow(row.state === 'running');
  return (
    <button type="button" className={s.chip} data-state={row.state} aria-label={`Open ${row.kind === 'worktree' ? 'worktree' : 'thread'} ${row.title}`} title={`Open ${row.title}`} onClick={() => actions.run({ type: 'open_ws', id: row.id })}>
      <FamilyMark row={row} />
      <span className={s.name}>{row.title}</span>
      <FamilyEnd row={row} now={now} />
    </button>
  );
}
