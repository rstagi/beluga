import { describe, expect, it } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { createRunSettingsToolDefs, refuseChange, type RunSettingsBridge, type TurnFacts } from '../src/agent/run-settings-tools.js';
import { runAsAsker } from '../src/core/client-context.js';
import { pickRunsWith, runsWithOptions } from '../src/core/run-settings.js';
import { noteTurnBy, turnByOf } from '../src/factory/turns.js';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';

/**
 * Change the model or Runs With by saying so (BLG-1571): only the owner's own message in this turn
 * counts, and another member's subscription is never a choice, whatever the words say.
 */

const { theo, mia } = DEMO_FACTORY_PEOPLE;
const runners = demoFactory(0).runners;

/** The tools as a run gets them, on a bridge that records what it was asked. */
function tools(turn: TurnFacts) {
  const did: string[] = [];
  const bridge: RunSettingsBridge = {
    options: () => ({ models: [{ value: 'opus', label: 'Opus' }], runsWith: runsWithOptions(runners) }),
    setModel: (m) => (did.push(`model:${m}`), 'ok'),
    setRunsWith: (c) => (did.push(`runsWith:${pickRunsWith(c, runners).key}`), 'ok'),
  };
  const defs = createRunSettingsToolDefs(bridge, () => turn);
  const call = async (name: string, args: Record<string, unknown>) => {
    const def = defs.find((d) => d.name === name)!;
    return (def.handler as unknown as (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>)(args);
  };
  return { did, call };
}

describe('switching by saying so', () => {
  it('lets the owner’s own turn switch the model and Runs With', async () => {
    const t = tools({ yourRun: true, factory: { owner: mia, turnBy: mia } });
    expect((await t.call('set_model', { model: 'opus' })).isError).toBeUndefined();
    expect((await t.call('set_runs_with', { choice: 'local:http://127.0.0.1:11434:qwen3-coder:30b' })).isError).toBeUndefined();
    expect(t.did).toEqual(['model:opus', 'runsWith:local:http://127.0.0.1:11434:qwen3-coder:30b']);
  });

  it('refuses a turn another member, a friend’s agent or a handed-over job started', async () => {
    expect(refuseChange({ yourRun: true, factory: { owner: mia, turnBy: theo } })).toMatch(/another member/);
    expect(refuseChange({ yourRun: false })).toMatch(/started by someone else/);
    const t = tools({ yourRun: true, factory: { owner: mia, turnBy: theo } });
    const out = await t.call('set_runs_with', { choice: 'mine:claude' });
    expect(out.isError).toBe(true);
    expect(t.did).toEqual([]);
    // Reading the choices is anyone's.
    expect((await t.call('run_options', {})).isError).toBeUndefined();
    const ctx = { roots: [], cwd: '/tmp', scope: 'full' } as unknown as Parameters<typeof decideTool>[2];
    expect(decideTool('mcp__beluga__set_model', { model: 'opus' }, { ...ctx, yourRun: false })).toBe('deny');
    expect(decideTool('mcp__beluga__run_options', {}, { ...ctx, yourRun: false })).toBe('allow');
  });

  it('never runs on another member’s subscription, whatever the words say', async () => {
    const t = tools({ yourRun: true, factory: { owner: mia, turnBy: mia } });
    for (const choice of ['mine:claude@theo', `factory:claude:${theo}`, 'factory:github', 'theo’s Claude Max']) {
      const out = await t.call('set_runs_with', { choice });
      expect(out.isError).toBe(true);
      expect(out.content[0]!.text).toMatch(/Another member’s sign-in runs only their work/);
    }
    expect(t.did).toEqual([]);
    expect(runsWithOptions([...runners, { id: 'github', kind: 'github', label: 'The factory’s GitHub' }]).map((o) => o.key)).not.toContain('factory:github');
  });

  it('knows whose message starts the turn from the member’s link, not their words', () => {
    const session = {};
    runAsAsker({ kind: 'member', id: theo, name: 'Mia' }, () => noteTurnBy(session, 'ws:wt-000000000001'));
    expect(turnByOf(session, 'ws:wt-000000000001')).toBe(theo);
    noteTurnBy(session, 'ws:wt-000000000001');
    expect(turnByOf(session, 'ws:wt-000000000001')).toBe('');
    expect(turnByOf(session, 'ws:wt-000000000002')).toBeUndefined();
  });
});
