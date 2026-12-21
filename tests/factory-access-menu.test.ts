import { describe, expect, it, vi } from 'vitest';
import type { FactoryItem, FactoryView } from '../src/shared/factory.js';
import { CHOICE_HOLD_MS, accessControl, accessMenu, answeredAccess, shownAccess } from '../packages/mac/src/factory/item/access-menu.js';
import { youIn } from '../packages/mac/src/factory/page/page-model.js';

/** The Open / Claimed / Private control above a factory item: who may change it, and on which peer id. */

const OWNER = 'owner-on-factory';
const OTHER = 'someone-else';
const NETWORK_ID = 'this-apps-own-network-id';
const members = [
  { peerId: OWNER, name: 'Kayra', role: 'member' as const, online: true, running: 0, queued: 0 },
  { peerId: OTHER, name: 'Mia', role: 'member' as const, online: true, running: 0, queued: 0 },
];
const owned: FactoryItem['owned'] = { owner: OWNER, access: 'open', letIn: [] };
const view = (you: FactoryView['you']): Pick<FactoryView, 'you' | 'members'> => ({ you, members });

describe('the access control above a factory item', () => {
  it('lets its owner change it, found by the factory’s own peer id rather than this app’s network id', () => {
    const factory = view({ peerId: OWNER, role: 'member', signIns: [] });
    const you = youIn(factory, NETWORK_ID);
    expect(you).toBe(OWNER);
    expect(accessControl({ factory, item: { owned }, you }).mayChange).toBe(true);
  });

  it('lets an admin change someone else’s item', () => {
    const factory = view({ peerId: OTHER, role: 'admin', signIns: [] });
    expect(accessControl({ factory, item: { owned }, you: OTHER }).mayChange).toBe(true);
  });

  it('shows it read-only to a member who doesn’t own it, saying who can', () => {
    const factory = view({ peerId: OTHER, role: 'member', signIns: [] });
    const control = accessControl({ factory, item: { owned: { ...owned, access: 'claimed' } }, you: OTHER });
    expect(control.mayChange).toBe(false);
    expect(control.label).toBe('Claimed');
    expect(control.tip).toContain('Only Kayra or an admin can change this');
  });

  it('offers Open, Claimed and Private, each with its meaning, and sets only a different one', () => {
    const set = vi.fn();
    const rows = accessMenu('open', set);
    expect(rows.map((r) => r.label)).toEqual(['Open', 'Claimed', 'Private']);
    expect(rows.every((r) => (r.hint ?? '').length > 0)).toBe(true);
    expect(rows.map((r) => r.checked)).toEqual([true, false, false]);
    rows[0]!.onSelect();
    rows[2]!.onSelect();
    expect(set.mock.calls).toEqual([['private']]);
  });

  it('shows a pick at once, pending until the factory answers, and the factory’s view once it agrees', () => {
    const now = 1_000;
    expect(shownAccess('open', { access: 'private', pending: true, until: 0 }, now)).toEqual({ access: 'private', pending: true });
    // Answered, but the view still says Open: the pick holds for a while, then the view wins.
    const held = { access: 'private' as const, pending: false, until: now + CHOICE_HOLD_MS };
    expect(shownAccess('open', held, now)).toEqual({ access: 'private', pending: false });
    expect(shownAccess('open', held, now + CHOICE_HOLD_MS + 1)).toEqual({ access: 'open', pending: false });
    expect(shownAccess('private', held, now)).toEqual({ access: 'private', pending: false });
    expect(shownAccess('claimed', undefined, now)).toEqual({ access: 'claimed', pending: false });
  });

  it('reads the access the factory answered, and nothing from an older factory', () => {
    expect(answeredAccess({ owner: OWNER, access: 'claimed', letIn: [] })).toBe('claimed');
    expect(answeredAccess({ ok: true })).toBeUndefined();
    expect(answeredAccess(undefined)).toBeUndefined();
  });
});
