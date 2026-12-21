import type { Session } from '../core/session.js';
import type { WorkspaceController } from '../core/workspace-controller.js';
import { commitDetail, historyFilters, log } from '../workspaces/history.js';
import { plasticCommit, plasticFilters, plasticLog } from '../workspaces/history-plastic.js';
import { agentReview } from '../core/sentinel/plastic-port.js';
import type { Args, Method } from './api.js';

/** What each `git.*` method does (see git-api.ts). */

type GitMethod = Extract<Method, `git.${string}`>;
type GitHandlers = { readonly [M in GitMethod]: (s: Session, ...args: Args<M>) => unknown };

const ctl = (s: Session): WorkspaceController => {
  if (!s.workspaces) throw new Error('Projects aren’t available here');
  return s.workspaces;
};

export const GIT_HANDLERS = {
  'git.fetch': (s, projectId) => ctl(s).mainSync.fetch(projectId),
  'git.fetchIfStale': (s, projectId) => ctl(s).mainSync.fetchIfStale(projectId),
  'git.updateMain': (s, id) => {
    const c = ctl(s);
    return c.mainSync.update(c.manager.find(id)?.projectId ?? id);
  },
  'git.pushMain': (s, id) => ctl(s).pushMain(id),
  'git.plasticReview': (s, id) => ctl(s).mainSync.requestReview(id),
  'git.stashAndUpdate': (s, projectId) => ctl(s).mainSync.stashAndUpdate(projectId),
  'git.moveAndUpdate': async (s, projectId, name) => {
    const out = await ctl(s).mainSync.moveAndUpdate(projectId, name || undefined);
    ctl(s).open(out.wsId);
    return out;
  },
  'git.switchToDefault': async (s, projectId, mode) => {
    const out = await ctl(s).mainSync.switchToDefault(projectId, mode);
    if (out.wsId) ctl(s).open(out.wsId);
    return out;
  },
  'git.askClaude': (s, projectId, situation) => ctl(s).mainSync.askClaude(projectId, situation),
  'git.syncFork': (s, projectId) => ctl(s).mainSync.syncFork(projectId),
  'git.syncForkWithClaude': async (s, projectId, situation) => {
    const wsId = await ctl(s).mainSync.syncForkWithClaude(projectId, situation);
    if (wsId) ctl(s).open(wsId);
    return wsId;
  },
  'git.github': (s, projectId, force) => ctl(s).mainSync.githubInfo(projectId, force ?? false),
  'git.githubRepo': (s, projectId) => ctl(s).mainSync.githubRepo(projectId),
  'git.log': (s, id, opts) => {
    const manager = ctl(s).manager;
    const plastic = manager.plasticHistoryAt(id);
    if (plastic) return plasticLog(manager.cm, plastic, opts ?? {});
    // "default": the project's main (or master) and what it tracks, wherever the folder is.
    const project = manager.list.find((p) => p.root && (p.id === id || p.workspaces.some((w) => w.id === id)));
    const sync = project?.sync;
    // A worktree whose pull request merged: what it merged at went out (a squash merge keeps it off main).
    const ws = project?.workspaces.find((w) => w.id === id);
    const shipped = ws?.mergedHead ?? ws?.prShipped?.head;
    return log(manager.historyDir(id), opts ?? {}, sync ? { branch: sync.branch, ...(sync.upstream ? { upstream: sync.upstream } : {}), ...(shipped ? { shipped } : {}) } : undefined);
  },
  'git.commit': (s, id, hash) => {
    const manager = ctl(s).manager;
    const plastic = manager.plasticHistoryAt(id);
    return plastic ? plasticCommit(manager.cm, plastic.dir, hash) : commitDetail(manager.historyDir(id), hash);
  },
  'git.mergePreview': (s, id) => ctl(s).manager.mergePreview(id),
  'git.agentReview': (s, id) => agentReview(s, id),
  'git.filters': (s, id) => {
    const manager = ctl(s).manager;
    const plastic = manager.plasticHistoryAt(id);
    return plastic ? plasticFilters(manager.cm, plastic.dir) : historyFilters(manager.historyDir(id));
  },
  'git.worktreeAt': async (s, projectId, hash, name) => {
    const c = ctl(s);
    // A Plastic changeset's hash is its number.
    const at = /^\d{1,10}$/.test(hash) && c.manager.plasticHistoryAt(projectId) ? `cs:${hash}` : hash.slice(0, 7);
    const ws = await c.manager.createWorktreeAt(projectId, name?.trim() || `from-${at.replace(':', '')}`, hash);
    await c.refresh();
    c.open(ws.id);
    s.toast(`${ws.plasticTask ? 'Task' : 'Worktree'} ${ws.name} is ready on ${ws.branch}, starting at ${at}`, 'success');
    return ws.id;
  },
} satisfies GitHandlers;
