/**
 * A branch step (Push, Merge, Create PR, Update main…) that didn't go (BLG-1428): never silent. The
 * screen says what went wrong and offers Fix with Your Agent, which asks the agent with these words.
 * Browser-safe: the Mac and the daemon both use it.
 */

/** Steps that work in the project's main folder: a worktree's agent can't change it, so a sync chat does. */
export const MAIN_FOLDER_STEPS: ReadonlySet<string> = new Set(['push_main', 'update_main', 'merge']);

const ERROR_MAX = 1500;

/** A failed answer's reason, when it has no words of its own (Land's, workspaces/land.ts). */
const REASONS: Readonly<Record<string, string>> = {
  dirty: 'The main folder has its own changes in the same files',
  conflict: 'It conflicts with what is on main now',
};

/** What its agent is asked: find why `step` failed with `error`, fix it, and say when to press it again. */
export function failedStepPrompt(step: string, error: string, branch?: string): string {
  const said = error.trim().slice(0, ERROR_MAX) || 'It stopped without saying why.';
  return [
    `I pressed "${step}" in Beluga${branch ? ` for ${branch}` : ''} and it didn't go through. What it said:`,
    '',
    said,
    '',
    'Find out why, using git and gh here. Fix what is in the way if it is safe and yours to fix (commit, rebase or merge this branch, resolve conflicts, push this branch).',
    'Never force-push, and never discard work (no reset --hard, clean, or stash drop). If a decision is mine (credentials, permissions, a protected branch), ask me.',
    `When it's fixed, tell me in one line, and whether to press "${step}" again.`,
  ].join('\n');
}

/**
 * Why a step's answer means it didn't go: an `{ ok: false }` answer's own words. Undefined: it went
 * (or the answer says nothing either way).
 */
export function failureOf(out: unknown): string | undefined {
  if (!out || typeof out !== 'object' || !('ok' in out) || (out as { ok: unknown }).ok !== false) return undefined;
  const o = out as { message?: unknown; text?: unknown; error?: unknown; reason?: unknown; files?: unknown };
  const words = [o.message, o.text, o.error].find((w): w is string => typeof w === 'string' && w.trim().length > 0);
  if (words) return words;
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string') : [];
  const named = files.length ? `: ${files.slice(0, 5).join(', ')}${files.length > 5 ? '…' : ''}` : '';
  const why = typeof o.reason === 'string' ? (REASONS[o.reason] ?? `It stopped (${o.reason})`) : 'It didn’t go through';
  return `${why}${named}`;
}

/** A thrown error, in words. */
export const errorWords = (err: unknown): string => (err instanceof Error ? err.message : typeof err === 'string' ? err : 'It stopped with an error.');
