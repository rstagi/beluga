import { branchRows, shortBranch } from '@beluga/shared/branch-label.js';
import { PLASTIC_OWN_BRANCH, PLASTIC_PENDING } from '@beluga/shared/copy-choice.js';
import { THIS_COMPUTER } from '@beluga/shared/assistant.js';
import type { AgentRef } from '@beluga/protocol.js';
import type { Effort } from '@beluga/shared/settings-schema.js';
import { useEffect, useState } from 'react';
import { Select, type SelectOption } from '../components/Select.js';
import { Tip } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import s from './draft.module.css';
import { baseChoice, liveBaseChoice, pruneBaseChoice, rememberBase } from './base-choice.js';
import { landChoice, rememberLand } from './land-choice.js';
import { CopyField } from './CopyField.js';
import { TaskNameField } from './TaskNameField.js';
import { useProjectIcon } from '../lib/projects.js';
import type { CopyKind } from '@beluga/shared/worktree-copy.js';

/** What a new worktree starts from and is called (empty name: Beluga names it from the task). */
export interface WorktreeChoice {
  /** Unset: your last pick in this project (BLG-1034), else its default branch. */
  readonly base?: string;
  readonly name: string;
  /** Its own agent (the composer's picker, BLG-446); unset: your default. */
  readonly agent?: AgentRef;
  /** Its own model and effort, picked in its box ('auto': its agent decides); unset: Settings'. Never changes Settings. */
  readonly model?: string;
  readonly effort?: Effort | 'auto';
  /**
   * Straight to main (BLG-973): its work lands on its base in the main folder as its agent finishes. Unset: your last pick in this project.
   * 'pending': a Plastic project's pending changes mode (docs/plastic.md); unset there: the project's setting first.
   */
  readonly land?: ThenPick;
  /** An instant or a full copy, picked for this one (BLG-1051). Unset: as the project's setting says. */
  readonly copy?: CopyKind;
  /** A task on the board (its key), picked in the Name field: the worktree starts on it, named after it. */
  readonly task?: string;
}

export type ThenPick = boolean | 'pending';
type ThenProject = { readonly id: string; readonly plastic?: { readonly native?: true; readonly pendingChanges?: true } } | undefined;

/** Where a new worktree's work goes: picked in its box, else the Plastic project's setting (pending changes), else your last pick in the project. */
export function thenOf(land: ThenPick | undefined, project: ThenProject): Then {
  const native = Boolean(project?.plastic?.native);
  if (land === 'pending') return native ? 'pending' : 'branch';
  if (land === undefined && native && project?.plastic?.pendingChanges) return 'pending';
  return (land ?? (project ? landChoice(project.id) : false)) ? 'land' : 'branch';
}

/** What a new worktree is started with for its Then. A Plastic project's always says whether it keeps pending changes, so a pick here wins over the project's setting. */
export function thenOpts(land: ThenPick | undefined, project: ThenProject): { land?: true; pending?: boolean } {
  const then = thenOf(land, project);
  return { ...(then === 'land' ? { land: true as const } : {}), ...(project?.plastic?.native ? { pending: then === 'pending' } : {}) };
}

/** The branch this new worktree starts from: picked in its box, else your last pick in the project (unset: its default). */
export const baseOf = (choice: WorktreeChoice, projectId: string): string | undefined => choice.base ?? baseChoice(projectId);

/** The branch it would land on: the base, without its remote ("origin/main" → "main"). */
export const landTarget = (base: string): string => base.replace(/^origin\//, '') || 'main';

type Then = 'branch' | 'land' | 'pending';

/** The field's name: it picks what happens each time the agent finishes, not something now. */
export const WHEN_DONE = 'When done';

/**
 * What happens to its work each time its agent finishes: it stays on its branch (you ship it), or it
 * goes straight to the base. The same two names as the branch control's land_off / land_on.
 * A Plastic project also offers Pending changes in the main folder.
 */
export function thenOptions(into: string, plastic = false): Array<SelectOption<Then>> {
  if (plastic)
    return [
      { value: 'branch', label: 'Stay on its branch', icon: 'branch', description: `${PLASTIC_OWN_BRANCH}. Nothing reaches ${into} until you merge it` },
      { value: 'land', label: `Straight to ${shortBranch(into)}`, icon: 'merge', description: `Checked in and merged into ${into}` },
      { value: 'pending', label: 'Pending changes', icon: 'commit', description: `${PLASTIC_PENDING} on ${into}. You check them in` },
    ];
  return [
    // short: what the button shows (and is sized to), so the row stays one compact line; the menu keeps the full words.
    { value: 'branch', label: 'Stay on its branch', short: 'On its branch', icon: 'branch', description: `Nothing reaches ${into} until you open a PR or merge it from the branch button` },
    { value: 'land', label: `Straight to ${into} on ${THIS_COMPUTER}`, short: `Straight to ${into}`, icon: 'merge', description: `It still works in its own worktree. Each time it finishes, Beluga commits its work to ${into} in your main folder. No PR. You push when you’re ready` },
  ];
}

/** The When done field's hover tip, in the words of what the project's tasks are on (git or Plastic). */
export const thenTip = (plastic = false): string =>
  plastic
    ? 'What happens each time the agent finishes. It always works in a workspace of its own'
    : 'What happens each time the agent finishes. Either way it works in a worktree of its own, never in your main folder. You can change this later from the branch button';

/**
 * The top of the message box for a new worktree: which project, the branch it starts from
 * (a pop-up, searchable when there are many) and an optional name or board task. The words below are Claude's first message.
 */
export function WorktreeDraft({ projectId, choice, onChange }: { projectId: string; choice: WorktreeChoice; onChange: (c: WorktreeChoice) => void }) {
  const api = useApi();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  // The project's own app icon or logo; none: no icon at all.
  const icon = useProjectIcon(projectId);
  const [branches, setBranches] = useState<{ base: string; branches: readonly string[] }>();
  useEffect(() => {
    let alive = true;
    setBranches(undefined);
    api.workspaces.branches(projectId).then(
      (b) => alive && b && setBranches(b),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [projectId]);
  useEffect(() => {
    if (branches) pruneBaseChoice(projectId, branches.branches);
  }, [projectId, branches]);
  const fallback = branches?.base ?? project?.base;
  const base = choice.base ?? liveBaseChoice(projectId, branches?.branches) ?? fallback ?? '';
  const options = branches?.branches.length ? branches.branches : base ? [base] : [];
  return (
    <div className={s.draft} role="group" aria-label="New worktree">
      <span className={s.project}>
        {icon ? <img className={s.projectIcon} src={icon} alt="" width={16} height={16} draggable={false} /> : null}
        {project?.name ?? 'Project'}
      </span>
      <label className={s.field}>
        <span className={s.fieldLabel}>Based on</span>
        <Tip label={base.startsWith('/') ? `The branch the new one starts from: ${base}` : "The branch the new one starts from (origin branches are fetched first, so it's the latest)"}>
          <Select className={s.select} size="small" mono label="Based on" value={base} onChange={(b) => {
              rememberBase(projectId, b, fallback);
              onChange({ ...choice, base: b });
            }} options={branchOptions(options, branches?.base)} searchPlaceholder="Find a branch" />
        </Tip>
      </label>
      <TaskNameField
        projectId={projectId}
        name={choice.name}
        task={choice.task}
        onName={(name) => onChange({ ...choice, name })}
        onTask={(task) => {
          const { task: _was, ...rest } = choice;
          onChange(task ? { ...rest, task, name: '' } : rest);
        }}
      />
      <ThenField projectId={projectId} base={base} land={choice.land} onChange={(land) => onChange({ ...choice, land })} />
      <CopyField projectId={projectId} copy={choice.copy} onChange={(copy) => onChange({ ...choice, copy })} />
    </div>
  );
}

/**
 * "When done": where a new worktree's work goes each time its agent finishes, Stay on its branch or
 * Straight to main (BLG-973). The pick is remembered for the project, and the branch control changes
 * it later. Both new-worktree boxes have it (this one and the project's home).
 */
export function ThenField({ projectId, base, land, onChange }: { projectId: string; base: string; land: ThenPick | undefined; onChange: (land: ThenPick) => void }) {
  const into = landTarget(base);
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const plastic = Boolean(project?.plastic?.native);
  const then = thenOf(land, project);
  return (
    <label className={s.field}>
      <span className={s.fieldLabel}>{WHEN_DONE}</span>
      <Tip label={thenTip(plastic)}>
        <Select
          className={s.select}
          size="small"
          label={WHEN_DONE}
          value={then}
          onChange={(v) => {
            // Pending changes is the project's own setting (Project Settings): only the other two are remembered here.
            if (v !== 'pending') rememberLand(projectId, v === 'land');
            onChange(v === 'pending' ? 'pending' : v === 'land');
          }}
          options={thenOptions(into, plastic)}
          searchable={false}
        />
      </Tip>
    </label>
  );
}

/** The branches a worktree can start from, for the Based on pop-up: the default one says so. */
export function branchOptions(branches: readonly string[], base: string | undefined): Array<SelectOption<string>> {
  return branchRows(branches).map((row) => ({ ...row, ...(row.value === base ? { badge: 'default' } : {}) }));
}
