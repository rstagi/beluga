import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import type { BinarySides, KeepSides } from '@beluga/workspaces/plastic-tasks.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Alert } from '../../components/Alert.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import type { AskedWork } from '../../lib/work-confirm.js';
import { attemptStep } from '../../lib/step-attempt.js';
import { MergeReview } from './MergeReview.js';
import s from './work-confirm.module.css';
import { primaryKey } from '../../lib/shortcuts-model.js';

/**
 * Before a workspace action that starts Claude working or changes git: what will happen, in a
 * sentence or two, then Start / Cancel. Anchored to its toolbar button when that's on screen
 * (a popover, as Safari's and Xcode's toolbar items do); otherwise a small alert.
 */

interface Words {
  readonly title: string;
  readonly message: ReactNode;
  readonly confirm: string;
  readonly icon: IconName;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What each action does, in this workspace's terms. */
export function wordsFor(state: AppState, ws: Workspace, action: AskedWork): Words {
  const project = state.projects.find((p) => p.id === ws.projectId);
  const branch = ws.branch ?? ws.name;
  const changed = ws.status?.changed ?? 0;
  const ahead = ws.status?.ahead ?? 0;
  // A Plastic task checks in and merges on Plastic: no commit, nothing to push.
  const plastic = !!ws.plasticTask;
  switch (action) {
    case 'review_claude':
      return {
        title: 'Ask your agent to review this worktree?',
        message: (
          <>
            <p>Your agent’s sub-agents check correctness, security, tests and quality, then give a verdict in the chat: what changed, what they found, and whether it’s ready to merge.</p>
            <p className={s.quiet}>It may add a missing test or fix something small along the way; anything it changes shows in Changes for you to look over.</p>
          </>
        ),
        confirm: 'Start Review',
        icon: 'review',
      };
    case 'commit':
      return {
        title: plastic ? 'Check in all changes?' : 'Commit all changes?',
        message: plastic ? (
          <p>
            Checks in {plural(changed, 'changed file')} on <strong>{branch}</strong> with the comment “Work from Beluga”.
          </p>
        ) : (
          <p>
            Commits {plural(changed, 'changed file')} on <strong>{branch}</strong> with the message “Work from Beluga”. Nothing is pushed.
          </p>
        ),
        confirm: plastic ? 'Check In' : 'Commit',
        icon: 'commit',
      };
    case 'merge':
      return {
        title: `Merge into ${project?.name ?? 'the project'}’s main folder?`,
        message: (
          <p>
            {plastic
              ? <>Merges {plural(ahead, 'changeset')} from <strong>{branch}</strong> on Plastic, then updates the main folder, so its files change.</>
              : <>Merges {plural(ahead, 'commit')} from <strong>{branch}</strong> into the main folder, so its files change. Nothing is pushed.</>}
          </p>
        ),
        confirm: 'Merge',
        icon: 'merge',
      };
    case 'merge_push':
      // Shown by MergeReview, its own sheet; these words only stand in.
      return {
        title: `Merge into ${project?.name ?? 'the project'}’s main folder and push?`,
        message: (
          <p>
            Merges {plural(ahead, 'commit')} from <strong>{branch}</strong> into main in the main folder, then pushes main to {project?.sync?.upstream ?? 'its remote'}.
          </p>
        ),
        confirm: 'Merge and Push',
        icon: 'merge',
      };
    case 'merge_claude': {
      const files = state.conflicts[ws.id]?.length ?? 0;
      // A pending changes task has no branch and no merge: its folder comes up to the branch, and nothing is checked in.
      if (ws.plasticTask?.pendingMode)
        return {
          title: 'Bring the newest changes into this task?',
          message: <p>This task’s folder gets the newest {ws.base ?? 'branch'} and keeps its work. Then its work goes to your main folder as pending changes.</p>,
          confirm: 'Solve Conflict',
          icon: 'merge',
        };
      return {
        title: 'Ask your agent to solve the conflict?',
        message: plastic ? (
          <p>Beluga brings the newest changes into {branch}. Your agent resolves the conflict{files ? ` in ${plural(files, 'file')}` : ''} keeping both sides’ intent, runs the tests and checks in. Then the merge follows.</p>
        ) : (
          <p>Your agent merges {branch} into the main folder, resolves the conflict{files ? ` in ${plural(files, 'file')}` : ''} keeping both sides’ intent, runs the tests and commits the merge.</p>
        ),
        confirm: 'Solve Conflict',
        icon: 'merge',
      };
    }
    case 'compact':
      return {
        title: 'Compact this conversation?',
        message: <p>Your agent summarizes what matters so far and carries on from that summary, so it has room to keep going.</p>,
        confirm: 'Compact',
        icon: 'gauge',
      };
    case 'fix_checks': {
      const pr = state.prs[ws.id];
      return {
        title: 'Ask your agent to fix the failing checks?',
        message: <p>Your agent reads why {pr ? `pull request #${pr.number}’s` : 'the pull request’s'} checks failed, fixes the code, runs the tests, then commits and pushes to the pull request.</p>,
        confirm: 'Fix Checks',
        icon: 'wand',
      };
    }
    case 'resolve_pr': {
      const pr = state.prs[ws.id];
      return {
        title: 'Ask your agent to resolve the merge conflicts?',
        message: (
          <>
            <p>{pr ? `Pull request #${pr.number}` : 'The pull request'} conflicts with its base, so GitHub can’t merge it. In this chat, your agent merges the latest base into <strong>{branch}</strong>, resolves each conflict keeping both sides’ intent, runs the tests, then commits and pushes.</p>
            <p className={s.quiet}>Once it’s pushed, the checks run again and you can merge.</p>
          </>
        ),
        confirm: 'Resolve Conflicts',
        icon: 'merge',
      };
    }
    case 'investigate_deploy': {
      const pr = state.prs[ws.id];
      return {
        title: 'Ask your agent to fix the deploy?',
        message: (
          <>
            <p>The deploy after {pr ? `pull request #${pr.number}` : 'the merge'} failed. Your agent reads the failed logs, works out whether the code or a setting caused it, and fixes the code on <strong>{branch}</strong> with a new pull request.</p>
            <p className={s.quiet}>It never pushes to the main branch. If a secret, a setting or the hosting service is at fault, it says what to change instead.</p>
          </>
        ),
        confirm: 'Fix Deploy',
        icon: 'wand',
      };
    }
    case 'continue_after_merge': {
      const pr = state.prs[ws.id];
      return {
        title: 'Continue working after the merge?',
        message: (
          <>
            <p>{pr ? `Pull request #${pr.number}` : 'The pull request'} is done. <strong>{branch}</strong> starts again from the latest base, and the conversation stays, so the next change gets a new pull request.</p>
            <p className={s.quiet}>If the branch has work that isn’t merged yet, nothing is lost: your agent brings the base in instead.</p>
          </>
        ),
        confirm: 'Continue',
        icon: 'branch',
      };
    }
  }
}

/** Do it (the confirmation was the asking). */
export function startWork(api: ReturnType<typeof useApi>, client: ReturnType<typeof useBeluga>['client'], wsId: string, action: AskedWork, keep?: KeepSides): void {
  const w = api.workspaces;
  switch (action) {
    case 'review_claude':
      return void w.askClaudeToReview(wsId);
    case 'commit':
      return void w.commit(wsId);
    case 'merge':
      return void attemptStep(client, wsId, { id: 'merge', label: 'Merge' }, () => w.merge(wsId));
    case 'merge_push':
      return void attemptStep(client, wsId, { id: 'merge_push', label: 'Merge and Push' }, () => w.merge(wsId, { push: true }));
    case 'merge_claude':
      return void (keep && Object.keys(keep).length ? w.askClaudeToMerge(wsId, keep) : w.askClaudeToMerge(wsId));
    case 'compact':
      return void w.compact(wsId);
    case 'fix_checks':
      return void api.workbench.fixChecks(wsId);
    case 'resolve_pr':
      return void api.workbench.resolvePrConflicts(wsId);
    case 'continue_after_merge':
      return void api.workbench.continueAfterMerge(wsId);
    case 'investigate_deploy':
      return void api.ci.investigateDeploy(wsId).then(
        (r) => !r.ok && toast(client, r.message, 'warn'),
        (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
      );
  }
}

/** The toolbar button for this action in this workspace, else its ⋯ (where the action is), if on screen. */
function toolbarButton(wsId: string, action: AskedWork): HTMLElement | null {
  const find = (tool: string): HTMLElement | null => {
    const el = document.querySelector<HTMLElement>(`[data-tool="${tool}"][data-tool-ws="${CSS.escape(wsId)}"]`);
    return el && el.getClientRects().length ? el : null;
  };
  return find(action) ?? find('more');
}

/** One side of a file that isn't text: how big it is and when it was changed. */
export const sideWords = (side: BinarySides['task']): string =>
  [side.size !== undefined ? formatBytes(side.size) : '', side.at !== undefined ? new Date(side.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''].filter(Boolean).join(' · ');

/**
 * A Plastic task's files that aren't text and changed on both sides (B2-108): nobody can merge them,
 * so each shows both sides and two buttons, and the conflict is solved once every one has a side.
 */
function BinaryPicks({ sides, keep, pick }: { sides: readonly BinarySides[]; keep: KeepSides; pick: (file: string, side: 'task' | 'branch') => void }) {
  return (
    <div className={s.picks}>
      <p>{sides.length === 1 ? 'One file can’t be merged. Pick which one to keep:' : `${sides.length} files can’t be merged. Pick which one to keep for each:`}</p>
      {sides.map((f) => (
        <div key={f.file} className={s.pick} role="group" aria-label={f.file}>
          <span className={s.pickFile} title={f.file}>{f.file}</span>
          <div className={s.pickSides}>
            <Button size="small" variant={keep[f.file] === 'task' ? 'primary' : 'plain'} aria-pressed={keep[f.file] === 'task'} onClick={() => pick(f.file, 'task')}>Keep the task’s</Button>
            <span className={s.quiet}>{sideWords(f.task)}</span>
          </div>
          <div className={s.pickSides}>
            <Button size="small" variant={keep[f.file] === 'branch' ? 'primary' : 'plain'} aria-pressed={keep[f.file] === 'branch'} onClick={() => pick(f.file, 'branch')}>Keep the branch’s</Button>
            <span className={s.quiet}>{sideWords(f.branch)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function WorkConfirm({ wsId, action, close }: { wsId: string; action: AskedWork; close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const state = useApp((st) => st);
  const ws = findWorkspace(state.projects, wsId);
  const start = useRef<HTMLButtonElement>(null);
  // A Plastic task's conflict: the files that aren't text are asked about first (undefined: still reading).
  const picks = action === 'merge_claude' && Boolean(ws?.plasticTask);
  const [sides, setSides] = useState<readonly BinarySides[]>();
  const [keep, setKeep] = useState<Record<string, 'task' | 'branch'>>({});
  useEffect(() => {
    if (!picks) return;
    let on = true;
    api.workspaces.binarySides(wsId).then(
      (found) => on && setSides(found ?? []),
      () => on && setSides([]),
    );
    return () => void (on = false);
  }, [api, picks, wsId]);
  if (!ws) return null;
  // Merging gets a closer look: where it goes, what comes along, and what would stop it.
  if (action === 'merge' || action === 'merge_push') return <MergeReview ws={ws} anchor={toolbarButton(ws.id, action)} close={close} push={action === 'merge_push'} />;
  const base = wordsFor(state, ws, action);
  const waiting = picks && (!sides || sides.some((f) => !keep[f.file]));
  const words: Words =
    picks && sides?.length
      ? { ...base, message: <>{base.message}<BinaryPicks sides={sides} keep={keep} pick={(file, side) => setKeep((was) => ({ ...was, [file]: side }))} /></> }
      : base;
  const go = (): void => {
    if (waiting) return;
    close();
    startWork(api, client, ws.id, action, keep);
  };
  const anchor = toolbarButton(ws.id, action);
  if (!anchor) return <Alert icon={words.icon} tone="info" title={words.title} message={words.message} confirm={{ label: words.confirm, onClick: go, disabled: waiting }} onCancel={close} />;
  return (
    <Popover.Root open onOpenChange={(open) => (open ? undefined : close())}>
      <Popover.Anchor virtualRef={{ current: anchor }} />
      <Popover.Portal>
        <Popover.Content
          className={s.popover}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label={words.title}
          onOpenAutoFocus={(e) => (e.preventDefault(), start.current?.focus())}
          // Its own button pressed again closes it (see askBeforeWork), instead of closing and reopening.
          onPointerDownOutside={(e) => (anchor.contains(e.target as Node) ? e.preventDefault() : undefined)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || primaryKey(e) || e.shiftKey) return;
            if ((e.target as HTMLElement).tagName === 'BUTTON' && e.target !== start.current) return;
            e.preventDefault();
            go();
          }}
        >
          <div className={s.head}>
            <span className={s.icon} aria-hidden="true">
              <Icon name={words.icon} size={16} />
            </span>
            <Popover.Title className={s.title}>{words.title}</Popover.Title>
          </div>
          <Popover.Description asChild>
            <div className={s.message}>{words.message}</div>
          </Popover.Description>
          <div className={s.buttons}>
            <Button onClick={close}>
              Cancel
            </Button>
            <Button ref={start} variant="primary" onClick={go} disabled={waiting}>
              {words.confirm}
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
