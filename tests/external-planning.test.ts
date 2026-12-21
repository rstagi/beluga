import { describe, expect, it } from 'vitest';
import { ALL_METHOD_ROWS } from '../src/external/adapters/tools/method-rows.js';
import { EXTERNAL_ACCESS } from '../src/external/coverage.js';
import { TOOL_ACCESS } from '../src/external/domain/tools.js';
import { type Method, METHODS } from '../src/ipc/api.js';

/**
 * B2-68: an external agent drives planning and the orchestrator (a plan's own conversation) as the
 * Mac app's buttons do. Each planning method in the API is reached by an MCP tool, or is named here
 * with why it is not.
 */

const PLANNING = METHODS.filter((m) => m.startsWith('plans.') || ['session.setPlanMode', 'session.setBuildWith', 'session.setAutopilot'].includes(m));

/** Not for an agent, on purpose. Full Autopilot answers approvals for the person; Finder and moving between computers are a person's; a chat's plan list is the app's (plan_list reads plans). */
const NOT_FOR_AGENTS: readonly Method[] = ['plans.setFullAuto', 'session.setAutopilot', 'plans.showConflict', 'plans.moveCheck', 'plans.movePack', 'plans.moveChunk', 'plans.moveReceive', 'plans.moveLand', 'plans.moveDone', 'plans.moveUndo'];

/** Planning methods a hand-written tool reaches (the others have a method row of their own). */
const TOOL_OF: Partial<Record<Method, string>> = { 'plans.create': 'start_plan', 'plans.edit': 'plan_update', 'plans.startTask': 'plan_start_task' };

describe('planning and the orchestrator over MCP', () => {
  it('every planning method is reached by a tool, or refused with a reason', () => {
    expect(PLANNING.length).toBeGreaterThan(30);
    for (const m of PLANNING) {
      const access = EXTERNAL_ACCESS[m];
      if (NOT_FOR_AGENTS.includes(m)) {
        expect(access === 'ui_only' || typeof access === 'object', m).toBe(true);
        continue;
      }
      expect(['covered', 'gated'], m).toContain(access);
      const tool = ALL_METHOD_ROWS.find((r) => r.method === m)?.name ?? TOOL_OF[m];
      expect(tool, `${m} has no tool`).toBeDefined();
      expect(TOOL_ACCESS, `${m}: ${tool}`).toHaveProperty(tool!);
    }
  });

  it('approving a plan and choosing a planning style have their tools', () => {
    expect(ALL_METHOD_ROWS.find((r) => r.method === 'plans.approve')?.name).toBe('plans_approve');
    expect(ALL_METHOD_ROWS.find((r) => r.method === 'plans.setStyle')?.name).toBe('plan_set_style');
    expect(TOOL_ACCESS.plans_approve).toBe('gated');
  });
});
