import type { AppState } from '@beluga/core/store.js';
import { CLAUDE_AGENT } from '../../../../src/protocol.js';

/** Your own agent and model, as the pickers and the sidebar's filter read them: apart from ModelPicker.tsx, so a model can use them. */

type Prefs = AppState['prefs'];

/** Your agent's runtime: it runs every conversation that picked none of its own, and answers @you (Claude until you pick another). */
export const myRuntime = (prefs: Prefs): string => prefs.defaultAgent?.runtime ?? CLAUDE_AGENT.runtime;

/** Your agent's model ('' its runtime's default): Claude's is the model setting, another runtime's comes with the agent. */
export function myModel(prefs: Prefs): string {
  const agent = prefs.defaultAgent;
  if (agent && agent.runtime !== CLAUDE_AGENT.runtime) return agent.model ?? '';
  return agent?.model ?? prefs.model ?? '';
}
