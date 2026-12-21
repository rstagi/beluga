import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockBackend } from '../src/agent/mock.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { PeerClient } from '../src/net/peer-client.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { attach } from './helpers.js';
import type { Action, AppState } from '../src/core/store.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { dockCount, projectTally, signalOf, unreadEntries, workspaceSignal } from '../packages/mac/src/layout/attention-model.js';
import { remindTime } from '../src/shared/remind.js';
import { remindLaterNotice } from '../src/core/notify.js';
import { launchTriage } from '../src/core/triage/launch.js';
import { mutedByLater } from '../src/core/triage/facts.js';
import { freshNeeds, needsYou } from '../src/companion/needs-you.js';

/** Quiet while your agent fixes it, and Remind Me Later on a conversation (BLG-748, kept in the triage records since BLG-770). */

const NOW = new Date(2026, 10, 7, 11, 0).getTime(); // a Saturday, 11:00 local
const HOUR = 3_600_000;
const MINUTE = 60_000;

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'beluga/w', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over,
});
const project = (...workspaces: Workspace[]): Project => ({ id: 'p1', name: 'api', root: '/p', base: 'origin/main', workspaces });

const apply = (s: AppState, ...actions: Array<Action | ScreenAction>): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const stateOf = (...workspaces: Workspace[]): AppState =>
  apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [project(...workspaces)] });
const run = (event: 'started' | 'done' | 'awaiting_approval', channel = 'ws:auth'): Action => ({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event, text: event === 'done' ? 'Fixed.' : '', ts: 5, channel });
const failing: Action = { type: 'pr', id: 'auth', pr: { number: 1, url: 'u', state: 'OPEN', title: 't', draft: false, checks: 'failing' } };
const overview: ScreenAction = { type: 'view', view: { kind: 'overview' } };
const inAuth: ScreenAction = { type: 'view', view: { kind: 'workspace', id: 'auth', tab: 'chat' } };

afterEach(() => vi.useRealTimers());

describe('failing checks or a conflict while your agent works on them', () => {
  it('reads as working, not as a problem, and is red again if it is still failing when the agent stops', () => {
    const s = apply(stateOf(ws({ id: 'auth', name: 'add-auth' })), overview, failing);
    expect(signalOf(s, 'ws:auth', 'auth')).toMatchObject({ level: 'needs', need: 'checks' });
    // You click Fix in the worktree: your agent starts there.
    const fixing = apply(s, inAuth, run('started'));
    expect(signalOf(fixing, 'ws:auth', 'auth')).toMatchObject({ level: 'working', working: true });
    expect(signalOf(fixing, 'ws:auth', 'auth').need).toBeUndefined();
    const stopped = apply(fixing, run('done'), overview);
    expect(signalOf(stopped, 'ws:auth', 'auth')).toMatchObject({ level: 'needs', need: 'checks' });
  });

  it('does the same for a merge conflict, but an approval still needs you while it works', () => {
    const s = apply(stateOf(ws({ id: 'auth' })), inAuth, { type: 'conflicts', id: 'auth', files: ['a.ts'] }, run('started'));
    expect(signalOf(s, 'ws:auth', 'auth')).toMatchObject({ level: 'working' });
    const asks = apply(s, { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Bash', detail: '', channel: 'ws:auth' } });
    expect(signalOf(asks, 'ws:auth', 'auth')).toMatchObject({ level: 'needs', need: 'approval' });
  });
});

describe('Remind Me Later choices', () => {
  it('reminds you 5 or 15 minutes on, an hour or three on, tomorrow morning, or next Monday morning', () => {
    expect(remindTime('minutes5', NOW)).toBe(NOW + 5 * MINUTE);
    expect(remindTime('minutes15', NOW)).toBe(NOW + 15 * MINUTE);
    expect(remindTime('hour', NOW)).toBe(NOW + HOUR);
    expect(remindTime('hours', NOW)).toBe(NOW + 3 * HOUR);
    expect(remindTime('tomorrow', NOW)).toBe(new Date(2026, 10, 8, 8, 0).getTime());
    expect(remindTime('week', NOW)).toBe(new Date(2026, 10, 9, 8, 0).getTime());
    // From a Monday: the Monday after.
    expect(remindTime('week', new Date(2026, 10, 9, 10, 0).getTime())).toBe(new Date(2026, 10, 16, 8, 0).getTime());
  });

  it('crosses a month and a year end', () => {
    const eve = new Date(2026, 11, 31, 23, 30).getTime();
    expect(remindTime('hour', eve)).toBe(new Date(2027, 0, 1, 0, 30).getTime());
    expect(remindTime('tomorrow', eve)).toBe(new Date(2027, 0, 1, 8, 0).getTime());
  });
});

describe('a conversation put off till later', () => {
  const later = ws({ id: 'auth', name: 'add-auth' });
  const putOff = (s: AppState, until = NOW + HOUR): AppState => apply(s, { type: 'triage_set', channel: 'ws:auth', record: { snoozed: { at: NOW, until, seen: [] } } });
  const stateWith = (...workspaces: Workspace[]): AppState => putOff(stateOf(...workspaces));
  const news = (s: AppState): AppState => apply(s, overview, run('started'), run('done'), { type: 'chat', id: 'c1', from: 'me', text: 'hm', ts: 6, byAgent: true, channel: 'ws:auth' });

  it('hides its news and failing checks, and leaves the Unread section, tallies and Dock', () => {
    vi.useFakeTimers({ now: NOW });
    const s = apply(news(stateWith(later)), failing);
    expect(workspaceSignal(s, later, NOW)).toMatchObject({ level: 'idle', unread: 0, remindAt: NOW + HOUR });
    expect(unreadEntries(s)).toEqual([]);
    expect(projectTally(s, s.projects[0]!)).toMatchObject({ unread: 0, needs: 0 });
    expect(dockCount(s)).toBe(0);
  });

  it('still shows your agent at work; what it asks you waits for the reminder (BLG-74)', () => {
    vi.useFakeTimers({ now: NOW });
    const s = apply(stateWith(later), overview, run('started'));
    expect(workspaceSignal(s, later, NOW)).toMatchObject({ level: 'working' });
    // Later wins over Needs input: a new ask stays out of the Inbox till the reminder.
    const asks = apply(s, run('awaiting_approval'), { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Bash', detail: '', channel: `ws:${later.id}` } });
    expect(workspaceSignal(asks, later, NOW)).toMatchObject({ remindAt: NOW + HOUR });
    expect(workspaceSignal(asks, later, NOW).need).toBeUndefined();
    expect(unreadEntries(asks)).toEqual([]);
    expect(projectTally(asks, asks.projects[0]!)).toMatchObject({ needs: 0 });
    // Once its time comes, it needs you again.
    expect(workspaceSignal(asks, later, NOW + 2 * HOUR)).toMatchObject({ level: 'needs', need: 'approval' });
  });

  it("leaves the phone's Needs You list till its time, whatever the setting (BLG-74)", () => {
    vi.useFakeTimers({ now: NOW });
    const ask: Action = { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Bash', detail: '', channel: `ws:${later.id}` } };
    const asks = apply(stateWith(later), ask);
    expect(needsYou(asks).map((n) => n.id)).toEqual([]);
    const loud = { ...asks, prefs: { ...asks.prefs, notify: { ...asks.prefs.notify, muteLater: false } } };
    expect(needsYou(loud).map((n) => n.id)).toEqual([]);
    vi.setSystemTime(NOW + 2 * HOUR);
    expect(needsYou(asks).map((n) => n.id)).toEqual(['approval:a1']);
  });

  it('pushes nothing to the phone about it, and nothing when its time ends (BLG-74)', () => {
    vi.useFakeTimers({ now: NOW });
    const first = freshNeeds(stateWith(later), undefined);
    const asks = apply(stateWith(later), { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Bash', detail: '', channel: `ws:${later.id}` } });
    const during = freshNeeds(asks, first.seen);
    expect(during.fresh).toEqual([]);
    vi.setSystemTime(NOW + 2 * HOUR);
    expect(freshNeeds(asks, during.seen).fresh).toEqual([]);
    // Without a snooze, a new ask is news.
    const plain = apply(stateOf(later), { type: 'approval_add', approval: { id: 'a2', kind: 'tool', title: 'Bash', detail: '', channel: `ws:${later.id}` } });
    expect(freshNeeds(plain, freshNeeds(stateOf(later), undefined).seen).fresh.map((n) => n.id)).toEqual(['approval:a2']);
  });

  it('shows it all again once its time has come', () => {
    const s = news(stateWith(later));
    expect(workspaceSignal(s, later, NOW + 2 * HOUR)).toMatchObject({ level: 'unread' });
  });

  it('keeps its desktop notices quiet meanwhile, your agent asking too (BLG-74)', () => {
    const state = stateWith(later, ws({ id: 'other' }));
    expect(remindLaterNotice(state, { kind: 'problems', channel: 'ws:auth' }, NOW)).toBe(true);
    expect(remindLaterNotice(state, { kind: 'done', channel: 'ws:auth' }, NOW)).toBe(true);
    expect(remindLaterNotice(state, { kind: 'needsYou', channel: 'ws:auth' }, NOW)).toBe(true);
    expect(mutedByLater(state, 'ws:auth', NOW)).toBe(true);
    expect(mutedByLater(state, 'ws:other', NOW)).toBe(false);
    expect(mutedByLater(state, 'ws:auth', NOW + 2 * HOUR)).toBe(false);
    // Settings › Notifications › Mute Chats in Later off: your agent asking tells you again.
    const loud = { ...state, prefs: { ...state.prefs, notify: { ...state.prefs.notify, muteLater: false } } };
    expect(mutedByLater(loud, 'ws:auth', NOW)).toBe(false);
    expect(remindLaterNotice(loud, { kind: 'needsYou', channel: 'ws:auth' }, NOW)).toBe(false);
    expect(remindLaterNotice(loud, { kind: 'done', channel: 'ws:auth' }, NOW)).toBe(true);
    expect(remindLaterNotice(state, { kind: 'done', channel: 'ws:other' }, NOW)).toBe(false);
    expect(remindLaterNotice(state, { kind: 'done', channel: 'ws:auth' }, NOW + 2 * HOUR)).toBe(false);
  });

});

describe('Remind Me Later through the daemon', () => {
  it('works with the categories off, shows it again on request, carries an old reminder in, and refuses a time gone by', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-remind-'));
    const files = new WorkspaceStore(home);
    files.saveConfig({ roots: [], projects: [], hidden: [] });
    const manager = new WorkspaceManager(files);
    const store = new Store(initialState('demo'));
    const session = new Session({
      client: new PeerClient({ url: 'ws://127.0.0.1:1', keys: deriveKeys(generateSecret()), profile: { name: 'kay', shares: [], agent: true } }),
      store,
      shares: new ShareService([]),
      workspaces: manager,
      agentCwd: home,
      createAgent: (bridge) => createMockBackend(bridge, 0),
    });
    const client = attach(session);
    const stopTriage = launchTriage({ session, store, demo: true });
    try {
      const controller = session.workspaces!;
      await controller.refresh();
      const chat = (await controller.newChat('chats', 'Later', undefined, { quiet: true }))!;
      const channel = `ws:${chat.id}`;
      const reminders = () => store.getState().inbox.filter((n) => n.title === 'Reminder: Later');
      // With the sidebar categories off (the default), as with them on.
      expect(store.getState().prefs.chatCategories).toBe(false);
      const at = Date.now() + HOUR;
      await client.api.triage.snooze(channel, at);
      expect(store.getState().triage[channel]?.snoozed?.until).toBe(at);
      // Show Again Now: no reminder for that.
      await client.api.triage.wake(channel);
      expect(store.getState().triage[channel]?.snoozed).toBeUndefined();
      expect(reminders()).toEqual([]);
      // Settling still needs the categories.
      await expect(client.api.triage.settle(channel)).rejects.toThrow('Chat categories are off');
      await expect(client.api.triage.snooze(channel, Date.now() - 1000)).rejects.toThrow('future');
      // An old Remind Me Later on the worktree's record (before BLG-770): carried in once, cleared there, and due now: one reminder.
      manager.setRemindAt(chat.id, Date.now() - 1);
      await controller.refresh();
      await vi.waitFor(() => expect(reminders()).toHaveLength(1));
      expect(store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === chat.id)?.remindAt).toBeUndefined();
      expect(new WorkspaceStore(home).loadRecords().find((r) => r.id === chat.id)?.remindAt).toBeUndefined();
      await controller.refresh();
      expect(reminders()).toHaveLength(1);
    } finally {
      stopTriage();
      client.close();
      await session.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
