import { type CombineResult, type MergeResult, gitTalk, isAncestor, isCommit, tryGit } from '../../workspaces/git.js';
import { linkFromPush, mergeRequestPage } from '../../workspaces/forge-link.js';
import { cnbRepoOf } from '../../workspaces/cnb.js';
import { azureRepoOf } from '../../workspaces/azure.js';

/** Origin's pull requests go through the host's own API (cnb.cool, Azure DevOps), not gh. */
const ownApi = (at: string): boolean => Boolean(cnbRepoOf(at) || azureRepoOf(at));
import { originRepo } from '../../workspaces/github.js';
import { createPr, explainMergeError, findPr, hasGh, mergePr, prStep, pushForPr } from '../../workspaces/pr.js';
import type { PlanPr } from './model.js';
import { plasticPlanGit } from './plan-plastic.js';
import type { WorkspaceController } from '../workspace-controller.js';

/**
 * What a plan does in git: its branch (plan/<slug>, from main), passed milestones merged into it,
 * merged worktrees cleared away, and the branch reaching main as one pull request (or merged here).
 * The pilot only sees this (tests give it a fake). A Plastic-mode project's plans do it on Plastic
 * (plan-plastic.ts).
 */
export interface PlanGit {
  /** The plan's branch, made from main unless it's there → whether it was made, and its name when it isn't `branch` (Plastic's). */
  ensureBranch(projectId: string, branch: string): Promise<{ readonly made: boolean; readonly branch?: string }>;
  /** Merge task branches into the plan's branch (--no-ff; those already in it skipped). */
  mergeInto(projectId: string, into: string, branches: readonly string[]): Promise<CombineResult>;
  /** Main as GitHub has it now (fetched): what the plan's branch catches up with when its PR conflicts. */
  mainRef(projectId: string): Promise<string>;
  /** Whether a branch is in main already. */
  inMain(projectId: string, branch: string): Promise<boolean>;
  /**
   * Where a plan's branch is now, without fetching (offline-safe): `main` when every copy of it (here,
   * origin's) is in main, `gone` when there's none here or on origin, undefined while it's still to merge.
   */
  landed?(projectId: string, branch: string): Promise<'main' | 'gone' | undefined>;
  /** A merged task's worktree goes: archived (its conversation kept), its branch deleted only if it's in `into` (git branch -d). */
  retire(projectId: string, workspaceId: string | undefined, branch: string | undefined, into: string): Promise<void>;
  /** The branch's pull request (undefined: none). Throws when GitHub couldn't tell. */
  findPr(projectId: string, branch: string): Promise<PlanPr | undefined>;
  openPr(projectId: string, branch: string, title: string, body: string): Promise<PlanPr>;
  /** Push the plan's branch to GitHub (what was merged into it here since the PR opened goes in too). */
  push(projectId: string, branch: string): Promise<void>;
  /** Merge it now, or (auto) once its checks and reviews pass. Throws gh's error. */
  mergePr(projectId: string, number: number, opts?: { readonly auto?: boolean }): Promise<void>;
  /** Mark a draft pull request ready for review (gh pr ready), so it can merge. Throws gh's error. */
  markReady?(projectId: string, number: number): Promise<void>;
  /** Merge the branch into the project's main folder (on main). */
  mergeLocal(projectId: string, branch: string): Promise<MergeResult>;
  /** Of `branches`, those that are there and not in `into`: work a milestone would pass without. */
  notIn?(projectId: string, into: string, branches: readonly string[]): Promise<string[]>;
  /** A Plastic code review on the plan's branch instead of merging it (the board's "Finished tasks: Request a Plastic review"); findPr follows it. Undefined: the project has none (git). */
  review?(projectId: string, branch: string, title: string): Promise<PlanPr | undefined>;
  /** Of `branches`, those with no branch of that name here (deleted outside Beluga): nothing of them to merge. */
  gone?(projectId: string, branches: readonly string[]): Promise<string[]>;
  /** The commit a branch is at (a milestone's check names it). Undefined: no such branch, or not git. */
  headOf?(projectId: string, branch: string): Promise<string | undefined>;
  /**
   * Where origin isn't GitHub (cnb.cool, GitLab, Gitee, a company server): the plan's branch pushed to
   * it, with where to open its merge request. Undefined: nothing to push to (no origin, or GitHub,
   * whose pull request pushes it). Throws git's no.
   */
  publish?(projectId: string, branch: string): Promise<{ readonly url?: string } | undefined>;
  /** Where origin isn't GitHub: main pushed to it after the plan merged into main here → its name (undefined: nothing to push to). */
  pushMain?(projectId: string): Promise<string | undefined>;
}

export const NOT_ON_GITHUB = 'This project isn’t on GitHub: merge the plan into main here instead';

/** Git's, or Plastic's for a Plastic-mode project, per call. */
export function planGitOf(controller: WorkspaceController): PlanGit {
  const git = gitPlanGit(controller);
  const plastic = plasticPlanGit(controller, git);
  const on = (projectId: string): PlanGit => (controller.manager.repoProject(projectId).plastic?.native ? plastic : git);
  return {
    ensureBranch: (p, branch) => on(p).ensureBranch(p, branch),
    mergeInto: (p, into, branches) => on(p).mergeInto(p, into, branches),
    mainRef: (p) => on(p).mainRef(p),
    inMain: (p, branch) => on(p).inMain(p, branch),
    retire: (p, ws, branch, into) => on(p).retire(p, ws, branch, into),
    findPr: (p, branch) => on(p).findPr(p, branch),
    openPr: (p, branch, title, body) => on(p).openPr(p, branch, title, body),
    push: (p, branch) => on(p).push(p, branch),
    mergePr: (p, number, opts) => on(p).mergePr(p, number, opts),
    mergeLocal: (p, branch) => on(p).mergeLocal(p, branch),
    notIn: async (p, into, branches) => (await on(p).notIn?.(p, into, branches)) ?? [],
    review: async (p, branch, title) => on(p).review?.(p, branch, title),
    gone: async (p, branches) => (await on(p).gone?.(p, branches)) ?? [],
    headOf: async (p, branch) => on(p).headOf?.(p, branch),
    publish: async (p, branch) => on(p).publish?.(p, branch),
    pushMain: async (p) => on(p).pushMain?.(p),
    landed: async (p, branch) => on(p).landed?.(p, branch),
    markReady: async (p, number) => on(p).markReady?.(p, number),
  };
}

function gitPlanGit(controller: WorkspaceController): PlanGit {
  const m = controller.manager;
  const root = (projectId: string): string => m.repoProject(projectId).root;
  /** origin's address where it isn't GitHub (undefined: none, or GitHub). */
  const otherOrigin = async (at: string): Promise<string | undefined> => (originRepo(at) || ownApi(at) ? undefined : (await tryGit(at, ['remote', 'get-url', 'origin']))?.trim() || undefined);
  return {
    ensureBranch: (projectId, branch) => m.planBranch(projectId, branch),
    notIn: async (projectId, into, branches) => {
      const at = root(projectId);
      const out: string[] = [];
      for (const b of branches) if ((await tryGit(at, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) && !(await isAncestor(at, b, into))) out.push(b);
      return out;
    },
    gone: async (projectId, branches) => {
      const at = root(projectId);
      const out: string[] = [];
      for (const b of branches) if (!(await tryGit(at, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]))) out.push(b);
      return out;
    },
    headOf: async (projectId, branch) => (await tryGit(root(projectId), ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]))?.trim() || undefined,
    publish: async (projectId, branch) => {
      const at = root(projectId);
      const origin = await otherOrigin(at);
      if (!origin) return undefined;
      const { said } = await gitTalk(at, ['push', '-u', 'origin', `${branch}:${branch}`]);
      const url = linkFromPush(said) ?? mergeRequestPage(origin, branch, await m.defaultBranchName(projectId));
      return url ? { url } : {};
    },
    pushMain: async (projectId) => {
      const at = root(projectId);
      if (!(await otherOrigin(at))) return undefined;
      const main = await m.defaultBranchName(projectId);
      if (main === 'HEAD') return undefined;
      await gitTalk(at, ['push', 'origin', `${main}:${main}`]);
      return main;
    },
    mergeInto: (projectId, into, branches) => m.mergeIntoPlan(projectId, into, branches),
    mainRef: (projectId) => m.latestBase(projectId),
    inMain: (projectId, branch) => m.inDefaultBranch(projectId, branch),
    landed: async (projectId, branch) => {
      const at = root(projectId);
      const main = await m.baseOf(at);
      // Main can't be read (no commits yet, git missing): say nothing rather than call a branch gone.
      if (!(await isCommit(at, main))) return undefined;
      const refs: string[] = [];
      for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) if (await isCommit(at, ref)) refs.push(ref);
      if (!refs.length) return 'gone';
      for (const ref of refs) if (!(await isAncestor(at, ref, main))) return undefined;
      return 'main';
    },
    retire: async (projectId, workspaceId, branch, into) => {
      const ws = workspaceId ? m.find(workspaceId) : undefined;
      if (ws) await controller.retire(ws.id);
      // Never -D: a branch with work not in the plan's branch stays.
      if (branch) await m.dropBranch(projectId, branch, into).catch(() => undefined);
    },
    findPr: (projectId, branch) => findPr(root(projectId), branch),
    openPr: async (projectId, branch, title, body) => {
      // No GitHub origin (none, or Plastic): the plan merges into main here.
      if (!originRepo(root(projectId)) && !ownApi(root(projectId))) throw new Error(NOT_ON_GITHUB);
      return createPr(root(projectId), { base: await m.defaultBranchName(projectId), head: branch, title, body });
    },
    // A merge commit, keeping each milestone's merges.
    push: async (projectId, branch) => void (await pushForPr(root(projectId), branch)),
    mergePr: async (projectId, number, opts) => {
      const cnb = ownApi(root(projectId));
      if (!cnb && !(await hasGh())) throw new Error('Merging on GitHub needs the GitHub CLI (gh), signed in');
      // GitHub's no, in plain words (a review is required, it conflicts…).
      await mergePr(root(projectId), number, { method: 'merge', ...(opts?.auto ? { auto: true } : {}) }).catch((err: unknown) => {
        throw new Error(cnb ? (err instanceof Error ? err.message : String(err)) : explainMergeError(err instanceof Error ? err.message : String(err), 'merge').message);
      });
    },
    markReady: async (projectId, number) => {
      if (!ownApi(root(projectId)) && !(await hasGh())) throw new Error('Marking it ready on GitHub needs the GitHub CLI (gh), signed in');
      await prStep(root(projectId), number, 'ready').catch((err: unknown) => {
        throw new Error(`GitHub didn’t mark #${number} ready for review: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
      });
    },
    mergeLocal: (projectId, branch) => m.mergeBranchIntoMain(projectId, branch),
  };
}
