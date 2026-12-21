import { describe, expect, it } from 'vitest';
import { localOnlyIndex, localOnlyOf, localOnlyText } from '../packages/mac/src/chat/local-only-model.js';

/** A worktree chat's "merged on this Mac only" line: when it shows, and which row it goes under. */

describe('the chat’s merged-here-only line', () => {
  it('shows only for commits in local main that aren’t on the upstream', () => {
    const u = localOnlyOf([{ localMain: true, date: 300 }, { localMain: true, date: 200 }, { date: 400 }], 'origin/main', 'main');
    expect(u).toEqual({ branch: 'main', upstream: 'origin/main', count: 2, until: 300 });
    expect(localOnlyText(u!)).toBe('Merged into main on this Mac only: not pushed to origin/main yet');
    // Not pushed but not merged either (a worktree's normal state): no line.
    expect(localOnlyOf([{ date: 100 }], 'origin/main', 'main')).toBeUndefined();
    expect(localOnlyOf([{ localMain: true, date: 100 }], undefined, 'main')).toBeUndefined();
  });

  it('goes under the chat’s last merged line, else under the turn that made the newest merged commit', () => {
    const rows = [
      { type: 'chat', ts: 10 },
      { type: 'agent', ts: 20, endTs: 40 },
      { type: 'system', ts: 45, merged: { into: 'the main folder' } },
      { type: 'chat', ts: 50 },
    ];
    expect(localOnlyIndex(rows, 30)).toBe(3);
    const plain = rows.filter((r) => !('merged' in r));
    expect(localOnlyIndex(plain, 30)).toBe(2);
    expect(localOnlyIndex(plain, 99)).toBe(3);
  });
});
