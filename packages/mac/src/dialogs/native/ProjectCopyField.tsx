import { type ReactNode, useEffect, useState } from 'react';
import { PLASTIC_INSTANT, PLASTIC_OWN_BRANCH, PLASTIC_PENDING, pickCopy, plasticPick, plasticWhy } from '@beluga/shared/copy-choice.js';
import { formatBytes } from '@beluga/shared/format.js';
import { COPY_MODES, COPY_MODE_LABEL, type CopyChoice, type CopyMode, type CopySource } from '@beluga/shared/worktree-copy.js';
import { Field, Popup, SourceTag } from '../../components/FormSheet.js';
import { toast, useApi, useBeluga } from '../../lib/beluga.js';
import { onPlastic } from '@beluga/core/branch-state.js';
import type { ProjectSync } from '@beluga/workspaces/types.js';
import r from './room.module.css';
import { openSheet } from '../../lib/sheets.js';
import { CURRENT, WorkedOnSelect } from './WorkedOnSelect.js';

const SOURCE: Record<CopySource, { label: string; tone: 'team' | 'mine' | 'guess'; detail: string }> = {
  yours: { label: 'Your settings', tone: 'mine', detail: 'Only you have it, for this project' },
  'beluga.json': { label: 'beluga.json', tone: 'team', detail: 'Shared with everyone on the project' },
  'klaud.json': { label: 'klaud.json', tone: 'team', detail: 'Shared with everyone on the project' },
  default: { label: 'Built-in', tone: 'guess', detail: 'Beluga decides from the project’s size and the space that’s free' },
};

const DETAIL: Record<CopyMode, string> = {
  auto: 'Beluga picks from its size and the space that’s free',
  full: 'A fresh checkout each time',
  instant: 'Cloned from the main folder in seconds, sharing its space, as clean as a full copy',
  cached: 'Cloned with everything git ignores too: imported assets, builds, data',
  lean: 'Without the heavy asset folders, made in seconds; the engine can’t open it',
  turns: 'No worktrees: tasks take turns in the main folder, one at a time',
};
type TasksUse = 'plastic' | 'git';
const TASKS_USE: ReadonlyArray<{ value: TasksUse; label: string; description: string; icon: 'branch' | 'archive' }> = [
  { value: 'plastic', label: 'Plastic', description: 'Each task gets its own Plastic workspace.', icon: 'branch' },
  { value: 'git', label: 'Git worktrees', description: 'Each task is a git worktree. Turns and sending a task to a friend aren’t available.', icon: 'archive' },
];
/** What a Plastic project's tasks can be made as (an instant copy where the disk makes them): the rest need git. */
const PLASTIC_MODES: readonly CopyMode[] = ['auto', 'instant', 'full', 'lean'];
const ICON = { auto: 'sparkles', full: 'branch', instant: 'bolt', cached: 'archive', lean: 'outline', turns: 'rows' } as const;

export interface CopyFields {
  readonly fields: ReactNode;
  readonly changed: boolean;
  readonly save: (team: boolean) => void;
}

/**
 * How a project's new worktrees are made (BLG-1051), in Project Settings › General: Automatic, a
 * full copy or an instant copy, with one sentence under it saying what that does for this project
 * and why (its size, how long a full copy takes, the space that's free), worked out as you pick.
 */
export function useCopyField(project: { readonly id: string; readonly plastic?: { readonly native?: true; readonly workedOn?: string; readonly pendingChanges?: true }; readonly gitOutside?: true; readonly github?: boolean; readonly sync?: Pick<ProjectSync, 'upstream' | 'branch'> } | undefined, team: boolean): CopyFields {
  const api = useApi();
  const { client } = useBeluga();
  // A Plastic workspace: its tasks on Plastic, or on git worktrees (git kept in Beluga's folder).
  const useNow: TasksUse = project?.plastic?.native ? 'plastic' : 'git';
  const [tasksUse, setTasksUse] = useState<TasksUse>(useNow);
  const [choice, setChoice] = useState<CopyChoice | undefined>();
  const [mode, setMode] = useState<CopyMode | undefined>();
  // A Plastic project's worked-on branch: Current branch (""), or one from the server's list.
  const workedOnNow = project?.plastic?.workedOn ?? CURRENT;
  const [workedOn, setWorkedOn] = useState(workedOnNow);
  // A Plastic project's tasks: a branch of their own, or pending changes in the main folder (docs/plastic.md).
  const pendingNow = Boolean(project?.plastic?.pendingChanges);
  const [pending, setPending] = useState(pendingNow);
  const [serverBranches, setServerBranches] = useState<readonly string[]>([]);
  const id = project?.id;
  const native = Boolean(project?.plastic?.native);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    api.projects.copyChoice(id).then(
      (c) => alive && c && (setChoice(c), setMode((m) => m ?? c.mode)),
      () => undefined,
    );
    if (native)
      api.workspaces.branches(id).then(
        (b) => alive && b && setServerBranches(b.branches),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, [id, native]);

  const picked = mode ?? choice?.mode ?? 'auto';
  const edited = Boolean(choice && picked !== choice.mode);
  // What the pick does here, said before it's saved.
  const preview = choice ? (!edited ? choice : choice.plastic ? plasticPick(choice, picked) : pickCopy(picked, team ? 'beluga.json' : 'yours', choice.weight, { gitOutside: Boolean(choice.gitOutside) })) : undefined;
  const tag = (): ReactNode => {
    if (edited) return <SourceTag tone={team ? 'team' : 'mine'}>{team ? 'Will go in beluga.json' : 'Will be yours'}</SourceTag>;
    if (!choice) return null;
    const s = SOURCE[choice.source];
    return (
      <span title={s.detail}>
        <SourceTag tone={s.tone}>{s.label}</SourceTag>
      </span>
    );
  };
  const w = choice?.weight;
  // The numbers behind it, but what the sentence already says.
  const size = w ? `${formatBytes(w.trackedBytes)} in ${w.trackedFiles.toLocaleString('en-US')} files` : '';
  const facts = w ? [preview?.why.includes(size) ? '' : size, w.ignoredBytes ? `${formatBytes(w.ignoredBytes)} more that git ignores` : '', w.depBytes ? `${formatBytes(w.depBytes)} of dependencies` : '', `${formatBytes(w.freeBytes)} free`].filter(Boolean).join(' · ') : undefined;
  const hint = preview ? (
    <>
      {plasticWhy(preview.why, pending)}
      {facts ? (
        <>
          <br />
          <span data-copy-facts>{facts}</span>
        </>
      ) : null}
      {choice?.devDriveHelps && id ? (
        <>
          <br />
          {'A Dev Drive would make them instant. '}
          <button type="button" className={r.link} onClick={() => openSheet({ kind: 'dev_drive', projectId: id, fromSettings: true })}>
            {project?.plastic ? 'Set Up a Dev Drive…' : 'What’s a Dev Drive?'}
          </button>
        </>
      ) : null}
    </>
  ) : (
    'Measuring this project…'
  );

  const fields = (
    <>
      <Field label="New worktrees" htmlFor="worktree-copy" hint={hint} aside={tag()}>
        <Popup<CopyMode> id="worktree-copy" value={picked} onChange={setMode} options={(choice?.plastic ? PLASTIC_MODES.filter((m) => m !== 'instant' || choice.instantPossible) : COPY_MODES).map((m) => ({ value: m, label: COPY_MODE_LABEL[m], description: m === 'turns' && choice?.gitOutside ? `${DETAIL[m]}. Needs git in the project folder.` : m === 'instant' && choice?.plastic ? PLASTIC_INSTANT : DETAIL[m], icon: ICON[m] }))} />
      </Field>
      {project && onPlastic(project) && (project.plastic?.native || !project.github) ? (
        <Field label="Tasks use" htmlFor="tasks-use">
          <Popup<TasksUse> id="tasks-use" value={tasksUse} onChange={setTasksUse} options={TASKS_USE} />
        </Field>
      ) : null}
      {native ? (
        <Field label="Worked on branch" htmlFor="worked-on" hint="New tasks start from this branch and merge into it. Open tasks keep theirs.">
          <WorkedOnSelect id="worked-on" current={project?.sync?.branch} branches={serverBranches} value={workedOn} onChange={setWorkedOn} />
        </Field>
      ) : null}
      {native ? (
        <Field label="A task’s work" htmlFor="task-then" hint={`${pending ? PLASTIC_PENDING : PLASTIC_OWN_BRANCH}. Open tasks stay as they are.`}>
          <Popup<'branch' | 'pending'>
            id="task-then"
            value={pending ? 'pending' : 'branch'}
            onChange={(v) => setPending(v === 'pending')}
            options={[
              { value: 'branch', label: 'Its own branch', icon: 'branch' },
              { value: 'pending', label: 'Pending changes', icon: 'commit' },
            ]}
          />
        </Field>
      ) : null}
    </>
  );
  const failed = (err: unknown): void => toast(client, err instanceof Error ? err.message : String(err), 'error');
  return {
    fields,
    changed: edited || tasksUse !== useNow || workedOn !== workedOnNow || pending !== pendingNow,
    save: (toTeam) => {
      if (id && tasksUse !== useNow) api.projects.setTasksUse(id, tasksUse).catch(failed);
      if (id && workedOn !== workedOnNow) api.projects.setWorkedOn(id, workedOn || null).catch(failed);
      if (id && native && pending !== pendingNow) api.projects.setPendingChanges(id, pending).catch(failed);
      if (!id || !choice) return;
      // Saving for the team moves a choice of yours into beluga.json too.
      if (edited || (toTeam && choice.source === 'yours')) void api.projects.setCopy(id, picked, toTeam);
    },
  };
}
