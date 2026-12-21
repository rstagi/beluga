import { describe, expect, it, vi } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import { continueOn } from '../src/machines/move.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import type { FactoryView } from '../src/shared/factory.js';
import { continueOnInput, continueRows, movePlaces } from '../packages/mac/src/machines/move-targets-model.js';
import { factoryMachineId } from '../packages/mac/src/machines/runs-on-model.js';

/**
 * Continue On ▸ for a member with no computer of their own, only a factory (lucebox): from the
 * factory's chat back to This Mac, and from This Mac to the factory, Open or Private, with what it
 * runs with there. machines.list leaves a member's factory out, so before, neither showed.
 */

const lucebox = {
  id: 'f4c70000aaaabbbbccccdddd',
  name: 'lucebox',
  online: true,
  you: { peerId: 'me', role: 'member', signIns: ['claude'] },
  runners: [{ kind: 'local', id: 'r1', label: 'Qwen on lucebox', endpoint: 'http://127.0.0.1:8080', model: 'qwen' }],
} as unknown as FactoryView;
const LUCE = factoryMachineId(lucebox);
const HERE = 'This Mac';

describe('Continue On ▸ with only a factory', () => {
  it('on a factory chat: lists This Mac, and nowhere is not none', () => {
    const p = movePlaces([], [lucebox], LUCE, HERE);
    expect(p.none).toBe(false);
    expect(p.from).toEqual({ id: LUCE, name: 'lucebox' });
    expect(p.targets.map((t) => t.place.name)).toEqual([HERE]);
  });

  it('on This Mac: lists the factory Open and Private, each with what it runs with there', () => {
    const p = movePlaces([], [lucebox], undefined, HERE);
    expect(p.none).toBe(false);
    const rows = continueRows(p.targets, [lucebox], () => null);
    expect(rows.map((r) => [r.label, r.access])).toEqual([['lucebox', 'open'], ['lucebox, Private', 'private']]);
    const choices = rows[0]!.choices!;
    expect(choices.map((c) => c.label)).toEqual(['My Claude', 'My Codex', 'My OpenCode', 'Qwen on lucebox']);
    expect(choices.find((c) => c.picked)?.runsWith).toEqual({ kind: 'mine', agent: 'claude' });
    expect(choices.find((c) => c.label === 'My Codex')?.why).toBeTruthy();
  });

  it('keeps your computers and an offline factory apart: the factory is not woken', () => {
    const mine: MachineView = { id: 'box1', name: 'Box', platform: 'linux', pairedAt: 0, status: 'online', skew: 'same' };
    const p = movePlaces([mine], [{ ...lucebox, online: false }], undefined, HERE);
    expect(p.targets.map((t) => t.place.name)).toEqual(['Box']);
    expect(p.asleep).toEqual([]);
  });

  function callers() {
    const calls: { who: string; method: string; args: unknown[] }[] = [];
    const caller = (who: string): MoveCaller => ({
      call: vi.fn(async (method: string, ...args: unknown[]) => {
        calls.push({ who, method, args });
        if (method === 'workspaces.moveCheck') return { busy: false, chat: true, project: { name: 'Chats' }, branch: '', dirty: [] };
        if (method === 'workspaces.movePack') return { token: 'tok', chunks: 0 };
        if (method === 'workspaces.moveLand') return 'ws-new';
        return undefined;
      }) as unknown as MoveCaller['call'],
    });
    return { calls, caller };
  }

  it('moving a factory chat to This Mac calls continueOn from the factory to here', async () => {
    const { calls, caller } = callers();
    const factory = caller('factory');
    const home = caller('home');
    const p = movePlaces([], [lucebox], LUCE, HERE);
    const input = continueOnInput({ from: p.from, fromClient: factory }, p.targets[0]!, home, 'ws-chat', async () => 'chats');
    expect(input.fromPlace.name).toBe('lucebox');
    expect(input.toPlace.name).toBe(HERE);
    expect(await continueOn(input)).toBe('ws-new');
    expect(calls.find((c) => c.method === 'workspaces.moveCheck')?.who).toBe('factory');
    expect(calls.find((c) => c.method === 'workspaces.moveLand')).toMatchObject({ who: 'home', args: ['tok', 'chats', 'lucebox'] });
    expect(calls.find((c) => c.method === 'workspaces.moveDone')?.who).toBe('factory');
  });

  it('moving a chat from This Mac to the factory, Private, lands it there with the Runs With picked', async () => {
    const { calls, caller } = callers();
    const factory = caller('factory');
    const home = caller('home');
    const p = movePlaces([], [lucebox], undefined, HERE);
    const row = continueRows(p.targets, [lucebox], () => null).find((r) => r.access === 'private')!;
    const qwen = row.choices!.find((c) => c.label === 'Qwen on lucebox')!;
    const input = continueOnInput({ from: p.from, fromClient: home }, row.target, factory, 'ws-chat', async () => 'chats', { arrive: { access: 'private', runsWith: qwen.runsWith } });
    expect(await continueOn(input)).toBe('ws-new');
    expect(calls.find((c) => c.method === 'workspaces.moveCheck')?.who).toBe('home');
    expect(calls.find((c) => c.method === 'workspaces.moveLand')).toMatchObject({
      who: 'factory',
      args: ['tok', 'chats', HERE, { access: 'private', runsWith: { kind: 'local', endpoint: 'http://127.0.0.1:8080', model: 'qwen' } }],
    });
  });
});
