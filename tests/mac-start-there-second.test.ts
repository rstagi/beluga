import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';

/**
 * A second New worktree while the first is still getting a computer ready: it opens a fresh page
 * (the first one's page doesn't come back just because the new page looks like the one it was
 * started from), and both starts go on, each with its own messages.
 */

vi.mock('../packages/mac/src/lib/beluga.js', () => ({ toast: () => undefined, useBeluga: () => ({}) }));
vi.mock('../packages/mac/src/lib/actions.js', () => ({ useActions: () => ({}) }));
vi.mock('../packages/mac/src/machines/pane-clients.js', () => ({ ensureMachine: () => undefined, machineClientOf: () => client }));
vi.mock('../packages/mac/src/machines/use-machines.js', () => ({ currentMachines: () => [], refreshMachines: () => undefined }));
vi.mock('../packages/mac/src/chat/RunsOn.js', () => ({ runsOnFor: () => undefined }));
vi.mock('../packages/mac/src/chat/my-agent.js', () => ({ runtimeIn: () => 'claude' }));

type StartThere = (d: { home: never; windowUi: never; go: (v: unknown) => void }, m: MachineView, p: undefined, what: { kind: 'worktree'; text: string; opts: object }, how: { runtime: string }) => Promise<boolean>;
const { startThere } = (await import('../packages/mac/src/machines/start-there.js' as string)) as { startThere: StartThere };
const { leaveStarts, queueOnStart, resetStarts, startsNow } = await import('../packages/mac/src/machines/starts.js');

// Never answers: each start stays on its way.
const client = { store: { getState: () => ({ projects: [], view: { kind: 'overview' } }) }, call: () => new Promise(() => undefined) };
const box = { id: 'm1', name: 'build-box', platform: 'linux', status: 'online', skew: 'same', info: { at: Date.now(), runtimes: [{ id: 'claude', state: 'ready' }] } } as unknown as MachineView;
// The new-worktree page, the same each time you open it in this project.
const draft = { kind: 'draft_worktree', projectId: 'p1', back: { kind: 'overview' } };
const home = { store: { getState: () => ({ view: draft, projects: [], prefs: {} }) }, call: async () => null } as never;
const start = (text: string): void => void startThere({ home, windowUi: {} as never, go: () => undefined }, box, undefined, { kind: 'worktree', text, opts: {} }, { runtime: 'claude' });
const shown = () => startsNow().find((s) => s.shown);

describe('New worktree while another is still starting', () => {
  beforeEach(() => resetStarts());

  it('opens a fresh page, and both starts go on with their own messages', () => {
    start('fix the login bug');
    const [first] = startsNow();
    expect(shown()?.id).toBe(first!.id);
    queueOnStart(first!.id, 'and add a test');

    // New worktree: the same page as before, but the first start's page steps aside.
    leaveStarts();
    expect(shown()).toBeUndefined();
    expect(startsNow()).toHaveLength(1);

    start('speed up the build');
    const second = startsNow().find((s) => s.id !== first!.id);
    expect(shown()?.id).toBe(second!.id);
    expect(startsNow().find((s) => s.id === first!.id)).toMatchObject({ shown: false, first: 'fix the login bug', queued: ['and add a test'] });
    expect(second).toMatchObject({ first: 'speed up the build', queued: [] });
  });
});
