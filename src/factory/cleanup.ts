/**
 * Cleanup on a factory (BLG-1542): finished items are archived after a time an admin sets (default
 * 14 days) and their worktrees removed, never one with changes not committed or not pushed: those
 * are listed for their owner instead. Scratch folders of archived items stay another while, then go.
 * The rules are pure (planCleanup), so what is removed is decided on fixed inputs; runCleanup applies
 * them through ports (the workspace controller's archive, which has its own rules too).
 */

const DAY_MS = 86_400_000;

export interface CleanupSettings {
  /** Finished items are archived after this many days without activity. */
  readonly afterDays: number;
  /** An archived item's scratch folder goes this many days after. */
  readonly scratchDays: number;
}
export const CLEANUP_DEFAULTS: CleanupSettings = { afterDays: 14, scratchDays: 7 };

/** What git says about a worktree (undefined: couldn't tell, so it is kept). */
export interface GitReading {
  /** Changes not committed (anything in `git status --porcelain`). */
  readonly uncommitted: boolean;
  /** Commits on no remote (`git log --branches --not --remotes`). */
  readonly unpushed: boolean;
}

export interface CleanupItem {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  /** Last activity (its last run's end, or when it was made). */
  readonly lastAt: number;
  /** It runs or waits now. */
  readonly busy: boolean;
  readonly archivedAt?: number;
  /** Its scratch folder is still there. */
  readonly hasScratch?: boolean;
  readonly git?: GitReading;
}

export interface CleanupPlan {
  readonly archive: readonly string[];
  readonly removeScratch: readonly string[];
  /** Old enough, but kept: for its owner to look at. */
  readonly kept: ReadonlyArray<{ readonly id: string; readonly owner: string; readonly name: string; readonly why: string }>;
}

/** What goes, and what is kept for its owner with why. */
export function planCleanup(items: readonly CleanupItem[], now: number, settings: CleanupSettings = CLEANUP_DEFAULTS): CleanupPlan {
  const archive: string[] = [];
  const removeScratch: string[] = [];
  const kept: Array<CleanupPlan['kept'][number]> = [];
  for (const it of items) {
    if (it.archivedAt !== undefined) {
      if (it.hasScratch && now - it.archivedAt >= settings.scratchDays * DAY_MS) removeScratch.push(it.id);
      continue;
    }
    if (it.busy || now - it.lastAt < settings.afterDays * DAY_MS) continue;
    const why = !it.git ? 'Beluga couldn’t read its git state' : it.git.uncommitted ? 'it has changes not committed' : it.git.unpushed ? 'it has commits not pushed' : undefined;
    if (why) kept.push({ id: it.id, owner: it.owner, name: it.name, why });
    else archive.push(it.id);
  }
  return { archive, removeScratch, kept };
}

export interface CleanupPorts {
  readonly items: () => Promise<readonly CleanupItem[]>;
  /** Archive an item and remove its worktree (false: it refused, e.g. it changed meanwhile). */
  readonly archive: (id: string) => Promise<boolean>;
  readonly removeScratch: (id: string) => Promise<void>;
  /** Tell an owner which of theirs were kept, and why. */
  readonly tellOwner: (owner: string, lines: readonly string[]) => void;
  readonly now?: () => number;
}

/** One cleanup: archive what may go, remove old scratch, tell owners what was kept. */
export async function runCleanup(ports: CleanupPorts, settings: CleanupSettings = CLEANUP_DEFAULTS): Promise<CleanupPlan & { readonly archived: readonly string[] }> {
  const plan = planCleanup(await ports.items(), ports.now?.() ?? Date.now(), settings);
  const archived: string[] = [];
  for (const id of plan.archive) if (await ports.archive(id).catch(() => false)) archived.push(id);
  for (const id of plan.removeScratch) await ports.removeScratch(id).catch(() => undefined);
  const byOwner = new Map<string, string[]>();
  for (const k of plan.kept) byOwner.set(k.owner, [...(byOwner.get(k.owner) ?? []), `${k.name}: ${k.why}`]);
  for (const [owner, lines] of byOwner) if (owner) ports.tellOwner(owner, lines);
  return { ...plan, archived };
}
