import { describe, expect, it } from 'vitest';
import { ReportBack } from '../src/core/chat-work/report-back.js';
import { Store, initialState } from '../src/core/store.js';
import type { TrustLevel } from '../src/core/trust.js';
import { type AskedFrom, gistOf, isReportChat, isWorkChat } from '../src/shared/chat-work.js';
import { checkoutOf, vetChatRun } from '../src/agent/orchestrate.js';
import { STEERED_IN } from '../src/shared/claude-notices.js';

/** Worktrees started from a chat report back to it, and who asked follows them (BLG-1172). */

function setup(trust: Record<string, TrustLevel> = {}) {
  const store = new Store(initialState('room'));
  const records = new Map<string, { name: string; askedFrom?: AskedFrom; archived?: boolean }>([
    ['w1', { name: 'fly-23-mobile-layout' }],
    ['w2', { name: 'plain-work' }],
  ]);
  const posts: Array<[string, string]> = [];
  const viewers: Array<[string, string]> = [];
  const report = new ReportBack({
    store,
    selfId: () => 'p-me',
    worktree: (id) => {
      const r = records.get(id);
      return r && !r.archived ? r : undefined;
    },
    remember: (id, from) => records.set(id, { ...records.get(id)!, askedFrom: from }),
    post: (chat, text) => void posts.push([chat, text]),
    addViewer: (ws, peer) => (viewers.push([ws, peer]), true),
    trustOf: (peer) => trust[peer] ?? 'ask',
  });
  const ended = (requestId: string, channel: string, event: 'done' | 'error', text: string, owner = 'p-me'): void =>
    store.dispatch({ type: 'agent_event', owner, requestId, requester: 'p-me', event, text, ts: 1, channel });
  return { store, report, records, posts, viewers, ended };
}

describe('report-back', () => {
  it('a worktree started from a DM remembers it and posts there when its run finishes or fails, once per run', () => {
    const { report, records, posts, ended } = setup();
    expect(report.started('w1', { chat: 'dm:p-bob', key: 'FLY-23' })).toBeUndefined();
    expect(records.get('w1')!.askedFrom).toEqual({ chat: 'dm:p-bob', key: 'FLY-23' });
    ended('r1', 'ws:w1', 'done', 'Fixed both mobile layouts.\n\nDetails: the header now wraps.');
    ended('r1', 'ws:w1', 'done', 'again');
    ended('r2', 'ws:w1', 'error', 'Usage limit reached');
    expect(posts).toEqual([
      ['dm:p-bob', '`task:FLY-23` finished in `worktree:w1`. Fixed both mobile layouts.'],
      ['dm:p-bob', '`task:FLY-23` stopped in `worktree:w1`. Usage limit reached'],
    ]);
  });

  it('says when the worktree needs input: an approval or a question', () => {
    const { store, report, posts } = setup();
    report.started('w1', { chat: 'group:team' });
    store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Run npm install?', detail: '', channel: 'ws:w1' } });
    store.dispatch({ type: 'question_add', question: { qid: 'q1', requestId: 'r9', owner: 'p-me', channel: 'ws:w1', picked: {}, question: { kind: 'question', questions: [{ question: 'Keep the old header?', header: '', options: [], multiSelect: false }] } } });
    expect(posts).toEqual([
      ['group:team', 'The worktree fly-23-mobile-layout needs input in `worktree:w1`. Run npm install?'],
      ['group:team', 'The worktree fly-23-mobile-layout needs input in `worktree:w1`. Keep the old header?'],
    ]);
  });

  it('stays quiet for worktrees no chat asked for, other chats, archived worktrees and others’ runs', () => {
    const { report, records, posts, ended } = setup();
    ended('r1', 'ws:w2', 'done', 'Done');
    ended('r2', 'mac:assistant', 'done', 'Done');
    report.started('w1', { chat: 'room' });
    ended('r3', 'ws:w1', 'done', 'Theirs', 'p-bob');
    records.set('w1', { ...records.get('w1')!, archived: true });
    ended('r4', 'ws:w1', 'done', 'Archived');
    expect(posts).toEqual([]);
    // A chat it can't report to isn't remembered.
    expect(report.started('w2', { chat: 'ws:w9' })).toBeUndefined();
    expect(records.get('w2')!.askedFrom).toBeUndefined();
  });

  it('quotes its answer from the card when the end event says nothing', () => {
    const { store, report, posts, ended } = setup();
    report.started('w1', { chat: 'mac:assistant' });
    store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: 'r1', requester: 'p-me', event: 'text', text: 'All tests pass.', ts: 1, channel: 'ws:w1' });
    ended('r1', 'ws:w1', 'done', '');
    expect(posts).toEqual([['mac:assistant', 'The worktree fly-23-mobile-layout finished in `worktree:w1`. All tests pass.']]);
  });

  it('a message steered into the run is not the worktree finishing: it reports once the run itself ends', () => {
    const { store, report, posts, ended } = setup();
    report.started('w1', { chat: 'mac:assistant' });
    const event = (requestId: string, event: 'started' | 'text', text = ''): void => store.dispatch({ type: 'agent_event', owner: 'p-me', requestId, requester: 'p-me', event, text, ts: 1, channel: 'ws:w1' });
    event('run', 'started');
    event('steer', 'started');
    ended('steer', 'ws:w1', 'done', STEERED_IN);
    expect(posts).toEqual([]);
    ended('run', 'ws:w1', 'done', 'Setup runs in the background now.');
    expect(posts).toEqual([['mac:assistant', 'The worktree fly-23-mobile-layout finished in `worktree:w1`. Setup runs in the background now.']]);
  });

  it('a card that ends while another run still works there says nothing; the last one reports', () => {
    const { store, report, posts, ended } = setup();
    report.started('w1', { chat: 'room' });
    store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: 'next', requester: 'p-me', event: 'started', text: '', ts: 1, channel: 'ws:w1' });
    ended('first', 'ws:w1', 'error', 'Stopped by you');
    expect(posts).toEqual([]);
    ended('next', 'ws:w1', 'done', 'All done.');
    expect(posts).toEqual([['room', 'The worktree fly-23-mobile-layout finished in `worktree:w1`. All done.']]);
  });
});

describe('the person who asked follows the worktree', () => {
  it('a friend you trust (Trusted or Full) is added as a viewer', () => {
    const { report, viewers } = setup({ 'p-bob': 'full', 'p-ann': 'trusted' });
    expect(report.started('w1', { chat: 'dm:p-bob', by: { id: 'p-bob', name: 'Bob' } })).toBe('Bob can follow it as a viewer.');
    expect(report.started('w2', { chat: 'room', by: { id: 'p-ann', name: 'Ann' } })).toBe('Ann can follow it as a viewer.');
    expect(viewers).toEqual([
      ['w1', 'p-bob'],
      ['w2', 'p-ann'],
    ]);
  });

  it('someone you ask about each time, or blocked, is not; nor you', () => {
    const { report, viewers, records } = setup({ 'p-eve': 'blocked' });
    expect(report.started('w1', { chat: 'dm:p-cat', by: { id: 'p-cat', name: 'Cat' } })).toBeUndefined();
    expect(report.started('w2', { chat: 'dm:p-eve', by: { id: 'p-eve', name: 'Eve' } })).toBeUndefined();
    expect(report.started('w2', { chat: 'room', by: { id: 'p-me', name: 'Me' } })).toBeUndefined();
    expect(viewers).toEqual([]);
    // It still reports back to their chat.
    expect(records.get('w1')!.askedFrom?.chat).toBe('dm:p-cat');
  });
});

describe('chat runs orchestrate', () => {
  it('chats are the room, DMs and groups; Your Mac’s chats get reports too', () => {
    expect(['room', 'dm:p-bob', 'group:x'].every(isWorkChat)).toBe(true);
    expect(isWorkChat('mac:assistant')).toBe(false);
    expect(isReportChat('mac:assistant:abc')).toBe(true);
    expect(isReportChat('ws:w1')).toBe(false);
    expect(isReportChat(undefined)).toBe(false);
  });

  it('a git worktree or a clone made by hand is refused, pointing at task_start', () => {
    expect(checkoutOf('Bash', { command: 'git worktree add ~/Desktop/fp-mobile-fix -b fix' })).toBe('worktree');
    expect(checkoutOf('Bash', { command: 'cd repo && git -C /x worktree add ../y' })).toBe('worktree');
    expect(checkoutOf('Bash', { command: 'git clone https://github.com/a/b ~/Desktop/b' })).toBe('clone');
    expect(checkoutOf('Bash', { command: 'git worktree list' })).toBeUndefined();
    expect(checkoutOf('Bash', { command: 'echo "git status"' })).toBeUndefined();
    expect(checkoutOf('Read', { command: 'git worktree add x' })).toBeUndefined();
    expect(vetChatRun('Bash', { command: 'git worktree add ../x' }, true)).toMatch(/task_start/);
    expect(vetChatRun('Bash', { command: 'git worktree add ../x' }, false)).toMatch(/owner of this computer starts it/);
    // A friend's request in its own scratch folder may clone a repo to look at it; never a worktree.
    expect(vetChatRun('Bash', { command: 'git clone https://x/y' }, false, { clones: true })).toBeUndefined();
    expect(vetChatRun('Bash', { command: 'git worktree add ../x' }, false, { clones: true })).toBeDefined();
    expect(vetChatRun('Bash', { command: 'npm test' }, true)).toBeUndefined();
  });

  it('a report quotes the first paragraph, on one line and short', () => {
    expect(gistOf('## Done\nFixed **it** in `src/a.ts`.\n\nMore')).toBe('Done Fixed it in src/a.ts.');
    expect(gistOf('x'.repeat(400))).toHaveLength(280);
  });
});
