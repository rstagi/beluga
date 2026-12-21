import { describe, expect, it } from 'vitest';
import { attachBoard } from '../src/core/board/registry.js';
import type { Session } from '../src/core/session.js';
import { finishWorktree } from '../src/core/worktree-finish.js';

/** A worktree's Finish step does the project's "When a plan is ready" for that one worktree. */

const session = (planDone: unknown, issues: ReadonlyArray<{ id: string; key: string; status: string; worktrees: string[] }>) => {
  const moved: string[] = [];
  const asked: string[] = [];
  const s = {
    workspaces: { manager: { find: (id: string) => (id === 'w1' ? { id, projectId: 'p1' } : undefined) }, askClaudeToFinish: (id: string) => void asked.push(id) },
    store: { getState: () => ({ projects: [{ id: 'p1', scripts: { planDone } }], board: { issues } }) },
  } as unknown as Session;
  attachBoard(s, { board: { move: (id: string, status: string) => void moved.push(`${id}:${status}`) }, me: () => ({}) } as never);
  return { s, moved, asked };
};

describe('finishing a worktree', () => {
  it('moves the tasks it does; with none to move, or another choice, nothing happens', () => {
    const tasks = [{ id: 'i1', key: 'ABC-1', status: 'in_progress', worktrees: ['w1'] }];
    const done = session({ do: 'status', status: 'done' }, tasks);
    expect(finishWorktree(done.s, 'w1').ok).toBe(true);
    expect(done.moved).toEqual(['i1:done']);

    const none = session({ do: 'status', status: 'done' }, []);
    expect(finishWorktree(none.s, 'w1').ok).toBe(false);
    expect(none.moved).toEqual([]);
    expect(finishWorktree(session({ do: 'pr' }, tasks).s, 'w1').ok).toBe(false);
  });

  it('asks the agent when the project says so', () => {
    const agent = session({ do: 'agent', prompt: 'Check in' }, []);
    expect(finishWorktree(agent.s, 'w1').ok).toBe(true);
    expect(agent.asked).toEqual(['w1']);
  });
});
