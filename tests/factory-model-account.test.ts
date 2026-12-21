import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { accountGroups, accountWords, localRows, rowOfRunsWith, runsWithOfRow } from '../packages/mac/src/factory/item/account-model.js';

/**
 * The model selector on a factory (BLG-1589): each agent's models under Mine and the factory's own
 * account, its local models apart; a row maps to a RunsWith and back; another member's account is
 * never offered.
 */

const view: Pick<FactoryView, 'name' | 'you' | 'runners'> = {
  name: 'build-box',
  you: { role: 'member', signIns: ['claude'] },
  runners: [
    { id: 'runner-claude', kind: 'subscription', agent: 'claude', label: 'build-box’s Claude Max' },
    { id: 'gh', kind: 'github', label: 'GitHub' } as FactoryView['runners'][number],
    { id: 'runner-qwen', kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b', label: 'Qwen3 Coder on build-box' },
  ],
};

describe('account groups on a factory', () => {
  it('lists Claude under Mine and under build-box’s, and greys what can’t run with why', () => {
    const claude = accountGroups(view, 'claude');
    expect(claude.map((g) => [g.label, g.why ?? ''])).toEqual([
      ['Mine', ''],
      ['build-box’s Claude Max', ''],
    ]);
    const codex = accountGroups(view, 'codex');
    expect(codex.map((g) => [g.label, g.why, g.signIn ?? false])).toEqual([
      ['Mine', 'Not signed in on build-box', true],
      ['build-box’s', 'build-box has no Codex of its own', false],
    ]);
    expect(codex.map(runsWithOfRow)).toEqual([undefined, undefined]);
    expect(localRows(view).map((g) => g.label)).toEqual(['qwen3-coder:30b']);
  });

  it('maps a row to its RunsWith and back', () => {
    for (const g of [...accountGroups(view, 'claude'), ...localRows(view)]) {
      const r = runsWithOfRow(g)!;
      expect(rowOfRunsWith(view, r)?.key).toBe(g.key);
    }
    expect(rowOfRunsWith(view, { kind: 'factory', id: 'runner-claude' })).toEqual({ agent: 'claude', key: 'factory:runner-claude' });
    expect(rowOfRunsWith(view, { kind: 'mine', agent: 'codex' })).toEqual({ agent: 'codex', key: 'mine:codex' });
    expect(rowOfRunsWith(view, { kind: 'factory', id: 'gone' })).toBeUndefined();
    expect(accountWords(view, { kind: 'mine', agent: 'claude' })).toEqual({ mine: true, words: 'Your own Claude on build-box' });
  });

  it('never offers another member’s account or the factory’s GitHub sign-in', () => {
    const all = [...accountGroups(view, 'claude'), ...accountGroups(view, 'codex'), ...accountGroups(view, 'opencode'), ...localRows(view)];
    expect(all.every((g) => g.runsWith.kind !== 'factory' || g.runsWith.id !== 'gh')).toBe(true);
    // Mine is always your own: a RunsWith of kind mine names no person, so it runs on whoever started it.
    expect(all.filter((g) => g.account === 'mine').every((g) => g.runsWith.kind === 'mine' && Object.keys(g.runsWith).sort().join() === 'agent,kind')).toBe(true);
  });
});
