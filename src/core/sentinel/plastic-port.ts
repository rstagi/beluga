import type { PrReview, PrReviewInput } from '../../agent/pr-reviewer.js';
import type { MergeResult } from '../../workspaces/git.js';
import { branchHead, writeTaskPatch } from '../../workspaces/plastic-tasks.js';
import type { Session } from '../session.js';
import { BRANCH_CHANGED, type SentinelGitHub } from './runner.js';
import { YOUR_COMPUTER } from '../../shared/assistant.js';

/**
 * The merge gate on a Plastic task (docs/sentinel.md §5): the sentinel's port, with a Plastic code
 * review for the pull request, the branch's newest changeset for its head, and a merge on the
 * server. The agent reads the change from a patch file Beluga writes (writeTaskPatch), with no shell.
 * The same review is the Plastic Merge sheet's ship-or-hold line (git.agentReview).
 */

export interface PlasticTask {
  readonly dir: string;
  readonly branch: string;
  /** The branch it merges into. */
  readonly into: string;
  readonly title?: string;
}

export interface PlasticReviewDeps {
  /** A live Plastic task's worktree; undefined for anything else. */
  task(workspaceId: string): PlasticTask | undefined;
  /** The branch's newest changeset. */
  head(task: PlasticTask): Promise<number | undefined>;
  writePatch(task: PlasticTask): Promise<{ readonly file: string } | { readonly tooBig: true }>;
  review(input: PrReviewInput): Promise<PrReview | undefined>;
}

export interface PlasticPortDeps extends PlasticReviewDeps {
  /** Open (or find) the task's Plastic code review → its number. */
  openReview(workspaceId: string): Promise<number>;
  /** The files merging it would conflict on (its merge preview). */
  conflicts(workspaceId: string): Promise<readonly string[]>;
  /** Undefined: it couldn't, and said why in a toast. */
  merge(workspaceId: string): Promise<MergeResult | undefined>;
}

export const TOO_BIG = 'The change is too big to review (over 1.5 MB without its binaries).';
const GONE = 'its Plastic task is gone';
/** A changeset as the gate's head. */
const csOf = (n: number | undefined): string | undefined => (n === undefined ? undefined : `cs:${n}`);

/**
 * The agent's ship or hold on a Plastic task's branch, and the changeset it read (`head`; left out
 * when a check-in landed while the patch was written). A patch over the cap is a hold. Undefined: no review.
 */
export async function reviewPlasticBranch(deps: PlasticReviewDeps, workspaceId: string): Promise<(PrReview & { readonly head?: string }) | undefined> {
  const t = deps.task(workspaceId);
  if (!t) return undefined;
  const before = await deps.head(t);
  const patch = await deps.writePatch(t);
  const read = async (): Promise<PrReview | undefined> => ('tooBig' in patch ? { verdict: 'hold', line: TOO_BIG } : deps.review({ dir: t.dir, number: 0, base: t.into, ...(t.title ? { title: t.title } : {}), plastic: { patch: patch.file, branch: t.branch } }));
  const review = await read();
  if (!review) return undefined;
  const head = before === (await deps.head(t)) ? csOf(before) : undefined;
  return { ...review, ...(head ? { head } : {}) };
}

export function plasticPort(deps: PlasticPortDeps): SentinelGitHub {
  const taskAt = (id: string | undefined): PlasticTask | undefined => (id ? deps.task(id) : undefined);
  return {
    openPr: async (workspaceId) => {
      const n = await deps.openReview(workspaceId);
      return { number: n, url: '', label: `review ${n}`, on: 'Plastic' };
    },
    look: async (where, number) => {
      const t = taskAt(where.workspaceId);
      if (!t) return GONE;
      const [head, conflicts] = await Promise.all([deps.head(t), deps.conflicts(where.workspaceId!)]);
      const cs = csOf(head);
      return { number, url: '', state: 'OPEN', draft: false, conflicts: conflicts.length > 0, checks: 'none', failed: [], count: 0, ...(cs ? { head: cs } : {}) };
    },
    review: async (where) => (where.workspaceId ? reviewPlasticBranch(deps, where.workspaceId) : undefined),
    merge: async (where, _pr, _method, head) => {
      const t = taskAt(where.workspaceId);
      if (!t) return GONE;
      // Plastic can't pin a merge to a changeset: the head is read once more right before it.
      if (csOf(await deps.head(t)) !== head) return BRANCH_CHANGED;
      const res = await deps.merge(where.workspaceId!);
      return !res ? `it couldn’t merge (Beluga said why on ${YOUR_COMPUTER})` : res.ok ? true : res.reason === 'conflict' ? `it conflicts with ${t.into} (${res.files.slice(0, 3).join(', ')})` : `it couldn’t merge (${res.reason})`;
    },
  };
}

/** The Plastic port for the daemon: the task's worktree, cm, your agent, and the Mac's own review and merge. */
export function plasticDeps(session: Session): PlasticPortDeps | undefined {
  const ctl = session.workspaces;
  if (!ctl) return undefined;
  const m = ctl.manager;
  return {
    task: (id) => {
      const ws = m.find(id);
      if (!ws?.plasticTask || ws.archived || !ws.branch) return undefined;
      return { dir: ws.path, branch: ws.branch, into: ws.base ?? m.list.find((p) => p.id === ws.projectId)?.base ?? '/main', title: ws.name.replace(/-/g, ' ') };
    },
    head: (t) => branchHead(m.cm, t.dir, t.branch),
    writePatch: (t) => writeTaskPatch(m.cm, t.dir, t.branch),
    review: (input) => session.reviewPr(input),
    // As Request Plastic Review does: its toast, and its board tasks to In Review.
    openReview: async (id) => {
      const out = await ctl.mainSync.requestReview(id);
      const review = m.find(id)?.plasticReview;
      if (!out.ok || !review) throw new Error(out.message || 'Plastic didn’t open a review');
      return Number(review.id);
    },
    conflicts: async (id) => (await m.mergePreview(id)).conflicts ?? [],
    merge: (id) => ctl.merge(id),
  };
}

/** The Merge sheet's ship-or-hold, kept per task and changeset (a review costs a model call). */
const asked = new Map<string, { readonly head: string; readonly review: Promise<(PrReview & { readonly head?: string }) | undefined> }>();

export async function agentReview(session: Session, workspaceId: string): Promise<PrReview | null> {
  const deps = plasticDeps(session);
  const t = deps?.task(workspaceId);
  if (!deps || !t) throw new Error('Only a Plastic task gets the agent’s review here');
  // Archived or gone tasks' reviews go, so this holds only live tasks'.
  for (const id of asked.keys()) if (!deps.task(id)) asked.delete(id);
  const head = csOf(await deps.head(t)) ?? '';
  const kept = asked.get(workspaceId);
  if (kept?.head === head) return (await kept.review.catch(() => undefined)) ?? null;
  const review = reviewPlasticBranch(deps, workspaceId);
  asked.set(workspaceId, { head, review });
  const got = await review.catch(() => undefined);
  // None (the agent couldn't): asked again next time.
  if (!got) asked.delete(workspaceId);
  return got ? { verdict: got.verdict, line: got.line } : null;
}
