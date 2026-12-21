import type { Toast } from '@beluga/core/store.js';
import { errorWords, failureOf } from '@beluga/shared/step-failure.js';
import { openSheet } from './sheets.js';
import { whileBusy } from './ws-busy-model.js';

/** Where a step's warnings land: the store the daemon's toasts still reach (the Mac draws none since BLG-1411). */
interface ToastSource {
  readonly store: { getState(): { readonly toast?: Toast } };
}

/**
 * Run a branch step with the worktree busy, and never let it fail in silence (BLG-1428). It didn't go
 * when it threw, answered `{ ok: false }`, or the daemon said a warning or an error while it ran (what
 * a toast used to show): the step-failed alert says so, with Fix with Your Agent. No error is mapped
 * by hand: whatever it said is what the agent gets.
 * `work` returns undefined when it already showed its own answer (the GitHub trouble card).
 */
export function attemptStep(client: ToastSource, wsId: string, step: { readonly id: string; readonly label: string }, work: () => Promise<unknown>): Promise<void> {
  const before = client.store.getState().toast?.id;
  let error: string | undefined;
  let reason: string | undefined;
  return whileBusy(wsId, async () => {
    try {
      const out = await work();
      error = failureOf(out);
      reason = error ? reasonOf(out) : undefined;
    } catch (err) {
      error = errorWords(err);
    }
    const said = client.store.getState().toast;
    if (!error && said && said.id !== before && (said.level === 'warn' || said.level === 'error')) error = said.text;
  }).then(() => {
    if (error) openSheet({ kind: 'step_failed', wsId, step: step.id, label: step.label, error, ...(reason ? { reason } : {}) });
  });
}

/** A failed answer's reason (`rebase`, `conflicts`…): the alert may offer its own fix for it. */
export function reasonOf(out: unknown): string | undefined {
  const reason = out && typeof out === 'object' ? (out as { reason?: unknown }).reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}
