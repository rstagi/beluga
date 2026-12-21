import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { SCRATCH_DIR } from '../../shared/scratch-dir.js';
import { ScratchFiles, type ScratchFile, applyWip, landScratch } from '../worktree-carry.js';

/**
 * What a plan's open milestones carry when the plan moves to another computer (BLG-1447), like a
 * worktree that continues there (BLG-1413): each milestone worktree's changes not committed and its
 * scratch folder, never committed for you. The new computer keeps them until that milestone's next
 * agent has its worktree on the branch its agent left, then puts them in it as they were.
 */

export interface CarriedWork {
  readonly milestone: string;
  /** The project the worktree is in (its id on the computer that keeps it). */
  readonly project: string;
  /** Its changes not committed: a binary patch on its branch, base64. */
  readonly wip?: string;
  readonly scratch?: readonly ScratchFile[];
  /** Scratch files too big to bring: they stay in the old worktree's archive. */
  readonly scratchLeft?: number;
}

export const CarriedWorks = z
  .array(
    z
      .object({
        milestone: z.string().min(1).max(200),
        project: z.string().min(1).max(200),
        wip: z.string().optional(),
        scratch: ScratchFiles.optional(),
        scratchLeft: z.number().int().min(0).optional(),
      })
      .strict(),
  )
  .max(200);

/** Where a patch that didn't apply is kept, in the new worktree's scratch folder: nothing is lost. */
export const CARRIED_PATCH = 'carried-changes.patch';

const SAFE_ID = /^[\w-]{1,80}$/;
const key = (milestone: string, project: string): string => `${milestone}\u0000${project}`;

/** The carried work a computer keeps for its plans, by plan: on disk beside plans.json (none: in memory). */
export class PlanCarry {
  private readonly memory = new Map<string, CarriedWork[]>();

  constructor(private readonly dir: string | null) {}

  private file(planId: string): string | undefined {
    if (!this.dir || !SAFE_ID.test(planId)) return undefined;
    return path.join(this.dir, 'carried', `${planId}.json`);
  }

  private read(planId: string): CarriedWork[] {
    const file = this.file(planId);
    if (!file) return this.memory.get(planId) ?? [];
    try {
      const parsed = CarriedWorks.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      return parsed.success ? (parsed.data as CarriedWork[]) : [];
    } catch {
      return [];
    }
  }

  private write(planId: string, items: readonly CarriedWork[]): void {
    const file = this.file(planId);
    if (!file) {
      if (items.length) this.memory.set(planId, [...items]);
      else this.memory.delete(planId);
      return;
    }
    if (!items.length) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(items), { mode: 0o600 });
  }

  /** Kept for a plan that just landed here (what was kept for it before goes). */
  put(planId: string, items: readonly CarriedWork[]): void {
    this.write(planId, items.filter((i) => i.wip || i.scratch?.length));
  }

  /** What a milestone carried in one project, taken (it isn't kept any more). */
  take(planId: string, milestone: string, project: string): CarriedWork | undefined {
    const all = this.read(planId);
    const found = all.find((i) => key(i.milestone, i.project) === key(milestone, project));
    if (found) this.write(planId, all.filter((i) => i !== found));
    return found;
  }

  /** Everything a plan carried, still kept (its milestones' next agents haven't started). */
  list(planId: string): readonly CarriedWork[] {
    return this.read(planId);
  }

  drop(planId: string): void {
    this.write(planId, []);
  }
}

/**
 * Carried work put into a milestone's new worktree: its scratch files, then its changes not
 * committed. A patch that doesn't apply (the branch moved on) is kept in its scratch folder as
 * CARRIED_PATCH. → what happened, in words (for the plan's activity).
 */
export async function landCarried(dir: string, item: CarriedWork, from: string): Promise<string> {
  const said: string[] = [];
  if (item.scratch?.length) {
    landScratch(dir, item.scratch);
    said.push('its scratch folder');
  }
  if (item.wip) {
    try {
      await applyWip(dir, item.wip);
      said.unshift('its changes not committed');
    } catch (err) {
      const keep = path.join(dir, SCRATCH_DIR);
      mkdirSync(keep, { recursive: true });
      writeFileSync(path.join(keep, CARRIED_PATCH), Buffer.from(item.wip, 'base64'), { mode: 0o600 });
      const why = (err instanceof Error ? err.message : String(err)).split('\n')[0];
      return `${said.length ? `brought ${said.join(' and ')} from ${from}, but ` : ''}its changes not committed from ${from} didn’t apply (${why}): they’re in ${SCRATCH_DIR}/${CARRIED_PATCH}`;
    }
  }
  const left = item.scratchLeft ? `; ${item.scratchLeft} scratch file${item.scratchLeft === 1 ? '' : 's'} too big to bring stay in its archive on ${from}` : '';
  return `brought ${said.join(' and ')} from ${from}${left}`;
}
