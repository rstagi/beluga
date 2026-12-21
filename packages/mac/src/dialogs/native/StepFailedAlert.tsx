import { MAIN_FOLDER_STEPS } from '@beluga/shared/step-failure.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Alert } from '../../components/Alert.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import type { NativeSheet } from '../../lib/sheets.js';
import { attemptStep } from '../../lib/step-attempt.js';
import { rememberMethod } from './PullRequestSheet.js';
import s from './step-failed.module.css';

/**
 * A branch step didn't go (BLG-1428): never a button that does nothing. What it said, and Fix with
 * Your Agent: in this worktree's chat, or for main-folder steps (Push main, Update main) in a chat
 * made to sync main, as the main folder is read-only for a worktree's agent.
 * A rebase merge GitHub can't do (merge commits on the branch) has a fix with no agent: Squash and Merge.
 */
export function StepFailedAlert({ sheet, close }: { sheet: Extract<NativeSheet, { kind: 'step_failed' }>; close: () => void }) {
  const api = useApi();
  const projectId = useApp((st) => findWorkspace(st.projects, sheet.wsId)?.projectId);
  const { client } = useBeluga();
  const squash = (): void => {
    close();
    rememberMethod('squash');
    void attemptStep(client, sheet.wsId, { id: 'merge_pr', label: 'Squash and Merge' }, () => api.workbench.mergePr(sheet.wsId, { method: 'squash' }));
  };
  const fix = (): void => {
    close();
    // A merge that conflicts: its agent merges and resolves them (as Solve Merge Conflict does).
    if (sheet.step === 'merge' && sheet.reason === 'conflict') void api.workspaces.askClaudeToMerge(sheet.wsId);
    else if (MAIN_FOLDER_STEPS.has(sheet.step) && projectId) void api.git.askClaude(projectId, `${sheet.label} failed: ${sheet.error}`.slice(0, 2000));
    else void api.workspaces.fixFailedStep(sheet.wsId, sheet.label.slice(0, 120), sheet.error.slice(0, 2000));
  };
  return (
    <Alert
      icon="alert"
      tone="caution"
      title={`${sheet.label.replace(/…$/, '')} didn’t go through`}
      message={
        <>
          <p className={s.said}>{sheet.error}</p>
          <p>{sheet.reason === 'rebase' ? 'Squash and merge it now, or let your agent look into it.' : 'Your agent can find out why and fix it. Nothing is forced or thrown away.'}</p>
        </>
      }
      confirm={sheet.reason === 'rebase' ? { label: 'Squash and Merge', onClick: squash } : { label: 'Fix with Your Agent', onClick: fix }}
      {...(sheet.reason === 'rebase' ? { alternative: { label: 'Fix with Your Agent', onClick: fix } } : {})}
      cancel="Close"
      onCancel={close}
    />
  );
}
