import { z } from 'zod';
import type { ShellReply } from '../core/gateway/serve.js';
import { readJson, writeJson } from '../net/mesh/files.js';

/**
 * Run my worktree's command on the factory (BLG-1538): `run_there` in a member's chat. Their Mac
 * sends the worktree as a move does (its branch, changes not committed, scratch folder) without
 * archiving anything there; the factory gets the project ready, lands it as a short-lived worktree
 * of that member's, runs the command there (the tests, a build), sends the output back, and deletes
 * the worktree unless `keep` was asked. The worktree goes after a failed command, a timeout and a
 * dropped link too; one a crash left behind is swept when the factory starts.
 */

export interface RunThereAsk {
  /** The package the member's Mac sent (workspaces.moveReceive), by its token. */
  readonly token: string;
  readonly project: { readonly name: string; readonly origin?: string };
  /** Where it came from ("Kayra’s MacBook"). */
  readonly from: string;
  readonly command: string;
  readonly keep?: boolean;
  readonly timeoutSec?: number;
}

export interface RunThereResult extends ShellReply {
  /** Kept (keep: true): its worktree's id on the factory. */
  readonly kept?: string;
}

/** Short-lived worktrees made for run_there, until they're removed (~/.beluga/factory/run-there.json). */
export class ShortLived {
  private ids: string[];
  constructor(private readonly file: string) {
    const parsed = z.object({ ids: z.array(z.string().max(200)).max(1000) }).safeParse(readJson(file));
    this.ids = parsed.success ? parsed.data.ids : [];
  }
  add(id: string): void {
    this.ids = [...this.ids.filter((x) => x !== id), id];
    writeJson(this.file, { ids: this.ids });
  }
  drop(id: string): void {
    this.ids = this.ids.filter((x) => x !== id);
    writeJson(this.file, { ids: this.ids });
  }
  list(): readonly string[] {
    return this.ids;
  }
}

export interface RunThereDeps {
  /** The project's id on the factory: there already (by its origin), or got ready now. */
  readonly ready: (project: RunThereAsk['project']) => Promise<string>;
  /** The package landed as a worktree of the asking member's → its id. */
  readonly land: (token: string, projectId: string, from: string) => Promise<string>;
  readonly pathOf: (wsId: string) => string | undefined;
  /** The project's setup in it (dependencies), before the command. */
  readonly setup?: (wsId: string) => Promise<void>;
  readonly exec: (cwd: string, command: string, timeoutSec?: number) => Promise<ShellReply>;
  /** Deleted for good (its branch and folder). */
  readonly remove: (wsId: string) => Promise<void>;
  readonly shortLived: ShortLived;
}

export async function runThere(deps: RunThereDeps, ask: RunThereAsk): Promise<RunThereResult> {
  const projectId = await deps.ready(ask.project);
  const wsId = await deps.land(ask.token, projectId, ask.from);
  deps.shortLived.add(wsId);
  try {
    const cwd = deps.pathOf(wsId);
    if (!cwd) throw new Error('Its worktree on the factory went away before the command ran');
    await deps.setup?.(wsId);
    const reply = await deps.exec(cwd, ask.command, ask.timeoutSec);
    return ask.keep ? { ...reply, kept: wsId } : reply;
  } finally {
    if (!ask.keep) await removeShortLived(deps, wsId);
    else deps.shortLived.drop(wsId);
  }
}

async function removeShortLived(deps: Pick<RunThereDeps, 'remove' | 'shortLived'>, wsId: string): Promise<void> {
  try {
    await deps.remove(wsId);
    deps.shortLived.drop(wsId);
  } catch {
    // Kept on the list: the next start sweeps it.
  }
}

/** At the factory's start: the short-lived worktrees a crash left behind are removed. */
export async function sweepShortLived(deps: Pick<RunThereDeps, 'remove' | 'shortLived'>): Promise<number> {
  const left = [...deps.shortLived.list()];
  for (const id of left) await removeShortLived(deps, id);
  return left.length;
}
