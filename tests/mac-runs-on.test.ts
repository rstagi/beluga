import { describe, expect, it } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import { BEST, HERE, REMEMBERED_PICKS, chatStartArgs, factoryMachineId, holdReason, reachFirst, rememberPick, runsOnName, runsOnRows, startingPick, switchPlaces, whyNot, withFactories } from '../packages/mac/src/machines/runs-on-model.js';
import { routeWork } from '../src/machines/route.js';
import type { RunsOnFactory } from '../packages/mac/src/machines/runs-on-model.js';

/**
 * Runs on (BLG-786): the rows of its menu, why a computer can't take the work, the one plain line
 * for one that can, and where a project's new work starts.
 */

const NOW = new Date(2026, 10, 8, 14, 0).getTime();
const HOUR = 3_600_000;

function computer(over: Partial<MachineView> & { id: string; name: string }, info: Partial<NonNullable<MachineView['info']>> = {}): MachineView {
  return {
    platform: 'linux',
    version: '0.6.2',
    pairedAt: NOW - 24 * HOUR,
    status: 'online',
    skew: 'same',
    kind: 'aws',
    info: {
      at: NOW,
      version: '0.6.2',
      ipc: 1,
      cpus: 8,
      loadPerCore: 0.3,
      memory: { freeGB: 12.4, totalGB: 32 },
      agentsRunning: 1,
      runtimes: [
        { id: 'claude', state: 'ready' },
        { id: 'codex', state: 'signed_out' },
      ],
      gh: 'signed_in',
      mcp: [],
      projects: [],
      ...info,
    },
    ...over,
  } as MachineView;
}

const box = computer({ id: 'a'.repeat(16), name: 'build-box' });

describe('why a computer can’t take the work', () => {
  it.each([
    ['online and signed in', box, 'claude', undefined],
    ['the runtime signed out there', box, 'codex', 'Codex isn’t signed in there'],
    ['the runtime not there at all', box, 'gemini', 'Gemini isn’t set up there'],
    ['offline, never seen', computer({ id: 'b'.repeat(16), name: 'pi', status: 'offline' }), 'claude', 'Offline'],
    ['on another version', computer({ id: 'b'.repeat(16), name: 'pi', readOnly: true }), 'claude', 'On another version: update it in Settings'],
    [
      'its plan limit reached',
      computer({ id: 'c'.repeat(16), name: 'mini' }, { runtimes: [{ id: 'claude', state: 'ready', usage: { fiveHour: { pct: 100, resetsAt: new Date(2026, 10, 8, 16, 0).getTime() }, updatedAt: NOW } }] }),
      'claude',
      'Claude’s limit resets at 16:00',
    ],
    [
      'a limit that has already reset',
      computer({ id: 'c'.repeat(16), name: 'mini' }, { runtimes: [{ id: 'claude', state: 'ready', usage: { fiveHour: { pct: 100, resetsAt: NOW - 1 }, updatedAt: NOW } }] }),
      'claude',
      undefined,
    ],
  ])('%s', (_case, m, runtime, why) => {
    expect(whyNot(m, runtime, NOW)).toBe(why);
  });
});

describe('the menu', () => {
  it('lists This Mac, each computer with its line, and Best Available with which one and why', () => {
    const pi = computer({ id: 'b'.repeat(16), name: 'pi', status: 'offline' });
    const rows = runsOnRows([box, pi], 'claude', 'This Mac', NOW);
    expect(rows.map((r) => r.label)).toEqual(['This Mac', 'build-box', 'pi', 'Best Available']);
    expect(rows[0]).toMatchObject({ value: HERE, line: 'The computer in front of you', disabled: false });
    expect(rows[1]).toMatchObject({ value: box.id, line: 'AWS · 12 GB free · 1 task running', disabled: false });
    // Asleep or offline: still picked, and reached when you send (BLG-1325).
    expect(rows[2]).toMatchObject({ disabled: false, line: 'Offline · reached when you send' });
    expect(rows[3]!.value).toBe(BEST);
    expect(rows[3]!.line).toMatch(/^Picks the computer with the most room\. .*build-box/);
  });

  it('a row for a runtime that isn’t signed in there can’t be picked', () => {
    const rows = runsOnRows([box], 'codex', 'This Mac', NOW);
    expect(rows[1]).toMatchObject({ disabled: true, line: 'Codex isn’t signed in there' });
  });
});

describe('where a project’s new work starts', () => {
  it.each([
    ['nothing picked there: Run New Work On', undefined, box.id, box.id],
    ['the last pick there', HERE, box.id, HERE],
    ['Best Available', undefined, BEST, BEST],
    ['a computer that’s gone: this Mac', 'e'.repeat(16), HERE, HERE],
  ])('%s', (_case, remembered, runOn, pick) => {
    expect(startingPick(remembered, runOn, [box])).toBe(pick);
  });

  it('remembers the last pick per project, the newest kept', () => {
    let picks: Record<string, string> = {};
    for (let i = 0; i < REMEMBERED_PICKS + 5; i++) picks = rememberPick(picks, `p${i}`, HERE);
    expect(Object.keys(picks)).toHaveLength(REMEMBERED_PICKS);
    expect(picks.p0).toBeUndefined();
    picks = rememberPick(picks, 'p10', box.id);
    expect(picks.p10).toBe(box.id);
    expect(Object.keys(picks).at(-1)).toBe('p10');
  });
});

describe('nothing starts here when the chip names another computer (BLG-841)', () => {
  const off = computer({ id: 'b'.repeat(16), name: 'pi', status: 'offline' });
  it.each([
    ['the named computer is offline: held, said why', { where: 'here' as const }, off.id, undefined, 'pi can’t take it now (Offline). Nothing was started: pick another computer in Runs on, or wait for it.'],
    ['This Mac picked: goes here', { where: 'here' as const }, HERE, undefined, undefined],
    ['Best Available landing here: goes here', { where: 'here' as const }, BEST, undefined, undefined],
    ['a computer that can take it: goes there', { where: 'computer' as const, machine: box }, box.id, undefined, undefined],
    ['a folder of this Mac sent to a computer: refused', { where: 'computer' as const, machine: box }, box.id, '/Users/k/notes', 'That folder is on This Mac, so build-box can’t use it. Open build-box’s page to start a chat in one of its folders, or pick This Mac in Runs on.'],
  ])('%s', (_case, route, picked, folder, why) => {
    expect(holdReason(route, picked, [box, off], 'claude', 'This Mac', folder, NOW)).toBe(why);
  });
});

describe('a new chat started on another computer (#686)', () => {
  it('carries the agent, model and effort picked on its page, and its Plan mode', () => {
    const agent = { runtime: 'codex', label: 'Codex', model: 'gpt-5-codex' };
    expect(chatStartArgs('app', 'Explain this repo', { agent, effort: 'high', plan: true })).toEqual(['app', 'Explain this repo', null, { agent, effort: 'high', plan: true }]);
    expect(chatStartArgs('chats', 'Hi', { model: 'opus' })).toEqual(['chats', 'Hi', null, { model: 'opus' }]);
  });

  it('asks as before when nothing was picked (a computer on an older Beluga takes it too)', () => {
    expect(chatStartArgs('chats', 'Hi', {})).toEqual(['chats', 'Hi']);
    expect(chatStartArgs('chats', 'Hi')).toEqual(['chats', 'Hi']);
  });
});

describe('a computer that looks asleep is reached first, not refused (BLG-1325)', () => {
  const off = computer({ id: 'b'.repeat(16), name: 'pi', status: 'offline' });
  const unknown = computer({ id: 'c'.repeat(16), name: 'mini', status: 'unknown' });
  const older = computer({ id: 'd'.repeat(16), name: 'old', readOnly: true });
  const machines = [box, off, unknown, older];
  it.each([
    ['offline: reached first', { where: 'here' as const }, off.id, undefined, off.id],
    ['not reached yet: reached first', { where: 'here' as const }, unknown.id, undefined, unknown.id],
    ['online but on another version: held, not reached', { where: 'here' as const }, older.id, undefined, undefined],
    ['online and ready: goes straight there', { where: 'computer' as const, machine: box }, box.id, undefined, undefined],
    ['This Mac picked', { where: 'here' as const }, HERE, undefined, undefined],
    ['a folder of this Mac: held, never reached', { where: 'here' as const }, off.id, '/Users/k/notes', undefined],
  ])('%s', (_case, route, picked, folder, reached) => {
    expect(reachFirst(route, picked, machines, folder)?.id).toBe(reached);
  });

  it('a row that can’t run the agent stays greyed, asleep or not', () => {
    const rows = runsOnRows([box], 'codex', 'This Mac', NOW);
    expect(rows[1]).toMatchObject({ disabled: true });
  });
});

describe('switchPlaces (BLG-1431)', () => {
  it('lists a sleeping computer to wake, one on another version as held, and leaves out the one it is on', () => {
    const on = computer({ id: 'a', name: 'on' });
    const awake = computer({ id: 'b', name: 'awake' });
    const asleep = computer({ id: 'c', name: 'asleep', status: 'offline', lastSeen: NOW - HOUR });
    const older = computer({ id: 'd', name: 'older', readOnly: true });
    expect(switchPlaces([on, awake, asleep, older], 'a')).toEqual([
      { machine: awake, asleep: false },
      { machine: asleep, asleep: true },
      { machine: older, asleep: false, held: 'On another version: update it in Settings' },
    ]);
  });
});

describe('a factory member with no computer of their own (BLG-1530)', () => {
  // machines.list leaves factories out: a member's factory is never one of their computers.
  const factory = { id: 'f'.repeat(64), name: 'build-box', kind: 'Ubuntu 24.04', members: [], queue: [], online: true, limits: { running: 4, queued: 20 } } as unknown as RunsOnFactory;
  const machines = withFactories([], [factory]);

  it('lists This Mac and the factory, so the Runs on chip shows', () => {
    expect(machines.map((m) => m.id)).toEqual([factoryMachineId(factory)]);
    const rows = runsOnRows(machines, 'claude', 'This Mac', NOW, [factory]);
    expect(rows.map((r) => [r.label, Boolean(r.factory), r.disabled])).toEqual([
      ['This Mac', false, false],
      ['build-box', true, false],
      ['Best Available', false, false],
    ]);
  });

  it('keeps the factory pick, which names the factory the model picker gets', () => {
    const picked = startingPick(factoryMachineId(factory), HERE, machines);
    expect(picked).toBe(factoryMachineId(factory));
    expect(runsOnName(picked, machines, 'This Mac')).toBe('build-box');
    // useFactoryPicked: the factory whose key starts with the pick.
    expect([factory].find((f) => f.id.startsWith(picked))).toBe(factory);
  });

  it('sends new work to the factory while it is online, and holds it while it is not', () => {
    const route = routeWork({ runsOn: factoryMachineId(factory), machines, hereName: 'This Mac', runtime: 'claude', factories: [factory] });
    expect(route).toMatchObject({ where: 'computer', machine: { id: factoryMachineId(factory), name: 'build-box' } });
    const off = { ...factory, online: false };
    const offMachines = withFactories([], [off]);
    expect(runsOnRows(offMachines, 'claude', 'This Mac', NOW, [off])[1]).toMatchObject({ disabled: true, line: 'Ubuntu 24.04 · offline' });
    expect(routeWork({ runsOn: factoryMachineId(off), machines: offMachines, hereName: 'This Mac', runtime: 'claude', factories: [off] }).where).toBe('here');
  });

  it('adds nothing for a factory that is already one of your computers', () => {
    const own = computer({ id: factoryMachineId(factory), name: 'build-box' });
    expect(withFactories([own], [factory])).toEqual([own]);
  });
});
