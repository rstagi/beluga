import { memo, useState } from 'react';
import { findIssue } from '@beluga/core/board/model.js';
import { TASK_RUN_WORDS, type TaskRunMark, taskRunSaid, taskRunText, taskRunTone } from '@beluga/shared/task-run-notice.js';
import { Icon, type IconName } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { TaskChip } from '../tasks/TaskRef.js';
import n from './task-run.module.css';

const ICON: Readonly<Record<ReturnType<typeof taskRunTone>, IconName>> = { ok: 'check', error: 'alert', warn: 'hand', muted: 'stop' };

/**
 * A task this chat started ended its run or asks something (BLG-1258, BLG-1422): Beluga's row,
 * never a message from a person. The task's chip, what happened, and the first line of what its
 * agent said (More shows the rest). One way on: Open Worktree. Hovering the row turns its mark
 * into Dismiss, which only takes the row out of the chat: the task and its turn stay as they are.
 */
export const TaskRunNotice = memo(function TaskRunNotice({ mark, id, channel }: { mark: TaskRunMark; id?: string | undefined; channel: string }) {
  const issue = useApp((s) => findIssue(s.board, mark.key));
  const worktree = useApp((s) => {
    const wsId = mark.worktree ?? issue?.worktrees.at(-1);
    return wsId && s.projects.some((p) => p.workspaces.some((w) => w.id === wsId)) ? wsId : undefined;
  });
  const actions = useActions();
  const api = useApi();
  const { client } = useBeluga();
  const [open, setOpen] = useState(false);
  const tone = taskRunTone(mark.outcome);
  const said = taskRunSaid(mark);
  // `id`: only a row Beluga posted as its own (not an older line saved as your message) can go.
  const dismiss = (): void =>
    void api.session.dismissTaskRun(channel, id ?? '').catch((err: unknown) => toast(client, `Couldn’t dismiss it: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  return (
    <div className={n.notice} data-task-run={mark.outcome} data-task-key={mark.key} role="status" aria-label={`Beluga: ${taskRunText(mark)}`}>
      <span className={n.markCell}>
        <span className={cx(n.mark, n[`tone_${tone}`])} aria-hidden="true">
          <Icon name={ICON[tone]} size={12} />
        </span>
        {id ? (
          <button type="button" className={n.dismiss} onClick={dismiss} aria-label={`Dismiss this notice about ${mark.key}`} title="Dismiss: takes this notice out of the chat. It stops nothing.">
            <Icon name="x" size={11} />
          </button>
        ) : null}
      </span>
      <div className={n.words}>
        <div className={n.what}>
          {issue ? <TaskChip taskKey={mark.key} /> : <span className={n.task}>{mark.key}</span>} {TASK_RUN_WORDS[mark.outcome]}
        </div>
        {said.first ? (
          <div className={n.said}>
            {open ? <span className={n.saidAll}>{mark.said}</span> : <span className={n.saidFirst}>{said.first}</span>}
            {said.more ? (
              <button type="button" className={n.more} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
                {open ? 'Less' : 'More'}
              </button>
            ) : null}
          </div>
        ) : null}
        <div className={n.by}>A task this chat started · sent by Beluga</div>
      </div>
      {worktree ? (
        <button type="button" className={n.go} onClick={() => actions.run({ type: 'open_ws', id: worktree })}>
          Open Worktree
          <Icon name="arrowRight" size={11} />
        </button>
      ) : null}
    </div>
  );
});
