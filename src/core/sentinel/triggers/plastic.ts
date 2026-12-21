import { CM_MISSING, type CmRunner } from '../../../workspaces/plastic.js';
import type { PlasticTrigger } from '../model.js';
import { MINUTE, type TriggerContext, type TriggerDeps, type TriggerEvent, clip, startPolling } from './types.js';

/**
 * Plastic: a new changeset on a Plastic branch, the project's own by default. `cm find` in
 * the project's main folder (its Plastic workspace) every `minutes` (2 by default) lists the
 * branch's newest changesets; each one newer than the cursor fires, oldest first. The first look
 * only notes the head (nothing old fires). cm uses the sign-in the Plastic client already has.
 */

export interface PlasticCursor {
  /** The newest changeset seen on the branch (changeset ids only grow in a repository). */
  readonly changeset: number;
}

export interface Changeset {
  readonly id: number;
  readonly owner?: string;
  readonly date?: string;
  readonly comment: string;
}

/** Field and record marks in cm's output: a comment can have several lines. */
const FIELD = '|#|';
const RECORD = '#~#';

/** `cm find`'s answer → its changesets (lines that aren't one are skipped). */
export function parseChangesets(out: string): Changeset[] {
  return out.split(RECORD).flatMap((rec) => {
    const [id, owner, date, ...comment] = rec.trim().split(FIELD);
    const n = Number(id);
    if (!id || !Number.isInteger(n)) return [];
    return [{ id: n, ...(owner?.trim() ? { owner: owner.trim() } : {}), ...(date?.trim() ? { date: date.trim() } : {}), comment: comment.join(FIELD).trim() }];
  });
}

/** A branch as cm names it: "/main", "/main/task-12". */
export const fullBranch = (b: string): string => `/${b.trim().replace(/^\/+/, '')}`;

export async function branchChangesets(cm: CmRunner, root: string, branch: string): Promise<Changeset[]> {
  const out = await cm(root, ['find', 'changeset', `where branch='${fullBranch(branch).replace(/'/g, '')}' order by changesetid desc limit 20`, `--format={changesetid}${FIELD}{owner}${FIELD}{date}${FIELD}{comment}${RECORD}`, '--nototal']);
  return parseChangesets(out);
}

/** One look: the changesets newer than the cursor fire (oldest first). Without a cursor nothing fires. */
export function plasticStep(branch: string, found: readonly Changeset[], cursor: PlasticCursor | undefined): { readonly events: TriggerEvent[]; readonly cursor: PlasticCursor } {
  const head = found.reduce((m, c) => Math.max(m, c.id), cursor?.changeset ?? 0);
  if (!cursor) return { events: [], cursor: { changeset: head } };
  const events = found
    .filter((c) => c.id > cursor.changeset)
    .sort((a, b) => a.id - b.id)
    .map((c) => ({
      summary: clip(`Plastic: cs:${c.id} on ${branch}${c.owner ? ` by ${c.owner}` : ''}${c.comment ? `: ${c.comment}` : ''}`, 140),
      payload: { event: 'changeset', branch, changeset: c.id, owner: c.owner, date: c.date, comment: clip(c.comment, 2000) },
    }));
  return { events, cursor: { changeset: head } };
}

export const plasticEvery = (t: PlasticTrigger): number => Math.max(1, Math.round(t.minutes ?? 2)) * MINUTE;

export function startPlastic(t: PlasticTrigger, ctx: TriggerContext<PlasticCursor>, deps: TriggerDeps): () => void {
  return startPolling(
    ctx,
    async () => {
      if (!deps.cm || !deps.plasticOf) return 'Plastic needs the Beluga app';
      const projectId = ctx.sentinel.projectId;
      if (!projectId) return 'Pick the project whose Plastic branch this watches (Project, on the right)';
      const where = deps.plasticOf(projectId);
      if (!where) return 'This project isn’t on Plastic: its main folder isn’t a Plastic workspace';
      const branch = fullBranch(t.branch?.trim() || where.branch || '/main');
      try {
        const { events, cursor } = plasticStep(branch, await branchChangesets(deps.cm, where.root, branch), ctx.cursor());
        ctx.save(cursor);
        for (const e of events) ctx.fire(e);
        return undefined;
      } catch (err) {
        if (err instanceof Error && err.message === CM_MISSING) return CM_MISSING;
        throw err;
      }
    },
    { everyMs: plasticEvery(t), failing: 'Plastic didn’t answer' },
  );
}
