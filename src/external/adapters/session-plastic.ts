import { existsSync } from 'node:fs';
import type { Session } from '../../core/session.js';
import { splitCarried } from '../../workspaces/carried.js';
import type { CommitInfo } from '../../workspaces/history.js';
import { plasticCommit, plasticLog } from '../../workspaces/history-plastic.js';
import { ownChanges, pendingState } from '../../workspaces/plastic-pending.js';
import { checkinMainPaths, headOf, pendingFiles, taskStatus, type PendingFile } from '../../workspaces/plastic-tasks.js';
import type { Project, Workspace } from '../../workspaces/types.js';
import { ToolRefusal } from '../domain/decide.js';
import type { PendingPath, PlasticPort } from '../ports/plastic.js';

/** The most files one answer lists: the count says how many there are. */
const FILES_MAX = 500;

/** "cs:12" or "12" → 12. */
const numberOf = (hash: string): number => Number(hash.replace(/^cs:/, ''));
/** Plastic calls a file it doesn't have yet private. */
const pathOf = (f: PendingFile): PendingPath => ({ path: f.path, state: f.state === 'untracked' ? 'private' : f.state, ...(f.from ? { from: f.from } : {}) });
const pendingOf = (files: readonly PendingFile[]): { readonly pending: readonly PendingPath[]; readonly pendingCount: number } => ({ pending: files.slice(0, FILES_MAX).map(pathOf), pendingCount: files.length });
const changesetOf = (c: CommitInfo): Record<string, unknown> => ({
  changeset: numberOf(c.hash),
  owner: c.author.name,
  ...(c.date ? { date: new Date(c.date).toISOString() } : {}),
  comment: c.body ? `${c.subject}\n\n${c.body}` : c.subject,
  ...(c.parents[0] ? { parent: numberOf(c.parents[0]) } : {}),
  // Only a branch's newest changeset on the page says its branch.
  ...(c.refs[0] ? { newestOn: c.refs[0].name } : {}),
});

/** The Plastic port over a daemon's session: the workspace manager's own Plastic paths, with cm and never git. */
export function sessionPlastic(session: Session): PlasticPort {
  const ctl = () => {
    if (!session.workspaces) throw new Error('Worktrees need the Beluga app (its daemon).');
    return session.workspaces;
  };
  const projectWith = (id: string): Project | undefined => session.store.getState().projects.find((p) => p.root && p.plastic?.native && (p.id === id || p.workspaces.some((w) => w.id === id)));
  const need = (id: string): Project => projectWith(id) ?? refuse('That is not in a Plastic project.');
  type Task = Workspace & { readonly plasticTask: NonNullable<Workspace['plasticTask']> };
  /** A task with its folder there: an archived one has only its branch. One in pending changes mode has no branch. */
  const task = (id: string): Task => {
    const ws = need(id).workspaces.find((w) => w.id === id);
    if (!ws?.plasticTask || !(ws.branch || ws.plasticTask.pendingMode)) return refuse('That is not a Plastic task: give a task’s id, from list_work.');
    if (ws.archived || !existsSync(ws.path)) return refuse(`${ws.name} is archived, so it has no folder: restore_worktree brings it back on ${ws.branch ?? ws.base}.`);
    return ws as Task;
  };
  /** A task with a branch of its own: what merges. The tools say it first (PENDING_MODE in tools/plastic.ts); this is the same no for any other caller. */
  const branched = (id: string): Task & { readonly branch: string } => {
    const ws = task(id);
    if (!ws.branch) return refuse(`${ws.name} keeps its work as pending changes in the main folder and has no branch. Use plastic_status to see that work, and plastic_checkin with the task and no paths to check it in.`);
    return ws as Task & { readonly branch: string };
  };
  const pendingTask = (id: string): { readonly onBranch: string; readonly paths: readonly string[] } | undefined => {
    const ws = projectWith(id)?.workspaces.find((w) => w.id === id);
    const mode = ws?.kind === 'worktree' && !ws.archived ? ws.plasticTask?.pendingMode : undefined;
    return mode && { onBranch: ws!.base ?? '', paths: Object.keys(mode.laid).sort() };
  };

  return {
    projectOf: (id) => {
      const project = projectWith(id);
      return project && { id: project.id, name: project.name };
    },
    pendingTask,
    status: async (where) => {
      const project = need(where);
      const cm = ctl().manager.cm;
      if (project.id === where) {
        const [head, pending] = await Promise.all([headOf(cm, project.root), pendingFiles(cm, project.root)]);
        return { project: project.name, mainFolder: { ...(head.branch ? { branch: head.branch } : {}), ...(head.changeset !== undefined ? { changeset: head.changeset } : {}), behind: head.atHead === false }, tasksStartFrom: project.base, ...pendingOf(pending) };
      }
      const ws = task(where);
      const into = ws.base ?? project.base;
      const mode = ws.plasticTask.pendingMode;
      if (mode) {
        const [state, inFolder, inMain] = await Promise.all([pendingState(cm, { root: project.root, dir: ws.path, laid: mode.laid, came: mode.came }), pendingFiles(cm, ws.path).then((files) => ownChanges(ws.path, files, mode.came)), pendingFiles(cm, project.root)]);
        // Only what Beluga put there for this task: the owner's own pending changes are plastic_status on the project.
        const mine = inMain.filter((f) => f.path in mode.laid);
        return {
          task: ws.id, name: ws.name, pendingChanges: true, onBranch: into, startedAtChangeset: ws.plasticTask.baseCs,
          checkedIn: state.checkedIn || Boolean(mode.checkedIn && !state.changed),
          inMainFolder: mine.slice(0, FILES_MAX).map(pathOf), inMainFolderCount: mine.length,
          // In the task's folder and not in the main folder yet: they go there when its turn ends.
          notInMainFolderYet: state.waiting,
          ...pendingOf(inFolder),
        };
      }
      if (!ws.branch) return refuse('That is not a Plastic task: give a task’s id, from list_work.');
      const [numbers, all] = await Promise.all([taskStatus(cm, { dir: ws.path, branch: ws.branch, base: into, baseCs: ws.plasticTask.baseCs }), pendingFiles(cm, ws.path)]);
      // What came along from the main folder at the start, still as it came, is not the task's work (B2-145): the app's Merge leaves it out too.
      const { left, own } = splitCarried(ws.path, ws.carried, all);
      return { task: ws.id, name: ws.name, branch: ws.branch, mergesInto: into, startedAtChangeset: ws.plasticTask.baseCs, changesetsAhead: numbers.ahead, changesetsBehind: numbers.behind, merged: Boolean(numbers.landed), ...pendingOf(own), ...(left.length ? { cameAlong: left.slice(0, FILES_MAX), cameAlongCount: left.length } : {}) };
    },
    changes: async (id, file) => {
      const ws = task(id);
      const manager = ctl().manager;
      if (file !== undefined) return { file, diff: await manager.fileDiff(id, file) };
      const review = await manager.review(id);
      return { ...(ws.branch ? { branch: ws.branch, mergesInto: review.base } : { pendingChanges: true, onBranch: review.base }), changesets: review.commits.map((c) => ({ changeset: numberOf(c.hash), comment: c.subject })), files: review.files.slice(0, FILES_MAX).map((f) => ({ ...f, state: f.state === 'untracked' ? 'private' : f.state })), fileCount: review.files.length };
    },
    changesets: async (where, options) => {
      need(where);
      const manager = ctl().manager;
      const page = await plasticLog(manager.cm, manager.plasticHistoryAt(where)!, { ...(options.branch ? { branch: options.branch } : {}), ...(options.owner ? { author: options.owner } : {}), ...(options.before ? { before: options.before } : {}), ...(options.limit ? { limit: options.limit } : {}) });
      return { changesets: page.commits.map(changesetOf), ...(page.next ? { next: page.next } : {}) };
    },
    changeset: async (where, changeset) => {
      need(where);
      const manager = ctl().manager;
      const detail = await plasticCommit(manager.cm, manager.plasticHistoryAt(where)!.dir, String(changeset));
      return { ...changesetOf(detail.commit), files: detail.files, ...(detail.truncated ? { truncated: true } : {}) };
    },
    mergePreview: async (id) => {
      branched(id);
      const p = await ctl().manager.mergePreview(id);
      return {
        from: p.from,
        into: p.into,
        // What is not checked in stays behind: plastic_checkin or plastic_land first.
        pending: p.uncommitted,
        changesets: p.commits.map((c) => ({ changeset: numberOf(c.hash), comment: c.subject, owner: c.author })),
        changesetCount: p.commitCount,
        files: p.files,
        insertions: p.insertions,
        deletions: p.deletions,
        newOnInto: p.newOnTarget,
        ...(p.conflicts ? { conflicts: p.conflicts } : {}),
        ...(p.plastic?.mainOn !== undefined ? { mainFolderOn: p.plastic.mainOn } : {}),
        ...(p.plastic?.workedOn ? { tasksStartFrom: p.plastic.workedOn } : {}),
      };
    },
    checkin: async (where, paths, comment) => {
      const project = need(where);
      const c = ctl();
      const words = (comment?.trim() || `Check in ${paths.join(', ')}`).slice(0, 2000);
      if (project.id === where) return c.mainSync.checkinMain(project.id, paths, words);
      const ws = task(where);
      const mode = ws.plasticTask.pendingMode;
      if (mode) {
        // What the person saw on the card is what goes in: checkInPending first puts in the main folder what isn't there yet.
        const { waiting } = await pendingState(c.manager.cm, { root: project.root, dir: ws.path, laid: mode.laid, came: mode.came });
        if (waiting) return refuse(`${waiting === 1 ? 'A file' : `${waiting} files`} of ${ws.name} ${waiting === 1 ? 'is' : 'are'} not in the main folder yet: they go there when its turn ends. See plastic_status, then call plastic_checkin again.`);
        const now = pendingTask(where)?.paths ?? [];
        if (now.length !== paths.length || now.some((p, i) => p !== paths[i])) return refuse(`The work of ${ws.name} in the main folder changed since this call began. Call plastic_checkin again.`);
        const out = await c.manager.checkInPending(where, comment?.trim() || `Check in ${ws.name}`);
        await c.refresh();
        return out;
      }
      const made = await checkinMainPaths(c.manager.cm, ws.path, paths, words).catch((err: unknown) => {
        throw new Error(`Couldn’t check in ${paths.join(', ')}: ${err instanceof Error ? err.message : String(err)}`.replace('inside the main folder', 'inside the task’s folder'));
      });
      // The task's numbers in the app, as Check reads them.
      await c.mainSync.fetch(project.id, { quiet: true });
      return made;
    },
    land: async (id) => {
      // A pending changes task lands too: Put in the Main Folder (B2-148).
      const ws = task(id);
      const result = await ctl().land(id);
      if (!result) throw new Error(`Beluga could not land ${ws.name}. It stays as it was.`);
      if (result.ok && result.pending) return { landed: true, pending: true, files: result.landed, into: ws.base ?? need(id).base };
      if (result.ok) return { landed: true, changesets: result.landed, into: ws.base ?? need(id).base };
      return { landed: false, reason: result.reason, files: result.files, ...('solving' in result && result.solving ? { solving: true } : {}) };
    },
    updateMain: async (projectId) => {
      const project = need(projectId);
      const outcome = await ctl().mainSync.update(project.id, { quiet: true });
      if (outcome.kind === 'updated') return { updated: true, branch: outcome.branch };
      // Not updated, and nothing wrong: said so, so it reads as no failure.
      if (outcome.kind === 'up_to_date') return { updated: false, upToDate: true, branch: outcome.branch, message: 'The main folder already has the newest changeset of its branch.' };
      return { updated: false, message: 'message' in outcome ? outcome.message : `The main folder could not update (${outcome.kind}).` };
    },
    taskAt: async (projectId, changeset, by, name) => {
      const project = need(projectId);
      const c = ctl();
      const ws = await c.manager.createWorktreeAt(project.id, name?.trim() || `from-cs${changeset}`, String(changeset));
      c.manager.setStartedBy(ws.id, by);
      await c.refresh();
      return { id: ws.id, ...(ws.branch ? { branch: ws.branch } : {}) };
    },
  };
}

function refuse(message: string): never {
  throw new ToolRefusal('invalid_request', message);
}
