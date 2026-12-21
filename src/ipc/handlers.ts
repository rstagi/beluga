import { setProjectNaming } from '../core/naming-rules.js';
import { heavyStatus, runHeavyNow } from '../workspaces/heavy-work.js';
import { saveProjectPlanDone } from '../workspaces/scripts.js';
import { git, tryGit } from '../workspaces/git.js';
import { byYourHand } from '../core/by-hand.js';
import { type WorktreeMover, worktreeMover } from '../core/worktree-move.js';
import type { Session } from '../core/session.js';
import { needFriendShares } from '../core/friend-share/launch.js';
import { remoteScratch } from '../core/friend-share/scratch.js';
import type { AddResult, OwnPick, WorkspaceController } from '../core/workspace-controller.js';
import type { Workbench } from '../core/workbench.js';
import { browseDir, listLocalDirs, localDirKey, openWithSystem } from '../core/local.js';
import { ATTACHMENT_SHARE, type FetchShared, attachmentOnDisk, chipText, expandChips, importImageFitting, mediaTypeOf, pathInfo, publishForRoom, reattach, readAttachment, registerAttachment, roomAttachmentsDir, saveImageBytes, savePastedText } from '../core/attachments.js';
import { fetchBytes } from '../core/downloads.js';
import { testDatabase } from '../core/views/sources.js';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assistantOf } from '../core/assistant/registry.js';
import { devDriveBrief, devDriveLine } from '../core/assistant/dev-drive-brief.js';
import { FolderInUse, endPrograms, runningIn, usingFolder } from '../workspaces/dev-drive.js';
import { busyChannels } from '../core/store.js';
import { refuseKeeping } from '../core/threads/family.js';
import { closePreviews } from '../preview/off.js';
import { assistantChannel } from '../shared/assistant.js';
import { findProjects, isMainCheckout, isPlasticProject } from '../workspaces/discovery.js';
import { cloneProject, createProject, defaultProjectsHome, initProject } from '../workspaces/new-project.js';
import { sameRepo } from '../shared/repo-key.js';
import { listMyReposHere } from '../workspaces/github-repos.js';
import { isPlasticWorkspace, runCm } from '../workspaces/plastic.js';
import { identityAt } from '../workspaces/plastic-tasks.js';
import { projectId } from '../workspaces/manager.js';
import { SUGGEST_ALL, chooseProjectIcon, readProjectIcon, suggestProjects } from '../core/project-icons.js';
import type { Args, Method } from './api.js';
import { NETWORK_HANDLERS } from './network-handlers.js';
import { ACCOUNT_HANDLERS } from './account-handlers.js';
import { STRIPE_HANDLERS } from './stripe-handlers.js';
import { SLACK_HANDLERS } from './slack-handlers.js';
import { FACTORY_HANDLERS } from './factory-handlers.js';
import { keepRunsWith, memberPolicyOf } from '../factory/host.js';
import { noteTurnBy } from '../factory/turns.js';
import { REVENUECAT_HANDLERS } from './revenuecat-handlers.js';
import { SUPPORT_HANDLERS } from './support-handlers.js';
import { TELEMETRY_HANDLERS } from './telemetry-handlers.js';
import { CHROME_ACCESS_HANDLERS } from './chrome-access-handlers.js';
import { MAIN_SUBSCRIPTION, hasSubscriptions } from '../shared/subscriptions.js';
import { SUBSCRIPTIONS_HANDLERS } from './subscriptions-handlers.js';
import { ACP_HANDLERS } from './acp-handlers.js';
import { TRACES_HANDLERS } from './traces-handlers.js';
import { STATS_HANDLERS } from './stats-handlers.js';
import { maybeStatsOf } from '../core/stats/counter.js';
import { WEB_HANDLERS } from './web-handlers.js';
import { DIAGNOSTICS_HANDLERS } from './diagnostics-handlers.js';
import { CLAUDE_CODE_HANDLERS } from './claude-code-handlers.js';
import { STEPS_HANDLERS } from './steps-handlers.js';
import { EXTERNAL_HANDLERS } from './external-handlers.js';
import { GATEWAY_HANDLERS } from './gateway-handlers.js';
import { BOARD_HANDLERS } from './board-handlers.js';
import { DASHBOARD_HANDLERS } from './dashboard-handlers.js';
import { SENTINEL_HANDLERS } from './sentinel-handlers.js';
import { PLANS_HANDLERS } from './plans-handlers.js';
import { plansOf } from '../core/plans/registry.js';
import { stopChat, stopThreadsUnder } from '../core/threads/launch.js';
import { DIALOGUES_HANDLERS } from './dialogues-handlers.js';
import { ISSUES_HANDLERS } from './issues-handlers.js';
import { CI_HANDLERS } from './ci-handlers.js';
import { TEAM_HANDLERS } from './team-handlers.js';
import { TRIAGE_HANDLERS } from './triage-handlers.js';
import { GIT_HANDLERS } from './git-handlers.js';
import { VIEWS_HANDLERS } from './views-handlers.js';
import { PREVIEW_HANDLERS } from './preview-handlers.js';
import { MCP_APPS_HANDLERS } from './mcp-apps-handlers.js';
import { FILES_EDIT_HANDLERS } from './files-handlers.js';
import { SYNC_HANDLERS } from './sync-handlers.js';
import { COMPANION_HANDLERS } from './companion-handlers.js';
import { MACHINE_HANDLERS } from './machine-handlers.js';
import { ASSISTANT_HANDLERS } from './assistant-handlers.js';
import { CHATS_HANDLERS } from './chats-handlers.js';
import { VOICE_HANDLERS } from './voice-handlers.js';
import { CALLS_HANDLERS } from './calls-handlers.js';
import { TERMINAL_IMPORT_HANDLERS } from './terminal-import-handlers.js';
import { AGENT_TERM_HANDLERS } from './agent-term-handlers.js';
import { worktreePorts } from '../workspaces/ports.js';
import { finishWorktree } from '../core/worktree-finish.js';
import { readLocalImage } from '../core/local-image.js';
import { waitingNeeds } from '../companion/needs-you.js';
import { saveDismissedNeeds, withDismissed } from '../core/dismissed-needs.js';
import { TeamEnv } from '../core/team/env-share.js';
import { teamOf } from '../core/team/launch.js';

/**
 * What each API method does (see api.ts for the list and its arguments). Runs in the core:
 * in the daemon for every connected client, or in-process (tests).
 * Results are plain data (they cross a socket).
 */
type Handler<M extends Method> = (s: Session, ...args: Args<M>) => unknown;
export type Handlers = { readonly [M in Method]: Handler<M> };

// Without projects (some tests, the guest-only mode) these do nothing, as before.
const ctl = (s: Session): WorkspaceController | undefined => s.workspaces;
/** The model and effort a new chat or worktree was given on its page (unset: Settings'). */
const ownPick = (opts: { model?: string; effort?: OwnPick['effort'] } | undefined): OwnPick => ({ ...(opts?.model ? { model: opts.model } : {}), ...(opts?.effort ? { effort: opts.effort } : {}) });
/** On a factory: what new work runs with there, kept as soon as it's made, before its first run reads it. */
const keptFirst = (s: Session, runsWith: unknown): Pick<OwnPick, 'made'> => (runsWith === undefined ? {} : { made: (id: string) => keepRunsWith(s, id, runsWith) });
/** Continue On's part here (BLG-808): it needs the workspaces. */
const moverIn = (s: Session): WorktreeMover => {
  const c = ctl(s);
  if (!c) throw new Error('Worktrees need the Beluga app (its daemon)');
  return worktreeMover(s.store, c);
};
const rootOf = (s: Session, projectId: string): string | undefined => s.store.getState().projects.find((p) => p.id === projectId)?.root || undefined;
const expandHome = (p: string): string => p.replace(/^~(?=$|\/)/, os.homedir());
const bench = (s: Session): Workbench | undefined => s.workbench;

/** Pull a file from a friend's share through this session's connection. */
const fetchShared = (s: Session): FetchShared => (at, max) => fetchBytes(at, s.files.request.bind(s.files), max);

/** A terminal program started (or already running), by key; undefined when it couldn't start. */
const started = (pty: { id: string } | undefined): string | undefined => pty?.id;

export const HANDLERS = {
  // Your prompts count for your stats here, where you typed them (core/stats/counter.ts).
  'session.submit': (s, raw, opts) => {
    maybeStatsOf(s)?.prompt(opts?.channel, raw);
    // On a factory: whose message starts the next turn here (BLG-1571: only the owner's switches its settings).
    noteTurnBy(s, opts?.channel);
    // What you sent yourself: its run uses Claude in Chrome as usual (core/by-hand.ts).
    return byYourHand(raw, () => s.submit(raw, opts));
  },
  'session.copyInvite': (s) => s.copyInvite(),
  'session.copyLastAnswer': (s) => s.copyLastAnswer(),
  'session.copyText': (s, text, success) => s.copyText(text, success),
  'session.setPrefs': (s, prefs) => s.setPrefs(prefs),
  'session.heavyWork': (s) => heavyStatus(s.store.getState().prefs.heavyWork),
  'session.heavyRunNow': (_s, id) => {
    if (!runHeavyNow(id)) throw new Error('It isn’t waiting any more: it started or stopped.');
  },
  'session.setPlanMode': (s, channel, on) => s.setPlanMode(channel, on),
  'session.setAutopilot': (s, channel, on) => s.setAutopilot(channel, on),
  'session.setBuildWith': (s, channel, agent) => s.setBuildWith(channel, agent ?? null),
  'session.setClaudeSharing': (s, policy) => s.setClaudeSharing(policy),
  'session.rename': (s, name) => s.rename(name),
  'session.zoom': (s, dir) => s.zoom(dir),
  'session.shareFolder': (s, dir, writable, only, opts) => s.shareFolder(dir, writable, only, opts?.sync ? { sync: true } : {}),
  'session.unshareFolder': (s, name) => s.unshareFolder(name),
  'session.follow': (s, name) => s.follow(name),
  'session.clearChat': (s, channel, opts) => s.clearChat(channel, opts),
  'session.react': (s, channel, id, emoji, on) => s.reactChat(channel, id, emoji, on),
  'session.dismissTaskRun': (s, channel, id) => s.store.dispatch({ type: 'task_run_dismiss', channel, id }),
  'session.removePerson': (s, peerId) => s.removePerson(peerId),
  'session.newInviteLink': (s) => s.newInviteLink(),
  'session.setRoomOpen': (s, open) => s.setRoomOpen(open),
  'session.retryConnection': (s) => s.retryConnection(),
  'session.setFriendWorktrees': (s, value) => s.setFriendWorktrees(value),
  'session.setAccess': (s, peerId, scope) => s.setAccess(peerId, scope),
  'session.runOnPeerByHand': (s, name, command, channel) => s.runOnPeerByHand(name, command, channel),
  'session.stopAgent': (s) => s.stopAgent(),
  'session.compact': (s, channel, instructions) => s.compact(channel, instructions),
  'session.btw': (s, channel, question) => s.btw(channel, question),
  'session.btwDismiss': (s, channel) => s.btwDismiss(channel),
  'session.quit': (s) => s.quit(),
  'session.serveFolder': (s, name, root, allowed) => s.serveFolder(name, root, allowed),
  'session.localLocation': (s, abs, dir) => s.localLocation(abs, dir),
  'session.testNotification': (s) => {
    s.notifier.test();
    s.toast('Sent a test notification', 'success');
  },

  'host.answerApproval': (s, answer, id, typed) => s.answerApproval(answer, id, typed),
  'host.cancelTransfer': (s, id) => s.remote.transfers.cancel(id, 'you'),
  'host.promote': (s, requestId, opts) => s.host.promote(requestId, opts),
  'host.sendNext': (s, requestId) => s.host.sendNext(requestId),
  'host.steerNow': (s, requestId) => s.host.steerNow(requestId),
  'host.cancelSteer': (s, requestId) => s.host.cancelSteer(requestId),
  'host.stopRun': (s, channel) => stopChat(s, channel),
  'threads.stop': (s, id): ReturnType<Session['host']['stopRun']> => {
    if (!ctl(s)?.manager.find(id)?.thread) throw new Error('That chat is not a child thread.');
    return HANDLERS['host.stopRun'](s, `ws:${id}`);
  },
  'threads.stopAll': (s, id) => stopThreadsUnder(s, id),
  'host.cancelQueued': (s, requestId) => s.host.cancelQueued(requestId),
  'host.reorderQueued': (s, requestId, index) => s.host.reorderQueued(requestId, index),

  'inbox.read': (s, which) => s.store.dispatch({ type: 'notice_read', ...(which?.channel !== undefined ? { channel: which.channel } : {}), ...(which?.id !== undefined ? { id: which.id } : {}) }),
  'inbox.unread': (s, id) => s.store.dispatch({ type: 'notice_unread', id }),
  'inbox.clear': (s, which) => s.store.dispatch({ type: 'notice_clear', ...(which?.id !== undefined ? { id: which.id } : {}) }),

  'questions.answer': (s, qid, answer) => s.questions.answer(qid, answer),
  'questions.pick': (s, qid, question, answer) => s.store.dispatch({ type: 'question_pick', qid, question, answer }),

  'people.setTrust': (s, peerId, level) => s.people.setTrust(peerId, level),
  'people.dismissPrompt': (s, peerId) => s.people.dismissPrompt(peerId),
  'needs.dismiss': (s, needId) => {
    const live = new Set(waitingNeeds(s.store.getState()).map((n) => n.id));
    const ids = withDismissed(s.store.getState().dismissedNeeds, needId, live);
    s.store.dispatch({ type: 'needs_dismissed', ids });
    saveDismissedNeeds(ids);
    // A team env offer dismissed is Not Now: its keys aren't offered again (BLG-1363).
    if (needId.startsWith('team-env-offer:')) return teamOf(s)?.part(TeamEnv).dismissed(needId).then(() => undefined);
  },
  'people.forget': (s, peerId) => s.people.forget(peerId),

  'sharing.invite': (s, wsId, peerId, role) => {
    const ok = s.sharing.invite(wsId, peerId, role);
    void s.workspaces?.refresh();
    return ok;
  },
  'sharing.remove': (s, wsId, peerId) => s.sharing.remove(wsId, peerId),
  'sharing.leave': (s, owner, id) => s.sharing.leave(owner, id),
  'sharing.shareWithFriend': (s, share) => s.sharing.shareWithFriend(share),
  'sharing.unshareFriend': (s, share) => s.sharing.unshareFriend(share),
  'sharing.leaveProject': (s, owner, projectId) => needFriendShares(s).leave(owner, projectId),
  'sharing.copyProject': (s, owner, projectId) => needFriendShares(s).makeCopy(owner, projectId),
  'sharing.earlier': (s, owner, wsId) => needFriendShares(s).earlier(owner, wsId),
  'sharing.runHere': (s, owner, wsId, prompt) => needFriendShares(s).runHere(owner, wsId, prompt),
  'sharing.fork': (s, owner, wsId, name) => needFriendShares(s).fork(owner, wsId, name),
  'sharing.forkCarry': (s, wsId, picks) => needFriendShares(s).forkCarry(wsId, picks),
  'sharing.setForkCarry': (s, wsId, picks) => needFriendShares(s).setForkCarry(wsId, picks),
  'sharing.scratch': (s, owner, wsId) => {
    if (!s.store.getState().shared.some((w) => w.owner === owner && w.id === wsId)) throw new Error('That worktree isn’t shared with you');
    return remoteScratch(owner, wsId, (at, o) => s.listFiles(at, o));
  },

  'invites.create': async (s, opts) => {
    const link = await s.invites.create(opts);
    return link?.id;
  },
  'invites.revoke': (s, id) => s.invites.revoke(id),
  'invites.copyLink': (s, id) => s.invites.copyLink(id),
  'invites.letIn': (s, peerId, can) => s.invites.letIn(peerId, can),
  'invites.decline': (s, peerId) => s.invites.decline(peerId),
  'invites.change': (s, peerId, patch) => s.invites.change(peerId, patch),
  'invites.remove': (s, peerId) => s.invites.remove(peerId),

  'remote.requestWorktree': (s, peerId, project, task, plan) => s.remote.requestWorktree(peerId, project, task, plan),
  'remote.handoff': (s, wsId, peerId) => s.remote.handoff(wsId, peerId),
  'remote.canHandOff': (s, wsId, peerId) => s.remote.canHandOff(wsId, peerId),
  'remote.handoffNote': (s, wsId, peerId) => s.remote.handoffNote(wsId, peerId ?? undefined),

  'diff.load': (s, id) => s.diff.load(id),
  'diff.select': (s, index) => s.diff.select(index),
  'shell.run': (s, id, line) => s.shell.run(id, line),
  'shell.openEntry': (s, id, rel, dir) => s.shell.openEntry(id, rel, dir),

  'files.browseTo': (s, at) => s.browseTo(at),
  'files.enter': (s, index) => s.browserEnter(index),
  'files.up': (s) => s.browserUp(),
  'files.loadDir': (s, at) => s.loadDir(at),
  'files.open': (s, at, opts) => s.openLocation(at, opts),
  'files.openSpec': (s, spec) => s.openSpec(spec),
  'files.download': (s, at, opts) => s.download(at, opts?.to !== undefined ? { to: opts.to } : {}),
  'files.downloadSpec': (s, spec) => s.downloadSpec(spec),
  'files.closeViewer': (s) => s.store.dispatch({ type: 'viewer_close' }),
  'files.readImage': (s) => {
    const image = s.store.getState().viewer?.image;
    return image ? { width: image.width, height: image.height, data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength).toString('base64') } : undefined;
  },
  'files.readImageFile': async (s, at) => {
    const { mediaType, bytes } = await s.files.readImageFile(at);
    return { mediaType, data: bytes.toString('base64') };
  },
  'files.version': (s, at) => s.files.fileVersion(at),
  'files.localImage': (_s, file, have) => readLocalImage(file, have),
  'files.read': (s, at) => s.files.readFile(at),
  'files.readRange': (s, at, range) => s.files.readRange(at, range),

  'workspaces.open': (s, id, tab, o) => ctl(s)?.open(id, tab, o?.req),
  'workspaces.load': (s, id) => void ctl(s)?.ensureLoaded(id),
  'workspaces.refresh': (s) => ctl(s)?.refresh(),
  'workspaces.newWorktree': async (s, projectId, name, opts) => (await ctl(s)?.newWorktree(projectId, name, { ...(opts?.base ? { base: opts.base } : {}), ...(opts?.agent ? { agent: opts.agent } : {}), ...(opts?.copy ? { copy: opts.copy } : {}) }))?.id,
  'workspaces.newChat': async (s, projectId, title, dir, opts) => (await ctl(s)?.newChat(projectId, title, dir ?? undefined, opts?.titleFrom ? { titleFrom: opts.titleFrom } : {}))?.id,
  'workspaces.startChat': (s, projectId, text, dir, opts) => (maybeStatsOf(s)?.prompt(`new-chat:${projectId}`, text), byYourHand(text, () => ctl(s)?.startChat(projectId, text, dir ?? undefined, { ...(opts?.terminal ? { terminal: true } : {}), ...(opts?.plan ? { plan: true } : {}), ...(opts?.tasks ? { tasks: true } : {}), ...(opts?.agent ? { agent: opts.agent } : {}), ...(opts?.starters ? { starters: opts.starters } : {}), ...ownPick(opts), ...keptFirst(s, opts?.runsWith) }))),
  // Keys pasted into its first message (BLG-965) are its own variables before it starts, so its first run has them.
  'workspaces.startWorktree': async (s, projectId, text, opts) => {
    const vars = opts?.vars?.filter((v) => v.key) ?? [];
    const preset = vars.length > 0 && Boolean(opts?.id) && s.env.presetWorktree(opts!.id!, vars);
    try {
      const id = (maybeStatsOf(s)?.prompt(`new-worktree:${projectId}`, text, opts?.agent?.runtime), await byYourHand(text, () => ctl(s)?.startWorktree(projectId, text, (prompt, rule, project) => s.nameTask(prompt, rule, project), { ...(opts?.base ? { base: opts.base } : {}), ...(opts?.name ? { name: opts.name } : {}), ...(opts?.plan ? { plan: true } : {}), ...(opts?.tasks ? { tasks: true } : {}), ...(opts?.quiet ? { quiet: true } : {}), ...(opts?.agent ? { agent: opts.agent } : {}), ...(opts?.terminal ? { terminal: true } : {}), ...(opts?.id ? { id: opts.id } : {}), ...(opts?.land ? { land: true } : {}), ...(opts?.pending !== undefined ? { pending: opts.pending } : {}), ...(opts?.copy ? { copy: opts.copy } : {}), ...(opts?.starters ? { starters: opts.starters } : {}), ...ownPick(opts), ...keptFirst(s, opts?.runsWith), nameLater: true })))?.id;
      if (id && preset && opts?.id === id) s.env.listInExample(id, vars);
      else if (id && vars.length) s.env.keepPasted({ workspaceId: id }, vars);
      // Made under another id (or not at all): the preset goes.
      if (preset && opts?.id !== id) s.env.forgetWorktree(opts!.id!);
      return id;
    } catch (err) {
      if (preset) s.env.forgetWorktree(opts!.id!);
      throw err;
    }
  },
  'workspaces.branches': (s, projectId) => ctl(s)?.branches(projectId),
  'workspaces.takeOver': (s, id) => ctl(s)?.takeOver(id),
  'workspaces.fork': async (s, id, name, opts) => (await ctl(s)?.fork(id, name, opts?.copy ? { copy: opts.copy } : {}))?.id,
  'workspaces.editPrompt': (s, id, line, text, mode) => ctl(s)?.editPrompt(id, line, text, mode),
  'workspaces.continueInWorktree': async (s, id, opts) =>
    // Claude starts there once whatever runs in the conversation now has finished (its session is complete then).
    (await ctl(s)?.continueInWorktree(id, (prompt, rule, project) => s.nameTask(prompt, rule, project), { ...(opts?.task ? { task: opts.task } : {}), ...(opts?.base ? { base: opts.base } : {}), ...(opts?.name ? { name: opts.name } : {}), ...(opts?.agent ? { agent: opts.agent } : {}), ...(opts?.project ? { project: opts.project } : {}), after: s.host.idle(`ws:${id}`) }))?.id,
  'workspaces.moveCheck': (s, id) => moverIn(s).check(id),
  'workspaces.movePack': (s, id, opts) => moverIn(s).packOut(id, opts),
  'workspaces.moveChunk': (s, token, n) => moverIn(s).chunk(token, n),
  'workspaces.moveReceive': (s, token, n, total, data) => moverIn(s).receive(token, n, total, data),
  'workspaces.moveLand': async (s, token, projectId, from, opts) => {
    const id = await moverIn(s).landIn(token, projectId, from);
    // Arrived on a factory: what it runs with there, and Private when the mover picked it (BLG-1536).
    keepRunsWith(s, id, opts?.runsWith);
    if (opts?.access === 'private') memberPolicyOf(s)?.arrived?.(id, 'private');
    return id;
  },
  'workspaces.moveDone': (s, id, to) => moverIn(s).done(id, to),
  'workspaces.moveUndo': (s, id) => moverIn(s).undo(id),
  'workspaces.archive': (s, id, force, opts) => (refuseKeeping(opts?.children), ctl(s)?.archive(id, force, { quiet: opts?.quiet })),
  'workspaces.restore': (s, id) => ctl(s)?.restore(id),
  'workspaces.archivePlan': (s, id) => ctl(s)?.archivePlan(id),
  'workspaces.deletePlan': (s, id) => ctl(s)?.deletePlan(id),
  'workspaces.deleteLoss': (s, id) => ctl(s)?.deleteLoss(id),
  'workspaces.leavePreview': (s, id) => ctl(s)?.leavePreview(id),
  'workspaces.freeSpace': (s, id) => ctl(s)?.freeSpace(id),
  'workspaces.fillIn': (s, id) => ctl(s)?.fillIn(id),
  'workspaces.takeTurn': (s, id) => ctl(s)?.takeTurn(id),
  'workspaces.giveTurnBack': (s, id) => ctl(s)?.giveTurnBack(id),
  'workspaces.remove': (s, id, opts) => (refuseKeeping(opts?.children), ctl(s)?.remove(id, { quiet: opts?.quiet, ...(opts?.told ? { told: opts.told } : {}) })),
  'workspaces.commit': (s, id, message) => ctl(s)?.commit(id, message),
  'workspaces.merge': (s, id, opts) => ctl(s)?.merge(id, opts),
  'workspaces.land': (s, id) => ctl(s)?.land(id),
  'workspaces.setLandOnBase': (s, id, on) => ctl(s)?.setLandOnBase(id, on),
  'workspaces.checkInPending': (s, id, comment) => ctl(s)?.checkInPending(id, comment),
  'workspaces.prepareRemoval': (s, id) => ctl(s)?.prepareRemoval(id),
  'workspaces.applyEnvBack': (s, id, removed) => ctl(s)?.applyEnvBack(id, removed),
  'workspaces.keepEnvHere': (s, id) => ctl(s)?.keepEnvHere(id),
  'workspaces.saveEnvInBeluga': (s, id) => ctl(s)?.saveEnvInBeluga(id),
  'workspaces.checkEnv': (s, projectId) => ctl(s)?.checkEnv(projectId, false),
  'workspaces.ports': (s, id) => {
    const ws = s.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);
    return ws ? worktreePorts(ws.path) : [];
  },
  'workspaces.askClaudeToReview': (s, id) => ctl(s)?.askClaudeToReview(id),
  'workspaces.askClaudeToMerge': (s, id, keep) => ctl(s)?.askClaudeToMerge(id, undefined, undefined, keep),
  'workspaces.binarySides': (s, id) => ctl(s)?.binarySides(id) ?? [],
  'workspaces.finish': (s, id) => finishWorktree(s, id),
  'workspaces.fixFailedStep': (s, id, step, error) => ctl(s)?.fixFailedStep(id, step, error),
  'workspaces.compact': (s, id, instructions) => ctl(s)?.compact(id, instructions),
  'workspaces.openInFinder': (s, id) => ctl(s)?.openInFinder(id),
  'workspaces.setGroup': (s, projectId, group) => ctl(s)?.setGroup(projectId, group),
  'workspaces.renameGroup': (s, from, to) => ctl(s)?.renameGroup(from, to),
  'workspaces.rename': (s, id, name) => ctl(s)?.rename(id, name),
  'workspaces.regenerateTitle': (s, id) => ctl(s)?.regenerateTitle(id),
  'workspaces.ungroup': (s, name) => ctl(s)?.ungroup(name),
  'workspaces.arrange': (s, item, place) => ctl(s)?.arrange(item, place ?? {}) ?? false,
  'workspaces.newGroup': (s, name, opts) => ctl(s)?.newGroup(name, opts ?? {}),
  'workspaces.showProject': (s, root) => ctl(s)?.showProject(root) ?? false,
  'workspaces.hideProject': (s, projectId) => ctl(s)?.hideProject(projectId),
  'workspaces.removeProject': (s, projectId, opts) => ctl(s)?.removeProject(projectId, opts?.trash ?? false) ?? false,
  'workspaces.cleanAgentWorktrees': (s, projectId) => ctl(s)?.cleanAgentWorktrees(projectId),
  'workspaces.otherOrigins': (s, projectId) => ctl(s)?.others.origins(projectId) ?? {},
  'workspaces.otherActivity': (s, projectId) => ctl(s)?.others.activity(projectId) ?? {},
  'workspaces.worktreeInfo': (s, id) => ctl(s)?.others.info(id),
  'workspaces.showConversation': (s, id, sessionId) => ctl(s)?.showConversation(id, sessionId) ?? false,
  'workspaces.outsideConversations': (s, projectId, dir, source) => ctl(s)?.outsideConversations(projectId, dir, source) ?? { dir: dir ?? '', conversations: [] },
  'workspaces.importOutside': (s, projectId, dir, sessionId, name, source) => ctl(s)?.importOutside(projectId, dir, sessionId, name, source),
  'workspaces.exportConversations': (s, file) => ctl(s)?.exportConversations(file) ?? Promise.reject(new Error('Workspaces aren’t ready yet')),
  'workspaces.importAll': (s, projectId, source, where) => ctl(s)?.importAll(projectId, source, where) ?? { brought: 0, already: 0, failed: 0 },
  'workspaces.importChat': (s, projectId, source, where, conversationId, name) => ctl(s)?.importChat(projectId, source, where, conversationId, name),
  'workspaces.removeOther': (s, id, force) => ctl(s)?.removeOther(id, force ?? false) ?? false,
  'workspaces.staleOthers': (s, projectId, source) => ctl(s)?.others.stale(projectId, source) ?? [],
  'workspaces.cleanUpOthers': (s, projectId, ids) => ctl(s)?.others.cleanUp(projectId, ids),
  'workspaces.addProject': (s, dir) => ctl(s)?.addProject(dir),
  'workspaces.addFolder': (s, dir) => ctl(s)?.addFolder(dir),
  'workspaces.selectFile': (s, index) => ctl(s)?.selectFile(index),
  'workspaces.diffAhead': (s, index) => ctl(s)?.diffAhead(index),
  'workspaces.review': (s, id) => ctl(s)?.loadReview(id),
  'workspaces.scratch': (s, id) => ctl(s)?.scratch(id),

  'workbench.run': (s, wsId) => started(bench(s)?.run(wsId)),
  'workbench.stopRun': (s, wsId) => bench(s)?.stopRun(wsId),
  'workbench.runSetup': (s, wsId) => bench(s)?.runSetup(wsId),
  'workbench.setupLog': (s, wsId) => bench(s)?.setupLog(wsId) ?? Promise.resolve(undefined),
  'workbench.setScript': (s, projectId, kind, command, team) => bench(s)?.setScript(projectId, kind, command, team),
  'workbench.shareScripts': (s, projectId) => bench(s)?.shareScripts(projectId),
  'workbench.setAgent': (s, channel, agent, mode) => s.workbench?.setAgent(channel, agent ?? undefined, mode) ?? false,
  'workbench.setModel': (s, channel, value) => (s.workbench ? s.workbench.setModel(channel, value) : s.setPrefs({ model: value || undefined })),
  'workbench.setEffort': (s, channel, effort) => (s.workbench ? s.workbench.setEffort(channel, effort) : s.setPrefs({ effort: effort === 'auto' ? undefined : effort })),
  'workbench.createPr': (s, id, extra) => bench(s)?.createPr(id, extra),
  'workbench.quickPr': (s, id, opts) => bench(s)?.quickPr(id, opts),
  'workbench.mergeToBase': (s, id, opts) => bench(s)?.mergeToBase(id, opts),
  'workbench.gitFix': (s, id, fix, retry) => bench(s)?.gitFix(id, fix, retry),
  'workbench.signInClaude': (s, key, channel, how) => bench(s)?.signInClaude(key, channel, how),
  'workbench.fixChecks': (s, id) => bench(s)?.fixChecks(id),
  'workbench.resolvePrConflicts': (s, id) => bench(s)?.resolvePrConflicts(id),
  'workbench.continueAfterMerge': (s, id) => bench(s)?.continueAfterMerge(id),
  'workbench.openPr': (s, id) => bench(s)?.openPr(id),
  'workbench.mergePr': (s, id, opts) => bench(s)?.mergePr(id, opts),
  'workbench.prStep': (s, id, step) => bench(s)?.prStep(id, step),
  'workbench.pushPr': (s, id) => bench(s)?.pushPr(id),
  'workbench.rerunChecks': (s, id) => bench(s)?.rerunChecks(id),
  'workbench.prConversation': (s, id) => bench(s)?.prConversation(id),
  'workbench.prPost': (s, id, post) => bench(s)?.prPost(id, post),
  'workbench.addressPrComments': (s, id, thread) => bench(s)?.addressPrComments(id, thread),
  'workbench.openCode': (s, id, file, line) => bench(s)?.openCode(id, file, line),
  'workbench.excerpt': (s, id, file, from, to) => bench(s)?.excerpt(id, file, from, to),
  'workbench.cancelMergeWhenReady': (s, id) => bench(s)?.cancelMergeWhenReady(id),
  'workbench.refreshPrs': (s, only, recheckGh) => {
    // Back to the window: the plans' pull requests are looked at too, as the worktrees' are.
    if (typeof only === 'object' && only.reason === 'focus') void plansOf(s)?.pilot.pollPrs('focus').catch(() => undefined);
    return typeof only === 'object' ? bench(s)?.pollPrs(only.reason, only.id) : bench(s)?.refreshPrs(only, recheckGh);
  },
  'workbench.editPrPrompt': (s) => bench(s)?.editPrPrompt(),
  'workbench.resetPrPrompt': (s) => bench(s)?.resetPrPrompt(),
  'workbench.editPrompt': (s, id) => bench(s)?.editPrompt(id),
  'workbench.resetPrompt': (s, id) => bench(s)?.resetPrompt(id),
  'workbench.measureDisk': (s) => bench(s)?.measureDisk(),
  'workbench.checkAgents': async (s) => (await bench(s)?.checkAgents()) ?? s.store.getState().runtimes,
  // The default subscription's, whose status its rows show.
  'workbench.agentSignIn': (s, runtime) => {
    const id = hasSubscriptions(runtime) ? s.subscriptions.chosen(runtime) : MAIN_SUBSCRIPTION;
    return hasSubscriptions(runtime) && id !== MAIN_SUBSCRIPTION ? s.subscriptions.signIn(runtime, id) : (bench(s)?.agentSignIn(runtime) ?? false);
  },
  'workbench.search': (s, query) => bench(s)?.search(query),
  'workbench.openHit': (s, index) => bench(s)?.openHit(index),

  'terminals.shell': (s, wsId, size) => started(bench(s)?.shell(wsId, size)),
  'terminals.global': (s, key, dir, size) => started(bench(s)?.globalShell(key, dir, size)),
  'terminals.close': (s, key) => bench(s)?.closeTerminal(key),
  'terminals.restart': (s, key) => started(bench(s)?.restartTerminal(key)),
  'terminals.rename': (s, key, name) => bench(s)?.renameTerminal(key, name),

  // The values go back only to the screen that asked (Settings), never into the shared state.
  'env.get': (s, projectId) => s.env.get(projectId),
  'env.set': (s, projectId, rows, dotenv) => s.env.set(projectId, rows, dotenv),
  'env.claudeDotenv': (s, projectId, on, kind) => s.env.setClaudeDotenv(projectId, on, kind),
  'env.testDatabase': (s, projectId) => testDatabase(s.env.viewEnvOf(projectId)),
  'env.importDotenv': (s, projectId) => s.env.importDotenv(projectId),
  'env.newKeysBack': (s, projectId, on) => s.env.setNewKeysBack(projectId, on),
  'env.worktree': (s, id) => s.env.worktree(id),
  'env.setWorktree': (s, id, rows) => s.env.setWorktree(id, rows),
  'env.carryWorktree': (s, id) => s.env.carryWorktree(id),
  'env.pastedKeys': (s, where, text) => s.env.pastedKeys(where, text),
  'env.keepPasted': (s, where, rows) => s.env.keepPasted(where, rows),
  'env.notAKey': (s, prefix, on) => s.env.notAKey(prefix, on),
  'env.overview': (s, projectId) => s.env.overview(projectId),
  'env.addToExample': (s, projectId) => s.env.addToExample(projectId),
  'env.exampleSync': (s, projectId, on) => s.env.setExampleSync(projectId, on),
  'env.endpoints': (s) => s.local.views(),
  'env.saveEndpoint': async (s, change) => {
    const saved = s.env.saveEndpoint(change);
    await s.local.look();
    return saved;
  },
  'env.removeEndpoint': async (s, id) => {
    s.env.removeEndpoint(id);
    await s.local.look();
  },
  'env.checkEndpoints': async (s) => {
    await s.local.look();
    return s.local.views();
  },

  'attachments.add': async (_s, ext, base64) => {
    const bytes = Buffer.from(base64, 'base64');
    const file = await saveImageBytes(bytes, ext);
    const a = registerAttachment(file, bytes.byteLength);
    return { n: a.n, chip: chipText(a.n), file: path.basename(file) };
  },
  'attachments.addFile': async (_s, file) => {
    const info = pathInfo(file);
    if (info.kind !== 'file' || !info.image) throw new Error(`${info.name} isn't an image file here`);
    const saved = await importImageFitting(info.path);
    const a = registerAttachment(saved, statSync(saved).size);
    return { n: a.n, chip: chipText(a.n), file: path.basename(saved) };
  },
  'attachments.addText': (_s, text) => savePastedText(text),
  'attachments.reattach': (_s, file) => {
    const a = reattach(file);
    if (!a) throw new Error('That image is gone from this computer');
    return { n: a.n, chip: chipText(a.n), file: path.basename(a.path) };
  },
  'attachments.expand': (s, text, channel, only, shown) => {
    if (!text.includes('[image ') || text.startsWith('/')) return text;
    const friends = channel === 'room' ? s.store.getState().peers.map((p) => p.peerId).filter((p) => p !== s.selfId) : s.sharing.recipients(channel);
    const shared = friends.length > 0;
    // Sent where friends read it (the room, or a worktree shared with them), a copy goes where they (and only they) can fetch it.
    const out = expandChips(text, s.selfId, shared ? (a) => publishForRoom(a) : (a) => path.basename(a.path), only, shown);
    if (shared && out.attachments.length) s.serveFolder(ATTACHMENT_SHARE, roomAttachmentsDir(), friends);
    return out.text;
  },

  'attachments.read': async (s, owner, file) => {
    const bytes = await readAttachment(owner, file, s.selfId, fetchShared(s));
    return { mime: mediaTypeOf(file), size: bytes.byteLength, data: bytes.toString('base64') };
  },
  'attachments.open': async (s, owner, file) => openWithSystem(await attachmentOnDisk(owner, file, s.selfId, fetchShared(s))),

  'daemon.stop': (s) => s.shutdown(),

  'projects.icon': (s, projectId) => {
    const root = rootOf(s, projectId);
    return root ? readProjectIcon(root) : undefined;
  },
  'projects.setIcon': (s, projectId, image) => {
    const root = rootOf(s, projectId);
    if (!root) throw new Error('No such project');
    chooseProjectIcon(root, image ? expandHome(image) : undefined);
  },
  // A git project is added; a folder of them is watched (new ones in it show up too).
  // → what it did, or why it couldn't (the Add projects sheet shows it on the folder's row).
  'projects.add': async (s, dir): Promise<AddResult> => {
    const abs = expandHome(dir);
    const c = ctl(s);
    // A Plastic workspace with no git: its tasks use Plastic (plastic-tasks.ts), once cm answers there.
    if (c && isPlasticProject(abs)) {
      const cant = await c.manager.plasticCantAdd(abs);
      if (cant) {
        s.toast(cant.error, 'warn');
        return cant;
      }
      const added = await c.addProject(abs);
      const choice = added.project ? await c.manager.copyChoice(added.project.id).catch(() => undefined) : undefined;
      const branch = c.manager.list.find((p) => p.id === added.project?.id)?.base;
      return choice ? { ...added, tasks: { use: choice.use, via: 'plastic', ...(branch ? { branch } : {}) } } : added;
    }
    if (isMainCheckout(abs)) {
      const added = (await c?.addProject(abs)) ?? {};
      // A Plastic workspace whose folder has git of its own: its tasks use that git.
      return added.project && isPlasticWorkspace(abs) && existsSync(path.join(abs, '.git')) ? { ...added, tasks: { use: 'full', via: 'folder_git' } } : added;
    }
    if (findProjects([abs]).length) return (await ctl(s)?.addFolder(abs)) ?? {};
    const plain = existsSync(abs);
    const error = plain ? `${path.basename(abs)} isn't a git project yet` : `${abs} isn't there`;
    s.toast(error, 'warn');
    // A plain folder: the Add projects sheet offers to set up git there (projects.initGit).
    return plain ? { error, canInit: true } : { error };
  },
  'projects.plasticToAdd': (_s, dir) => {
    const abs = expandHome(dir);
    return isPlasticProject(abs);
  },
  'projects.plasticBranches': async (s, dir) => {
    const c = ctl(s);
    if (!c) throw new Error('No projects here');
    return c.manager.plasticBranchesAt(expandHome(dir));
  },
  'projects.keep': (s, projectId) => ctl(s)?.keepProject(projectId),
  'projects.publishPrivate': (s, projectId) => ctl(s)?.publishPrivate(projectId),
  'projects.setWorkedOn': async (s, projectId, branch) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    await c.manager.setWorkedOn(projectId, branch ?? null);
    await c.refresh();
  },
  'projects.setPendingChanges': async (s, projectId, on) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    c.manager.setPendingChanges(projectId, on);
    // The manager holds it already: shown now, not after a refresh that waits on every task's cm status.
    c.show();
  },
  // Make a plain folder a git project (git, a .gitignore, a first commit), then add it.
  // A Plastic workspace (no cm here, or by choice): git kept in Beluga's folder for its tasks (side-git.ts), nothing written into it.
  'projects.initGit': async (s, dir): Promise<AddResult> => {
    const abs = expandHome(dir);
    const c = ctl(s);
    if (!c) return {};
    if (!isPlasticProject(abs)) return c.addProject(await initProject(abs));
    const added = await c.addProject(await c.manager.setUpSideGit(abs));
    const choice = added.project ? await c.manager.copyChoice(added.project.id).catch(() => undefined) : undefined;
    return choice ? { ...added, tasks: { use: choice.use, via: 'side_git' } } : added;
  },
  'projects.addFolder': (s, dir) => ctl(s)?.addFolder(expandHome(dir)),
  'projects.origin': async (s, projectId) => {
    const root = rootOf(s, projectId);
    if (!root) return null;
    const plastic = await identityAt(ctl(s)?.manager.cm ?? runCm, root);
    if (plastic) return plastic;
    return (await git(root, ['remote', 'get-url', 'origin'], 5_000).catch(() => '')).trim() || null;
  },
  'projects.copyChoice': async (s, projectId) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    return c.manager.copyChoice(projectId);
  },
  'projects.setCopy': async (s, projectId, mode, team) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    c.manager.setCopy(projectId, mode, { inRepo: Boolean(team) });
    await c.refresh();
    return c.manager.copyChoice(projectId);
  },
  // A Plastic project's tasks: Plastic workspaces (no git), or git worktrees with git kept in Beluga's folder.
  'projects.setTasksUse': async (s, projectId, use) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    await c.manager.setTasksUse(projectId, use);
    await c.refresh();
  },
  'projects.devDriveChat': async (s, projectId) => {
    const c = ctl(s);
    const project = c?.manager.list.find((p) => p.id === projectId && p.root);
    const assistant = assistantOf(s);
    if (!c || !project) throw new Error('No such project');
    if (!assistant) throw new Error('Your PC’s assistant needs the Beluga app');
    const choice = await c.manager.copyChoice(projectId);
    const w = choice.weight;
    const brief = devDriveBrief({
      name: project.name,
      root: project.root,
      trackedBytes: w?.trackedBytes ?? 0,
      ...(w?.ignoredBytes !== undefined ? { ignoredBytes: w.ignoredBytes } : {}),
      freeBytes: w?.freeBytes ?? 0,
      drive: path.win32.parse(path.win32.resolve(project.root)).root,
      worktrees: project.workspaces.filter((x) => x.kind === 'worktree' && !x.archived).length,
    });
    // Your chats are in Chats (the `yourMacInChats` proposal): a plain chat, named here so the sheet's link reaches it.
    if (s.store.getState().prefs.yourMacInChats) {
      const ws = await c.newChat('chats', `Dev Drive for ${project.name}`.slice(0, 40), undefined, { quiet: true });
      if (!ws) throw new Error('Couldn’t start the chat');
      s.askOwnClaude(brief, `ws:${ws.id}`, false, devDriveLine(project.name));
      return assistant.alias(ws.id);
    }
    // A chat of its own; you see one line, Your PC gets the whole brief.
    const chat = assistant.newChat();
    s.askOwnClaude(brief, assistantChannel(chat), false, devDriveLine(project.name));
    return chat;
  },
  'projects.devDrivePlan': async (s, projectId) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    return c.manager.devDrivePlan(projectId);
  },
  'projects.makeDevDrive': async (s, projectId) => {
    const c = ctl(s);
    if (!c) throw new Error('No such project');
    return c.manager.makeDevDrive(projectId);
  },
  'projects.moveToDevDrive': async (s, projectId, stop) => {
    const c = ctl(s);
    const project = c?.manager.list.find((p) => p.id === projectId && p.root);
    if (!c || !project) throw new Error('No such project');
    // Agents that write in the folder (the main folder's, a git project's worktrees') hold the move until you say to stop them.
    const running = runningIn(project, busyChannels(s.store.getState().log));
    if (running.length && !stop) return { inUse: running.map((w) => ({ kind: 'agent' as const, name: w.name })) };
    for (const w of running) {
      s.host.stopRun(`ws:${w.id}`, { quiet: true });
      await s.host.idle(`ws:${w.id}`);
    }
    // Beluga's own terminals and file watchers in the main folder let go, so the folder can be renamed.
    for (const w of project.workspaces) if (w.path === project.root) bench(s)?.closeTerminals(w.id);
    s.shareService.unwatchUnder(project.root);
    await closePreviews();
    // Only programs that still name the folder are closed, whatever was asked.
    if (stop?.length) await endPrograms((await usingFolder(project.root).catch(() => [])).flatMap((u) => (u.pid !== undefined && stop.includes(u.pid) ? [u.pid] : [])));
    try {
      const moved = await c.manager.moveToDevDrive(projectId);
      await c.refresh();
      return moved;
    } catch (err) {
      // Held by programs Beluga can name: the sheet lists them and offers to close them.
      const programs = err instanceof FolderInUse ? await usingFolder(project.root).catch(() => []) : [];
      if (!programs.length) throw err;
      return { inUse: programs };
    }
  },
  'projects.openDevDrive': (s, projectId) => {
    const c = ctl(s);
    if (!c?.manager.list.some((p) => p.id === projectId && p.root)) throw new Error('No such project');
    return c.manager.openDevDriveSettings();
  },
  'projects.setNaming': async (s, projectId, patch, team) => {
    const project = s.store.getState().projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new Error('No such project');
    const where = setProjectNaming({ project, yours: s.store.getState().prefs.projectNaming, setYours: (all) => s.setPrefs({ projectNaming: all }) }, patch, team);
    // beluga.json changed: the project reads it again, so its rule shows (and counts) at once.
    if (where !== 'yours') await ctl(s)?.refresh();
    return where;
  },
  'projects.setPlanDone': async (s, projectId, planDone) => {
    const project = s.store.getState().projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new Error('No such project');
    const name = saveProjectPlanDone(project.root, planDone ?? undefined);
    // beluga.json changed: the project reads it again, so its plans follow it at once.
    await ctl(s)?.refresh();
    return name;
  },
  'projects.iconAt': (_s, dir) => readProjectIcon(expandHome(dir)),
  // Every repo found (the sheet shows the newest, and its Filter searches them all).
  'projects.suggest': (s) => suggestProjects(s.store.getState().projects.map((p) => p.root).filter(Boolean), undefined, SUGGEST_ALL),
  'projects.create': async (s, name, parent) => {
    const dir = await createProject(name, parent ? expandHome(parent) : undefined);
    const added = await ctl(s)?.addProject(dir);
    return { id: added?.project?.id ?? projectId(dir), path: dir };
  },
  // A repository you have here already is the project it is, not a second clone.
  'projects.clone': async (s, url, parent) => {
    const projects = s.store.getState().projects.filter((p) => p.root);
    const origins = await Promise.all(projects.map((p) => tryGit(p.root, ['remote', 'get-url', 'origin'])));
    const here = projects.find((_, i) => origins[i] && sameRepo(origins[i]!.trim(), url.trim()));
    if (here) return { id: here.id, path: here.root, existed: true };
    const dir = await cloneProject(url, parent ? expandHome(parent) : undefined);
    const added = await ctl(s)?.addProject(dir);
    if (added?.error) throw new Error(added.error);
    return { id: added?.project?.id ?? projectId(dir), path: dir };
  },
  'projects.newHome': () => defaultProjectsHome(),
  'projects.myRepos': (s) => {
    const roots = s.store.getState().projects.map((p) => p.root).filter(Boolean);
    return listMyReposHere(async () => (await Promise.all(roots.map((r) => tryGit(r, ['remote', 'get-url', 'origin'])))).flatMap((o) => (o?.trim() ? [o.trim()] : [])));
  },
  'local.listDirs': (s, dir) => {
    const entries = listLocalDirs(dir);
    s.store.dispatch({ type: 'dir_cache', key: localDirKey(dir), entries });
    return entries;
  },
  'local.browse': (_s, dir) => browseDir(dir),
  'local.openFolder': (_s, dir) => openWithSystem(dir),
  'local.statFiles': (_s, paths) => paths.map(pathInfo),
  ...NETWORK_HANDLERS,
  ...ACCOUNT_HANDLERS,
  ...STRIPE_HANDLERS,
  ...SLACK_HANDLERS,
  ...FACTORY_HANDLERS,
  ...REVENUECAT_HANDLERS,
  ...SUPPORT_HANDLERS,
  ...TELEMETRY_HANDLERS,
  ...CHROME_ACCESS_HANDLERS,
  ...SUBSCRIPTIONS_HANDLERS,
  ...ACP_HANDLERS,
  ...TRACES_HANDLERS,
  ...STATS_HANDLERS,
  ...WEB_HANDLERS,
  ...DIAGNOSTICS_HANDLERS,
  ...CLAUDE_CODE_HANDLERS,
  ...STEPS_HANDLERS,
  ...EXTERNAL_HANDLERS,
  ...GATEWAY_HANDLERS,
  ...BOARD_HANDLERS,
  ...SENTINEL_HANDLERS,
  ...DASHBOARD_HANDLERS,
  ...PLANS_HANDLERS,
  ...DIALOGUES_HANDLERS,
  ...ISSUES_HANDLERS,
  ...CI_HANDLERS,
  ...TEAM_HANDLERS,
  ...TRIAGE_HANDLERS,
  ...GIT_HANDLERS,
  ...VIEWS_HANDLERS,
  ...PREVIEW_HANDLERS,
  ...MCP_APPS_HANDLERS,
  ...FILES_EDIT_HANDLERS,
  ...SYNC_HANDLERS,
  ...COMPANION_HANDLERS,
  ...MACHINE_HANDLERS,
  ...ASSISTANT_HANDLERS,
  ...CHATS_HANDLERS,
  ...VOICE_HANDLERS,
  ...CALLS_HANDLERS,
  ...TERMINAL_IMPORT_HANDLERS,
  ...AGENT_TERM_HANDLERS,
} satisfies Handlers;

export type Result<M extends Method> = Awaited<ReturnType<(typeof HANDLERS)[M]>>;
