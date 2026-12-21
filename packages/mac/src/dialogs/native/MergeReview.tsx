import { shortBranch } from '@beluga/shared/branch-label.js';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useEffect, useState } from 'react';
import { THIS_COMPUTER } from '@beluga/shared/assistant.js';
import type { MergePreview } from '@beluga/workspaces/merge-preview.js';
import type { Workspace } from '@beluga/workspaces/types.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button, cx } from '../../components/ui.js';
import { Checkbox } from '../../components/Alert.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { goToCode } from '../../lib/go-to-code.js';
import { type CheckTone, type MergeCheck, fileName, reviewMerge } from '../../lib/merge-review.js';
import { askBeforeWork } from '../../lib/work-confirm.js';
import { attemptStep } from '../../lib/step-attempt.js';
import { timeAgo } from '../../views/history/history-model.js';
import s from './merge-review.module.css';

/**
 * Merge, the careful way: before anything changes, where it goes (this branch → main, in your
 * main folder), the commits and files it brings, and checks for what would stop it. The green
 * button only works when every check passes; nothing is pushed, unless it was opened as Squash,
 * Merge and Push (then main goes to its remote right after, never forced).
 */

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const SHOWN_COMMITS = 5;
const NO_KEYS: readonly string[] = [];

const TONE_ICON: Record<CheckTone, IconName> = { ok: 'check', info: 'info', block: 'alert' };

function usePreview(wsId: string, again: number): { preview?: MergePreview; error?: string } {
  const api = useApi();
  const [state, setState] = useState<{ preview?: MergePreview; error?: string }>({});
  // Checked again when the worktree changes (a commit made from here, say).
  const status = useApp((st) => JSON.stringify(st.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId)?.status ?? null));
  useEffect(() => {
    let alive = true;
    api.git.mergePreview(wsId).then(
      (preview) => alive && setState({ preview }),
      (err: unknown) => alive && setState({ error: errorText(err) }),
    );
    return () => {
      alive = false;
    };
  }, [wsId, status, again]);
  return state;
}

type AgentSays = { verdict: 'ship' | 'hold'; line: string } | null | 'asking';

/** A Plastic task's Merge sheet: the agent's ship or hold on its branch, when you ask (git's sheet has none). */
function AgentLine({ wsId }: { wsId: string }) {
  const api = useApi();
  const [said, setSaid] = useState<AgentSays | undefined>(undefined);
  const ask = (): void => {
    setSaid('asking');
    api.git.agentReview(wsId).then(setSaid, () => setSaid(null));
  };
  const tone: CheckTone = said === undefined || said === 'asking' || said === null ? 'info' : said.verdict === 'ship' ? 'ok' : 'block';
  const text = said === undefined ? 'Your agent can review this branch before you merge.' : said === 'asking' ? 'The agent is reviewing this branch…' : said === null ? 'The agent couldn’t review this branch.' : `The agent says ${said.verdict}: ${said.line}`;
  return (
    <li className={cx(s.check, s[tone])} data-check="agent" data-tone={tone}>
      <Icon name={TONE_ICON[tone]} size={13} className={s.checkIcon} />
      <span className={s.checkText}>{text}</span>
      {said === undefined ? (
        <Button size="small" onClick={ask}>
          Ask Your Agent to Review
        </Button>
      ) : null}
    </li>
  );
}

function Flow({ preview, home }: { preview: MergePreview; home: string }) {
  const folder = home && preview.folder.startsWith(home) ? `~${preview.folder.slice(home.length)}` : preview.folder;
  return (
    <div className={s.flow} aria-label={`From ${preview.from} into ${preview.into}`}>
      <div className={s.end}>
        <span className={s.endLabel}>From this worktree</span>
        <span className={s.branch} title={preview.from}>
          <Icon name="branch" size={12} />
          <span className={s.branchName}>{preview.from}</span>
        </span>
      </div>
      <span className={s.arrow} aria-hidden="true">
        <Icon name="arrowRight" size={14} />
      </span>
      <div className={s.end}>
        <span className={s.endLabel}>{preview.plastic ? 'Into Plastic' : 'Into your main folder'}</span>
        <span className={cx(s.branch, s.target)} title={`${preview.into} in ${folder}`}>
          <Icon name="branch" size={12} />
          <span className={s.branchName}>{preview.into}</span>
        </span>
        <span className={s.folder} title={preview.folder}>
          {folder}
        </span>
      </div>
    </div>
  );
}

function Commits({ preview }: { preview: MergePreview }) {
  if (!preview.commitCount) return null;
  const more = preview.commitCount - Math.min(preview.commits.length, SHOWN_COMMITS);
  return (
    <section className={s.section} aria-label="What merges">
      <div className={s.summary}>
        <strong>{plural(preview.commitCount, preview.plastic ? 'changeset' : 'commit')}</strong>
        {preview.files ? (
          <>
            <span className={s.dot}>·</span>
            {plural(preview.files, 'file')}
            <span className={s.added}>+{preview.insertions.toLocaleString()}</span>
            <span className={s.removed}>−{preview.deletions.toLocaleString()}</span>
          </>
        ) : null}
      </div>
      <ul className={s.commits}>
        {preview.commits.slice(0, SHOWN_COMMITS).map((c) => (
          <li key={c.hash} className={s.commit} title={`${c.subject}\n${c.author} · ${c.hash.slice(0, 7)}`}>
            <span className={s.subject}>{c.subject}</span>
            <span className={s.meta}>{timeAgo(c.when * 1000)}</span>
          </li>
        ))}
      </ul>
      {more > 0 ? <div className={s.more}>and {plural(more, 'earlier commit')}</div> : null}
    </section>
  );
}

/** A check's sentence; the files it names are links to them when they're in this worktree. */
function CheckText({ check, open }: { check: MergeCheck; open: (path: string) => void }) {
  const files = check.files;
  if (!files) return <span className={s.checkText}>{check.text}</span>;
  return (
    <span className={s.checkText}>
      {files.before}
      {files.paths.map((path, i) => (
        <span key={path}>
          {i ? ', ' : ''}
          {files.in === 'worktree' ? (
            <button type="button" className={s.fileLink} title={`Open ${path}`} onClick={() => open(path)} data-merge-file={path}>
              {fileName(path)}
            </button>
          ) : (
            <span className={s.fileName} title={path}>
              {fileName(path)}
            </span>
          )}
        </span>
      ))}
      {files.after}
    </span>
  );
}

function Body({ ws, push, close, children }: { ws: Workspace; push: boolean; close: () => void; children: (title: ReactNode, body: ReactNode, buttons: ReactNode) => ReactNode }) {
  const api = useApi();
  const { client } = useBeluga();
  const home = useApp((st) => st.home);
  // Bumped after the main folder switched branch, so the checks run again (the worktree itself didn't change).
  const [again, setAgain] = useState(0);
  const { preview, error } = usePreview(ws.id, again);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | undefined>();
  const review = preview ? reviewMerge(preview) : undefined;
  // Variables kept for this chat (keys pasted into it, BLG-965): the project keeps them unless you untick it.
  const ownVars = useApp((st) => st.envKeys.worktrees?.[ws.id] ?? NO_KEYS);
  const projectName = useApp((st) => st.projects.find((p) => p.id === ws.projectId)?.name ?? 'the project');
  const sync = useApp((st) => st.projects.find((p) => p.id === ws.projectId)?.sync);
  const hasRemote = Boolean(sync?.upstream);
  // Already on main and not on its remote yet (Straight to main's, an earlier merge): they go too.
  const waiting = push && sync?.upstream ? sync.ahead : 0;
  const [keepVars, setKeepVars] = useState(true);
  const go = (): void => {
    if (!review?.canMerge) return;
    close();
    // The branch button says Working… until it's done. One that doesn't go (it clashes with your changes, conflicts) says why,
    // with Fix with Your Agent (attemptStep): the Mac draws no toasts, so a failed merge used to look like nothing.
    void attemptStep(client, ws.id, { id: push ? 'merge_push' : 'merge', label: push ? 'Merge and Push' : 'Merge' }, async () => {
      if (keepVars && ownVars.length) await api.env.carryWorktree(ws.id).catch(() => 0);
      return api.workspaces.merge(ws.id, push ? { push: true } : undefined);
    });
  };
  const switchBack = (): void => {
    setSwitching(true);
    setSwitchError(undefined);
    api.git
      .switchToDefault(ws.projectId, 'clean')
      .then(
        (out) => {
          if (out.kind === 'dirty') setSwitchError(`Changes in your main folder are in the way${out.files?.length ? ` (${out.files.slice(0, 3).join(', ')})` : ''}. Commit or stash them there first.`);
          else if (out.kind !== 'switched') setSwitchError(out.message ?? 'Couldn’t switch the main folder.');
        },
        (err: unknown) => setSwitchError(errorText(err)),
      )
      .finally(() => {
        setSwitching(false);
        setAgain((n) => n + 1);
      });
  };
  // The main folder's changes go to a worktree of their own (as the main sync bar's Move to Worktree), then the checks run again.
  const moveChanges = (): void => {
    setSwitching(true);
    setSwitchError(undefined);
    api.git
      .moveAndUpdate(ws.projectId)
      .catch((err: unknown) => setSwitchError(errorText(err)))
      .finally(() => {
        setSwitching(false);
        setAgain((n) => n + 1);
      });
  };
  const fix = (kind: 'commit' | 'claude' | 'switch' | 'move'): void => {
    if (kind === 'switch') return switchBack();
    if (kind === 'move') return moveChanges();
    close();
    if (kind === 'commit') askBeforeWork(ws.id, 'commit');
    // A Plastic task is asked first: a file that isn't text needs a side picked there (B2-108).
    else if (ws.plasticTask) askBeforeWork(ws.id, 'merge_claude');
    else void api.workspaces.askClaudeToMerge(ws.id);
  };
  const into = preview?.into ?? (ws.plasticTask ? ws.base : undefined) ?? 'main';
  // Switching only goes to the project's default branch, so the button shows when that's where this merges.
  const canSwitch = Boolean(sync?.branch && sync.branch === into);
  const title = push && sync?.upstream ? `Merge into ${shortBranch(into)} and push to ${sync.upstream}` : `Merge into ${shortBranch(into)}`;
  const body = error ? (
    <p className={s.error}>Couldn’t look at this branch: {error}</p>
  ) : !preview || !review ? (
    <p className={s.loading}>Checking what would merge…</p>
  ) : (
    <>
      <Flow preview={preview} home={home} />
      <Commits preview={preview} />
      <ul className={s.checks} aria-label="Checks">
        {review.checks.map((c) => (
          <li key={c.id} className={cx(s.check, s[c.tone])} data-check={c.id} data-tone={c.tone}>
            <Icon name={TONE_ICON[c.tone]} size={13} className={s.checkIcon} />
            <CheckText
              check={c}
              open={(path) => {
                close();
                void goToCode(client, ws.id, path);
              }}
            />
            {c.fix && (c.fix !== 'switch' || canSwitch) ? (
              <Button size="small" disabled={switching} onClick={() => fix(c.fix!)} data-merge-fix={c.fix}>
                {c.fix === 'commit' ? (preview.plastic ? 'Check In…' : 'Commit…') : c.fix === 'switch' ? (switching ? 'Switching…' : `Switch to ${shortBranch(into)}`) : c.fix === 'move' ? (switching ? 'Moving…' : 'Move to Worktree') : 'Ask Your Agent…'}
              </Button>
            ) : null}
          </li>
        ))}
        {ws.plasticTask ? <AgentLine wsId={ws.id} /> : null}
      </ul>
      {switchError ? (
        <p className={s.error} data-merge-switch-error>
          {switchError}
        </p>
      ) : null}
      {ownVars.length ? (
        <div className={s.vars} data-merge-vars>
          <Checkbox
            checked={keepVars}
            onChange={setKeepVars}
            label={
              <>
                Keep {ownVars.slice(0, 3).map((k, i) => (
                  <span key={k}>
                    {i ? ', ' : ''}
                    <code>{k}</code>
                  </span>
                ))}
                {ownVars.length > 3 ? ` and ${ownVars.length - 3} more` : ''} for {projectName}
              </>
            }
            detail={`Pasted into this chat, so only it has ${ownVars.length === 1 ? 'it' : 'them'} now. Kept, ${ownVars.length === 1 ? 'it joins' : 'they join'} ${projectName}’s variables and every new chat and worktree gets ${ownVars.length === 1 ? 'it' : 'them'}. Off: only this worktree keeps ${ownVars.length === 1 ? 'it' : 'them'}.`}
          />
        </div>
      ) : null}
      {preview.plastic ? (
        <p className={s.note}>Your teammates see the merge on {preview.into} in Plastic.</p>
      ) : push && sync?.upstream ? (
        <p className={s.note} data-merge-push>
          Merges into {into} on {THIS_COMPUTER}, then pushes {into} to {sync.upstream}.
          {waiting ? ` This also pushes ${plural(waiting, 'other commit')} already on ${into}.` : ''} Nothing is forced.
        </p>
      ) : (
        <p className={s.note}>
          Merges into {into} on {THIS_COMPUTER}. Nothing is pushed{hasRemote ? `: you can push ${into} after` : ''}.
        </p>
      )}
    </>
  );
  const buttons = (
    <div className={s.buttons}>
      <Button onClick={close}>
        Cancel
      </Button>
      <Button variant="merge" icon="merge" disabled={!review?.canMerge} onClick={go} data-merge-confirm>
        {push && review?.canMerge ? 'Merge and Push' : (review?.confirm ?? 'Merge')}
      </Button>
    </div>
  );
  return <>{children(title, body, buttons)}</>;
}

export function MergeReview({ ws, anchor, close, push = false }: { ws: Workspace; anchor: HTMLElement | null; close: () => void; push?: boolean }) {
  const head = (title: ReactNode, Title: typeof Dialog.Title | typeof Popover.Title) => (
    <div className={s.head}>
      <span className={s.icon} aria-hidden="true">
        <Icon name="merge" size={16} />
      </span>
      <Title className={s.title}>{title}</Title>
    </div>
  );
  if (!anchor) {
    return (
      <Dialog.Root open onOpenChange={(open) => (open ? undefined : close())}>
        <Dialog.Portal>
          <Dialog.Overlay className={s.overlay} />
          <Dialog.Content className={cx(s.panel, s.sheet)} aria-describedby={undefined}>
            <Body ws={ws} push={push} close={close}>
              {(title, body, buttons) => (
                <>
                  {head(title, Dialog.Title)}
                  {body}
                  {buttons}
                </>
              )}
            </Body>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }
  return (
    <Popover.Root open onOpenChange={(open) => (open ? undefined : close())}>
      <Popover.Anchor virtualRef={{ current: anchor }} />
      <Popover.Portal>
        <Popover.Content
          className={s.panel}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Merge"
          // Its own button pressed again closes it (see askBeforeWork), instead of closing and reopening.
          onPointerDownOutside={(e) => (anchor.contains(e.target as Node) ? e.preventDefault() : undefined)}
        >
          <Body ws={ws} push={push} close={close}>
            {(title, body, buttons) => (
              <>
                {head(title, Popover.Title)}
                {body}
                {buttons}
              </>
            )}
          </Body>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
