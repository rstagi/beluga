import { z } from 'zod';
import { BRANCH_PREFIX_DEFAULT, BRANCH_PREFIX_RE } from './branch-prefix.js';

/**
 * Naming rules (BLG-1033): how new worktrees' branches start, how a new worktree is named from its
 * first message (BLG-1230), and how pull request titles are written. Each has a global value (Settings) and a per-project one, yours (Project Settings) or the
 * team's (beluga.json "naming"). The worktree's folder and label follow its branch name.
 * Data only, so the screens and the daemon resolve them the same way.
 */

export const PR_TITLE_RULE_MAX = 300;
/** How a new worktree is named from its first message, in your words (BLG-1230). Its branch follows its name. */
export const WORKTREE_NAME_RULE_MAX = 300;

/** How a task's worktree is named: `{key}` and `{title}` filled in, then made a branch-safe slug. */
export const TASK_NAME_DEFAULT = '{key} {title}';
export const TASK_NAME_MAX = 80;
export const TASK_NAME_RE = /\{(?:key|title)\}/;
export const TaskNameRule = z.string().trim().max(TASK_NAME_MAX).regex(TASK_NAME_RE, 'Put {key} or {title} in it');

/** On a Plastic project the task's child branch is the task alone after the prefix ("/main/beluga-abc-3"): the parent already says where it is. */
export const PLASTIC_TASK_NAME = '{key}';

/** A task's worktree name from a project's rule (none: `{key} {title}`, on Plastic `{key}`), before it's made a slug. */
export const taskNameText = (rule: string | undefined, task: { readonly key: string; readonly title: string }, plastic = false): string =>
  (rule?.trim() || (plastic ? PLASTIC_TASK_NAME : TASK_NAME_DEFAULT)).replace(/\{key\}/g, task.key).replace(/\{title\}/g, task.title);

/**
 * A Plastic project's branch prefix: none for Beluga's own `beluga/` (a child branch of /main needs no
 * tool name), and a prefix you chose becomes one Plastic level ("team/alex/" → "team-alex-"), never a folder.
 */
export const plasticPrefix = (prefix: string): string => (prefix === BRANCH_PREFIX_DEFAULT ? '' : prefix.replace(/[^\p{L}\p{N}_.-]+/gu, '-'));

/** A project's rules: unset is "no rule here, use the next one"; an empty branch prefix is "no prefix". */
export const NamingRules = z.object({
  branchPrefix: z.string().regex(BRANCH_PREFIX_RE).optional(),
  prTitle: z.string().trim().min(1).max(PR_TITLE_RULE_MAX).optional(),
  worktreeName: z.string().trim().min(1).max(WORKTREE_NAME_RULE_MAX).optional().catch(undefined),
  // A bad one (hand-written beluga.json) drops alone, not the project's other rules.
  taskName: TaskNameRule.optional().catch(undefined),
});
export type NamingRules = z.infer<typeof NamingRules>;

/** Where a rule in force comes from. */
export type NamingSource = 'yours' | 'team' | 'settings' | 'default';

export interface ResolvedRule {
  readonly value: string;
  readonly source: NamingSource;
}

export interface ResolvedNaming {
  readonly branchPrefix: ResolvedRule;
  /** Unset: Beluga's built-in title advice only. */
  readonly prTitle?: ResolvedRule;
  /** Unset: `{key} {title}`. Per project only (yours, else the team's). */
  readonly taskName?: ResolvedRule;
  /** Unset: Beluga's built-in naming advice only (2 to 4 words). */
  readonly worktreeName?: ResolvedRule;
}

/** The prefs naming reads (Settings › Workspaces and Pull requests; per project by project name). */
export interface NamingPrefs {
  readonly branchPrefix?: string;
  readonly prTitleRule?: string;
  readonly worktreeNameRule?: string;
  readonly projectNaming?: Readonly<Record<string, NamingRules>>;
}

/** A project as naming sees it: its name, and what its beluga.json says. */
export interface NamingProject {
  readonly name: string;
  readonly scripts?: { readonly naming?: NamingRules };
}

/** Your rule for this project, then the team's beluga.json, then your Settings, then Beluga's default. */
export function namingFor(prefs: NamingPrefs, project?: NamingProject): ResolvedNaming {
  const yours = project ? prefs.projectNaming?.[project.name] : undefined;
  const team = project?.scripts?.naming;
  const branchPrefix: ResolvedRule =
    yours?.branchPrefix !== undefined
      ? { value: yours.branchPrefix, source: 'yours' }
      : team?.branchPrefix !== undefined
        ? { value: team.branchPrefix, source: 'team' }
        : prefs.branchPrefix !== undefined
          ? { value: prefs.branchPrefix, source: prefs.branchPrefix === BRANCH_PREFIX_DEFAULT ? 'default' : 'settings' }
          : { value: BRANCH_PREFIX_DEFAULT, source: 'default' };
  const title = yours?.prTitle?.trim() ? { value: yours.prTitle.trim(), source: 'yours' as const } : team?.prTitle?.trim() ? { value: team.prTitle.trim(), source: 'team' as const } : prefs.prTitleRule?.trim() ? { value: prefs.prTitleRule.trim(), source: 'settings' as const } : undefined;
  const taskName = yours?.taskName ? { value: yours.taskName, source: 'yours' as const } : team?.taskName ? { value: team.taskName, source: 'team' as const } : undefined;
  const worktreeName = textRule(yours?.worktreeName, team?.worktreeName, prefs.worktreeNameRule);
  return { branchPrefix, ...(title ? { prTitle: title } : {}), ...(taskName ? { taskName } : {}), ...(worktreeName ? { worktreeName } : {}) };
}

/** A free-text rule: yours, else the team's, else Settings' (blank counts as unset). */
function textRule(yours: string | undefined, team: string | undefined, settings: string | undefined): ResolvedRule | undefined {
  if (yours?.trim()) return { value: yours.trim(), source: 'yours' };
  if (team?.trim()) return { value: team.trim(), source: 'team' };
  return settings?.trim() ? { value: settings.trim(), source: 'settings' } : undefined;
}

/** The words that carry a pull request title rule, for the PR prompt and a worktree's run. */
export const prTitleRuleText = (rule: string): string => `Pull request title rule (follow it; it wins over any other title advice): ${rule.trim()}`;

/** A project's rules with one change: null clears a rule, undefined leaves it. → undefined when none are left. */
export function patchRules(current: NamingRules | undefined, patch: { readonly branchPrefix?: string | null; readonly prTitle?: string | null; readonly taskName?: string | null; readonly worktreeName?: string | null }): NamingRules | undefined {
  const pick = <K extends keyof NamingRules>(key: K): NamingRules[K] | undefined => (patch[key] === null ? undefined : patch[key] !== undefined ? (patch[key] as NamingRules[K]) : current?.[key]);
  const branchPrefix = pick('branchPrefix');
  const prTitle = pick('prTitle')?.trim() || undefined;
  const taskName = pick('taskName')?.trim() || undefined;
  const worktreeName = pick('worktreeName')?.trim() || undefined;
  const next = { ...(branchPrefix !== undefined ? { branchPrefix } : {}), ...(prTitle ? { prTitle } : {}), ...(taskName ? { taskName } : {}), ...(worktreeName ? { worktreeName } : {}) };
  return Object.keys(next).length ? next : undefined;
}
