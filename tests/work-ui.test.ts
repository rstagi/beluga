import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import type { PullRequest, SearchHit } from '../src/core/work-store.js';
import type { PeerInfo } from '../src/protocol.js';
import { searchCursorRow, searchModel, terminalBarModel, usageModel } from '../src/ui/work-models.js';
import { TUNNEL_LABELS, inboxMenu, settingsMenu } from '../src/ui/settings-menus.js';
import { type WorkMenuKind, workMenuSpec } from '../src/ui/work-menus.js';
import { workspaceHeaderModel, type Model, type Zone } from '../src/ui/workspace-models.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

type Lines = Model['lines'];
const text = (lines: Lines): string[] => lines.map((l) => l.map((s) => s.text).join(''));
const ids = (spec: { options: readonly { id: string }[] } | null | undefined): string[] => (spec ? spec.options.map((o) => o.id) : []);
const zoneText = (line: Lines[number], z: Zone): string => line.map((s) => s.text).join('').slice(z.x0, z.x1 + 1);

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w1', projectRoot: '/p', name: 'fix-auth', path: '/wt/fix-auth', kind: 'worktree', branch: 'beluga/fix-auth', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 2, ahead: 3, behind: 0 }, ...over,
});
const usage = (tokens: number, cost = 0) => ({ input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, cost, runs: 1 });
const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1', name: 'app', root: '/p', base: 'origin/main',
  workspaces: [ws({ id: 'main', name: 'main', kind: 'main', branch: 'main', status: { changed: 0, ahead: 0, behind: 0 } }), ws({})],
  ...over,
});
const peer = (peerId: string, name: string, over: Partial<PeerInfo> = {}): PeerInfo => ({ peerId, name, shares: [], agent: true, ...over });
const ME = peer('me000001', 'kayra');
const withProjects = (projects: readonly Project[], s: AppState = initialState('room')): AppState => reduce(s, { type: 'projects', projects });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 12, url: 'https://github.com/x/y/pull/12', state: 'OPEN', title: 'Fix auth', draft: false, checks: 'passing', ...over });
const spec = (s: AppState, m: WorkMenuKind) => workMenuSpec(s, m);

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------- work-models

describe('searchModel', () => {
  const hit = (over: Partial<SearchHit> = {}): SearchHit => ({ channel: 'ws:w1', place: 'app › fix-auth', ts: 1_700_000_000_000, count: 1, titleRanges: [], excerpts: [{ who: 'kayra', ts: 1, text: 'the login token expires early', ranges: [[10, 15]] }], ...over });

  it('draws two rows per hit with zones for both, marks the cursor and archived places', () => {
    const hits = [hit(), hit({ place: 'old-chat', archived: true, title: 'old-chat', titleRanges: [[0, 3]], count: 0, excerpts: [] })];
    const s = reduce(reduce(initialState('r'), { type: 'search', search: { query: 'token', hits, searched: 5 } }), { type: 'search_cursor', cursor: 1 });
    const m = searchModel(s, 80);
    const lines = text(m.lines);
    expect(lines[0]).toBe('2 chats for "token" in 5 conversations');
    expect(lines[2]).toMatch(/^ {2}app › fix-auth/);
    expect(lines[3]).toContain('token');
    expect(lines[4]).toMatch(/^▸ old-chat \(archived\)/);
    expect(m.zones.map((z) => [z.y, z.action])).toEqual([
      [2, { type: 'search_hit', index: 0 }],
      [3, { type: 'search_hit', index: 0 }],
      [4, { type: 'search_hit', index: 1 }],
      [5, { type: 'search_hit', index: 1 }],
    ]);
    expect(m.zones.every((z) => z.x0 === 0 && z.x1 === 79)).toBe(true);
    expect(m.zones[0]!.hint).toBe('Open app › fix-auth');
    // the matched word is underlined
    expect(m.lines[3]!.find((seg) => seg.underline)?.text).toBe('token');
    // a chat found by its name alone shows its name, marked
    expect(m.lines[5]!.find((seg) => seg.underline)?.text).toBe('old');
    expect(searchCursorRow(s)).toBe(4);
    expect(lines[4]!.length).toBe(80);
  });
});

describe('usageModel', () => {
  const agentWt = ws({ id: 'ag', name: 'agent-wt', external: true, path: '/p/.claude/worktrees/agent-1', usage: usage(50_000) });
  const otherTool = ws({ id: 'ext', name: 'other-tool', external: true, path: '/elsewhere/wt' });
  const make = (): AppState => {
    const p = project({
      workspaces: [
        ws({ id: 'main', name: 'main', kind: 'main', branch: 'main', usage: usage(1000, 0.5) }),
        ws({ id: 'small', name: 'small', usage: usage(2000, 0.25) }),
        ws({ id: 'big', name: 'big' }),
        ws({ id: 'chat', name: 'question', kind: 'chat', usage: usage(3000, 1) }),
        ws({ id: 'gone', name: 'gone', archived: true }),
        ws({ id: 'empty', name: 'empty' }),
        agentWt,
        otherTool,
      ],
    });
    const s = withProjects([p]);
    return reduce(s, { type: 'disk', sizes: { main: 50 * 1024 ** 2, small: 1024 ** 2, big: 200 * 1024 ** 2, gone: 999 * 1024 ** 2, ag: 500 * 1024 ** 2, ext: 2 * 1024 ** 2 } });
  };

  it('sorts rows biggest first, skips archived, empty and agent worktrees, and totals', () => {
    const m = usageModel(make(), 120);
    const lines = text(m.lines);
    // totals: disk excludes main (big 200MB + ext 2MB + small 1MB); tokens & cost include everything shown
    expect(lines[0]).toBe('Worktrees take 203 MB   ·   agents used 6k tokens (≈ $1.75)');
    const rows = lines.slice(4);
    const names = rows.map((l) => l.replace(/^. app › (\S+).*$/, '$1'));
    expect(names).toEqual(['big', 'main', 'other-tool', 'small', 'question']);
    expect(lines.join('\n')).not.toMatch(/agent-wt|gone|empty/);
    expect(rows[0]).toMatch(/^⌥ app › big/);
    expect(rows[1]).toMatch(/^⌂ app › main/);
    expect(rows[4]).toMatch(/^◇ app › question/);
    expect(rows[4]).toContain('$1.00');
  });

  it('offers Archive only for worktrees Beluga made', () => {
    const m = usageModel(make(), 120);
    const archives = m.zones.filter((z) => z.action.type === 'ws');
    expect(archives.map((z) => z.action)).toEqual([
      { type: 'ws', id: 'big', action: 'archive' },
      { type: 'ws', id: 'small', action: 'archive' },
    ]);
    expect(archives[0]!.hint).toBe('Archive big to free 200 MB');
    for (const z of archives) expect(zoneText(m.lines[z.y]!, z)).toBe(' Archive ');
    const opens = m.zones.filter((z) => z.action.type === 'open_ws');
    expect(opens.map((z) => (z.action.type === 'open_ws' ? z.action.id : ''))).toEqual(['big', 'main', 'ext', 'small', 'chat']);
    expect(opens.every((z) => z.x0 === 0)).toBe(true);
  });
});

describe('terminalBarModel', () => {
  const opts = { hasRun: true, hasSetup: true, focused: false };

  it('shows Stop while running and Restart once it stopped', () => {
    const running = terminalBarModel('w1', [{ key: 'w1:run', label: 'Run', running: true }], 'w1:run', 100, { ...opts, hasSetup: false });
    expect(running.zones.at(-1)!.action).toEqual({ type: 'ws', id: 'w1', action: 'stop_run' });
    expect(zoneText(running.lines[0]!, running.zones.at(-1)!)).toBe(' Stop ');
    const stopped = terminalBarModel('w1', [{ key: 'w1:run', label: 'Run', running: false, exitCode: 0 }], 'w1:run', 100, opts);
    expect(zoneText(stopped.lines[0]!, stopped.zones[1]!)).toBe(' Restart ');
    expect(stopped.zones[1]!.action).toEqual({ type: 'ws', id: 'w1', action: 'run' });
  });
});

// ---------------------------------------------------------------- settings-menus

describe('settingsMenu', () => {
  const s = (): AppState => reduce(initialState('r'), { type: 'welcome', self: ME });

  it('people section lists others here and remembered people who are away', () => {
    const st = reduce(s(), { type: 'peers', peers: [ME, peer('fr000001', 'ana')] });
    const m = settingsMenu(st, 'people', { remembered: { fr000001: { name: 'ana', trust: 'trusted' }, aw000001: { name: 'bob', trust: 'full' } } });
    expect(ids(m)).toEqual(['p-default', 'p-person:fr000001', 'p-forget:aw000001', 'set-tunnel', 'set-back']);
    expect(m.options[2]!.label).toBe('bob (not here)');
    expect(m.options[2]!.hint).toMatch(/^Full trust/);
    expect(m.options[3]!.hint).toMatch(new RegExp(`^${TUNNEL_LABELS.auto.replace(/[()]/g, '\\$&')}`));
    expect(ids(settingsMenu(s(), 'people'))).toEqual(['p-default', 'set-tunnel', 'set-back']);
  });
});

describe('inboxMenu', () => {
  it('filters, and clears one by one', () => {
    let s = reduce(initialState('r'), { type: 'notice_add', notice: { kind: 'needsYou', tag: 'approval', title: 'Run tests?', body: '' } });
    s = reduce(s, { type: 'notice_add', notice: { kind: 'mentions', tag: 'mention', title: 'bob mentioned you', body: '@kay look' } });
    s = reduce(s, { type: 'notice_read', id: 2 });
    const titles = (spec: { options: readonly { id: string; label: string }[] }): string[] => spec.options.filter((o) => o.id.startsWith('notice')).map((o) => o.label.trim());
    expect(titles(inboxMenu(s, { filter: 'unread' }))).toEqual(['● Run tests?']);
    expect(titles(inboxMenu(s, { filter: 'mentions' }))).toEqual(['bob mentioned you']);
    expect(inboxMenu(s, { filter: 'needsYou' }).options.find((o) => o.id === 'inbox-filter')).toMatchObject({ label: 'Showing: Needs you', hint: 'Enter for Mentions' });
    const read = reduce(s, { type: 'notice_read' });
    expect(inboxMenu(read, { filter: 'unread' }).intro[0]).toBe('Nothing unread.');
    expect(ids(inboxMenu(read))).not.toContain('inbox-read');
    const manage = inboxMenu(s, { manage: true });
    expect(manage.title).toBe('Inbox › Clear');
    expect(ids(manage)).toEqual(['notice-x:2', 'notice-x:1', 'inbox-clear', 'inbox-back']);
    expect(manage.options[0]!.label).toBe('× bob mentioned you');
    expect(ids(inboxMenu(initialState('r'), { manage: true }))).toEqual(['inbox-back']);
  });

  it('shows at most 30 notices', () => {
    let s = initialState('r');
    for (let i = 0; i < 35; i++) s = reduce(s, { type: 'notice_add', notice: { kind: 'done', title: `n${i}`, body: '' } });
    expect(ids(inboxMenu(s)).filter((id) => id.startsWith('notice:'))).toHaveLength(30);
  });
});

// ---------------------------------------------------------------- work-menus

describe('workMenuSpec', () => {
  const base = (): AppState => withProjects([project()]);

  it('pr: passing or merged PRs have no fix / update', () => {
    const passing = reduce(base(), { type: 'pr', id: 'w1', pr: pr() });
    expect(ids(spec(passing, { kind: 'pr', id: 'w1' }))).toEqual(['pr-open', 'pr-update', 'pr-refresh', 'pr-edit-prompt', 'close']);
    const merged = reduce(base(), { type: 'pr', id: 'w1', pr: pr({ state: 'MERGED', checks: 'failing' }) });
    expect(ids(spec(merged, { kind: 'pr', id: 'w1' }))).toEqual(['pr-open', 'pr-refresh', 'pr-edit-prompt', 'close']);
  });
});

// ---------------------------------------------------------------- workspace header overflow

describe('workspaceHeaderModel overflow and hidden buttons', () => {
  const header = (s: AppState, width: number): Model => workspaceHeaderModel(s, s.projects[0]!.workspaces[1]!, width);
  const wsActions = (m: Model): string[] => m.zones.flatMap((z) => (z.action.type === 'ws' ? [z.action.action] : []));

  it('puts the buttons that do not fit under a last "⋯ More" zone (enabled ones only)', () => {
    const m = header(withProjects([project()]), 60);
    expect(wsActions(m)).toEqual(['review_claude', 'commit']);
    const more = m.zones.at(-1)!;
    expect(more.action.type).toBe('ws_more');
    expect(more.y).toBe(1);
    expect(zoneText(m.lines[1]!, more)).toBe(' ⋯ More ');
    expect(more.x1).toBeLessThan(60);
    if (more.action.type !== 'ws_more') throw new Error('expected ws_more');
    expect(more.action.id).toBe('w1');
    // Merge (uncommitted changes) is disabled, so it's left out
    expect(more.action.actions.map((a) => a.action)).toEqual(['pr', 'fork', 'finder', 'archive', 'share']);
    expect(more.hint).toBe('PR, Fork, Finder, Archive, Share');
  });

  it('hides buttons listed in hiddenButtons, but never "Solve conflict"', () => {
    let s = withProjects([project()], initialState('r', 'ask', { hiddenButtons: ['review_claude', 'merge', 'share'] }));
    expect(wsActions(header(s, 200))).toEqual(['commit', 'pr', 'fork', 'finder', 'archive']);
    s = reduce(s, { type: 'conflicts', id: 'w1', files: ['a.ts'] });
    expect(wsActions(header(s, 200))).toContain('merge_claude');
    const shown = reduce(withProjects([project()]), { type: 'conflicts', id: 'w1', files: ['a.ts'] });
    expect(wsActions(header(shown, 200))).toContain('merge_claude');
  });
});
