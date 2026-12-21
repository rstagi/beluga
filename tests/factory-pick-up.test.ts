import { describe, expect, it } from 'vitest';
import { type PickUpInput, type PickUpState, type RunTimes, stepPickUp } from '../src/factory/pick-up.js';

const A = 'alice-peer-id-0001';
const B = 'bob-peer-id-000001';
const empty: PickUpState = { v: 1, away: {}, marks: {} };

function input(now: number, present: readonly string[], runs: Record<string, RunTimes>, items = [{ id: 'wt-a1', owner: A }, { id: 'wt-a2', owner: A }, { id: 'wt-b1', owner: B }]): PickUpInput {
  return { items, runs: (id) => runs[id], present: (p) => present.includes(p), members: [A, B], now };
}

describe('Ready to pick up: which chats get a card', () => {
  it('marks only the owner’s work that ran while they were away, once they are back', () => {
    // Alice goes at 100; Bob stays.
    let s = stepPickUp(empty, input(100, [B], { 'wt-a1': { start: 50, heard: 90 } }));
    expect(s.away).toEqual({ [A]: 100 });
    // While she's away, wt-a1 runs again and Bob's own work runs: nothing is marked yet.
    s = stepPickUp(s, input(200, [B], { 'wt-a1': { start: 150, heard: 180 }, 'wt-a2': { start: 10, heard: 20 }, 'wt-b1': { start: 150, heard: 190 } }));
    expect(s.marks).toEqual({});
    // Back at 300: wt-a1 ran meanwhile, wt-a2 didn't, wt-b1 isn't hers.
    s = stepPickUp(s, input(300, [A, B], { 'wt-a1': { start: 150, heard: 180 }, 'wt-a2': { start: 10, heard: 20 }, 'wt-b1': { start: 150, heard: 190 } }));
    expect(s.marks).toEqual({ 'wt-a1': { owner: A, at: 300 } });
    expect(s.away).toEqual({});
  });

  it('drops a mark once a new turn starts in it, or it left the factory (moved or archived)', () => {
    const marked: PickUpState = { v: 1, away: {}, marks: { 'wt-a1': { owner: A, at: 300 }, 'wt-a2': { owner: A, at: 300 } } };
    // Still running when marked (heard later, started before): it stays.
    expect(stepPickUp(marked, input(400, [A, B], { 'wt-a1': { start: 250, heard: 390 }, 'wt-a2': { start: 10, heard: 20 } })).marks).toEqual(marked.marks);
    // She wrote in wt-a1 there (a turn started after the mark); wt-a2 moved away.
    const next = stepPickUp(marked, input(400, [A, B], { 'wt-a1': { start: 350, heard: 360 } }, [{ id: 'wt-a1', owner: A }]));
    expect(next.marks).toEqual({});
  });
});
