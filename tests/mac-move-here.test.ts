import { describe, expect, it } from 'vitest';
import { type MoveHere, dueMoves, keptMoves, moveKey, withMove } from '../packages/mac/src/machines/move-here-model.js';

/** Move to This Mac (BLG-1466): which waits start, and what outlives the window. */

const wait = (machine: string, wsId: string, phase: MoveHere['phase'] = 'waiting'): MoveHere => ({ machine, machineName: machine, wsId, wsName: wsId, phase });

describe('move here', () => {
  it('starts only waits whose computer answers', () => {
    const moves = withMove(withMove(withMove({}, moveKey('lenovo', 'a'), wait('lenovo', 'a')), moveKey('mini', 'b'), wait('mini', 'b')), moveKey('lenovo', 'c'), wait('lenovo', 'c', 'moving'));
    expect(dueMoves(moves, new Set(['lenovo'])).map((m) => m.wsId)).toEqual(['a']);
  });

  it('keeps waits (a move cut off waits again) and drops done, failed and junk', () => {
    const raw = { x: wait('lenovo', 'a'), y: wait('lenovo', 'b', 'moving'), z: wait('lenovo', 'c', 'failed'), d: wait('lenovo', 'd', 'done'), j: { machine: 1 } };
    const kept = keptMoves(raw);
    expect(Object.keys(kept).sort()).toEqual([moveKey('lenovo', 'a'), moveKey('lenovo', 'b')]);
    expect(kept[moveKey('lenovo', 'b')]?.phase).toBe('waiting');
    expect(keptMoves('nope')).toEqual({});
  });
});
