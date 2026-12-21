import { describe, expect, it, vi } from 'vitest';
import { factoryNeeds } from '../src/factory/needs.js';
import { mayActOn } from '../src/factory/owner-rule.js';
import { attachFactoryExtension, keepRunsWith } from '../src/factory/host.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import { demoFactoryHost } from '../src/machines/demo-scene.js';
import { ownerActionWhy, ownerActionsWhy, queuePlaceWords, taskClaimState } from '../packages/mac/src/factory/item/owner-actions.js';
import { chosenChoice, runsWithChoices } from '../packages/mac/src/factory/item/runs-with-model.js';
import type { FactoryView } from '../src/shared/factory.js';

/**
 * Factory items finished (BLG-1572): owner-only actions ask the daemon's own rule, a knock reaches its
 * owner as a NeedsYou item, the Runs With pick is kept with the work, and board tasks get Claim.
 */

const { you, theo, mia } = DEMO_FACTORY_PEOPLE;
const asMember = (view: FactoryView): FactoryView => ({ ...view, you: { ...view.you, role: 'member' } });
const addAuth = (view: FactoryView) => view.items.find((i) => i.title === 'add-auth')!;

describe('owner-only actions on a factory item', () => {
  it('disables Stop, Archive, Merge, Move and typing on another member’s Claimed item, with why', () => {
    const view = asMember(demoFactory(0));
    const side = { factory: view, item: addAuth(view), you };
    expect(ownerActionWhy(side, 'merge')).toBe('Only Theo or an admin can merge this');
    expect(ownerActionWhy(side, 'stop')).toBe('Only Theo or an admin can stop this');
    expect(Object.keys(ownerActionsWhy(side)).sort()).toEqual(['archive', 'merge', 'move', 'stop', 'type']);
  });

  it('lets its owner, whom they let in, and an admin act', () => {
    const view = asMember(demoFactory(0));
    const item = addAuth(view);
    expect(ownerActionsWhy({ factory: view, item, you: theo })).toEqual({});
    expect(ownerActionsWhy({ factory: view, item: { owned: { ...item.owned, letIn: [you] } }, you })).toEqual({});
    expect(ownerActionsWhy({ factory: demoFactory(0), item, you })).toEqual({});
  });

  it('asks the same rule the daemon enforces: posting to an Open item is any member’s, merging is not', () => {
    const open = { owner: theo, access: 'open' as const, letIn: [] };
    expect(mayActOn('session.submit', open, mia, false)).toBe(true);
    expect(mayActOn('workspaces.merge', open, mia, false)).toBe(false);
    expect(mayActOn('session.submit', { ...open, access: 'claimed' }, mia, false)).toBe(false);
    expect(mayActOn('workspaces.merge', open, undefined, true)).toBe(true);
    expect(mayActOn('web.stop', open, theo, true)).toBe(false);
  });
});

describe('a knock as NeedsYou', () => {
  it('reaches the item’s owner with Allow and Not Now, which answer the knock', () => {
    const [need] = factoryNeeds([demoFactory(0)]);
    expect(need?.title).toBe('Mia knocks on add-auth');
    expect(need?.actions.map((a) => a.label)).toEqual(['Allow', 'Not Now']);
    expect(need?.actions[0]?.method).toBe('factory.knock.answer');
  });

  it('puts the demo’s factory in the state after a call, so its bell shows the knock', () => {
    const seen = vi.fn();
    const host = demoFactoryHost(() => 0, undefined, seen);
    host.call('factory.join', ['BUILDBOX2468']);
    expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ name: 'build-box' })]);
    const view = host.list()[0]!;
    host.call('factory.knock.answer', [view.id, { kind: 'worktree', id: addAuth(view).item.id }, mia, true]);
    expect(seen.mock.lastCall?.[0][0].knocks).toEqual([]);
  });
});

describe('Runs With travels with the work', () => {
  it('keeps a start’s pick on the factory, checked, and nothing off a factory', () => {
    const session = {};
    const kept = vi.fn();
    keepRunsWith(session, 'wt-0123456789ab', { kind: 'mine', agent: 'claude' });
    attachFactoryExtension(session, { handles: () => false, call: () => undefined, view: (v) => v, keepRunsWith: kept });
    keepRunsWith(session, 'wt-0123456789ab', { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' });
    keepRunsWith(session, undefined, { kind: 'mine', agent: 'claude' });
    keepRunsWith(session, 'sentinel:s1', undefined);
    expect(kept).toHaveBeenCalledTimes(1);
    expect(kept).toHaveBeenCalledWith('wt-0123456789ab', { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' });
    expect(() => keepRunsWith(session, 'wt-0123456789ab', { kind: 'someone-else' })).toThrow();
  });

  it('sends the kept pick, or the default when it can’t run there, and never the factory’s GitHub', () => {
    const view = demoFactory(0);
    const choices = runsWithChoices({ ...view, runners: [...view.runners, { id: 'github', kind: 'github', label: 'The factory’s GitHub' }] });
    expect(choices.some((c) => c.key.includes('github'))).toBe(false);
    expect(chosenChoice(choices, 'factory:runner-claude')?.runsWith).toEqual({ kind: 'factory', id: 'runner-claude' });
    expect(chosenChoice(choices, 'mine:codex')?.runsWith).toEqual({ kind: 'mine', agent: 'claude' });
  });
});

describe('the queue and board tasks', () => {
  it('says a waiting item’s place in line', () => {
    const queue = [
      { id: 'ws:wt-000000000001', what: 'a', owner: theo, runsWith: { kind: 'mine', agent: 'claude' }, state: 'queued', position: 1, at: 0 },
      { id: 'ws:wt-000000000003', what: 'b', owner: theo, runsWith: { kind: 'mine', agent: 'claude' }, state: 'queued', position: 3, at: 0 },
      { id: 'ws:wt-000000000004', what: 'c', owner: theo, runsWith: { kind: 'mine', agent: 'claude' }, state: 'running', position: 0, at: 0 },
    ] as FactoryView['queue'];
    expect(queuePlaceWords(queue, 'wt-000000000001')).toBe('Next in line');
    expect(queuePlaceWords(queue, 'wt-000000000003')).toBe('3rd in line');
    expect(queuePlaceWords(queue, 'wt-000000000004')).toBeUndefined();
  });

  it('offers Claim, then Start Here and Release; someone else’s only an admin releases', () => {
    expect(taskClaimState({}, you, false)).toBe('free');
    expect(taskClaimState({ claimedBy: you }, you, false)).toBe('yours');
    expect(taskClaimState({ claimedBy: theo }, you, false)).toBe('held');
    expect(taskClaimState({ claimedBy: theo }, you, true)).toBe('release');
  });

  it('claims and releases a task in the demo', () => {
    const host = demoFactoryHost(() => 0);
    host.call('factory.join', ['BUILDBOX2468']);
    const id = host.list()[0]!.id;
    const task = () => host.list()[0]!.items.flatMap((i) => i.tasks ?? []).find((t) => t.key === 'BLG-902');
    host.call('factory.claim', [id, { kind: 'task', id: 'BLG-902' }]);
    expect(task()?.claimedBy).toBe(you);
    host.call('factory.release', [id, { kind: 'task', id: 'BLG-902' }]);
    expect(task()?.claimedBy).toBeUndefined();
  });
});
