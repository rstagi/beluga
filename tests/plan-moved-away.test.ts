import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/board/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { Store, initialState } from '../src/core/store.js';
import { allNeeds } from '../src/companion/needs-you.js';
import { projectPlans } from '../packages/mac/src/layout/attention-model.js';

/** A plan that moved to your other computer (BLG-1447) rings and shows only there, never on the old one. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' } as Actor;

function setup() {
  let at = 1000;
  const store = new Store(initialState('room'));
  const plans = new Plans({ store, dir: null, now: () => (at += 10) });
  const plan = plans.create({ projectId: 'api', home: 'ws:main' }, me);
  plans.writeDraft(plan.id, { title: 'Ship', goal: 'g', milestones: [{ title: 'One', criteria: ['c'], tasks: [{ id: 't1', title: 'Task' }] }] } as never, me);
  return { store, plans, id: plan.id };
}

const planNeeds = (store: Store, id: string) => allNeeds(store.getState()).filter((n) => n.id.startsWith(`plan:${id}`));

describe('a plan moved to another computer', () => {
  it('its old copy no longer asks you anything here', () => {
    const t = setup();
    expect(planNeeds(t.store, t.id).length).toBeGreaterThan(0);
    t.plans.movedAway(t.id, { id: 'pc', name: 'Gaming PC', at: 5000 }, me);
    expect(planNeeds(t.store, t.id)).toEqual([]);
  });

  it('its old copy is not a row of its project here', () => {
    const t = setup();
    const project = { id: 'api' } as never;
    expect(projectPlans(t.store.getState(), project).map((p) => p.id)).toEqual([t.id]);
    t.plans.movedAway(t.id, { id: 'pc', name: 'Gaming PC', at: 5000 }, me);
    expect(projectPlans(t.store.getState(), project)).toEqual([]);
  });
});
