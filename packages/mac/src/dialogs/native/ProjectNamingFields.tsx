import { type ReactNode, useState } from 'react';
import { onPlastic } from '@beluga/core/branch-state.js';
import { extraWhy } from '@beluga/shared/copy-choice.js';
import { BRANCH_PREFIX_RE } from '@beluga/shared/branch-prefix.js';
import { type NamingSource, PR_TITLE_RULE_MAX, TASK_NAME_RE, WORKTREE_NAME_RULE_MAX, namingFor, plasticPrefix } from '@beluga/shared/naming.js';
import type { ResolvedScripts } from '@beluga/workspaces/scripts.js';
import { Field, SourceTag, TextInput } from '../../components/FormSheet.js';
import { TaskNameInput } from './TaskNameInput.js';
import { useApi, useApp } from '../../lib/beluga.js';

type Key = 'branchPrefix' | 'worktreeName' | 'prTitle' | 'taskName';
const KEYS: readonly Key[] = ['branchPrefix', 'worktreeName', 'prTitle', 'taskName'];

const SOURCE: Record<NamingSource, { label: string; tone: 'team' | 'mine' | 'guess'; detail: string }> = {
  yours: { label: 'Your settings', tone: 'mine', detail: 'Only you have it, for this project' },
  team: { label: 'beluga.json', tone: 'team', detail: 'Shared with everyone on the project' },
  settings: { label: 'From Settings', tone: 'guess', detail: 'Your rule for every project (Settings › Workspaces)' },
  default: { label: 'Built-in', tone: 'guess', detail: 'Beluga’s own' },
};

export interface NamingFields {
  readonly fields: ReactNode;
  readonly changed: boolean;
  readonly valid: boolean;
  /** Save what changed (team: into beluga.json, with whatever rules this project has). */
  readonly save: (team: boolean) => void;
}

/**
 * A project's naming rules in Project Settings › General (BLG-1033): its branch prefix, how its new
 * worktrees are named (BLG-1230) and how its pull requests are titled. Empty: the next rule counts (beluga.json, then Settings), shown greyed in the field.
 */
export function useNamingFields(project: { readonly id: string; readonly name: string; readonly scripts?: ResolvedScripts; readonly plastic?: unknown; readonly sync?: Parameters<typeof onPlastic>[0]['sync'] } | undefined, team: boolean): NamingFields {
  const api = useApi();
  const prefs = useApp((st) => st.prefs);
  const yours = project ? prefs.projectNaming?.[project.name] : undefined;
  const teamRules = project?.scripts?.naming;
  // What this project's own rule is now (yours, else beluga.json): the field shows it; empty is "none of its own".
  const own = (key: Key): string => yours?.[key] ?? teamRules?.[key] ?? '';
  const [values, setValues] = useState<Record<Key, string>>(() => Object.fromEntries(KEYS.map((key) => [key, own(key)])) as Record<Key, string>);
  const edited = (key: Key): boolean => values[key].trim() !== own(key);
  // Without this project's rules: what it would follow (Settings', else Beluga's).
  const fallback = namingFor({ ...prefs, projectNaming: {} });
  const now = namingFor(prefs, project);
  const prefixOk = BRANCH_PREFIX_RE.test(values.branchPrefix.trim());
  const taskNameOk = !values.taskName.trim() || TASK_NAME_RE.test(values.taskName);
  const hasOwn = Boolean(yours || teamRules);
  // A project on Plastic: its prefix as one level, and a task's child branch by its key alone. With a git remote too, it keeps git's names.
  const plastic = Boolean(project && onPlastic(project));
  const shownPrefix = (p: string): string => (plastic ? plasticPrefix(p) : p);
  const noPrTitle = extraWhy(project, 'prTitle');

  const tag = (key: Key): ReactNode => {
    if (edited(key)) return <SourceTag tone={team ? 'team' : 'mine'}>{team ? 'Will go in beluga.json' : 'Will be yours'}</SourceTag>;
    const source = key === 'branchPrefix' ? now.branchPrefix.source : now[key]?.source;
    if (!source) return <SourceTag tone="guess">None</SourceTag>;
    return (
      <span title={SOURCE[source].detail}>
        <SourceTag tone={SOURCE[source].tone}>{SOURCE[source].label}</SourceTag>
      </span>
    );
  };
  const set = (key: Key) => (v: string) => setValues({ ...values, [key]: key === 'branchPrefix' ? v.trim() : v });

  const fields = (
    <>
      <Field
        label="Branch prefix"
        htmlFor="naming-branch"
        error={prefixOk ? undefined : 'Use letters, digits and . _ - / only.'}
        hint={`New worktrees get branches like ${shownPrefix(values.branchPrefix.trim() || fallback.branchPrefix.value)}fix-login. Empty: ${fallback.branchPrefix.value ? `Settings’ (${fallback.branchPrefix.value})` : 'Settings’ (no prefix)'}.`}
        aside={tag('branchPrefix')}
      >
        <TextInput id="naming-branch" value={values.branchPrefix} onChange={set('branchPrefix')} mono invalid={!prefixOk} placeholder={fallback.branchPrefix.value || 'none'} maxLength={40} />
      </Field>
      <Field label="Worktree names" htmlFor="naming-worktree" hint={`Your agent follows it when it names a new worktree from your message. The branch takes the same name. Empty: ${fallback.worktreeName ? 'Settings’ rule' : '2 to 4 words about the task'}.`} aside={tag('worktreeName')}>
        <TextInput id="naming-worktree" value={values.worktreeName} onChange={set('worktreeName')} placeholder={fallback.worktreeName?.value ?? 'Start with fix, feat or chore; at most 3 words'} maxLength={WORKTREE_NAME_RULE_MAX} />
      </Field>
      <Field label="PR titles" htmlFor="naming-pr" hint={noPrTitle ?? `Your agent follows it when it titles a pull request. Empty: ${fallback.prTitle ? 'Settings’ rule' : 'no rule'}.`} aside={noPrTitle ? undefined : tag('prTitle')}>
        <TextInput id="naming-pr" readOnly={Boolean(noPrTitle)} aria-disabled={Boolean(noPrTitle)} aria-description={noPrTitle} style={noPrTitle ? { opacity: 0.5 } : undefined} value={values.prTitle} onChange={set('prTitle')} placeholder={fallback.prTitle?.value ?? 'feat(scope): summary, under 70 characters'} maxLength={PR_TITLE_RULE_MAX} />
      </Field>
      <Field label="Task worktree names" htmlFor="naming-task">
        <TaskNameInput value={values.taskName} onChange={set('taskName')} invalid={!taskNameOk} aside={tag('taskName')} plastic={plastic} />
      </Field>
    </>
  );

  const changed = KEYS.some(edited);
  const save = (toTeam: boolean): void => {
    if (!project || (!changed && !(toTeam && hasOwn))) return;
    // Yours: only what you changed, so a rule from beluga.json isn't copied into yours. The team's: all of them.
    const patch = Object.fromEntries(KEYS.filter((key) => toTeam || edited(key)).map((key) => [key, values[key].trim() || null]));
    void api.projects.setNaming(project.id, patch, toTeam);
  };
  return { fields, changed, valid: prefixOk && taskNameOk, save };
}
