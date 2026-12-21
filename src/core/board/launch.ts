import { namingFor } from '../../shared/naming.js';
import { milestoneAway } from '../../machines/milestone-places.js';
import { reportBackOf } from '../chat-work/launch.js';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../home.js';
import type { Session } from '../session.js';
import type { Store } from '../store.js';
import type { DraftContext } from '../../agent/task-drafter.js';
import { buildPrPrompt, findPr } from '../../workspaces/pr.js';
import { ghHosts } from '../../workspaces/github.js';
import { branchOnRemote, onRemote } from '../../workspaces/git.js';
import { GitHubIssues } from '../issues/issues.js';
import { ghIssueSource, runGhCli } from '../issues/gh.js';
import { demoIssueSource, demoRepo } from '../issues/demo.js';
import { attachIssues, detachIssues } from '../issues/registry.js';
import { GitHubCi } from '../ci/ci.js';
import { ghCiSource } from '../ci/gh.js';
import { demoCiSource } from '../ci/demo.js';
import { attachAfterDeploy, attachCi, detachAfterDeploy, detachCi } from '../ci/registry.js';
import { AfterDeployWatch } from '../ci/after-deploy.js';
import { withUncounted } from '../ci/deploy.js';
import { Board } from './board.js';
import { seedDemoBoard } from './demo.js';
import { TaskSync, attachSync, detachSync } from './sync/sync.js';
import { demoTracker } from './sync/demo.js';
import { belugaEnv } from '../beluga-env.js';
import { attachBoard, detachBoard } from './registry.js';
import { BoardWork, busyChannels } from './work.js';
import { ReviewPr } from './review-pr.js';
import { Plans } from '../plans/plans.js';
import { PlansWork } from '../plans/work.js';
import { freeName } from '../plans/own-folder.js';
import { createProject, defaultProjectsHome } from '../../workspaces/new-project.js';
import { attachPlans, detachPlans, needPlans } from '../plans/registry.js';
import { seedDemoPlan } from '../plans/demo.js';
import { PlanDecisions } from '../plans/decisions.js';
import { roleAgent } from '../plans/model.js';
import { AutopilotStandIn } from '../autopilot/stand-in.js';
import { launchTeam } from '../team/launch.js';
import { BRAKE_WINDOW_MS, TeamBoardSync } from '../team/board-sync.js';
import { TeamAssign } from '../team/assign.js';
import { TeamContext } from '../team/context-share.js';
import { TeamKnocks } from '../team/knock.js';
import { TeamPlans } from '../team/plan-share.js';
import { TeamEnv } from '../team/env-share.js';
import { envRecord } from '../../shared/env-vars.js';
import { blackbox } from '../blackbox/recorder.js';

/**
 * Start the board and plans for the daemon (the Mac app's Beluga): tasks in ~/.beluga/board.json,
 * moved by pull requests, kept true by Claude; plans in ~/.beluga/plans.json. The demo's board lives in a temporary
 * folder and starts with tasks to show.
 */

export interface BoardHost {
  readonly session: Session;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchBoard(host: BoardHost): () => void {
  const { session, store } = host;
  const dir = host.demo ? mkdtempSync(path.join(os.tmpdir(), 'beluga-demo-board-')) : belugaHome();
  // The demo's tasks are made "in the past", so their history reads like a real one.
  let back = 0;
  const board = new Board({
    store,
    dir,
    projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name,
    now: () => Date.now() - back,
  });
  const work = new BoardWork({
    store,
    board,
    ...(session.workspaces ? { controller: session.workspaces } : {}),
    selfId: () => session.selfId,
    selfName: () => store.getState().self?.name ?? store.getState().network.self?.name ?? 'You',
    askClaude: (prompt, channel, shown) => session.askOwnClaude(prompt, channel, false, shown ?? true),
    // A started task's run ended or asks (BLG-1258): Beluga's notice, never a message from you.
    notifyStarter: (prompt, channel, mark) => void session.noticeToOwnClaude(prompt, channel, mark),
    // A blocked task's last blocker is Done (B2-154): its idle chat gets a turn, the way a message you send does.
    wake: (prompt, channel, notice) => void session.noticeToOwnClaude(prompt, channel, notice),
    ...(session.draftsTasks ? { draftTask: (text: string, ctx: DraftContext) => session.draftTask(text, ctx) } : {}),
    ...(session.describesProjects ? { describeProject: (dir: string, project: string) => session.describeProject(dir, project) } : {}),
    toast: (text: string) => session.toast(text, 'info'),
    // A task started from a chat reports back there (BLG-1172).
    startedFrom: (worktree, from) => reportBackOf(session)?.started(worktree, from),
    // A task started in Advanced Planning: its worktree is a draft plan's home.
    planHere: (channel) => void needPlans(session).here(channel),
    // Tasks whose worktree went before their pull request merged still go Done (the demo has no GitHub).
    ...(host.demo
      ? {}
      : {
          findPr: async (dir: string, branch: string) => {
            const pr = await findPr(dir, branch);
            return pr && { number: pr.number, url: pr.url, state: pr.state, title: pr.title, draft: pr.draft, checks: pr.checks, ...(pr.review ? { review: pr.review } : {}) };
          },
          // A merge kept on this Mac goes Done once its remote has it (BLG-1391).
          onOrigin: (root: string, tip: string, upstream: string) => onRemote(root, tip, upstream),
          // A branch merged into main outside Beluga and pushed, its worktree gone (BLG-1428).
          branchOnOrigin: (root: string, branch: string, upstream: string) => branchOnRemote(root, branch, upstream),
        }),
  });
  attachBoard(session, work);
  // A worktree's task reaching In Review opens its draft pull request, with the setting on (BLG-927).
  const reviewPr = new ReviewPr({ store, issues: () => board.list(), openPr: (id, extra) => session.workbench?.createPr(id, extra, { auto: true }) });
  // A project's GitHub issues, handed to Claude through tasks. The demo has a pretend GitHub (acme/<project>).
  const projectOf = (id: string) => store.getState().projects.find((p) => p.id === id);
  const issues = new GitHubIssues({
    store,
    work,
    repoOf: async (id) => (host.demo ? (projectOf(id) ? demoRepo(projectOf(id)!.name) : undefined) : session.workspaces?.mainSync.githubRepo(id)),
    ...(host.demo ? {} : { knownHost: (h: string) => h === 'github.com' || ghHosts().includes(h) }),
    ghReady: async (h) => host.demo || runGhCli(['auth', 'status', '--hostname', h]).then(() => true, () => false),
    source: host.demo ? demoIssueSource() : ghIssueSource(),
    askClaude: (prompt, channel, shown) => session.askOwnClaude(prompt, channel, false, shown ?? true),
    prPrompt: (ws) => {
      const project = projectOf(ws.projectId);
      const titleRule = namingFor(store.getState().prefs, project).prTitle?.value;
      return buildPrPrompt({ branch: ws.branch ?? ws.name, base: ws.base ?? project?.base ?? 'origin/main', project: project?.name ?? '', ...(project?.scripts?.prPrompt ? { projectPrompt: project.scripts.prPrompt } : {}), ...(titleRule ? { titleRule } : {}) });
    },
  });
  attachIssues(session, issues);
  // A project's GitHub Actions: its runs as they go, and its workflows. The demo's play out live.
  const ci = new GitHubCi({
    store,
    repoOf: async (id) => (host.demo ? (projectOf(id) ? demoRepo(projectOf(id)!.name) : undefined) : session.workspaces?.mainSync.githubRepo(id)),
    ...(host.demo ? { localFiles: false } : { knownHost: (h: string) => h === 'github.com' || ghHosts().includes(h) }),
    ghReady: async (h) => host.demo || runGhCli(['auth', 'status', '--hostname', h]).then(() => true, () => false),
    source: host.demo ? demoCiSource() : ghCiSource(runGhCli),
  });
  attachCi(session, ci);
  // Archive or Delete ▸ When the Deploy Succeeds: waits for the deploy after a merge, then puts the worktree away.
  const afterDeploy = new AfterDeployWatch({
    store,
    worktrees: () => session.workspaces?.manager.list.flatMap((p) => p.workspaces).filter((w) => w.kind === 'worktree') ?? [],
    find: (id) => session.workspaces?.manager.find(id),
    deploy: async (projectId, sha) => {
      const list = await ci.deploy(projectId, sha);
      if (list.kind !== 'github' || !list.deploy) return list;
      const state = store.getState();
      const name = state.projects.find((p) => p.id === projectId)?.name;
      return { ...list, deploy: withUncounted(list.deploy, name ? state.prefs.uncountedChecks?.[name] : undefined) };
    },
    setWish: (id, wish) => session.workspaces?.manager.setAfterDeploy(id, wish),
    refresh: () => session.workspaces?.refresh(),
    archive: async (id) => (await session.workspaces?.archive(id)) ?? false,
    remove: async (id) => (await session.workspaces?.remove(id)) ?? false,
    deleteLoss: async (id) => {
      if (!session.workspaces) throw new Error('No worktrees here');
      return session.workspaces.deleteLoss(id);
    },
    ensureLoaded: (id) => void session.workspaces?.ensureLoaded(id),
    toast: (text, level) => session.toast(text, level),
  });
  attachAfterDeploy(session, afterDeploy);
  afterDeploy.start();
  // Two-way sync with Linear or Jira, per project. The demo has pretend ones and keeps keys in memory only;
  // BELUGA_LINEAR_API and BELUGA_JIRA_API point the real ones at a fake tracker.
  const linearBase = belugaEnv('LINEAR_API');
  const jiraBase = belugaEnv('JIRA_API');
  const pretend = host.demo ? { linear: demoTracker('linear'), jira: demoTracker('jira') } : undefined;
  const sync = new TaskSync({ store, board, ...(pretend ? { file: null, provider: (kind) => pretend[kind] } : {}), ...(linearBase ? { linear: { base: linearBase } } : {}), ...(jiraBase ? { jira: { base: jiraBase } } : {}) });
  attachSync(session, sync);
  sync.start();
  // Plans: drafted in a conversation, approved onto the board, run milestone by milestone.
  const plans = new Plans({ store, dir, now: () => Date.now() - back });
  // Made after the plans' work (it moves the plan along), told by its forYou hook.
  let decisions: PlanDecisions | undefined;
  const planWork = new PlansWork({
    store,
    plans,
    board: work,
    ...(session.workspaces ? { controller: session.workspaces } : {}),
    askClaude: (prompt, channel, echo, chain) => session.askForPlan(prompt, channel, echo, chain),
    intend: (intent) => session.intend(intent),
    // A task whose Claude stopped: is its process there, and taking over to wake it.
    alive: (channel) => session.host.runningIn(channel),
    takeOver: (channel) => session.host.takeOver(channel),
    // The head Claude's steered messages go in the way Steer does, and stop a long command or a dead run (yours never do: see AgentHost.rush).
    promote: (requestId) => session.host.promote(requestId, { interrupt: true }),
    // A message to a task goes on in the chain of the plan's run, under the chat-links limits.
    sendOn: (chain) => session.host.chatSends.sendOn(chain),
    // The head Claude stopping a task's Claude (plan_stop_task).
    stopRun: (channel) => void session.host.stopRun(channel),
    // A milestone check you passed past: its run stops, so nothing the plan asks next waits behind it.
    cancel: (requestId) => void session.host.cancelRun(requestId, 'Stopped by Beluga: the milestone was passed without this check'),
    titlePlan: (goal, project) => session.titlePlan(goal, project),
    takesTools: (runtime) => session.takesTools(runtime),
    // A new project for a plan's work, when asked for (BLG-37): in your code folder (the demo's: its own temporary one).
    ...(session.workspaces
      ? {
          newProject: async (name: string) => {
            const parent = host.demo ? path.join(dir, 'plan-projects') : defaultProjectsHome();
            const folder = await createProject(freeName(name, (n) => existsSync(path.join(parent, n))), parent);
            const added = await session.workspaces!.addProject(folder);
            if (!added.project) throw new Error(added.error ?? 'Couldn’t add the plan’s new folder as a project');
            return added.project.id;
          },
        }
      : {}),
    // Tasks only you can do came up: their decision cards (below) go up now.
    forYou: () => decisions?.sync(true),
    // The plan's conversation runs on the agent picked for its work, switched as its own picker switches it.
    followAgent: (channel, agent) => void session.workbench?.setAgent(channel, agent, 'quiet'),
    // A milestone built on another computer or a factory (BLG-1559): over your links, its work brought home after.
    ...(host.demo ? {} : { away: milestoneAway(session) }),
    // Clear Requests (BLG-75): approvals declined (one nothing waits on any more just goes), questions taken off unanswered.
    declineApproval: (id) => {
      if (!session.answerApproval('no', id)) store.dispatch({ type: 'approval_remove', id });
    },
    dismissQuestion: (qid) => (session.questions.posing(qid) ? session.questions.withdraw(qid) : session.questions.answer(qid, { kind: 'skip' })),
  });
  attachPlans(session, planWork);
  // A plan task that's yours: a decision card in the plan's conversation, never a worktree.
  decisions = new PlanDecisions({
    store,
    plans,
    board: work,
    questions: session.questions,
    askClaude: (prompt, channel) => session.askOwnClaude(prompt, channel, false, false),
    // Decided while its head Claude works: the next answer joins the notice already waiting.
    rewriteQueued: (requestId, prompt) => session.host.rewriteQueued(requestId, prompt),
    schedule: () => planWork.pilot.schedule(),
  });
  // Full Autopilot (BLG-981): a stand-in agent (a plan's planner, else your default) answers what would wait on you.
  const standIn = new AutopilotStandIn({
    store,
    selfId: () => session.selfId,
    ask: ({ prompt, system, plan, channel }) => session.standIn({ prompt, system }, plan ? roleAgent(plan, 'planner') : undefined, { channel }),
    answerQuestion: (qid, answer) => session.questions.answer(qid, answer),
    answerApproval: (id, answer) => void session.answerApproval(answer, id),
    approvePlan: (planId) => void planWork.approve(planId),
    tell: (channel, text) => void session.askOwnClaude(text, channel, false, false),
  });
  // Team boards: friends on the same GitHub repository keep one board (core/team), once both say yes.
  const stopTeam = launchTeam({
    session,
    store,
    dir: host.demo ? null : dir,
    repoOf: async (id) => (host.demo ? (projectOf(id) ? demoRepo(projectOf(id)!.name) : undefined) : session.workspaces?.mainSync.githubRepo(id)),
    // Friends on the same Plastic repository too.
    plasticOf: async (id) => (host.demo ? undefined : session.workspaces?.manager.plasticTeamRepo(id)),
    notify: (e) => session.notifier.notify(e),
    toast: (text, level) => session.toast(text, level),
    parts: (team) => {
      const live = (id: string): boolean => store.getState().projects.some((p) => p.workspaces.some((w) => w.id === id && !w.archived));
      const teamDir = host.demo ? null : dir;
      // Whose Claude is at work where, worked out once per log.
      let busy: { log: unknown; set: Set<string> } | undefined;
      const running = (id: string): boolean => {
        const log = store.getState().log;
        if (busy?.log !== log) busy = { log, set: busyChannels(log) };
        return busy.set.has(`ws:${id}`);
      };
      // A task going round between Macs is held by the sync's brake (BLG-942): noted in the black box, once a minute.
      let braked = 0;
      const onBrake = (id: string, sends: number): void => {
        if (Date.now() - braked < 60_000) return;
        braked = Date.now();
        blackbox.record('log', `team board: ${board.get(id)?.key ?? id} was sent on ${sends} times in ${BRAKE_WINDOW_MS / 1000} s; held, then sent whole`);
      };
      const teamSync = new TeamBoardSync(team, { board, live, running, dir: teamDir, onBrake });
      // Linear / Jira on a team board: links travel with tasks, and only one Mac sends a new one there.
      sync.useTeam(teamSync);
      // Plans you choose to share with the team: teammates review them, you apply what you like.
      const teamPlans = new TeamPlans(team, { edit: (id, ops) => void planWork.edit(id, ops), dir: teamDir });
      // What the project is about (for Claude writing tasks): one text for the whole team.
      // Knocking on a teammate's worktree: let in, it's shared with them the friend-share way (BLG-416).
      const knocks = new TeamKnocks(team, {
        board,
        store,
        live,
        letIn: (peerId, workspaceId, role) => session.sharing.shareWithFriend({ peerId, workspaceId, role }),
        intend: (intent) => session.intend(intent),
        dir: teamDir,
      });
      // A teamed project's missing .env keys, asked of a teammate by name and sent once they say yes (BLG-1071).
      const projectOfId = (id: string) => store.getState().projects.find((p) => p.id === id);
      const teamEnv = new TeamEnv(team, {
        root: (id) => projectOfId(id)?.root,
        projectName: (id) => projectOfId(id)?.name ?? 'this project',
        kept: { vars: (id) => envRecord(session.env.get(id).vars), add: (id, vars) => session.env.merge(id, vars) },
        dir: teamDir,
        log: (line) => blackbox.record('log', line),
      });
      return [teamSync, new TeamAssign(team, { board, sync: teamSync, dir: teamDir }), teamPlans, new TeamContext(team, board), knocks, teamEnv];
    },
  });
  let stopSeed = (): void => undefined;
  if (host.demo && !board.list().length) {
    stopSeed = seedDemoBoard(store, work, (ms) => (back = ms), () => void seedDemoPlan(store, planWork, work, (ms) => (back = ms)).catch(() => undefined));
  }
  const stopScene = host.demo && belugaEnv('DEMO_SCENE') === 'task-run' ? demoTaskRunNotices(session, store, board) : () => undefined;
  return () => {
    stopSeed();
    stopScene();
    stopTeam();
    sync.useTeam(undefined);
    decisions?.stop();
    standIn.stop();
    detachPlans(session);
    planWork.stop();
    detachIssues(session);
    detachCi(session);
    afterDeploy.stop();
    detachAfterDeploy(session);
    detachSync(session);
    sync.stop();
    detachBoard(session);
    reviewPr.stop();
    work.stop();
    store.dispatch({ type: 'plans_off' });
    store.dispatch({ type: 'board_off' });
    if (host.demo) rmSync(dir, { recursive: true, force: true });
  };
}

/**
 * BELUGA_DEMO_SCENE=task-run (BLG-1258): a chat that started a task hears how its run went, as
 * Beluga's notices: one saved the old way (as your message) and one as Beluga sends them now.
 */
function demoTaskRunNotices(session: Session, store: Store, board: Board, tries = 60): () => void {
  const chat = store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === 'How do deploys work?');
  const task = board.list().find((i) => i.title === 'Add auth to the payment routes' && i.worktrees.length);
  if (!chat || !task) {
    // The demo's projects and tasks arrive a moment after the daemon starts.
    if (tries <= 0) return () => undefined;
    let stop = (): void => undefined;
    const timer = setTimeout(() => (stop = demoTaskRunNotices(session, store, board, tries - 1)), 500);
    return () => (clearTimeout(timer), stop());
  }
  const channel = `ws:${chat.id}`;
  session.workspaces?.ensureLoaded(chat.id);
  if (store.getState().log.some((l) => l.channel === channel && (l.id === 'demo-old-notice' || (l.type === 'system' && l.taskRun)))) return () => undefined;
  store.dispatch({ type: 'chat', id: 'demo-old-notice', from: session.selfId, text: `${task.key} ended with an error`, ts: Date.now() - 60_000, byAgent: false, channel });
  session.noticeToOwnClaude(`[Beluga: an automatic notice about a task this chat started.] ${task.key} finished its run.`, channel, { key: task.key, worktree: task.worktrees[0]!, outcome: 'done' });
  return () => undefined;
}
