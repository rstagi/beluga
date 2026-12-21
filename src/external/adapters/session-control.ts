import { chatTitleFrom } from '../../shared/attachment-links.js';
import { randomUUID } from 'node:crypto';
import { slugify } from '../../agent/namer.js';
import type { ExternalSendMode } from '../../core/agent-host.js';
import type { Session } from '../../core/session.js';
import type { LogItem } from '../../core/store.js';
import { externalRequester } from '../../core/trust.js';
import { ToolRefusal } from '../domain/decide.js';
import { STANDALONE_CHATS } from '../domain/grant.js';
import { needAllowedRuntime } from './runs.js';
import { chatBusy } from './session-reads.js';
import { foldedIn } from '../../shared/claude-notices.js';
import { runtimeStatuses } from '../../agent/runtime/registry.js';
import { subscribedModels } from '../../shared/subscriptions.js';
import type { AgentId, AgentPick, ChatControl, QuestionRef, RunReceipt, RunSnapshot } from '../ports/chat-control.js';

const WS_PREFIX = 'ws:';
const RUNS_KEPT = 1000;
const NOT_YOURS = 'The run in this chat is not one this agent asked for, so it cannot stop it.';
export const CLAUDE = 'claude';
const MODELS_SHOWN = 12;

interface ModelValue {
  readonly value: string;
}

/** The control port over a daemon's session. Each run goes as `ext:<grant id>`: its own grant and name. */
export function sessionControl(session: Session, opts: { readonly runCap?: (agentId: string) => number; readonly modelsOf?: (runtime: string) => Promise<readonly ModelValue[] | undefined>; readonly stateOf?: (runtime: string) => Promise<{ readonly state: string; readonly fix?: string } | undefined> } = {}): ChatControl {
  /** Which agent started each run, for the questions it may answer. */
  const runsBy = new Map<string, string>();
  /** Where each agent has worked since Beluga started: its first time in a project is worth telling you. */
  const usedProjects = new Set<string>();
  const channelOf = (chatId: string): string => `${WS_PREFIX}${chatId}`;
  // Claude's models come from Claude Code (the state's); another runtime lists its own.
  const modelsOf = opts.modelsOf ?? (async (runtime: string) => (runtime === CLAUDE ? session.store.getState().models : (await runtimeStatuses()).find((r) => r.id === runtime)?.models));
  const stateOf = opts.stateOf ?? (async (runtime: string) => (await runtimeStatuses()).find((r) => r.id === runtime));
  const checkPick = async (pick: AgentPick, runtime: string = session.agentRef.runtime, at: { readonly chatId?: string | undefined; readonly project?: string | undefined } = {}): Promise<void> => {
    if (!pick.model) return;
    const known = subscribedModels(session.store.getState(), at.chatId === undefined ? { project: at.project } : { channel: channelOf(at.chatId) }, runtime) ?? (await modelsOf(runtime)) ?? [];
    if (modelFits(pick.model, runtime, known)) return;
    // The empty value is the default: leaving model out picks it.
    throw new ToolRefusal('invalid_request', `${runtime} has no model "${pick.model}". Use one of: ${known.filter((m) => m.value).slice(0, MODELS_SHOWN).map((m) => m.value).join(', ')}, or leave model out for the default (beluga_capabilities lists them).`);
  };
  const checkReady = async (runtime: string): Promise<void> => {
    if (runtime === CLAUDE) return;
    const status = await stateOf(runtime);
    if (status && status.state !== 'ready') throw new ToolRefusal('invalid_request', `${runtime} is ${status.state === 'missing' ? 'not installed' : 'not signed in'} on this computer${status.fix ? `: ${status.fix}` : ''}. Pick a ready agent: beluga_capabilities lists them (ready: true).`);
  };
  const applyPick = (chatId: string, pick: AgentPick): void => {
    const manager = session.workspaces?.manager;
    if (pick.model) manager?.setModel(chatId, pick.model);
    if (pick.effort) manager?.setEffort(chatId, pick.effort === 'auto' ? null : pick.effort);
  };

  /** Runs being made now (a worktree or a task on its way), by agent: they count toward the cap before they run. */
  const starting = new Map<string, number>();
  /** Room for one more run: a message into a chat where its run goes already needs none. */
  const needRoom = (by: AgentId, channel?: string): void => {
    const cap = opts.runCap?.(by.id);
    if (cap === undefined) return;
    const running = session.host.externalRunChannels(externalRequester(by.id));
    if (channel && running.includes(channel)) return;
    const going = running.length + (starting.get(by.id) ?? 0);
    if (going >= cap) throw new ToolRefusal('rate_limited', `This agent has ${going} runs going or starting, and ${cap} runs at once is its limit. Nothing was made. Wait for one to end (beluga_chat_wait), then call again.`);
  };
  /** Holds a place under the cap while its run is made, so calls at once cannot pass it together. */
  const withRoom = async <T>(by: AgentId, make: () => Promise<T>): Promise<T> => {
    needRoom(by);
    if (session.host.takesNewRun?.() === false) throw new ToolRefusal('rate_limited', `Beluga runs as many agents as it may at once, and as many messages wait as it takes, so nothing was made. Wait for runs to end (beluga_chat_wait), then call again.`);
    starting.set(by.id, (starting.get(by.id) ?? 0) + 1);
    try {
      return await make();
    } finally {
      const left = (starting.get(by.id) ?? 1) - 1;
      if (left) starting.set(by.id, left);
      else starting.delete(by.id);
    }
  };

  /** Nothing is made or posted for a grant that has ended, card or no card. */
  const needLive = (by: AgentId): void => {
    if (session.host.externalLevel(externalRequester(by.id)) === 'blocked') throw new ToolRefusal('grant_gone', "This agent's grant has ended.");
  };

  /** fresh: a run whose place under the cap was held while it was made. */
  const deliver = (by: AgentId, chatId: string, message: string, mode: ExternalSendMode, pick: AgentPick = {}, fresh = false): RunReceipt => {
    needLive(by);
    const channel = channelOf(chatId);
    needAllowedRuntime(session.host.externalLevel(externalRequester(by.id)), session.workspaces?.agentIn(channel)?.runtime ?? session.agentRef.runtime);
    // A new run past the cap. A message into a chat where its run goes already starts none.
    if (!fresh) needRoom(by, channel);
    // Before anything is posted: a refused restart leaves no message behind.
    if (mode === 'restart' && !session.host.mayRestartExternal(externalRequester(by.id), channel)) throw new ToolRefusal('not_interruptible', NOT_YOURS);
    const runId = randomUUID();
    applyPick(chatId, pick);
    session.workspaces?.ensureLoaded(chatId);
    session.sendChat(message, false, channel, runId, mode === 'steer' && session.host.runningIn(channel), false, { id: by.id, name: by.name, creationSource: 'mcp' });
    const delivery = session.host.runExternal(externalRequester(by.id), channel, message, { requestId: runId, mode });
    // The owner's queue is shared, and full: a limit, not a failure.
    if (delivery === 'denied') throw new ToolRefusal('rate_limited', 'Beluga has as many messages waiting for a free run as it takes, so nothing was posted. Wait for runs to end (beluga_chat_wait), then call again.');
    if (delivery === 'not_interruptible') throw new ToolRefusal('not_interruptible', NOT_YOURS);
    runsBy.set(runId, by.id);
    if (runsBy.size > RUNS_KEPT) runsBy.delete(runsBy.keys().next().value!);
    return { runId, delivery };
  };

  const open = (): readonly QuestionRef[] =>
    session.store.getState().questions.flatMap((q) => (q.question.kind === 'question' && q.channel.startsWith(WS_PREFIX) ? [{
      id: q.qid,
      chatId: q.channel.slice(WS_PREFIX.length),
      runId: q.requestId,
      questions: q.question.questions.map((x) => ({ question: x.question, header: x.header, options: x.options.map((o) => o.label), multiSelect: x.multiSelect })),
    }] : []));

  // Its run: one it sent, or one Beluga runs for it (a merge's conflict solve after its merge_worktree), as its cards already say (B2-131).
  const asks = (q: QuestionRef, agentId: string): boolean => runsBy.get(q.runId) === agentId || session.host.externalRunChannels(externalRequester(agentId)).includes(channelOf(q.chatId));

  return {
    launch: async ({ by, projectId = STANDALONE_CHATS, message, strategy, baseRef, name, chatId, model, effort, runtime, pending }) => {
      const ctl = session.workspaces;
      if (!ctl) throw new Error('This Beluga has no projects.');
      needLive(by);
      if (strategy === 'existing_worktree' && !(chatId && ctl.manager.find(chatId))) throw new ToolRefusal('not_found', 'No such chat.');
      const pick = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
      // Before anything is made: a wrong model leaves no worktree behind.
      await (strategy === 'existing_worktree' && chatId ? checkPick(pick, ctl.agentIn(channelOf(chatId))?.runtime, { chatId }) : checkPick(pick, runtime, { project: projectId }));
      // A chat that exists is checked in deliver, on the runtime it has.
      if (strategy !== 'existing_worktree') needAllowedRuntime(session.host.externalLevel(externalRequester(by.id)), runtime ?? session.agentRef.runtime);
      if (!usedProjects.has(`${by.id} ${projectId}`)) {
        usedProjects.add(`${by.id} ${projectId}`);
        const project = session.store.getState().projects.find((p) => p.id === projectId);
        session.toast(projectId === STANDALONE_CHATS ? `${by.name} started a chat` : `${by.name} is working in ${project?.name ?? 'a project'} for the first time`, 'info');
      }
      if (runtime && !session.runsAgent({ runtime, label: runtime })) throw new Error('That agent does not run on this computer.');
      // Before anything is made: an agent that is not installed or signed in leaves no worktree or chat behind.
      if (runtime && strategy !== 'existing_worktree') await checkReady(runtime);
      const agent = runtime ? { runtime, label: runtime } : undefined;
      if (strategy === 'existing_worktree') return { chatId: chatId!, ...deliver(by, chatId!, message, 'auto', pick) };
      // Past the cap nothing is made: the place is held until the run is in.
      return withRoom(by, async () => {
        const made = strategy === 'root'
          ? await ctl.newChat(projectId, chatTitleFrom(message), undefined, { quiet: true, titleFrom: message })
          : await ctl.startWorktree(projectId, '', async () => 'worktree', { name: slugify(name ?? message), quiet: true, ...(baseRef ? { base: baseRef } : {}), ...(agent ? { agent } : {}), ...(pending !== undefined ? { pending } : {}) });
        const id = made?.id;
        if (!id) throw baseRef ? new ToolRefusal('invalid_request', `Beluga could not start a worktree from "${baseRef}". Use a branch of this project, or leave baseRef out to start from its current branch.`) : new Error('Beluga could not start this chat.');
        ctl.manager.setStartedBy(id, { id: by.id, name: by.name });
        if (agent && strategy === 'root') ctl.manager.setAgent(id, agent);
        // Shown now; the full scan waits on every worktree's status (minutes with many), so the launch does not wait for it.
        ctl.show();
        void ctl.refresh().catch(() => undefined);
        return { chatId: id, ...deliver(by, id, message, 'auto', pick, true) };
      });
    },
    withRoom,
    send: async ({ by, chatId, message, mode, model, effort, held }) => deliver(by, chatId, message, mode, { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }, held === true),
    run: (chatId, runId) => snapshot(session, channelOf(chatId), runId, session.workspaces?.landing?.(chatId) === true),
    interrupt: (by, chatId) => session.host.interruptExternal(externalRequester(by.id), channelOf(chatId)),
    rename: (chatId, name) => session.workspaces?.renameChat(chatId, name) ?? Promise.resolve(),
    startedBy: (chatId) => session.workspaces?.manager.find(chatId)?.startedByAgent?.id,
    questions: (agentId) => open().filter((q) => asks(q, agentId)),
    checkPick,
    checkReady,
    answerQuestion: (agentId, questionId, answers) => {
      const question = open().find((q) => q.id === questionId && asks(q, agentId));
      if (!question) return false;
      session.questions.answer(question.id, { kind: 'answers', answers: { ...answers } });
      return true;
    },
  };
}

function snapshot(session: Session, channel: string, runId?: string, landing = false): RunSnapshot {
  const state = session.store.getState();
  const runs = state.log.filter((l): l is Extract<LogItem, { type: 'agent' }> => l.type === 'agent' && l.channel === channel);
  const asked = runId ? runs.find((r) => r.requestId === runId) : runs.at(-1);
  // A message read mid-turn (B2-158) is part of the turn that read it: that turn's state and answer are its own.
  const run = asked && foldedIn(asked.status, asked.text) ? (runs.slice(0, runs.indexOf(asked)).reverse().find((r) => !foldedIn(r.status, r.text)) ?? asked) : asked;
  const own = run ? statusOf(run) : 'idle';
  // Work goes on for the chat after this run ended (a thread under it, a later turn, its files still going to the main folder).
  const stillBusy = own !== 'queued' && own !== 'running' && (landing || chatBusy(state, channel));
  // Asked about the chat, not one run: a chat with work going is running, never a value that reads as an end.
  const status = stillBusy && !runId ? 'running' : own;
  const final = status !== 'queued' && status !== 'running';
  const approval = final ? undefined : state.approvals.find((a) => a.channel === channel);
  return {
    ...(asked ? { runId: asked.requestId } : {}),
    status,
    ...(stillBusy ? { chatBusy: true } : {}),
    ...(run && final ? { text: run.text } : {}),
    hasPendingQuestion: !final && state.questions.some((q) => q.channel === channel && (!run || q.requestId === run.requestId)),
    ...(approval ? { pendingApproval: { id: approval.id, kind: approval.kind, ...(run ? { runId: run.requestId } : {}) } } : {}),
  };
}

/** A run's card in terms an agent can act on. The words come from the host's own reasons. */
function statusOf(run: Extract<LogItem, { type: 'agent' }>): RunSnapshot['status'] {
  switch (run.status) {
    case 'done':
      return 'completed';
    case 'denied':
      return 'failed';
    case 'interrupted':
      return 'interrupted';
    case 'error':
      if (/^Interrupted/.test(run.text)) return 'interrupted';
      return /^(Stopped by|Cancelled|Taken out)/.test(run.text) ? 'cancelled' : 'failed';
    case 'queued':
      return 'queued';
    default:
      return 'running';
  }
}

/**
 * A model the runtime lists. Claude Code also takes a full model id (claude-opus-5-5). A runtime that
 * lists none (Claude Code not asked yet) can't be checked: its own run says if the model is wrong, but
 * it still has to look like a model id, as it goes to the runtime.
 */
export function modelFits(model: string, runtime: string, known: readonly ModelValue[]): boolean {
  if (known.some((m) => m.value === model)) return true;
  if (!known.length) return /^[A-Za-z0-9._:[\]/-]+$/.test(model);
  return runtime === CLAUDE && /^claude-[a-z0-9.-]+(\[1m\])?$/.test(model);
}
