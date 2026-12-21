import { useEffect, useState } from 'react';
import { type CopyChoice, type CopyKind, copyKindLabel } from '@beluga/shared/worktree-copy.js';
import { PLASTIC_INSTANT } from '@beluga/shared/copy-choice.js';
import { Select } from '../components/Select.js';
import { Tip } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import s from './draft.module.css';

/** What each project's new worktrees are (asked once per project while the app runs, again when a box opens). */
const known = new Map<string, CopyChoice>();

/** What a worktree being made in this project is made as: picked for it, else the project's choice, as last heard. */
export const makingAs = (ws: { readonly projectId: string; readonly copying?: CopyKind }): CopyKind | undefined => ws.copying ?? known.get(ws.projectId)?.use;

/** How this project's new worktrees are made now (BLG-1051), once the daemon said. */
export function useCopyChoice(projectId: string | undefined): CopyChoice | undefined {
  const api = useApi();
  const [choice, setChoice] = useState<CopyChoice | undefined>(projectId ? known.get(projectId) : undefined);
  // Asked again when the project's setting changes (Project Settings, Work in the Main Folder…).
  const set = useApp((st) => {
    const project = st.projects.find((p) => p.id === projectId);
    const copy = project?.scripts?.copy;
    // And when its tasks change between Plastic and git worktrees: what a new one is made as changes with it.
    return `${project?.plastic?.native ? 'plastic' : 'git'}:${copy ? `${copy.mode}:${copy.source}` : 'auto'}`;
  });
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    setChoice(known.get(projectId));
    api.projects.copyChoice(projectId).then(
      (c) => {
        if (!c) return;
        known.set(projectId, c);
        if (alive) setChoice(c);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [projectId, set]);
  return choice;
}

const OPTIONS = [
  { value: 'instant' as const, icon: 'bolt' as const, description: 'Cloned from the main folder in seconds, sharing its space, as clean as a full copy' },
  { value: 'cached' as const, icon: 'archive' as const, short: 'With caches', description: 'Cloned with everything git ignores too: imported assets, builds, data' },
  { value: 'lean' as const, icon: 'outline' as const, description: 'Without the heavy asset folders, made in seconds; the engine can’t open it' },
  { value: 'full' as const, icon: 'branch' as const, description: 'A fresh checkout of every file' },
];

/**
 * "Copy": whether this new worktree is an instant copy of the main folder (clean, or with its
 * caches) or a full one (BLG-1051, BLG-1066).
 * Only where an instant copy can be made and matters (the project gets them, or you set how it's
 * done): elsewhere the box stays as it was. Shows what the project does (its setting, or what Automatic picked and why) and
 * can be switched for this one worktree; the project's setting stays as it is.
 */
export function CopyField({ projectId, copy, onChange }: { projectId: string; copy: CopyKind | undefined; onChange: (copy: CopyKind) => void }) {
  const choice = useCopyChoice(projectId);
  // Only where it matters: the project gets instant copies, or you chose how it's done. Elsewhere the box stays as it was.
  // Turns in the main folder: no worktree to pick a copy for (the box says where it works instead).
  if (!choice || choice.turns || !(choice.instantPossible || choice.leanPossible) || (choice.use === 'full' && choice.mode === 'auto' && !copy)) return null;
  // What can be made here: instant copies where the disk clones, code only where it's worth it.
  // A Plastic task's instant copy is one kind: it always brings what Plastic ignores.
  const offered = OPTIONS.filter((o) => (o.value === 'cached' && choice.plastic ? false : o.value === 'instant' || o.value === 'cached' ? choice.instantPossible : o.value === 'lean' ? choice.leanPossible : true));
  const value = copy ?? choice.use;
  const devDrive = choice.devDriveHelps ? ' A Dev Drive would make instant copies here: see Project Settings.' : '';
  const tip = copy && copy !== choice.use ? `Just this worktree. ${choice.why}${devDrive} Change it for every new worktree in Project Settings.` : `${choice.why}${devDrive} Change it for every new worktree in Project Settings.`;
  return (
    <label className={s.field}>
      <span className={s.fieldLabel}>Copy</span>
      <Tip label={tip}>
        <Select className={s.select} size="small" label="Copy" value={value} onChange={onChange} options={offered.map((o) => ({ ...o, ...(choice.plastic && o.value === 'instant' ? { description: PLASTIC_INSTANT } : {}), label: copyKindLabel(o.value) }))} searchable={false} />
      </Tip>
    </label>
  );
}
