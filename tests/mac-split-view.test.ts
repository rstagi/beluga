import { describe, expect, it } from 'vitest';
import type { View } from '../src/core/store.js';
import { NO_SPLIT, type SplitState, closePane, follow, openBeside, prune, savedSplit, splitShowing } from '../packages/mac/src/layout/split/split-model.js';

/** Chats side by side (BLG-1498): the focused pane is the window's page; a split's chats stay together. */
const ws = (id: string): View => ({ kind: 'workspace', id, tab: 'chat' });
let n = 0;
const id = (): string => `p${++n}`;
const ids = (split: SplitState): string[] => split.panes.map((p) => (p.view.kind === 'workspace' ? p.view.id : p.view.kind));

describe('chats side by side', () => {
  it('open beside, keep the split together, and close back to one chat', () => {
    // Nothing to open beside on a page that's no chat: it just opens.
    expect(openBeside(NO_SPLIT, { kind: 'overview' }, ws('b'), 2, id).kind).toBe('alone');
    const two = openBeside(NO_SPLIT, ws('a'), ws('b'), 2, id);
    if (two.kind !== 'split') throw new Error('expected a split');
    expect([ids(two.split), two.split.focus]).toEqual([['a', 'b'], 1]);
    // No room for a third.
    expect(openBeside(two.split, ws('b'), ws('c'), 2, id).kind).toBe('full');
    // A row for a chat already in a pane focuses it; another chat shows alone, the split waiting.
    expect(follow(two.split, ws('a')).focus).toBe(0);
    expect(follow(two.split, ws('c'))).toBe(two.split);
    expect(splitShowing(two.split, ws('c'))).toBe(false);
    expect(follow(two.split, { kind: 'tasks' })).toBe(two.split);
    // Beside a chat that's alone: a new split, the one before waiting; any of its chats brings it back whole.
    const next = openBeside(two.split, ws('c'), ws('d'), 2, id);
    if (next.kind !== 'split') throw new Error('expected a split');
    expect([ids(next.split), next.split.others.map((g) => ids({ ...NO_SPLIT, ...g }))]).toEqual([['c', 'd'], [['a', 'b']]]);
    const back = follow(next.split, ws('a'));
    expect([ids(back), back.focus, back.others.map((g) => ids({ ...NO_SPLIT, ...g }))]).toEqual([['a', 'b'], 0, [['c', 'd']]]);
    // A chat is in one split at most: opened beside in another, it leaves the one it was in.
    const moved = openBeside(next.split, ws('d'), ws('a'), 3, id);
    if (moved.kind !== 'split') throw new Error('expected a split');
    expect([ids(moved.split), moved.split.others]).toEqual([['c', 'd', 'a'], []]);
    // Closing the focused pane sends the window to the one left, and ends the split.
    expect(closePane(two.split, 1)).toEqual({ split: NO_SPLIT, go: ws('a') });
    // Closing the other leaves the focused chat where it is.
    expect(closePane(two.split, 0)).toEqual({ split: NO_SPLIT });
  });

  it('a new pane takes half the focused one, and a pane that closes gives its width back', () => {
    const three = openBeside({ ...NO_SPLIT, panes: [{ id: id(), view: ws('a') }, { id: id(), view: ws('b') }], focus: 0, sizes: [0.6, 0.4] }, ws('a'), ws('c'), 4, id);
    if (three.kind !== 'split') throw new Error('expected a split');
    expect(ids(three.split)).toEqual(['a', 'c', 'b']);
    expect(three.split.sizes.map((x) => Math.round(x * 100))).toEqual([30, 30, 40]);
    const closed = closePane(three.split, 1);
    expect(closed.split.sizes.map((x) => Math.round(x * 100))).toEqual([60, 40]);
    expect(closed.go).toEqual(ws('a'));
    // A chat that's gone (archived, deleted) leaves its pane.
    expect(ids(prune(three.split, (v) => v.kind !== 'workspace' || v.id !== 'b'))).toEqual(['a', 'c']);
  });

  it('keeps only chats it can open again from a saved split', () => {
    expect(savedSplit({ panes: [{ view: ws('a') }, { view: { kind: 'tasks' } }] })).toEqual(NO_SPLIT);
    const back = savedSplit({ panes: [{ view: ws('a') }, { view: { kind: 'assistant', chat: 'x' } }], focus: 9, sizes: [3, 1], full: true });
    expect([ids(back), back.focus, back.full, back.sizes]).toEqual([['a', 'assistant'], 0, false, [0.75, 0.25]]);
  });
});
