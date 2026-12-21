import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { alwaysChoices } from '../src/core/approval-choices.js';
import { needsYou } from '../src/companion/needs-you.js';
import { type Approval, Store, initialState } from '../src/core/store.js';

/**
 * B2-137: every place that answers an approval offers the same Always, drawn from the approval
 * itself, with the labels it had before.
 */

const mac = (...parts: string[]): string => readFileSync(path.join('packages', 'mac', 'src', ...parts), 'utf8');
const approval = (extra: Partial<Approval>): Approval => ({ id: 'a1', kind: 'tool', title: 'b137 wants to use archive_worktree', detail: '', ...extra });
const phoneAlways = (a: Approval): unknown[][] => {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'approval_add', approval: a });
  return needsYou(store.getState())
    .find((n) => n.id === `approval:${a.id}`)!
    .actions.filter((x) => x.tone === 'plain')
    .map((x) => [x.label, x.args[0]]);
};

describe('an approval’s Always', () => {
  it('is offered from the approval, with the labels it had', () => {
    expect(alwaysChoices(approval({}))).toEqual([{ answer: 'always', label: 'Always allow' }]);
    expect(alwaysChoices(approval({ kind: 'secret', project: 'shop' }))).toEqual([{ answer: 'project', label: 'Always for shop' }, { answer: 'always', label: 'Always' }]);
  });

  it('is not offered on a once card, a secret asked once, or a chain (only your agent’s Chrome in a project keeps its Always)', () => {
    expect(alwaysChoices(approval({ once: true, project: 'shop' }))).toEqual([{ answer: 'project', label: 'Always for shop' }]);
    expect(alwaysChoices(approval({ kind: 'request', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ once: true }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'secret', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'chain', once: true }))).toEqual([]);
  });

  it('the first card, its other rows and the Inspector’s Needs you rows all draw their buttons from the one shared piece', () => {
    const attention = mac('chat', 'Attention.tsx');
    const inspector = mac('layout', 'Inspector.tsx');
    expect(mac('chat', 'ApprovalActions.tsx')).toContain('alwaysChoices(a)');
    expect(attention).toContain('<ApprovalActions approval={first}');
    expect(attention).toMatch(/aria-label="Also waiting for you">[\s\S]*<ApprovalActions approval={a}/);
    expect(inspector).toMatch(/title="Needs you">[\s\S]*<ApprovalActions approval={a}/);
    // No place answers an approval with its own buttons beside it.
    for (const src of [attention, inspector]) expect(src).not.toContain('answerApproval(');
  });

  it('the phone offers the same Always, and none on a once card', () => {
    expect(phoneAlways(approval({}))).toEqual([['Always', 'always']]);
    expect(phoneAlways(approval({ once: true, project: 'shop' }))).toEqual([['Always for shop', 'project']]);
    expect(phoneAlways(approval({ once: true }))).toEqual([]);
  });
});
