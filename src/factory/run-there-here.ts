import type { WorktreeCheck } from '../core/worktree-move.js';
import { type MoveCaller, sendOver } from '../machines/move-plan.js';
import type { RunThereResult } from './run-there.js';

/**
 * run_there, this Mac's side (BLG-1538): a copy of this worktree as it is now (its branch, changes not
 * committed, scratch folder; nothing committed or archived here, its agent may be at work) goes to
 * the factory, which runs the command in a short-lived worktree of yours and answers its output.
 */

export interface RunThereHereDeps {
  /** This daemon. */
  readonly local: MoveCaller;
  /** The factory, over your membership link (you, as a member). */
  readonly remote: MoveCaller;
  /** This computer, as the factory names where it came from. */
  readonly place: string;
  readonly factoryName: string;
}

export async function sendAndRunThere(deps: RunThereHereDeps, factory: string, wsId: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number } = {}): Promise<RunThereResult> {
  const check = (await deps.local.call('workspaces.moveCheck', wsId)) as WorktreeCheck;
  const packed = (await deps.local.call('workspaces.movePack', wsId, { to: deps.factoryName, snapshot: true })) as { token: string; chunks: number };
  await sendOver(deps.local, deps.remote, 'workspaces', packed, () => undefined, deps.factoryName);
  return (await deps.remote.call('factory.runThere', factory, wsId, command, { sent: { token: packed.token, project: check.project, from: deps.place }, ...(opts.keep ? { keep: true } : {}), ...(opts.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) })) as RunThereResult;
}

/** The output as the agent reads it. */
export function runThereWords(name: string, command: string, r: RunThereResult): string {
  if (!r.ok) return `${name} couldn’t run \`${command}\`: ${r.error ?? 'it failed'}`;
  const how = r.timedOut ? 'timed out' : r.exitCode ? `exit ${r.exitCode}` : 'exit 0';
  const kept = r.kept ? ` Its worktree stays on ${name} (keep).` : ` Its worktree on ${name} is gone.`;
  return `Ran \`${command}\` on ${name} (${how}${r.ms !== undefined ? `, ${Math.round(r.ms / 1000)} s` : ''}).${kept}${r.truncated ? ' Only the end of its output came back.' : ''}\n\n${r.output ?? ''}`;
}
