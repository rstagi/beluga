import { describe, expect, it } from 'vitest';
import { type ComputerHome, runningOn, waitingAll } from '../packages/companion/lib/link/homes.js';
import type { ConvSummary, HomeView } from '../packages/companion/lib/link/protocol.js';

/** BLG-1432: Home's Running and Waiting to send come from every computer of yours, each saying which. */

const conv = (topic: string, status: ConvSummary['status']): ConvSummary => ({ topic, title: topic, status }) as ConvSummary;
const home = (running: ConvSummary[], waiting?: HomeView['waiting']): HomeView => ({ running, ...(waiting ? { waiting } : {}) }) as HomeView;
const wait = (id: string, computer: string) => ({ id, computer, text: `to ${computer}`, at: 1 });

describe('Home across your computers', () => {
  it('lists what runs on each computer with its name, and leaves out what stopped', () => {
    const pcs: ComputerHome[] = [
      { id: 'aaaaaaaaaaaaaaaa', name: 'Desk PC', home: home([conv('conv:ws:1', 'working'), conv('conv:ws:2', 'idle'), conv('conv:ws:3', 'waiting')]) },
      { id: 'bbbbbbbbbbbbbbbb', name: 'Build box', home: undefined },
    ];
    expect(runningOn(pcs).map((r) => [r.on.name, r.c.topic])).toEqual([
      ['Desk PC', 'conv:ws:1'],
      ['Desk PC', 'conv:ws:3'],
    ]);
  });

  it('shows your Mac’s waiting messages, then each computer’s own, each once', () => {
    const pcs: ComputerHome[] = [{ id: 'aaaaaaaaaaaaaaaa', name: 'Desk PC', home: home([], [wait('w2', 'Mac mini'), wait('w1', 'Desk PC')]) }];
    expect(waitingAll([wait('w1', 'Desk PC')], pcs)).toEqual([wait('w1', 'Desk PC'), { ...wait('w2', 'Mac mini'), on: 'aaaaaaaaaaaaaaaa' }]);
    expect(waitingAll(undefined, [])).toEqual([]);
  });
});
