import type { ReactNode } from 'react';
import { currentMachines } from '../machines/use-machines.js';
import type { AppState } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { baseName, isPathInside } from '@beluga/shared/os-path.js';
import { relativeCandidates, scratchCandidates, type PathRef } from '@beluga/shared/render/path-refs.js';
import { SCRATCH_DIR } from '@beluga/shared/scratch-dir.js';
import { Icon } from '../components/Icon.js';
import { ActionsContext, type ActionItem } from '../components/SpecMenu.js';
import { useActions } from '../lib/actions.js';
import { useBeluga, useMachine } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { localPathOf, revealInFinder } from '../lib/files.js';
import { goToCode } from '../lib/go-to-code.js';
import { isProgram } from '../lib/link-check.js';
import { revealLabel, thisComputer } from '../lib/os-words.js';
import s from './chat.module.css';
import { copyPathThere, copyPosted, useRevealFileLabel, useRevealLabel } from '../lib/remote-open.js';
import { getPrefs } from '../lib/prefs.js';

/** The worktree a relative path is in: the one on screen. */
const worktreeOf = (state: AppState): string | undefined => (state.view.kind === 'workspace' ? state.view.id : undefined);

/**
 * Where a path may be on this Mac, in order: a relative one in the worktree on screen (from its root,
 * then from its .beluga folder), "~" left for the daemon to expand.
 */
function fullPaths(state: AppState, ref: PathRef): readonly string[] {
  if (!ref.relative) return [ref.path];
  const ws = worktreeOf(state);
  if (!ws) return [];
  return relativeCandidates(ref.path).flatMap((path) => localPathOf(state, { owner: state.selfId, share: shareNameOf(ws), path }) ?? []);
}

/** A file's place in the worktree on screen, when it's in it. */
function inWorktree(state: AppState, file: string): { ws: string; path: string } | undefined {
  const ws = worktreeOf(state);
  const root = ws ? localPathOf(state, { owner: state.selfId, share: shareNameOf(ws), path: '' })?.replace(/[\\/]+$/, '') : undefined;
  // A Windows path matches with either separator and in any letter case (BLG-1426: "c:/work/app/a.ts" is in "C:\Work\app").
  return ws && root && file.length > root.length && isPathInside(file, root) ? { ws, path: file.slice(root.length + 1) } : undefined;
}

type Found = { path: string; kind: 'file' | 'folder' };

/** How many checkouts in the scratch folder a link looks through (statFiles takes 20 at a time). */
const MAX_SCRATCH_FOLDERS = 40;
const STAT_BATCH = 20;

/** The first of these paths that is there, in order. */
async function firstThere(client: SocketClient, candidates: readonly string[]): Promise<Found | undefined> {
  for (let i = 0; i < candidates.length; i += STAT_BATCH) {
    const infos = await client.api.local.statFiles(candidates.slice(i, i + STAT_BATCH));
    const info = infos.find((x) => x.kind !== 'missing');
    if (info && info.kind !== 'missing') return { path: info.path, kind: info.kind };
  }
  return undefined;
}

/** A relative path named from a checkout the agent made in the scratch folder (BLG-956). */
async function inScratchCheckouts(client: SocketClient, ref: PathRef): Promise<Found | undefined> {
  const state = client.store.getState();
  const ws = worktreeOf(state);
  if (!ref.relative || !ws) return undefined;
  const scratch = localPathOf(state, { owner: state.selfId, share: shareNameOf(ws), path: SCRATCH_DIR });
  if (!scratch) return undefined;
  const folders = (await client.api.local.listDirs(scratch)).map((e) => e.name).slice(0, MAX_SCRATCH_FOLDERS);
  const candidates = scratchCandidates(ref.path, folders).flatMap((path) => localPathOf(state, { owner: state.selfId, share: shareNameOf(ws), path }) ?? []);
  return firstThere(client, candidates);
}

/** What the path is on this Mac now (a file, a folder, or nothing), with "~" expanded. */
async function lookUp(client: SocketClient, ref: PathRef): Promise<Found | undefined> {
  const candidates = fullPaths(client.store.getState(), ref);
  if (!candidates.length) return undefined;
  return (await firstThere(client, candidates)) ?? (await inScratchCheckouts(client, ref));
}

/**
 * As lookUp, but when the computer a chat runs on can't be asked (offline), the path as it's named
 * there: its copy kept here may still serve (BLG-1417).
 */
async function lookUpOrNamed(client: SocketClient, ref: PathRef, folder: boolean): Promise<Found | undefined> {
  try {
    return await lookUp(client, ref);
  } catch {
    const named = fullPaths(client.store.getState(), ref)[0];
    return named ? { path: named, kind: folder ? 'folder' : 'file' } : undefined;
  }
}

/**
 * A file or folder Claude named in the chat (shared/render/path-refs.ts), as a link: a file opens
 * in the viewer (at its line), a folder in Files. Right-click to show it in Finder or copy its path.
 */
export function PathLink({ pathRef: ref, children }: { pathRef: PathRef; children: ReactNode }) {
  const { client } = useBeluga();
  const actions = useActions();
  const looksLikeFolder = ref.dir || !/\.[^./\\]+$/.test(baseName(ref.path));
  // On a computer's page: a file's copy here shows (BLG-1417), Copy Path for a folder (BLG-852).
  const revealFile = useRevealFileLabel();
  const revealFolder = useRevealLabel();
  const machine = useMachine();
  // A relative path is only looked for in the worktree on screen, so say so, not "on this Mac" (BLG-956).
  // On a computer's page it was looked for there, so name that computer (BLG-1426).
  const missing = (): void =>
    client.store.dispatch({ type: 'toast', text: ref.relative ? `Can’t find ${ref.path} in this worktree` : `Can’t find ${ref.path} on ${machine ? (currentMachines().find((m) => m.id === machine)?.name ?? 'that computer') : thisComputer()}`, level: 'warn' });
  const open = async (): Promise<void> => {
    const found = await lookUp(client, ref);
    if (!found) return missing();
    // On a computer's page, the file is copied here as you open it, so Show in Finder and Copy Path are at once (BLG-1417).
    if (machine && found.kind === 'file') copyPosted(client, found.path);
    const dir = found.kind === 'folder';
    // A file of this worktree (however it was written): straight to it, at its line (Esc goes back to the chat).
    // (A program goes on to openLink, which asks first: the Surface check.)
    const inside = found.kind === 'file' && !isProgram(found.path) && getPrefs().chatFiles === 'viewer' ? inWorktree(client.store.getState(), found.path) : undefined;
    if (inside) return goToCode(client, inside.ws, inside.path, ref.line);
    actions.openLink({ kind: 'local', path: found.path, dir, ...(ref.line ? { line: ref.line } : {}) });
  };
  const items = (): readonly ActionItem[] => [
    { label: looksLikeFolder ? 'Open Folder' : 'Open', icon: looksLikeFolder ? 'folder' : 'file', onSelect: () => void open() },
    { label: looksLikeFolder ? revealFolder : revealFile, onSelect: () => void lookUpOrNamed(client, ref, looksLikeFolder).then((found) => (found ? revealInFinder(client, found.path) : missing())) },
    {
      label: 'Copy Path',
      icon: 'copy',
      separate: true,
      // On a computer's page, a file's path is its copy's here, or why there's none (BLG-1417).
      onSelect: () =>
        void lookUpOrNamed(client, ref, looksLikeFolder).then((found) =>
          found?.kind === 'file' ? copyPathThere(client, found.path) : copyText(found?.path ?? ref.path).then(() => client.store.dispatch({ type: 'toast', text: 'Copied the path', level: 'success' })),
        ),
    },
  ];
  return (
    <ActionsContext items={items}>
      <a
        href={ref.path}
        className={s.pathLink}
        title={ref.line ? `${ref.path}, line ${ref.line}` : ref.path}
        onClick={(e) => {
          e.preventDefault();
          void open();
        }}
      >
        <Icon name={looksLikeFolder ? 'folder' : 'file'} size={11} />
        {children}
      </a>
    </ActionsContext>
  );
}
