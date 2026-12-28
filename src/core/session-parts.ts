import type { AskOwner } from '../external/adapters/mcp-tools.js';
import { externalOf } from '../external/registry.js';
import { TransferRegistry } from './transfer/registry.js';
import { execFile } from 'node:child_process';
import { removeSubscriptionHome, shareSignIns, subscriptionEnv } from '../agent/runtime/subscription-home.js';
import { onSignIn } from '../agent/runtime/routing-env.js';
import type { SignInEnv } from '../agent/runtime/types.js';
import type { SubscriptionRuntime } from '../shared/subscriptions.js';
import { Subscriptions } from './subscriptions.js';
import { switchAgent } from './agent-switch.js';
import { runtimeChoices } from '../shared/agent-runtimes.js';
import type { SessionOptions, Session } from './session.js';
import { appContextsOf } from '../mcp-apps/contexts.js';
import { threadsOf } from './threads/launch.js';
import { selfControlFor } from './chat-links/self-control.js';
import { factoryChatsThere } from '../factory/chats-there.js';
import { memberPolicyOf } from '../factory/host.js';
import { runViewOf } from '../factory/run-view.js';
import { actsKeptOf } from '../factory/acts-book.js';
import { needTriage } from './triage/launch.js';
import type { ModelChoice } from './work-store.js';
import { WorkspaceController } from './workspace-controller.js';
import { Notifier } from './notify.js';
import { Workbench } from './workbench.js';
import { QuestionBroker } from './questions.js';
import { WorkspaceSharing } from './workspace-sharing.js';
import { ReplayGuard } from './replay.js';
import { People } from './people.js';
import { RoomFiles } from './room-files.js';
import { AgentHost } from './agent-host.js';
import { StepBook } from './step-book.js';
import { CommandTimes } from './command-times.js';
import { RemoteWork } from './remote-work.js';
import { PeerRun } from './peer-run.js';
import { ProjectInvites } from './project-invites.js';
import { GuestShell } from './guest-shell.js';
import { SharedDiff } from './shared-diff.js';
import { EnvVars } from './env-vars.js';
import { LocalEndpoints } from './local-endpoints.js';
import { LOCAL_AGENTS, LOCAL_RUNTIME, localAgentModels, localModels, localWhy, namedLocal } from '../shared/local-endpoints.js';
import { useViewEnv } from './views/sources.js';
import { boardOf } from './board/registry.js';
import { sentinelOf } from './sentinel/registry.js';
import { coverHereOf } from '../factory/cover-here.js';
import type { SentinelTurn } from './sentinel/sentinels.js';
import { taskNewsIn } from './sentinel/run-behind.js';
import { needPlans, plansOf } from './plans/registry.js';
import { assistantOf } from './assistant/registry.js';
import { companionOf } from '../companion/registry.js';
import { stopTestProcesses } from '../workspaces/test-procs.js';
import { ghRepoEnv } from '../workspaces/github.js';
import { AgentTerminals } from './agent-term.js';
import { claudeHome } from './claude-code/launch.js';
import { callNotesToolsOf } from './calls/launch.js';
import { guestPlace, sharedWorktreeBrief } from './shared-guest.js';
import { belugaHome } from './home.js';
import { answerImages } from './answer-images.js';
import { ATTACHMENT_SHARE, roomAttachmentsDir } from './attachments.js';
import path from 'node:path';
import { peerName } from './store.js';
import { autopilotWaitMs } from './autopilot/wait.js';
import { computerName } from './computer-name.js';

/** Everything a session is made of, wired to each other and to the session. */
export interface SessionParts {
  readonly workspaces?: WorkspaceController;
  readonly notifier: Notifier;
  readonly workbench?: Workbench;
  readonly questions: QuestionBroker;
  readonly sharing: WorkspaceSharing;
  readonly replay: ReplayGuard;
  readonly people: People;
  readonly files: RoomFiles;
  readonly host: AgentHost;
  readonly remote: RemoteWork;
  readonly peerRun: PeerRun;
  readonly invites: ProjectInvites;
  readonly shell: GuestShell;
  readonly diff: SharedDiff;
  /** Your environment variables (kept on this computer). */
  readonly env: EnvVars;
  readonly local: LocalEndpoints;
  readonly subscriptions: Subscriptions;
  /** The agent's own terminal on a conversation (BLG-534). */
  readonly agentTerms?: AgentTerminals;
}

export function createSessionParts(session: Session, opts: SessionOptions): SessionParts {
  let workspaces: WorkspaceController | undefined;
  let workbench: Workbench | undefined;
  const env = new EnvVars({ store: opts.store, onChange: () => workbench?.envChanged() });
  // Local endpoints (BLG-449) answer only where your agent runs (not in the demo).
  const listRuntimes = () =>
    runtimeChoices((id) => {
      if (id === (opts.runtime?.agent ?? 'claude')) return session.backend ? {} : undefined;
      if (id === LOCAL_RUNTIME) return opts.runtime?.runtimes('claude') && !localWhy(local.choices()) ? { models: localModels(local.choices()) } : undefined;
      if (!(opts.runtime?.runtimes(id) || opts.alsoRuntimes?.some((r) => r.id === id))) return undefined;
      // Codex and OpenCode list the local endpoints' models too (BLG-1533), kept beside their own (withRuntimeStatus).
      const locals = LOCAL_AGENTS.includes(id) ? localAgentModels(local.choices()) : [];
      return locals.length ? { models: locals } : {};
    }, opts.runtime?.extra?.());
  // Listed again with what each runtime last said about itself (BLG-507: a local endpoint answering never wipes Codex's sign-in state and models).
  const local = new LocalEndpoints({ endpoints: () => env.endpoints(), onChange: () => (workbench ? workbench.runtimesChanged() : opts.store.dispatch({ type: 'runtimes', runtimes: listRuntimes() })) });
  if (opts.runtime) local.start();
  const subscriptions = new Subscriptions({
    store: opts.store,
    setPrefs: (prefs) => {
      session.setPrefs(prefs);
      // The pickers and Settings say what the default one is: signed in or not.
      if (prefs.subscriptions) void workbench?.checkAgents();
    },
    record: (id) => opts.workspaces?.find(id),
    setRecord: (id, subscription) => {
      if (!opts.workspaces?.find(id)) return;
      opts.workspaces.setSubscription(id, subscription);
      workspaces?.show();
    },
    card: (agent, update) => session.updateUsage(update, agent),
    // With no real runtimes (the demo), there's nothing to sign in to.
    ...(opts.runtime
      ? {
          status: async (runtime: SubscriptionRuntime, env: SignInEnv | undefined) => opts.runtime?.runtimes(runtime)?.status?.(env),
          relist: () => workbench?.refreshModels(),
          signIn: async (runtime: SubscriptionRuntime, id: string, env: Readonly<Record<string, string>> | undefined) => (await workbench?.agentSignIn(runtime, env && { name: `${runtime}-${id}`, env })) ?? false,
          signOut: async (runtime: SubscriptionRuntime, env: Readonly<Record<string, string>>) => runsWell((await import('../agent/runtime/registry.js')).signOutCommand(runtime, env), onSignIn(runtime, process.env, env)),
        }
      : { status: async () => ({ state: 'ready' as const, models: [] }), signIn: async () => true, signOut: async () => true }),
    home: { env: subscriptionEnv, remove: removeSubscriptionHome, share: shareSignIns },
  });
  // Database views find the project's connection string (its variables, its .env).
  useViewEnv({ database: (dir) => env.viewEnv(dir), commands: (dir) => env.envFor({ dir }) });
    const notifier = new Notifier({
      store: opts.store,
      desktop: (n) => opts.desktopNotify?.(n),
      toast: (text, level) => session.toast(text, level),
      // Work another device asked for rings there (BLG-1341), and its notices say where it runs.
      ...(opts.deviceNotify ? { toDevice: opts.deviceNotify, hereName: computerName } : {}),
      ...(opts.adminsNotify ? { toAdmins: opts.adminsNotify } : {}),
    });
    if (opts.workspaces) {
      workspaces = new WorkspaceController({
        manager: opts.workspaces,
        store: opts.store,
        shares: opts.shares,
        selfId: () => session.selfId,
        // Your default agent's runtime: a place that picked none resumes only its sessions.
        defaultRuntime: () => opts.runtime?.agent ?? 'claude',
        defaultAgent: (project) => session.agentFor(project),
        toast: (text, level) => session.toast(text, level),
        // A kept scratch project moved: its notes on the board go with it.
        onProjectMoved: (from, to) => boardOf(session)?.projectMoved(from, to),
        intend: (intent) => session.intend(intent),
        askClaude: (prompt, channel, o) => (o?.terminal ? session.startInTerminal(prompt, channel, o.shown) : session.askOwnClaude(prompt, channel, false, o?.echo ?? true, o?.shown)),
        noticeClaude: (prompt, channel, line) => void session.noticeToOwnClaude(prompt, channel, line),
        showAsk: (prompt, channel) => session.showAsk(prompt, channel),
        beforeRun: (channel, requestId, prompt, step) => session.host.beforeRuns.start(channel, requestId, prompt, step),
        planHere: (channel) => void needPlans(session).here(channel),
        titleChat: (content, channel) => session.titleChat(content, channel),
        compact: (channel, instructions) => session.compact(channel, instructions),
        stopHere: async (channel) => {
          if (host.runningIn(channel)) host.stopRun(channel);
          await host.idle(channel);
        },
        endRuns: (channel, why) => host.endIn(channel, why),
        forgetContext: (channel) => host.forgetContext(channel),
        findConversation: opts.findConversation
          ? async (dir, o) => {
              const found = await opts.findConversation!(dir, { id: session.selfId, name: session.store.getState().self?.name ?? 'you' }, o);
              // Its steps in detail stay beside the chat (opened from the Claude cards).
              if (found?.steps) host.keepImported(found.sessionId, found.steps);
              return found;
            }
          : undefined,
        ...(opts.otherTools ? { otherTools: opts.otherTools } : {}),
        onWorktreeCreated: (ws) => workbench?.onWorktreeCreated(ws),
        onWorkspaceGoing: (id) => workbench?.closeTerminals(id),
        onWorktreeRestored: (ws, remake) => workbench?.onWorktreeRestored(ws, remake),
        env: {
          newKeysBack: (projectId) => env.newKeysBack(projectId),
          merge: (projectId, vars) => env.merge(projectId, vars),
          syncExample: (id, noteOnly) => env.syncWorktreeExample(id, noteOnly),
          forgetWorktree: (id) => env.forgetWorktree(id),
        },
      });
    }
    if (workspaces) {
      workbench = new Workbench({
        store: opts.store,
        controller: workspaces,
        terminals: opts.terminals,
        notify: (e) => notifier.notify(e),
        toast: (text, level) => session.toast(text, level),
        intend: (intent) => session.intend(intent),
        askClaude: (prompt, channel) => session.askOwnClaude(prompt, channel),
        savedChats: (loaded) => assistantOf(session)?.savedChats(loaded) ?? [],
        loadSavedChat: (id) => assistantOf(session)?.loadSaved(id),
        setPrefs: (prefs) => session.setPrefs(prefs),
        confirm: (title, detail, channel, more) => session.host.ask('request', title, detail, undefined, channel, more ? { why: more.why, ...(more.whole ? { whole: true } : {}), ...(more.ownSetup ? { ownSetup: more.ownSetup } : {}), ...(more.signal ? { signal: more.signal } : {}), onExpired: more.onUnanswered, onFull: more.onUnanswered } : {}),
        open: opts.open,
        listModels: async () => (await session.backend?.listModels?.()) as readonly ModelChoice[] | undefined,
        ...(opts.updateAgent ? { updateAgent: opts.updateAgent } : {}),
        switchAgent: (channel, agent, mode) =>
          switchAgent(
            {
              find: (id) => opts.workspaces?.find(id),
              setAgent: (id, a) => opts.workspaces?.setAgent(id, a),
              carry: (id, from) => opts.workspaces?.setCarry(id, from),
              askAndWait: (prompt, ch, ms) => session.askAndWait(prompt, ch, ms),
              start: (prompt, ch) => void session.askOwnClaude(prompt, ch, false, false),
              system: (ch, text, level) => session.store.dispatch({ type: 'system', channel: ch, text, level: level ?? 'info' }),
              log: () => session.store.getState().log,
              defaultAgent: () => session.agentRef,
              canResume: (id) => opts.runtime?.runtimes(id)?.capabilities.canResume ?? true,
            },
            channel,
            agent,
            mode,
          ),
        sentinelChats: () => sentinelOf(session)?.chats,
        // Your agent's runtime runs here; another, when this Beluga registers it (the demo's agent is Claude).
        listRuntimes,
        // The Sign In of a chat's failed run is its own subscription's.
        signInEnvOf: (runtime: string, channel: string) => subscriptions.envIn(runtime, channel),
        // Your agents (Claude Code signed in? Codex installed and signed in?): only with the real runtimes (never the demo's or a test's).
        ...(opts.runtime
          ? {
              runtimeStatus: async () => (await import('../agent/runtime/registry.js')).runtimeStatuses({ signInEnv: (id) => subscriptions.defaultEnv(id) }),
              signInCommand: async (id: string, its?: Readonly<Record<string, string>>) => (await import('../agent/runtime/registry.js')).signInCommand(id, its),
            }
          : opts.alsoRuntimes?.some((r) => r.status)
            ? { runtimeStatus: () => Promise.all(opts.alsoRuntimes!.filter((r) => r.status).map(async (r) => ({ id: r.id, ...(await r.status!()) }))) }
            : {}),
        findPr: opts.findPr,
        hasGh: opts.hasGh,
        envFor: (where) => env.envFor(where),
        fixSetup: (dir, failed, output, system) => session.fixSetup(dir, failed, output, system),
        fixRun: (dir, failed, output) => session.fixRun(dir, failed, output),
        workOutScripts: (dir, want) => (session.worksOutScripts ? session.workOutScripts(dir, want) : undefined),
        hasClaude: () => session.hasAgent,
        externalLevel: (requester) => session.host.externalLevel(requester),
      });
    }
    const questions = new QuestionBroker({
      store: opts.store,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      timeoutMs: () => session.approvalTimeoutMs,
      ownWaitMs: (channel) => autopilotWaitMs(opts.store.getState(), channel),
      toast: (text, level) => session.toast(text, level),
      handOff: (channel, plan) => session.handOffPlan(channel, plan),
    });
    const sharing = new WorkspaceSharing({
      store: opts.store,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      shares: opts.shares,
      workspaces: opts.workspaces,
      toast: (text, level) => session.toast(text, level),
      intend: (intent) => session.intend(intent),
    });
    const replay = new ReplayGuard(opts.replayFile);
    const people = new People({
      store: opts.store,
      selfId: () => session.selfId,
      saved: opts.savedPeople ?? {},
      save: (people) => opts.saveSettings?.({ people }),
      ...(opts.loadPeople ? { load: opts.loadPeople } : {}),
      toast: (text, level) => session.toast(text, level),
    });
    const files = new RoomFiles({
      store: opts.store,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      shares: opts.shares,
      toast: (text, level) => session.toast(text, level),
      system: (text, level) => session.system(text, level),
      requestTimeoutMs: opts.requestTimeoutMs,
      downloadDir: opts.downloadDir,
      served: (from, share, p, upTo, total) => remote.files.served(from, share, p, upTo, total),
    });
    /** A turn as the sentinels look at it: whether you sent it from a screen, and the chats and worktrees whose news it brings (threads' results, or a started task's). */
    const turnOf = (requestId: string): SentinelTurn => {
      const news = taskNewsIn(opts.store.getState(), requestId);
      return { requestId, yours: (id) => session.host.isYours(id), brings: [...(threadsOf(session)?.resultsIn(requestId) ?? []), ...(news ? [news] : [])] };
    };
    const host = new AgentHost({
      store: opts.store,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      agent: () => session.backend,
      ...(opts.openPage ? { openPage: opts.openPage } : opts.open ? { openPage: async (url: string) => opts.open?.(url) } : {}),
      ...(opts.drawPreview ? { drawPreview: opts.drawPreview } : {}),
      runsAs: (channel, agent) => subscriptions.runsAs(channel, agent),
      // A local model is said by where it lives and its name ("Lucebox · Qwen3.8 Flash Next"), never as Claude.
      agentRef: (channel) => namedLocal((channel ? (sentinelOf(session)?.chats.agentIn(channel) ?? workspaces?.agentOf(channel, session.agentRef)) : undefined) ?? session.agentRef, local.choices()),
      // A room ask that names one of your agents (BLG-520): the ones your card lists, and whether each runs here.
      agents: () => opts.client.currentProfile.agents ?? [],
      runsAgent: (agent) => session.runsAgent(agent),
      backendFor: (runtime) => session.backendFor(runtime),
      shares: opts.shares,
      sharing,
      people,
      questions,
      workspaces,
      toast: (text, level) => session.toast(text, level),
      system: (text, level) => session.system(text, level),
      approvalTimeoutMs: () => session.approvalTimeoutMs,
      nobodyAt: (channel, what) => {
        const covering = coverHereOf(session)?.engine;
        if (!covering?.runsIn(channel)) return false;
        if (what !== undefined) covering.nobodyAllows(channel, what);
        return true;
      },
      ...(opts.movedGraceMs !== undefined ? { movedGraceMs: opts.movedGraceMs } : {}),
      refreshUsage: () => session.refreshUsage(),
      canEditIn: (peerId, channel) => invites.canEditIn(peerId, channel),
      // Claude's gh works on origin's repository, as Beluga does: a fork's own, not the original (yours win when set).
      envFor: (channel, dir) => {
        // A sentinel's own chat gets its project's variables, and it and its runs what the sentinel holds itself.
        const its = sentinelOf(session)?.varsIn(channel);
        const where = channel.startsWith('ws:') ? { workspaceId: channel.slice(3), dir } : its?.projectId ? { projectId: its.projectId } : { dir };
        const used = [...(its?.uses ?? [])].reverse().map((projectId) => env.envFor({ projectId }, { claude: true }));
        return { ...Object.assign({}, ...used), ...ghRepoEnv(dir), ...env.envFor(where, { claude: true }), ...its?.vars };
      },
      dotenvAccess: env.dotenvAccess,
      stopTests: (dir) => stopTestProcesses(dir),
      nameTask: (prompt, rule, project) => session.nameTask(prompt, rule, project),
      steps: new StepBook(opts.stepsDir),
      commandTimes: new CommandTimes(opts.commandTimesFile ? { file: opts.commandTimesFile } : {}),
      isGuest: (peerId) => invites.isRestricted(peerId),
      board: (channel, from, o) => boardOf(session)?.forRun(channel, from, o),
      // A run of a standby copy is that Sentinels' (a factory that covers for its members' computers).
      appTools: (app) => {
        // Its card is in its own chat, with its name on it.
        const ask: AskOwner = (title, detail, once, _card, signal) => {
          let full = false;
          return session.host.ask('tool', title, detail, undefined, app.channel, { once, call: true, asker: app.name, ...(signal ? { signal } : {}), onFull: () => (full = true) }).then((answer) => (full ? 'full' : answer));
        };
        return externalOf(session)?.insideTools({ id: app.id, name: app.name, may: app.may }, ask);
      },
      sentinel: (channel, from, member, requestId) => (coverHereOf(session)?.engine.runsIn(channel) ? coverHereOf(session)!.engine : sentinelOf(session))?.forRun(channel, from, member, turnOf(requestId)),
      sentinelRights: (channel, requestId) => sentinelOf(session)?.rightsOf(channel, turnOf(requestId)),
      shareFolders: () => ({
        myShares: () => session.myShares,
        shareFolder: (dir, writable, only, o) => session.shareFolder(dir, writable, only, o.sync ? { sync: true } : {}),
        unshareFolder: (name) => session.unshareFolder(name),
        people: () => {
          const st = opts.store.getState();
          return [...st.peers, ...st.network.friends].filter((p) => p.peerId !== session.selfId).map((p) => ({ peerId: p.peerId, name: p.name }));
        },
      }),
      sentinelChat: (channel, from) => sentinelOf(session)?.chatPlace(channel, from),
      sentinelPicks: {
        agentIn: (channel) => sentinelOf(session)?.chats.agentIn(channel),
        withCarry: (channel, message, requestId) => sentinelOf(session)?.chats.withCarry(channel, message, requestId) ?? message,
      },
      plans: (channel, from, chain) => (coverHereOf(session)?.engine.runsIn(channel) ? undefined : plansOf(session)?.forRun(channel, from, chain)),
      threads: (channel, acts, view, run) => threadsOf(session)?.forRun(channel, acts, view, run),
      runView: (channel, acts) => runViewOf(session, channel, acts),
      actsKept: actsKeptOf(session),
      factoryChats: factoryChatsThere(session),
      ...selfControlParts(session, workspaces),
      settleAfterRun: (channel, by) => needTriage(session).settleAfterRun(channel, by),
      appContext: (channel) => appContextsOf(session).take(channel),
      // "Your Mac"'s chats, and your own asks in friends' chats (BLG-207): both work in its folder.
      assistant: (channel, from) => assistantOf(session)?.forRun(channel, from) ?? assistantOf(session)?.forChat(channel, from),
      plainChatMac: (channel, from) => assistantOf(session)?.forPlainChat(channel, from),
      // Your "@claude" in a worktree a friend shared with you: your agent, here, reading theirs (core/shared-guest).
      guestRun: (channel, from) => {
        const ws = from === session.selfId ? sharing.sharedFor(channel) : undefined;
        return ws?.role === 'contribute' ? { place: guestPlace(belugaHome()), brief: sharedWorktreeBrief(ws, peerName(opts.store.getState(), ws.owner)) } : undefined;
      },
      phone: (scratchDir) => companionOf(session)?.control.toolsFor(scratchDir),
      callNotes: () => callNotesToolsOf(session),
      phoneUse: () => companionOf(session)?.control.useLevel() ?? 'off',
      setup: (channel) => workbench?.setupForRun(channel.slice(3)),
      externalRuns: (channel) => void (channel.startsWith('ws:') && workspaces?.manager.setElsewhere(channel.slice(3))),
      terminalDriving: (channel) => agentTerms?.driving(channel) ?? false,
      // An answer's pictures from this Mac reach the friends who read it (they saw only names before).
      shareImages: answerImages({
        selfId: () => session.selfId,
        readers: (channel) => (channel === 'room' ? opts.store.getState().peers.map((p) => p.peerId).filter((p) => p !== session.selfId) : sharing.recipients(channel)),
        roots: () => [...opts.store.getState().projects.map((p) => p.root), path.join(belugaHome(), 'workspaces'), ...opts.shares.configs.map((c) => c.root)],
        serve: (readers) => session.serveFolder(ATTACHMENT_SHARE, roomAttachmentsDir(), readers),
      }),
    });
    const terminals = opts.terminals;
    const agentTerms =
      workspaces && workbench && terminals && opts.workspaces
        ? new AgentTerminals({
            store: opts.store,
            find: (id) => opts.workspaces?.find(id),
            ensureLoaded: (id) => void workspaces?.ensureLoaded(id),
            launch: (channel, sink, prompt) => host.terminalLaunch(channel, sink, prompt),
            openProgram: (key, ws, program, size) => workbench?.openProgram(key, ws, program, size),
            closeTerminal: (key) => workbench?.closeTerminal(key),
            pty: (key) => terminals.get(key),
            agentOf: (id) => {
              const agent = workspaces?.agentIn(`ws:${id}`) ?? session.agentRef;
              return { runtime: agent.runtime, label: agent.label };
            },
            rememberSession: (id, sessionId, runtime) => opts.workspaces?.rememberSession(id, sessionId, runtime),
            self: () => ({ id: session.selfId, name: session.store.getState().self?.name ?? 'you' }),
            keepSteps: (steps) => host.keepTerminalSteps(steps),
            claudeConfigDir: claudeHome(),
            saving: () => opts.store.getState().powerSaving,
          })
        : undefined;
    // Big files on every path (BLG-1294): one list, one prompt (its own card), resumable.
    const transfers = new TransferRegistry({
      store: opts.store,
      dir: path.join(belugaHome(), 'transfers'),
      askUser: (info, title, detail, peer, conversation, signal) => host.askTransfer(info, title, detail, peer, conversation ?? 'room', signal),
      ended: (channel, text) => opts.store.dispatch({ type: 'system', channel, text, level: 'info' }),
    });
    const remote = new RemoteWork({
      store: opts.store,
      transfers,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      request: (to, b) => files.request(to, b),
      shares: opts.shares,
      controller: workspaces,
      sharing,
      approve: (title, detail, peer) => session.ask('request', title, detail, peer).then((a) => a !== 'no'),
      approveOrExpire: (title, detail, peer) => {
        let expired = false;
        return session.host.ask('request', title, detail, peer, 'room', { onExpired: () => (expired = true) }).then((a) => (a !== 'no' ? 'yes' : expired ? 'expired' : 'no'));
      },
      runOnBehalf: (from, channel, prompt) => session.runOnBehalf(from, channel, prompt),
      runFor: (from, channel, prompt, plan) => session.runFor(from, channel, prompt, plan),
      askAndWait: (prompt, channel, timeoutMs) => session.askAndWait(prompt, channel, timeoutMs),
      askOwnClaude: (prompt, channel) => session.askOwnClaude(prompt, channel),
      nameTask: (prompt, rule, project) => session.nameTask(prompt, rule, project),
      notify: (e) => notifier.notify(e),
      toast: (text, level) => session.toast(text, level),
      intend: (intent) => session.intend(intent),
      onWorktreeCreated: (ws) => workbench?.onWorktreeCreated(ws),
      downloadDir: opts.downloadDir,
    });
    const peerRun = new PeerRun({
      store: opts.store,
      selfId: () => session.selfId,
      send: (body, o) => session.send(body, o),
      shares: opts.shares,
      controller: workspaces,
      agentCwd: opts.agentCwd,
      approve: (title, detail, peer) => session.ask('request', title, detail, peer),
      ...(opts.runShell ? { runShell: opts.runShell } : {}),
    });
    const invites: ProjectInvites = new ProjectInvites({
      store: opts.store,
      selfId: () => session.selfId,
      sharing,
      people,
      room: opts.room?.guests,
      toast: (text, level) => session.toast(text, level),
      system: (text, level) => session.system(text, level),
      copy: (text, success) => session.copyText(text, success),
      startInvite: opts.startInvite,
    });
    const diff = new SharedDiff({ store: opts.store, shares: opts.shares, sharing, manager: opts.workspaces, send: (body, o) => session.send(body, o), request: (to, b) => files.request(to, b) });
    const shell = new GuestShell({
      store: opts.store,
      listFiles: (at) => files.listFiles(at),
      openLocation: (at) => files.openLocation(at),
      search: (at, mode, query) => diff.search(at, mode, query),
    });
  return { workspaces, notifier, workbench, questions, sharing, replay, people, files, host, remote, peerRun, invites, shell, diff, env, local, subscriptions, ...(agentTerms ? { agentTerms } : {}) };
}

/** How long a provider's CLI gets to sign out. */
const SIGN_OUT_MS = 30_000;

/** Whether a command ended well, with `env` over Beluga's. What it prints is neither shown nor kept. */
const runsWell = (command: readonly string[] | undefined, env: Readonly<Record<string, string>>): Promise<boolean> =>
  new Promise((resolve) => {
    if (!command) return resolve(false);
    execFile(command[0]!, command.slice(1), { windowsHide: true, env, timeout: SIGN_OUT_MS, shell: /\.(cmd|bat)$/i.test(command[0]!) }, (err) => resolve(!err));
  });

/** Beluga controls itself: your own agent merges, sets Full Autopilot, puts chats away and restores a chat it messages, as you do in the app. */
export function selfControlParts(session: Session, ctl: WorkspaceController | undefined): Pick<ConstructorParameters<typeof AgentHost>[0], 'selfControl' | 'restoreChat'> {
  if (!ctl) return {};
  return {
    selfControl: (channel, view) =>
      selfControlFor(channel, {
        state: () => view?.state() ?? session.store.getState(),
        whole: () => session.store.getState(),
        ...(view ? { mayNot: view.refuses } : {}),
        selfId: () => session.selfId,
        // Asked in the chat that ordered it, before anything happens (core/slack/endings.ts).
        merge: async (id, o) => (await ctl.askEndSummary(id, 'merge', channel), ctl.merge(id, o)),
        setAutopilot: (c, on) => session.setAutopilot(c, on),
        rename: (id, name) => ctl.renameByAgent(id, name),
        archive: async (id) => (await ctl.askEndSummary(id, 'archive', channel), ctl.archive(id)),
        restore: (id, failed) => ctl.restore(id, failed, { stay: true }),
        remove: async (id, told) => (await ctl.askEndSummary(id, 'delete', channel), ctl.remove(id, { told })),
        deleteLoss: (id) => ctl.deleteLoss(id),
        refuses: (method, id) => {
          const policy = memberPolicyOf(session);
          if (!policy) return undefined;
          // A factory holds several members' chats: the member whose message this run answers decides, by the app's own rule.
          const run = session.host.memberRun(channel);
          return run ? policy.refuses(run.member, method, [id]) : 'On a factory, only a turn that one member started can rename, archive, restore or delete chats.';
        },
      }),
    restoreChat: (id) => ctl.restoreForMessage(id),
  };
}
