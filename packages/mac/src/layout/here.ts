import { type AppState, shownChannel } from '../../../../src/core/store.js';
import { planOf } from '../../../../src/core/plans/owner.js';

/** Where you are, as a channel: a plan counts as one place (its page, its conversation and its tasks' worktrees). */
export function hereOf(state: AppState): string | undefined {
  const inPlan = state.view.kind === 'plan' ? state.view.id : state.view.kind === 'workspace' ? planOf(state, state.view.id)?.id : undefined;
  return inPlan ? `plan:${inPlan}` : shownChannel(state.view);
}
