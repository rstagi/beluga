import { afterEach, describe, expect, it } from 'vitest';
import { failureOf } from '../src/shared/step-failure.js';
import { attemptStep } from '../packages/mac/src/lib/step-attempt.js';
import { closeSheet, currentSheet } from '../packages/mac/src/lib/sheets.js';

/** A branch step never fails in silence (BLG-1428): it threw, said { ok: false }, or the daemon warned while it ran. */

type Toast = { id: number; text: string; level: 'info' | 'success' | 'warn' | 'error' };
const client = (): { store: { getState: () => { toast?: Toast } }; say: (t: Toast) => void } => {
  let toast: Toast | undefined;
  return { store: { getState: () => (toast ? { toast } : {}) }, say: (t) => void (toast = t) };
};
const step = { id: 'push_main', label: 'Push main to origin' };

afterEach(() => closeSheet());

describe('a branch step that didn’t go', () => {
  it('reads a failed answer in its own words, or its reason and files', () => {
    expect(failureOf({ ok: true, message: 'Merged' })).toBeUndefined();
    expect(failureOf({ kind: 'pushed' })).toBeUndefined();
    expect(failureOf({ ok: false, message: 'gh is signed out' })).toBe('gh is signed out');
    expect(failureOf({ ok: false, reason: 'conflict', files: ['a.ts'] })).toBe('It conflicts with what is on main now: a.ts');
  });

  it('opens the alert when the step throws', async () => {
    await attemptStep(client(), 'w1', step, () => Promise.reject(new Error('rebase stopped')));
    expect(currentSheet()).toMatchObject({ kind: 'step_failed', wsId: 'w1', step: 'push_main', error: 'rebase stopped' });
  });

  it('opens the alert when the daemon warned while it ran, and not for an older warning or a success', async () => {
    const c = client();
    c.say({ id: 1, text: 'old warning', level: 'warn' });
    await attemptStep(c, 'w1', step, async () => ({ kind: 'pushed' }));
    expect(currentSheet()).toBeUndefined();
    await attemptStep(c, 'w1', step, async () => c.say({ id: 2, text: 'Didn’t push: origin/main changed the same lines', level: 'warn' }));
    expect(currentSheet()).toMatchObject({ kind: 'step_failed', error: 'Didn’t push: origin/main changed the same lines' });
  });
});
