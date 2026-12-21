import { describe, expect, it } from 'vitest';
import { allNeeds } from '../src/companion/needs-you.js';
import { needsYou } from '../src/companion/views.js';
import { initialState, reduce } from '../src/core/store.js';

/** B2-146: a Plastic main folder that couldn't take a merged task's work waits on you, on the Mac and the phone, until it updates. */
describe('a main folder that didn’t update after a merge', () => {
  const stuck = { project: 'game', task: 'fix-jump', why: 'Plastic has newer versions of a file you changed here (m.txt)', at: 1_000 };

  it('is a NeedsYou item on both screens, with the reason', () => {
    const state = reduce(initialState('room'), { type: 'main_stuck', projectId: 'p1', stuck });
    for (const items of [allNeeds(state), needsYou(state)]) {
      const item = items.find((n) => n.id.startsWith('main-stuck:p1'));
      expect(item?.detail).toContain('m.txt');
      expect(item?.actions?.[0]?.method).toBe('needs.dismiss');
    }
  });

  it('goes once the main folder has the work', () => {
    const raised = reduce(initialState('room'), { type: 'main_stuck', projectId: 'p1', stuck });
    const cleared = reduce(raised, { type: 'main_stuck', projectId: 'p1' });
    expect(allNeeds(cleared).some((n) => n.id.startsWith('main-stuck:'))).toBe(false);
  });
});
