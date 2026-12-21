import { useEffect, useState } from 'react';
import { duration } from '@beluga/shared/copy-choice.js';
import { type DevDrivePlan, type DevDriveUser, usersLine } from '@beluga/shared/dev-drive.js';
import { formatBytes } from '@beluga/shared/format.js';
import { useCopyChoice } from '../../chat/CopyField.js';
import { FormSheet } from '../../components/FormSheet.js';
import { Button } from '../../components/ui.js';
import { Icon } from '../../components/Icon.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { useActions } from '../../lib/actions.js';
import { ASSISTANT_TITLE } from '@beluga/shared/assistant.js';
import s from './dev-drive.module.css';

/** How many worktrees the picture shows (a few at once, as people work). */
const SHOWN = 3;

/**
 * What's a Dev Drive? (BLG-1062): for someone who's never heard of one. A picture first (today
 * each worktree is a whole copy; on a Dev Drive they share the main folder's space), in this
 * project's own sizes, then what happens in three steps and what it needs. Beluga does it itself
 *: Make a Dev Drive (Windows asks for an administrator's approval once), then Move the project to it;
 * with a Dev Drive already there, only the move. Optional: Keep Separate Copies changes nothing.
 */
export function DevDriveSheet({ projectId, close, back }: { projectId: string; close: () => void; back: () => void }) {
  const api = useApi();
  const actions = useActions();
  const { client } = useBeluga();
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const choice = useCopyChoice(projectId);
  // What Beluga would do on this computer: make one (where, how big), use the one there is, or why it can't.
  const [plan, setPlan] = useState<DevDrivePlan>();
  useEffect(() => {
    let alive = true;
    api.projects.devDrivePlan(projectId).then(
      (p) => alive && p && setPlan(p),
      (err: unknown) => alive && setPlan({ kind: 'cant', why: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
    };
  }, [projectId]);
  // What holds the project's folder, once a move found it held: the next press stops them and moves.
  const [inUse, setInUse] = useState<readonly DevDriveUser[]>();
  if (!project) return null;
  const drive = plan?.kind === 'use' ? plan.drive.slice(0, 2) : undefined;
  const w = choice?.weight;
  // A Plastic project has no Turns in the main folder (docs/plastic.md, Limits), so that way isn't offered.
  const plastic = Boolean(project.plastic?.native);
  const bytes = w?.trackedBytes ?? choice?.plasticWeight?.bytes;
  const size = bytes !== undefined ? formatBytes(bytes) : 'the whole project';
  const each = w ? duration(choice.fullSeconds) : 'a while';
  const totalToday = bytes !== undefined ? formatBytes(bytes * (SHOWN + 1)) : undefined;
  const rows = ['Worktree 1', 'Worktree 2', 'Worktree 3'];
  const steps: ReadonlyArray<readonly [string, string]> = [
    drive
      ? [`You have a Dev Drive: ${drive}`, `It has ${formatBytes(plan?.kind === 'use' ? plan.freeBytes : 0)} free. Nothing new is made.`]
      : ['Beluga makes the Dev Drive.', `Windows asks for an administrator’s approval once. It’s a file on ${plan?.kind === 'make' ? `${plan.host.slice(0, 2)}, shown as drive ${plan.letter}: and up to ${formatBytes(plan.sizeBytes)}` : 'a disk you have now'}: no new hardware, and nothing on your disks is erased.`],
    [`Beluga moves ${project.name} onto it.`, 'It copies the project, checks every file, and leaves a link at its old place, so your editor, your engine and Beluga still find it there. The old copy goes to the Recycle Bin. If it’s too big for the bin, it stays next to the project for you to delete. Close the project’s editor and engine first.'],
    ['New worktrees are instant.', 'Nothing else changes in how you work.'],
  ];

  return (
    <FormSheet
      title="Make worktrees instant with a Dev Drive"
      intro={`Each new worktree of ${project.name} is a whole new copy of it today. A Dev Drive is a drive Windows 11 has for developers: on it, worktrees share the files they have in common, so a new one is ready in seconds and takes almost no space.`}
      submitLabel={!drive ? 'Make a Dev Drive' : inUse ? 'Stop Them and Move' : `Move ${project.name} to ${drive}`}
      canSubmit={plan?.kind === 'make' || plan?.kind === 'use'}
      onSubmit={async () => {
        if (plan?.kind === 'make') {
          // One administrator prompt. Declined or failed: said here, and nothing was changed.
          const made = await api.projects.makeDevDrive(projectId);
          if (!made?.ok) return made?.why ?? 'The Dev Drive wasn’t made.';
          setPlan((await api.projects.devDrivePlan(projectId)) ?? plan);
          toast(client, `Your Dev Drive ${made.drive.slice(0, 2)} is ready. It comes back by itself each time Windows starts`, 'success');
          return;
        }
        const moved = await api.projects.moveToDevDrive(projectId, inUse?.flatMap((u) => (u.pid === undefined ? [] : [u.pid])));
        if (!moved) return;
        if ('inUse' in moved) {
          setInUse(moved.inUse);
          // Asked to stop them already: what is listed now didn't close.
          return inUse ? 'These are still open. Close them yourself, then try again.' : undefined;
        }
        close();
        toast(client, `${project.name} is on your Dev Drive now. It opens from the same place as before. New worktrees are instant${moved.leftover ? `. Its old copy is at ${moved.leftover}. Delete it once you’ve checked nothing is missing` : ''}`, 'success');
      }}
      footer={
        plastic ? undefined : <span className={s.others}>
          <Button
            size="small"
            variant="plain"
            icon="rows"
            onClick={() =>
              void api.projects.setCopy(projectId, 'turns').then(() => {
                close();
                toast(client, `${project.name}’s tasks take turns in its main folder now, one at a time. Change it any time in Project Settings › New worktrees`, 'success');
              }, () => undefined)
            }
          >
            Work in the Main Folder
          </Button>
        </span>
      }
      cancelLabel="Keep Separate Copies"
      onCancel={back}
      width={600}
      scrolls
    >
      <div className={s.body} data-sheet-scroll>
      <div className={s.compare} role="img" aria-label={`Today each worktree copies ${size}; on a Dev Drive they share it`}>
        <div className={s.side}>
          <span className={s.sideTitle}>
            <Icon name="clock" size={12} />
            Today
          </span>
          <div className={s.row}>
            <span>Main folder</span>
            <span className={`${s.bar} ${s.main}`} />
          </div>
          {rows.map((r) => (
            <div key={r} className={s.row}>
              <span>{r}</span>
              <span className={`${s.bar} ${s.copy}`} />
            </div>
          ))}
          <span className={s.total}>
            {totalToday ? <strong>{totalToday}</strong> : <strong>A copy each</strong>} on disk · {each} for each new one
          </span>
        </div>
        <div className={s.side}>
          <span className={s.sideTitle}>
            <Icon name="bolt" size={12} />
            On a Dev Drive
          </span>
          <div className={s.row}>
            <span>Main folder</span>
            <span className={`${s.bar} ${s.main}`} />
          </div>
          {rows.map((r) => (
            <div key={r} className={s.row}>
              <span>{r}</span>
              <span className={`${s.bar} ${s.shared}`}>
                <span className={s.own} />
              </span>
            </div>
          ))}
          <span className={s.total}>
            <strong>{bytes !== undefined ? formatBytes(bytes) : 'One copy'}</strong> on disk, plus each worktree’s own changes · seconds for each new one
          </span>
        </div>
      </div>
      <ol className={s.steps}>
        {steps.map(([title, text], i) => (
          <li key={title} className={s.step}>
            <span className={s.num}>{i + 1}</span>
            <span>
              <span className={s.stepTitle}>{title.trim()} </span>
              <span className={s.stepText}>{text}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className={s.myselfLine}>
        {'Rather go step by step? '}
        <button
          type="button"
          className={s.myself}
          onClick={() =>
            // A new chat with Your PC, which does it with you (BLG-1069); you land in it.
            void api.projects.devDriveChat(projectId).then((chat) => {
              close();
              if (chat) actions.run({ type: 'view', view: { kind: 'assistant', chat } });
            }, () => undefined)
          }
        >
          {`Do It with ${ASSISTANT_TITLE}`}
        </button>
        {' or '}
        <button type="button" className={s.myself} onClick={() => void api.projects.openDevDrive(projectId).then(close, () => undefined)}>
          Open Windows Settings
        </button>
      </p>
      <div className={s.otherWays}>
        <span className={s.stepTitle}>Or, without a Dev Drive</span>
        {plastic ? null : <span>
          <strong>Work in the Main Folder:</strong> no copies at all. Tasks take turns in {project.name}’s own folder, one at a time, each on its own branch; your own unsaved work there is put aside while a task has it.
        </span>}
        <span>
          <strong>Keep Separate Copies:</strong> nothing changes. Each worktree is its own copy{w && choice?.leanPossible ? ', without the heavy asset folders' : ''}, and several can work at once.
        </span>
        <span className={s.anyTime}>You can change this any time in {project.name}’s Project Settings › New worktrees.</span>
      </div>
      {inUse ? (
        <p className={s.inUse} role="alert">
          <Icon name="info" size={12} />
          <span>
            <strong>{project.name} is in use, so nothing was changed.</strong> {usersLine(inUse)}. Wait for them, or stop them: agents stop where they are and can go on later, and programs are closed.
          </span>
        </p>
      ) : null}
      {plastic && plan?.kind === 'use' ? null : (
        <p className={s.needs}>
          <Icon name="info" size={12} />
          <span>{plan?.kind === 'cant' ? plan.why : plan?.kind === 'on' ? `${project.name} is on your Dev Drive ${plan.drive.slice(0, 2)} already.` :'It needs Windows 11, an administrator’s approval once, and 60 GB or more free on a drive (the Dev Drive only fills up as files go on it).'}</span>
        </p>
      )}
      </div>
    </FormSheet>
  );
}
