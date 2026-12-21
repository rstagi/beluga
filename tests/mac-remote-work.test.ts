import { describe, expect, it } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import { type RemoteSnapshot, type RemoteSource, onlyItsWork, remoteDashboards, remoteOnlyProjects, remotePlans, remoteSentinels, remoteChats, TASK_LIMIT, remoteTasks, remoteTasksIn, remoteWorkIn, tasksOf } from '../packages/mac/src/machines/remote-work.js';
import { matchRemoteChats, sidebarResults } from '../packages/mac/src/layout/sidebar-search-model.js';

/**
 * Every computer in one sidebar and every list (BLG-785): each computer's worktrees and chats under
 * the project of the same name, its other projects, plans, sentinels, tasks and dashboards, all
 * tagged; an offline computer's kept, greyed, with when it was seen; and search finding them.
 */

const NOW = 1_800_000_000_000;
const machine = (id: string, name: string, over: Partial<MachineView> = {}): MachineView => ({ id, name, platform: 'linux', version: '0.6.2', pairedAt: 0, status: 'online', skew: 'same', ...over }) as MachineView;
const box = machine('a'.repeat(16), 'build-box');
const mini = machine('b'.repeat(16), 'Mac mini at home', { status: 'offline', lastSeen: NOW - 5 * 60_000 });

const snap: RemoteSnapshot = {
  projects: [
    { id: 'p1', name: 'bob-api', workspaces: [{ id: 'm', name: 'main', kind: 'main' }, { id: 'w1', name: 'retries', kind: 'worktree' }, { id: 'c1', name: 'How do deploys work?', kind: 'chat' }] },
    { id: 'p2', name: 'scraper', workspaces: [{ id: 'w2', name: 'nightly', kind: 'worktree' }] },
  ],
  plans: [{ id: 'pl1', title: 'Card checkout', projectId: 'p1', status: 'running' }],
  sentinels: [{ id: 's1', name: 'Watch the web', projectId: 'p2', paused: true }],
  tasks: [{ id: 't1', key: 'BOB-9', title: 'Rate-limit login', status: 'todo', projectId: 'p1' }],
  dashboards: [{ id: 'd1', name: 'Signups' }],
};
const sources: RemoteSource[] = [
  { machine: box, snapshot: snap, live: true, at: NOW },
  { machine: mini, snapshot: { ...snap, projects: [{ id: 'p9', name: 'bob-api', workspaces: [{ id: 'w9', name: 'old-branch', kind: 'worktree' }] }] }, live: false, at: NOW - 10 * 60_000 },
];

describe('every computer in the sidebar', () => {
  it('lists a computer’s worktrees and chats under the project of the same name, never its main folder', () => {
    const rows = remoteWorkIn({ name: 'bob-api' }, sources);
    expect(rows.map((r) => `${r.item.name}@${r.machine.name}${r.offline ? ' (offline)' : ''}`)).toEqual(['retries@build-box', 'How do deploys work?@build-box', 'old-branch@Mac mini at home (offline)']);
  });

  it('a computer’s chats outside a project go under Chats, never as a project or under one named Chats (BLG-1426)', () => {
    const chats = { id: 'chats', name: 'Chats', workspaces: [{ id: 'c9', name: 'Plan the week', kind: 'chat' as const }] };
    const withChats: RemoteSource[] = [{ machine: box, snapshot: { ...snap, projects: [...snap.projects, chats] }, live: true, at: NOW }];
    expect(remoteChats(withChats).map((t) => t.item.name)).toEqual(['Plan the week']);
    expect(remoteWorkIn({ name: 'Chats' }, withChats)).toEqual([]);
    expect(remoteOnlyProjects([{ name: 'bob-api' }], withChats).map((t) => t.item.name)).toEqual(['scraper']);
  });

  it('a computer’s projects this Mac doesn’t have show on their own', () => {
    expect(remoteOnlyProjects([{ name: 'bob-api' }], sources).map((t) => `${t.item.name}@${t.machine.name}`)).toEqual(['scraper@build-box']);
  });
});

describe('matched by repository (BLG-1434)', () => {
  const clone: RemoteSource[] = [
    {
      machine: box,
      live: true,
      at: NOW,
      snapshot: {
        ...snap,
        projects: [
          { id: 'p1', name: 'bob-api-2', origin: 'git@github.com:bob/api.git', workspaces: [{ id: 'w1', name: 'retries', kind: 'worktree' }] },
          { id: 'p2', name: 'bob-api', origin: 'https://github.com/someone/else', workspaces: [{ id: 'w2', name: 'theirs', kind: 'worktree' }] },
          { id: 'p3', name: 'notes', workspaces: [{ id: 'w3', name: 'draft', kind: 'chat' }] },
        ],
      },
    },
  ];
  const local = { name: 'bob-api', origin: 'https://github.com/Bob/api' };

  it('a clone in a folder of another name goes under the project with the same origin, not one that only shares its name', () => {
    expect(remoteWorkIn(local, clone).map((t) => t.item.name)).toEqual(['retries']);
    expect(remoteOnlyProjects([local], clone).map((t) => t.item.name)).toEqual(['bob-api', 'notes']);
  });

  it('without an origin on either side it goes by name', () => {
    expect(remoteWorkIn({ name: 'notes', origin: 'git@github.com:me/notes.git' }, clone).map((t) => t.item.name)).toEqual(['draft']);
    expect(remoteWorkIn({ name: 'bob-api-2' }, clone).map((t) => t.item.name)).toEqual(['retries']);
  });

  it('an older computer’s snapshot without origins takes them from what it says of its projects', () => {
    const old = { ...box, info: { projects: [{ name: 'bob-api-2', origin: 'https://github.com/bob/api.git' }] } } as unknown as MachineView;
    const src: RemoteSource[] = [{ machine: old, live: true, at: NOW, snapshot: { ...snap, projects: [{ id: 'p1', name: 'bob-api-2', workspaces: [{ id: 'w1', name: 'retries', kind: 'worktree' }] }] } }];
    expect(remoteWorkIn(local, src).map((t) => t.item.name)).toEqual(['retries']);
    expect(remoteOnlyProjects([local], src)).toEqual([]);
  });
});

describe('every task on every computer (BLG-1468)', () => {
  it('a computer sends all its tasks but the archived, keeping the newest past the limit', () => {
    const issue = (n: number, archived = false) => ({ id: `t${n}`, key: `BOB-${n}`, title: `Task ${n}`, status: 'todo', projectId: 'p1', ...(archived ? { archivedAt: 1 } : {}) }) as unknown as Parameters<typeof tasksOf>[0][number];
    const many = [issue(0, true), ...Array.from({ length: TASK_LIMIT + 5 }, (_, i) => issue(i + 1))];
    const sent = tasksOf(many);
    expect(sent).toHaveLength(TASK_LIMIT);
    expect(sent.some((t) => t.id === 't0')).toBe(false);
    expect(sent.at(-1)!.id).toBe(`t${TASK_LIMIT + 5}`);
  });

  it('tasks match this Mac’s project by origin, and one this Mac has itself isn’t listed twice', () => {
    const src: RemoteSource[] = [{ machine: box, live: true, at: NOW, snapshot: { ...snap, projects: [{ id: 'p1', name: 'bob-api-2', origin: 'git@github.com:bob/api.git', workspaces: [] }], tasks: [snap.tasks[0]!, { id: 't2', key: 'BOB-10', title: 'Mine too', status: 'todo', projectId: 'p1' }] } }];
    const local = [{ name: 'bob-api', origin: 'https://github.com/bob/api' }];
    expect(remoteTasksIn(local, src, new Set(['t2'])).map((t) => [t.item.key, t.item.project])).toEqual([['BOB-9', 'bob-api-2']]);
    expect(remoteTasksIn([{ name: 'bob-api' }], src)).toEqual([]);
  });
});

describe('every list', () => {
  it('plans, sentinels, tasks and dashboards come tagged, with their project there', () => {
    expect(remotePlans([sources[0]!]).map((t) => [t.item.title, t.item.project, t.machine.name])).toEqual([['Card checkout', 'bob-api', 'build-box']]);
    expect(remoteSentinels([sources[0]!]).map((t) => [t.item.name, t.item.project, t.item.paused])).toEqual([['Watch the web', 'scraper', true]]);
    expect(remoteTasks([sources[0]!]).map((t) => [t.item.key, t.item.project])).toEqual([['BOB-9', 'bob-api']]);
    expect(remoteDashboards([sources[0]!]).map((t) => t.item.name)).toEqual(['Signups']);
  });

  it('a demo computer is only the work it says it runs', () => {
    const only = onlyItsWork(snap, [{ channel: 'ws:w1' }]);
    expect(only.projects).toEqual([{ id: 'p1', name: 'bob-api', workspaces: [{ id: 'w1', name: 'retries', kind: 'worktree' }] }]);
    expect(only.plans).toEqual([]);
  });
});

describe('search finds chats on every computer', () => {
  it('by name or project, tagged with the computer', () => {
    const found = matchRemoteChats('retr', sources);
    expect(found).toEqual([{ machine: { id: box.id, name: 'build-box' }, id: 'w1', label: 'retries', detail: 'bob-api · build-box' }]);
    expect(matchRemoteChats('bob', sources).map((m) => m.label)).toEqual(['retries', 'How do deploys work?', 'old-branch']);
  });

  it('lists them after this Mac’s chats, and their messages after this Mac’s', () => {
    const hit = { channel: 'ws:w1', place: 'retries', ts: 1, count: 1, titleRanges: [], excerpts: [] };
    const results = sidebarResults('retry', [], { query: 'retry', hits: [] }, { chats: matchRemoteChats('retries', sources), messages: [{ machine: { id: box.id, name: 'build-box' }, id: 'w1', label: 'retries', detail: 'build-box', hit }] });
    expect(results.map((r) => r.type)).toEqual(['remote', 'remote', 'all', 'ask']);
  });
});
