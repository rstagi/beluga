import type { Session } from '../core/session.js';
import { pushWords } from '../workspaces/push-main.js';
import { updateWords } from '../shared/update-words.js';
import { worktreeOf } from './merge.js';
import { finishWorktree } from '../core/worktree-finish.js';
import { refuseKeeping } from '../core/threads/family.js';
import { threadFamily } from '../ui/thread-tree.js';
import type { PhoneBranchStep } from './protocol.js';
import { YOUR_COMPUTER } from '../shared/assistant.js';

/**
 * A worktree's branch steps from the phone (1.8): the very steps the Mac's toolbar offers
 * (core/branch-state.ts), done the Mac's own way. One-click ones (archive, merge the PR, update
 * it) say how they went; the ones Claude does start in the worktree's conversation, where the
 * phone follows them. Merging into the main folder keeps its own sheet (companion.mergeCheck /
 * merge), and opening the PR is the phone's browser: neither comes here. `children` (1.47) is for
 * archive and delete only: "with" says that the phone told you the chat's threads go too.
 */

export interface BranchStepResult {
  readonly ok: boolean;
  /** What happened, in a line the phone shows. */
  readonly message: string;
}

export async function branchStep(s: Session, topic: string, step: PhoneBranchStep, children?: 'with' | 'keep'): Promise<BranchStepResult> {
  const id = worktreeOf(s, topic);
  const ws = s.workspaces!;
  const bench = s.workbench;
  const name = ws.manager.find(id)?.name ?? 'The worktree';
  const withThreads = (step === 'archive' || step === 'delete') && threadFamily(s.store.getState(), id, step).count > 0;
  const claude = (what: string): BranchStepResult => ({ ok: true, message: `Your agent is ${what} in this conversation` });
  const needBench = (): NonNullable<typeof bench> => {
    if (!bench) throw new Error(`Pull requests aren’t ready on ${YOUR_COMPUTER} yet`);
    return bench;
  };
  switch (step) {
    case 'merge_pr':
    case 'merge_auto':
    case 'merge_admin': {
      const r = await needBench().mergePr(id, { method: 'squash', ...(step === 'merge_auto' ? { auto: true } : step === 'merge_admin' ? { admin: true } : {}) });
      return { ok: r.ok, message: r.message };
    }
    case 'cancel_auto':
      return needBench().cancelMergeWhenReady(id);
    case 'update_branch':
    case 'mark_ready': {
      // Trouble reaching GitHub comes as its plain sentence; the card with its fixes is on the Mac.
      const r = await needBench().prStep(id, step === 'mark_ready' ? 'ready' : 'update_branch');
      return { ok: r.ok, message: r.message };
    }
    case 'push':
    case 'rerun_checks': {
      const r = await (step === 'push' ? needBench().pushPr(id) : needBench().rerunChecks(id));
      return { ok: r.ok, message: r.message };
    }
    case 'resolve_pr':
      needBench().resolvePrConflicts(id);
      return claude('resolving the conflicts');
    case 'fix_checks':
      needBench().fixChecks(id);
      return claude('fixing the checks');
    case 'merge_claude':
    {
      const why = await ws.askClaudeToMerge(id, s.store.getState().conflicts[id] ?? []);
      return why ? { ok: false, message: `Your agent wasn’t asked: ${why}` } : claude('finishing the merge');
    }
    case 'review_claude':
      ws.askClaudeToReview(id);
      return claude('reviewing the branch');
    case 'commit':
      await ws.commit(id);
      return { ok: true, message: 'Committed' };
    case 'pr':
    case 'pr_draft': {
      const r = await needBench().quickPr(id, step === 'pr_draft' ? { draft: true } : {});
      return { ok: r.ok, message: r.message };
    }
    case 'pr_own':
    case 'pr_original': {
      const r = await needBench().quickPr(id, step === 'pr_own' ? { own: true } : { original: true });
      return { ok: r.ok, message: r.message };
    }
    case 'pr_claude':
      needBench().createPr(id);
      return claude('opening the pull request');
    case 'land': {
      const r = await ws.land(id);
      if (r?.ok && r.pending) return { ok: true, message: r.landed ? 'In the main folder as pending changes' : 'Nothing new for the main folder' };
      return r?.ok ? { ok: true, message: r.landed ? 'Landed in the main folder' : 'Nothing new to land' } : { ok: false, message: 'Didn’t land: its conversation says why' };
    }
    case 'checkin_pending': {
      // The phone has no comment box for it: the task's name is the comment.
      const done = await ws.checkInPending(id, ws.manager.find(id)?.name ?? 'Checked in from Beluga');
      return done ? { ok: true, message: 'Checked in' } : { ok: false, message: 'Not checked in: the computer says why' };
    }
    case 'land_on':
    case 'land_off':
      await ws.setLandOnBase(id, step === 'land_on');
      return { ok: true, message: step === 'land_on' ? 'Its work lands in the main folder each time your agent finishes' : 'Its work stays on its branch' };
    case 'push_main': {
      const projectId = ws.manager.find(id)?.projectId;
      if (!projectId) return { ok: false, message: 'Couldn’t find its project' };
      const words = pushWords(await ws.mainSync.push(projectId));
      return { ok: words.ok, message: words.text };
    }
    case 'finish':
      // The project's own last step (beluga.json planDone): its tasks move, or its agent is asked.
      return finishWorktree(s, id);
    case 'plastic_review':
      return ws.mainSync.requestReview(id);
    case 'update_main': {
      // After a merge on GitHub: main in the main folder catches up (BLG-1201).
      const projectId = ws.manager.find(id)?.projectId;
      if (!projectId) return { ok: false, message: 'Couldn’t find its project' };
      const words = updateWords(await ws.mainSync.update(projectId, { quiet: true }));
      return { ok: words.ok, message: words.text };
    }
    case 'continue_after_merge':
      await needBench().continueAfterMerge(id);
      return { ok: true, message: 'This branch starts again from the latest base: the next change gets a new PR' };
    case 'archive': {
      refuseKeeping(children);
      const done = await ws.archive(id);
      return done ? { ok: true, message: `${name}${withThreads ? ' and its threads are' : ' is'} archived: ${withThreads ? 'their work and conversations are' : 'its work and conversation are'} kept` } : { ok: false, message: `Couldn’t archive ${name}: see ${YOUR_COMPUTER}` };
    }
    case 'delete':
      // A phone from before this rule never said that the threads go: it must not delete them.
      refuseKeeping(withThreads && children !== 'with' ? 'keep' : children);
      return (await ws.remove(id))
        ? { ok: true, message: `${name}${withThreads ? ' and its threads are' : ' is'} deleted` }
        : { ok: false, message: withThreads ? `${name} was not deleted: a thread of it has work that would be lost, or Beluga could not check it. Archive it, or delete it on ${YOUR_COMPUTER}` : `Couldn’t delete ${name}: see ${YOUR_COMPUTER}` };
  }
}
