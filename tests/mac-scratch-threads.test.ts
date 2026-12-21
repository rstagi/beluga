import { describe, expect, it } from 'vitest';
import type { Workspace } from '../src/workspaces/types.js';
import { ALL, mergeScratch, pickedThread, scratchThreads, stepThread } from '../packages/mac/src/layout/panel/scratch-threads.js';

const ws = (id: string, parent: string, startedAt: number, archived = false): Workspace =>
  ({ id, name: id.toUpperCase(), archived, thread: { parent, startedAt } }) as unknown as Workspace;

describe('scratchThreads', () => {
  const all = [ws('b', 'ws:top', 2), ws('a', 'ws:top', 1), ws('a1', 'ws:a', 3), ws('gone', 'ws:top', 4, true), ws('other', 'ws:x', 1)];

  it('lists a chat’s threads in start order, each followed by its own, without archived ones', () => {
    expect(scratchThreads(all, 'ws:top')).toEqual([
      { id: 'a', title: 'A', depth: 1 },
      { id: 'a1', title: 'A1', depth: 2 },
      { id: 'b', title: 'B', depth: 1 },
    ]);
    expect(scratchThreads(all, 'ws:none')).toEqual([]);
  });

  it('falls back to the chat’s own folder when the picked thread is gone, and steps within bounds', () => {
    const threads = scratchThreads(all, 'ws:top');
    expect(pickedThread(threads, 'gone')).toBeUndefined();
    expect(pickedThread(threads, 'b')).toBe('b');
    expect(stepThread(threads, undefined, 1)).toBe('a');
    expect(stepThread(threads, undefined, -1)).toBe(ALL);
    expect(stepThread(threads, ALL, -1)).toBe(ALL);
    expect(pickedThread(threads, ALL)).toBe(ALL);
    expect(stepThread(threads, 'b', 1)).toBe('b');
    expect(stepThread(threads, 'a', -1)).toBeUndefined();
  });

  it('merges every folder newest first, leaving out what you sent', () => {
    const merged = mergeScratch([{ files: [{ path: 'a.png', mtime: 1 }, { path: 'sent/x.png', mtime: 9 }] }, undefined, { files: [{ path: 'a.png', mtime: 5 }] }], (p) => !p.startsWith('sent/'));
    expect(merged.map((m) => m.key)).toEqual(['2:a.png', '0:a.png']);
  });
});
