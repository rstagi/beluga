// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { LogItem } from '../../../../src/core/store.js';
import { TASK_RUN_ID, type TaskRunMark, oldTaskRunNotice } from '../../../../src/shared/task-run-notice.js';

/**
 * A task-run notice in the chat (BLG-1258): Beluga's line, with its mark; or a line saved before
 * then as your message, whose words are exactly a notice's. Either way it's drawn as Beluga's notice.
 */
export function taskRunNoticeOf(item: LogItem, selfId: string): TaskRunMark | undefined {
  if (item.type === 'system') return item.taskRun;
  return item.type === 'chat' ? oldTaskRunNotice(item, selfId) : undefined;
}

/** The id of the notice line Session.noticeToOwnClaude posts for a request (`task-run-<requestId>`). */
const NOTICE_ID = TASK_RUN_ID;

/**
 * Which notice each of your agent's turns answers, by its request id: Beluga's line names it in
 * its id; a line saved the old way (as your message) carries it as its request.
 */
export function noticesByRequest(items: readonly LogItem[], selfId: string): ReadonlyMap<string, TaskRunMark> {
  const found = new Map<string, TaskRunMark>();
  for (const item of items) {
    const mark = taskRunNoticeOf(item, selfId);
    if (!mark) continue;
    if (item.type === 'system' && item.id.startsWith(NOTICE_ID)) found.set(item.id.slice(NOTICE_ID.length), mark);
    else if (item.type === 'chat' && item.request) found.set(item.request, mark);
  }
  return found;
}
