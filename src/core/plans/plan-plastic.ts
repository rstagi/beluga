import { landedUp, reviewTask } from '../../workspaces/plastic-tasks.js';
import type { PlanPr } from './model.js';
import type { PlanGit } from './plan-git.js';
import type { WorkspaceController } from '../workspace-controller.js';

/**
 * A plan on a Plastic-mode project (no git, docs/plastic.md › Plans): its branch is
 * `<P>/beluga-plan-<name>` under the project's worked-on branch (the main folder's unless one is set), a passed milestone's task branches
 * merge into it on the server (merge-to; a conflict is fixed in a hidden workspace with Beluga's
 * markers), and at the end it merges into P, or goes to a Plastic code review when the board says
 * so. Nothing is ever pushed: what's checked in is on the server. No pull requests: `git`'s openPr
 * says the project isn't on GitHub, so the plan finishes here.
 */
export function plasticPlanGit(controller: WorkspaceController, git: Pick<PlanGit, 'openPr'>): PlanGit {
  const m = controller.manager;
  const root = (projectId: string): string => m.repoProject(projectId).root;
  // Reviews asked for here (cm finds older ones by their branch).
  const reviews = new Map<string, number>();
  const asPr = (number: number, title: string, merged: boolean): PlanPr => ({ number, url: '', state: merged ? 'MERGED' : 'OPEN', title, draft: false, checks: 'none', ...(merged ? {} : { review: 'REVIEW_REQUIRED' as const }) });
  return {
    ensureBranch: (projectId, branch) => m.planBranchOnPlastic(projectId, branch),
    mergeInto: (projectId, into, branches) => m.mergeIntoPlanOnPlastic(projectId, into, branches),
    mainRef: (projectId) => m.workedOn(m.repoProject(projectId)),
    // A task made before the plan had a branch is under P: in it once nothing of it is left to merge there.
    inMain: (projectId, branch) => landedUp(m.cm, root(projectId), branch),
    // Plastic keeps a branch with changesets: only the task's folder goes.
    retire: async (_projectId, workspaceId) => {
      const ws = workspaceId ? m.find(workspaceId) : undefined;
      if (ws && !ws.archived) await controller.archive(ws.id, false, { quiet: true });
    },
    // The plan's review, merged once its branch is in P.
    findPr: async (projectId, branch) => {
      const at = root(projectId);
      const id = reviews.get(branch) ?? Number((await m.cm(at, ['find', 'review', `where target='br:${branch}'`, '--format={id}', '--nototal'])).trim().split(/\s+/).at(-1));
      if (!id) return undefined;
      reviews.set(branch, id);
      return asPr(id, branch, await landedUp(m.cm, at, branch));
    },
    openPr: (projectId, branch, title, body) => git.openPr(projectId, branch, title, body),
    push: async () => undefined,
    mergePr: async (_projectId, number) => {
      throw new Error(`Plastic review #${number} is merged in Plastic: the plan follows once its branch is in`);
    },
    mergeLocal: (projectId, branch) => m.mergePlanOnPlastic(projectId, branch),
    review: async (projectId, branch, title) => {
      const id = await reviewTask(m.cm, { dir: root(projectId), branch }, title);
      reviews.set(branch, id);
      return asPr(id, title, false);
    },
  };
}
