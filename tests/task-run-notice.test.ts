import { describe, expect, it } from 'vitest';
import { type AppState, Store, initialState } from '../src/core/store.js';
import { cleanTaskRunMark, oldTaskRunNotice, taskRunSaid } from '../src/shared/task-run-notice.js';
import { composeState, queueIn } from '../src/ui/compose.js';
import type { UiState } from '../src/ui/keymap.js';
import { noticesByRequest, taskRunNoticeOf } from '../packages/mac/src/chat/task-run-model.js';

const ME = 'p-me';

describe('task-run notices (BLG-1258)', () => {
  it('keep only a sane mark', () => {
    expect(cleanTaskRunMark({ key: 'BLG-1', worktree: 'wt-1', outcome: 'plan' })).toEqual({ key: 'BLG-1', worktree: 'wt-1', outcome: 'plan' });
    expect(cleanTaskRunMark({ key: 'BLG-1', worktree: '../x', outcome: 'done' })).toEqual({ key: 'BLG-1', outcome: 'done' });
    expect(cleanTaskRunMark({ key: 'BLG-1', outcome: 'exploded' })).toBeUndefined();
    expect(cleanTaskRunMark({ key: '<b>', outcome: 'done' })).toBeUndefined();
    expect(cleanTaskRunMark('BLG-1')).toBeUndefined();
  });

  it('are a system line with no person as author', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'system', id: 'n1', ts: 1, channel: 'ws:a', text: 'BLG-1 finished its run', taskRun: { key: 'BLG-1', worktree: 'wt-b', outcome: 'done' } });
    store.dispatch({ type: 'system', id: 'n2', ts: 2, channel: 'ws:a', text: 'x', taskRun: { key: 'BLG-1', outcome: 'nope' } as never });
    const [n1, n2] = store.getState().log;
    expect(n1).toMatchObject({ type: 'system', taskRun: { key: 'BLG-1', worktree: 'wt-b', outcome: 'done' } });
    expect(n1).not.toHaveProperty('from');
    expect(n1).not.toHaveProperty('name');
    expect(n2).not.toHaveProperty('taskRun');
    expect(taskRunNoticeOf(n1!, ME)).toEqual({ key: 'BLG-1', worktree: 'wt-b', outcome: 'done' });
  });

  it('saved before as your message are found by their exact words, and nothing else is', () => {
    const line = (text: string, more: Record<string, unknown> = {}) => ({ type: 'chat', from: ME, byAgent: false, text, ...more });
    expect(oldTaskRunNotice(line('RAT-2204 finished its run'), ME)).toEqual({ key: 'RAT-2204', outcome: 'done' });
    expect(oldTaskRunNotice(line('BLG-1248 ended with an error'), ME)).toEqual({ key: 'BLG-1248', outcome: 'failed' });
    expect(oldTaskRunNotice(line('BLG-9 waits for the user’s approval'), ME)).toEqual({ key: 'BLG-9', outcome: 'approval' });
    // Your own words around it, a friend's line, an agent's, or an app's: a message as usual.
    expect(oldTaskRunNotice(line('I think RAT-2204 finished its run'), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { from: 'p-bob' }), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { byAgent: true }), ME)).toBeUndefined();
    expect(oldTaskRunNotice(line('RAT-2204 finished its run', { fromApp: 'x' }), ME)).toBeUndefined();
    expect(oldTaskRunNotice({ type: 'system', text: 'RAT-2204 finished its run' }, ME)).toBeUndefined();
  });

  it('the Mac draws an old line as the notice too', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'chat', id: 'c1', from: ME, text: 'RAT-2205 finished its run', ts: 1, byAgent: false, channel: 'ws:a' });
    store.dispatch({ type: 'chat', id: 'c2', from: ME, text: 'thanks', ts: 2, byAgent: false, channel: 'ws:a' });
    const [c1, c2] = store.getState().log;
    expect(taskRunNoticeOf(c1!, ME)).toEqual({ key: 'RAT-2205', outcome: 'done' });
    expect(taskRunNoticeOf(c2!, ME)).toBeUndefined();
  });

  it('the Mac knows which of your agent’s turns answers which notice, new or old', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    store.dispatch({ type: 'system', id: 'task-run-r1', ts: 1, channel: 'ws:a', text: 'BLG-1 finished its run', taskRun: { key: 'BLG-1', outcome: 'done' } });
    store.dispatch({ type: 'chat', id: 'c1', from: ME, text: 'BLG-2 asks a question', ts: 2, byAgent: false, channel: 'ws:a', request: 'r2' });
    store.dispatch({ type: 'chat', id: 'c2', from: ME, text: 'hello', ts: 3, byAgent: false, channel: 'ws:a', request: 'r3' });
    const found = noticesByRequest(store.getState().log, ME);
    expect([...found]).toEqual([
      ['r1', { key: 'BLG-1', outcome: 'done' }],
      ['r2', { key: 'BLG-2', outcome: 'question' }],
    ]);
  });

  it('wait for the agent outside your queue, are never your message, and dismissing one takes only its row (BLG-1422)', () => {
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    const at = (requestId: string, ts: number) => ({ type: 'agent_event' as const, owner: ME, requester: ME, requestId, event: 'queued' as const, ts, channel: 'ws:a' });
    store.dispatch({ type: 'agent_event', owner: ME, requester: ME, requestId: 'busy', event: 'started', text: '', ts: 1, channel: 'ws:a' });
    store.dispatch({ type: 'system', id: 'task-run-r1', ts: 2, channel: 'ws:a', text: 'BLG-1 finished its run', taskRun: { key: 'BLG-1', outcome: 'done', said: 'Done: tests pass.\nDetails here.' } });
    store.dispatch({ ...at('r1', 3), text: '[Beluga: an automatic notice about a task this chat started. Beluga wrote it, not your user.]' });
    store.dispatch({ ...at('mine', 4), text: 'my own words' });
    const state = store.getState();
    // Nothing of it is a person's line; its turn is marked Beluga's.
    expect(state.log.filter((l) => l.type === 'chat')).toEqual([]);
    expect(state.log.find((l) => l.type === 'agent' && l.requestId === 'r1')).toMatchObject({ fromBeluga: true });
    expect(state.log.find((l) => l.type === 'agent' && l.requestId === 'mine')).not.toHaveProperty('fromBeluga');
    // The queue above the box (and its count) has only what you wrote.
    expect(queueIn(state, 'ws:a', ME).map((q) => q.requestId)).toEqual(['mine']);
    expect(composeState(state as unknown as AppState, { buffer: '' } as UiState, ME, 'ws:a', false)).toMatchObject({ queued: 1, ids: ['mine'] });
    // The row keeps what the agent said: its first line, and more behind it.
    expect(taskRunSaid({ key: 'BLG-1', outcome: 'done', said: 'Done: tests pass.\nDetails here.' })).toEqual({ first: 'Done: tests pass.', more: true });
    // Dismiss: the row goes, its turn stays.
    store.dispatch({ type: 'task_run_dismiss', channel: 'ws:a', id: 'task-run-r1' });
    store.dispatch({ type: 'task_run_dismiss', channel: 'ws:a', id: 'mine' });
    const after = store.getState().log;
    expect(after.some((l) => l.id === 'task-run-r1')).toBe(false);
    expect(after.filter((l) => l.type === 'agent').map((l) => (l as { requestId: string }).requestId)).toEqual(['busy', 'r1', 'mine']);
  });
});
