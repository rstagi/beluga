import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { answersHere } from '../layout/split/pane-context.js';
import { waitingNote } from '@beluga/core/friend-share-people.js';
import { type AppState, type View, channelOf, peerName } from '@beluga/core/store.js';
import { localDirKey } from '@beluga/core/local-key.js';
import { workspaceMentions } from '@beluga/core/mentions.js';
import { composeState, queueIn } from '@beluga/ui/compose.js';
import { isRunning } from '@beluga/ui/format.js';
import { caretAfter, localDirOf, mentionDir, openTarget, suggest, suggestAt, type Suggestion, typedMention } from '@beluga/ui/suggest.js';
import { type NewPick, worktreeMode } from '@beluga/ui/submit.js';
import { resolveChat } from '@beluga/core/chat-links/resolve.js';
import { chatChipOf, chatLinksToMentions, chatMentionsIn, isAddressableChannel, parseChatRef, withChatWords } from '@beluga/shared/chat-ref.js';
import { roomAgentTags } from '@beluga/shared/agent-tags.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { secretIn } from '@beluga/shared/secret-text.js';
import { steeredMessages } from '@beluga/shared/claude-notices.js';
import { fallbackFor, runtimeHas, runtimeHere } from '@beluga/shared/runtime-fallbacks.js';
import { type AgentRef, defaultAgentOf } from '@beluga/protocol.js';
import { Icon } from '../components/Icon.js';
import { HereMark } from '../machines/HereMark.js';
import { AskedStrip, useAskedPage } from '../machines/AskedBy.js';
import { RunsThereStrip } from '../machines/RunsThere.js';
import { Kbd, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { recipientLabel, recipientPrefix, toast, useApi, useApp, useBeluga, useUi, useMachine, useScopedKey } from '../lib/beluga.js';
import { makeAhead } from '../lib/make-ahead.js';
import { agentName, useAgentNameIn, useMyAgentName } from '../lib/agent-words.js';
import { sameDeep, sameFields } from '../lib/stable.js';
import { getPrefs, usePrefs } from '../lib/prefs.js';
import { sendsToTerminal } from '../lib/convo-mode.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { cmdReturn, returnName, thisComputer, upFirst, yourComputer } from '../lib/os-words.js';
import { type DraftPick, ModelPicker } from './ModelPicker.js';
import { effortIn, placeAgent } from '@beluga/shared/agent-picker.js';
import { localModelOf } from '@beluga/shared/agent-label.js';
import { AutopilotChip, useAutopilot } from './AutopilotChip.js';
import { BuildWithChip, useBuildWith } from './BuildWith.js';
import { ContextMeter } from './ContextMeter.js';
import { McpChip } from './McpChip.js';
import { boxChats, plainWords } from './chat-box.js';
import { taskByKey, taskKeysAsMentions } from '@beluga/shared/task-refs.js';
import { RunsOnLabel, RunsOnPicker, useRunsOn } from './RunsOn.js';
import { FactoryWatchStrip, useFactoryWatchOnly } from '../factory/item/WatchStrip.js';
import { useFactoryHere, useFactoryLocalModel, useFactoryPicked, useRunsWithHere } from '../factory/item/use-factory-item.js';
import { sendToComputer, useStartDeps } from '../machines/start-there.js';
import { EDIT_ANSWER_EVENT } from './QuestionGroup.js';
import { QueueTray } from './QueueTray.js';
import { BtwCard, askBtw } from './BtwCard.js';
import { expectClaude, launchFlight } from './flight.js';
import { lastMineIn } from './starting-model.js';
import { type WorktreeChoice, WorktreeDraft, baseOf, thenOpts } from './WorktreeDraft.js';
import { sendSteerNow, stopClaude } from '../lib/commands.js';
import { useAttachments } from './use-attachments.js';
import { useKeyPaste } from './KeyPasteCard.js';
import { forgetHeld, heldFor, targetOf } from './key-paste-model.js';
import { CommentCards } from './CommentCards.js';
import { StarterLine, forgetStarters, startersPicked } from './StarterLine.js';
import { useWaitingComments } from '../views/DiffComment.js';
import { takeComments, withComments } from '../views/diff-comments.js';
import { MentionHighlighter } from './MentionHighlighter.js';
import { useSuggestions } from './Suggestions.js';
import { useChatMentions, useMentionWorld, worktreeOf } from './Mention.js';
import { useSkills } from './use-skills.js';
import { BELUGA_COMMAND_NAMES } from './command-chip.js';
import { caretAfterDraw, useDraftChips } from './draft-chips.js';
import { useCaret } from './use-caret.js';
import { MentionedChats, MentionedTasks } from './MentionedTasks.js';
import { DictationStrip, MicButton } from './Dictation.js';
import { dictatingInto, useDictation, useDictationTarget } from '../lib/dictation.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { openSheet } from '../lib/sheets.js';
import { type ComposeMode, MODE_INFO, nextMode } from './compose-mode.js';
import { planWaits } from './plan-on-the-way.js';
import { isPlanHome, planForHome } from '@beluga/core/plans/model.js';
import { MaxFire } from './MaxFire.js';
import { effectsOn, fireVars } from './fire-look.js';
import { handleInvite } from '../lib/invite-command.js';
import { canSchedule, scheduleCommand } from './schedule-model.js';
import { useScheduleMode } from './schedule-mode.js';
import { usePlanBeside } from '../lib/panel.js';
import s from './composer.module.css';
import m from './max.module.css';
import d from './draft.module.css';
import { isShortcut } from '../lib/shortcuts.js';
import { shortcutKeys } from '../lib/shortcuts.js';
import { projectOfView } from '../tasks/use-tasks.js';
import { answerSend, answeringIn, sendAction, sendsUrgent, steerBlockNote } from './send-action.js';
import { useSteerBlock } from './use-steer.js';

import { scopedKey } from '../machines/pane-model.js';
import { useWorktreeSwitch } from '../machines/switch-on-send.js';
import { RunsOnSwitch } from './RunsOnSwitch.js';

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Whose unsent words the box holds: a chat's own channel; a new chat or a new worktree its
 * project's page (they all share the channel "draft", so each needs its own).
 */
const draftKeyOf = (view: View): string => (view.kind === 'draft' ? `new-chat:${view.projectId}` : view.kind === 'draft_worktree' ? `new-worktree:${view.projectId}` : channelOf(view));

/** What you left unsent in each chat and on each new chat or new worktree page (kept while the app runs, like the network's chats). */
const drafts = new Map<string, string>();
/**
 * Where you were typing when a box went while you wrote in it, by its key. The same chat's box can
 * be drawn again under you (a worktree's "Making…" page gives way to its conversation): the new box
 * takes your caret on, instead of starting at the first character.
 */
const carets = new Map<string, { readonly start: number; readonly end: number }>();
/** The branch and name picked on each project's new worktree page, kept with its words. */
const worktreeChoices = new Map<string, WorktreeChoice>();
/**
 * Advanced Planning picked (true) or left (false) where nothing was sent yet (no plan is made until
 * it is). A new worktree's page with no pick follows Settings (Start new work in).
 */
const tasksPicked = new Map<string, boolean>();
/** Sent in Advanced Planning, its plan not in the app yet (see plan-on-the-way). */
const plansComing = planWaits();
/** The model and effort picked on each new chat page, for that chat alone (a new worktree's go with its choice). */
const chatPicks = new Map<string, DraftPick>();
/** A new worktree's choice without its agent, model and effort (the picker sets those three as one). */
function withoutPick(choice: WorktreeChoice): WorktreeChoice {
  const { agent: _agent, model: _model, effort: _effort, ...rest } = choice;
  return rest;
}
/** Whose words are in the box now (the window keeps one box's words, `buffer`, for the chat on screen). */
let boxOf: string | undefined;

/** An agent as the chat names it: a local model by its picker row ("Lucebox · Qwen3.8 Flash Next"), else its name. */
function localRowName(state: Pick<AppState, 'runtimes'>, ref: AgentRef): string {
  const row = localModelOf(ref) ? state.runtimes.flatMap((r) => r.models ?? []).find((m) => m.value === ref.model) : undefined;
  return row?.label ?? agentName(ref);
}

/**
 * The words in the box, before you start typing: what it does here. `runs`: the agent that runs here
 * when the place says another (a factory's Runs With on a local model names that model).
 */
function placeholderOf(state: AppState, ui: { pending?: { kind: string; projectId: string; peerId?: string } }, runs?: string): string {
  const agent = runs ?? agentName(defaultAgentOf(state.self));
  const q = state.questions[0];
  if (q && q.channel === channelOf(state.view)) return q.question.kind === 'plan' ? 'Say what to change in the plan, or approve it above' : 'Type your own answer, or pick an option above';
  const p = ui.pending;
  if (p?.kind === 'peer_run') return `A command to run on ${peerName(state, p.peerId ?? '')}'s computer`;
  if (p?.kind === 'remote') return 'Describe the task for their agent';
  if (p?.kind === 'setup' || p?.kind === 'run') return `The project's ${p.kind} command (empty to clear it)`;
  if (p) return `Name for the new ${p.kind}${state.projects.find((x) => x.id === p.projectId)?.root ? ` in ${state.projects.find((x) => x.id === p.projectId)?.name}` : ''}`;
  const v = state.view;
  if (v.kind === 'draft') {
    // A chat in a project runs in its main folder: questions only.
    const project = state.projects.find((x) => x.id === v.projectId && x.root);
    return project ? `Ask about ${project.name}…` : `Ask ${agent} anything. Your first message starts the chat`;
  }
  if (v.kind === 'draft_worktree') return `What should ${agent} work on in the new worktree?`;
  if (v.kind === 'search') return 'Search every conversation';
  if (v.kind === 'assistant') return `Ask ${yourComputer()} anything`;
  if (v.kind === 'sentinel_chat') return 'Ask for a dashboard, a watcher or a pipeline: “chart my signups”, “tell me when my site is down”…';
  if (v.kind === 'workspace') {
    const ws = state.projects.flatMap((x) => x.workspaces).find((w) => w.id === v.id);
    if (ws?.turn && ws.turnAt !== 'holding') return 'Write to it: its agent reads this when it gets the main folder…';
    if (ws?.turn) return 'Ask for a change…';
    if (ws?.askOnly) return `Ask about ${state.projects.find((x) => x.root && x.workspaces.includes(ws))?.name ?? 'this project'}…`;
    // The worktree's own agent with its model (a Codex worktree says Codex, a local model its name), else yours.
    return `Tell ${runs ?? (ws ? localRowName(state, placeAgent(ws, defaultAgentOf(state.self))) : agent)} what to do in ${ws?.name ?? 'this workspace'}`;
  }
  if (v.kind === 'shared') {
    const w = state.shared.find((x) => x.id === v.id);
    const waiting = waitingNote(state, v.id);
    if (waiting) return waiting;
    return w?.role === 'view' ? `You're following ${w.name}` : `Message ${w?.name ?? 'the workspace'}`;
  }
  return state.peers.length <= 1 ? `Message your ${agent}` : 'Message the room';
}

/** Where what you say in a friend's worktree runs (BLG-260): on their Mac (as ever) or in your own copy. */
type RunOn = 'owner' | 'here';
const runOnChoice = new Map<string, RunOn>();

/** In a friend's worktree you have a copy of: "Runs on Ata's Mac" or "on This Mac", one click to switch. */
function RunOnChip({ wsId, ownerName, value, onChange }: { wsId: string; ownerName: string; value: RunOn; onChange: (v: RunOn) => void }) {
  const key = useScopedKey(wsId);
  const pick = (v: RunOn): void => {
    runOnChoice.set(key, v);
    onChange(v);
  };
  return (
    <ActionsDropdown
      align="start"
      items={[
        { label: `${ownerName}’s computer`, hint: 'Their agent, in their worktree', icon: 'people', checked: value === 'owner', onSelect: () => pick('owner') },
        { label: upFirst(thisComputer()), hint: 'Your agent, in your copy, on the same branch', mark: <HereMark size={13} />, checked: value === 'here', onSelect: () => pick('here') },
      ]}
    >
      <button type="button" className={cx(s.chip, value === 'here' && s.chipOn)} aria-label={`Runs on ${value === 'here' ? thisComputer() : `${ownerName}’s computer`}`}>
        {value === 'here' ? <HereMark size={12} /> : <Icon name="people" size={12} />}
        {value === 'here' ? upFirst(thisComputer()) : `${ownerName}’s computer`}
        <Icon name="chevronDown" size={9} />
      </button>
    </ActionsDropdown>
  );
}

/** The slices the same objects, and the box's state (worked out from them) the same. */
function sameComposer<T extends { readonly compose: object }>(a: T, b: T): boolean {
  const { compose: ca, ...ra } = a;
  const { compose: cb, ...rb } = b;
  return sameFields(ra, rb) && sameDeep(ca, cb);
}

/** Work another device asked for is watch-only here: its strip takes the box's place (machines/AskedBy.tsx, BLG-1342). */
export function Composer({ autoFocus = true }: { autoFocus?: boolean }) {
  const asked = useAskedPage();
  // Someone else's Claimed item on a factory (BLG-1529): watch-only, with Knock.
  const watchOnly = useFactoryWatchOnly();
  if (watchOnly) return <div className={s.wrap}><FactoryWatchStrip /></div>;
  return asked ? <div className={s.wrap}><AskedStrip id={asked.id} by={asked.by} /></div> : <ComposerBox autoFocus={autoFocus} />;
}

function ComposerBox({ autoFocus = true }: { autoFocus?: boolean }) {
  const { ui, client } = useBeluga();
  const api = useApi();
  const actions = useActions();
  const prefs = usePrefs();
  const buffer = useUi((u) => u.buffer);
  const pending = useUi((u) => u.pending);
  // On a factory whose Runs With is a local model: the box names that model, not Claude.
  const factoryModel = useFactoryLocalModel();
  const agent = useMyAgentName();
  // Only what the box reads (and what it works out from the rest), so it isn't drawn again for
  // events that change none of it. Worked out on each render too, so the words you type count.
  const state = useApp(
    (full) => ({
      view: full.view,
      log: full.log,
      selfId: full.selfId,
      self: full.self,
      peers: full.peers,
      planMode: full.planMode,
      plans: full.plans,
      projects: full.projects,
      prefs: full.prefs,
      shared: full.shared,
      sharedProjects: full.sharedProjects,
      friends: full.network.friends,
      dirCache: full.dirCache,
      compose: composeState(full, ui.get(), full.selfId, channelOf(full.view), full.view.kind === 'shared'),
      waiting: full.view.kind === 'shared' ? waitingNote(full, full.view.id) : undefined,
      project: projectOfView(full),
      placeholder: placeholderOf(full, pending ? { pending } : {}, factoryModel),
      answering: answeringIn(full.questions, channelOf(full.view)),
    }),
    sameComposer,
  );
  // Addressed to someone (a person's card › Message / Ask Claude): the chip says who; sending says it to them.
  const to = useUi((u) => u.to);
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const channel = channelOf(state.view);
  const agentHere = useAgentNameIn(channel);
  const draftKey = draftKeyOf(state.view);
  // The window's memories of this box (its words, Plan with Tasks, a new worktree's branch) are per computer (BLG-784).
  const machine = useMachine();
  const boxKey = scopedKey(machine, draftKey);
  const shared = state.view.kind === 'shared';
  const compose = state.compose;
  const queue = useMemo(() => queueIn(state, channel, state.selfId), [state.log, channel, state.selfId]);
  // Your newest steered message Claude hasn't read yet: ⇧⌥↩ sends it now (BLG-54).
  const unread = useMemo(() => [...steeredMessages(state.log.filter((l) => l.channel === channel)).waiting.values()].filter((x) => x.waiting === 'next_step').at(-1), [state.log, channel]);
  // Images pasted, dropped or named by their path wait as thumbnails above the text, with an
  // "[image N]" where they go; other pasted files as chips (see use-attachments). They wait with
  // the words, so a new chat or worktree page keeps its own too.
  // Comments on the changes waiting above the box (CommentCards): enough to send on their own.
  const commentsWaiting = useWaitingComments(draftKey).length > 0;
  // A chat's link pasted here becomes a chip. In a friend's worktree, one of yours can take a copy along (see send).
  // A task's key (a task card's copy button, BLG-1256) becomes its "@KEY" chip.
  const chipLinks = (text: string): string | undefined => {
    const tasks = taskKeysAsMentions(text, (k) => (mentionWorld.tasks ? taskByKey(k, mentionWorld.tasks)?.key : undefined));
    if (tasks) {
      const el = ref.current;
      const before = el ? el.value.slice(0, el.selectionStart) : '';
      return `${before && !/\s$/.test(before) ? ' ' : ''}${tasks} `;
    }
    const words = chatLinksToMentions(text, (r) => chatChipOf(resolveChat(client.store.getState(), r)).label);
    return words && boxChats(words);
  };
  const att = useAttachments({ channel: draftKey, box: ref, text: () => ui.get().buffer, setText: (buffer, cursor) => ui.patch({ buffer, cursor }), chipLinks });
  // A long paste waiting as a file (BLG-988) is enough to send on its own too.
  const ready = !!buffer.trim() || commentsWaiting || att.files.length > 0;
  // A plan or a question waiting above the box: what you type answers it (the turn is waiting on you, not working).
  const answering = state.answering;
  // During a turn, the preference selects the main action. The secondary action uses the other choice.
  const queueing = compose.busy && !answering && (compose.typing || !buffer.trim());
  // Plan First and agents that can't steer queue with either key (a plan message would stop the turn).
  const steerBlock = useSteerBlock(channel);
  const canSteer = !steerBlock;
  const mainAction = sendAction(prefs.sendDuringTurn, { busy: true, canSteer });
  const otherAction = sendAction(prefs.sendDuringTurn, { busy: true, canSteer, secondary: true });
  const actionTip = (action: string): string => action === 'steer'
    ? `Steer: ${agentHere} reads this at its next step, without stopping`
    : steerBlock === 'plan' ? `Queue: in Plan First, this waits for ${agentHere}'s current turn to finish`
    : steerBlock ? `Queue: ${agentHere} cannot steer. This waits for the current turn to finish` : `Queue: this waits for ${agentHere}'s current turn to finish`;
  const plan = state.planMode[channel] === true;
  // Full Autopilot (BLG-981): a stand-in agent answers what your agent asks here; picked from the mode menu.
  const autopilot = useAutopilot(channel);
  // Plan here, build with another agent (BLG-982): under Plan First and Plan with Tasks in the same menu.
  const buildWith = useBuildWith(channel);
  // Plan with Tasks: this conversation is a plan's home (milestones and tasks, approved onto the board).
  const homePlan = planForHome(state.plans, channel);
  // A finished plan doesn't hold the conversation: Advanced Planning there makes a new plan (as the daemon does).
  const livePlan = homePlan && homePlan.status !== 'done' ? homePlan : undefined;
  // Beside its Plan tab, the plan (and the way to its page) is already on screen.
  const planBeside = usePlanBeside();
  // Picked but nothing sent yet: only the box knows. The plan is made with the first message, so
  // until then the conversation stays an ordinary one everywhere else (sidebar, Overview, its page).
  // A new worktree's page is picked for by its project (new chats and worktrees all share "draft"):
  // its worktree starts as the plan's home.
  const newWorktree = state.view.kind === 'draft_worktree';
  // A new chat's page too: its first message starts the chat as the plan's home.
  const newChatProject = state.view.kind === 'draft' ? state.view.projectId : undefined;
  const tasksKey = newWorktree || newChatProject ? boxKey : scopedKey(machine, channel);
  const [, redraw] = useState(0);
  // In a chat with no project, with Chat plans on (its plan's tasks say where they run).
  const plansIn = (p: { readonly root?: string }): boolean => Boolean(p.root) || state.prefs.chatPlans;
  const canPlanTasks = state.plans.enabled && (newWorktree
    || (newChatProject !== undefined && state.projects.some((p) => p.id === newChatProject && plansIn(p)))
    || (channel.startsWith('ws:') && state.projects.some((p) => plansIn(p) && p.workspaces.some((w) => `ws:${w.id}` === channel && (p.root || !w.thread)))));
  // A new worktree's page starts as Settings says; a pick there is for that worktree alone.
  const armed = !livePlan && (tasksPicked.get(tasksKey) ?? ((newWorktree || newChatProject !== undefined) && canPlanTasks && state.prefs.startMode === 'tasks'));
  // Sent in Advanced Planning, its plan not here yet: the box stays in Advanced Planning (never Act for a moment).
  const planComing = !livePlan && plansComing.waiting(tasksKey);
  useEffect(() => {
    if (livePlan) plansComing.settle(tasksKey);
  }, [livePlan, tasksKey]);
  const arm = (on: boolean): void => {
    plansComing.settle(tasksKey);
    if (on === armed) return redraw((n) => n + 1);
    tasksPicked.set(tasksKey, on);
    redraw((n) => n + 1);
  };
  /** Sent: the pick is spent, and the next new worktree starts as Settings says again. */
  const disarm = (): void => {
    tasksPicked.delete(tasksKey);
    redraw((n) => n + 1);
  };
  // While it's being planned (once approved, the conversation is the plan's head and the box is as usual).
  const drafting = Boolean(homePlan && !homePlan.body);
  const tasksMode = drafting || armed || planComing;
  // A draft nobody has asked Claude for yet (nothing in it, nothing said): still just a mode you can leave.
  const untouched = drafting && !homePlan?.draft?.milestones.length && !state.log.some((l) => l.type === 'agent' && l.channel === channel);
  // A plan's own conversation (its head Claude plans and runs it here): no modes to pick, the plan is what it's for.
  const planHome = isPlanHome(state.plans, channel) && !untouched;
  const mode: ComposeMode = tasksMode ? 'tasks' : plan ? 'plan' : 'act';
  const setMode = (next: ComposeMode): void => {
    const leave = (): void => {
      if ((next === 'plan') !== plan) void api.session.setPlanMode(channel, next === 'plan');
    };
    arm(next === 'tasks' && !livePlan);
    // Leaving a draft plan: an empty one just goes; one with something in it is thrown away only if you say so.
    // (Plan mode waits for it to go: a plan's own conversation has none.)
    if (next !== 'tasks' && drafting && homePlan) {
      const discard = (): void => void api.plans.discard(homePlan.id).then(leave, (err: unknown) => toast(client, errorText(err), 'error'));
      if (!homePlan.draft?.milestones.length) return discard();
      openSheet({ kind: 'confirm', title: 'Throw away the draft plan?', message: 'Nothing of it is on the board. To keep it, approve it on its page instead.', confirm: 'Throw Away', destructive: true, run: discard });
      return;
    }
    leave();
  };
  // The box's effects (Settings › Fire & Confetti): on Max effort by default, or everywhere.
  // `burning` is the fire itself; without it, only the confetti and pixels fly.
  // This conversation's own effort: another chat's pick never sets this box alight.
  const effortHere = effortIn(state, channel);
  const effects = !shared && effectsOn(prefs.maxFire, effortHere);
  const burning = effects && prefs.maxFire.show !== 'off';
  // A friend's worktree you have a copy of (its project shared whole): you pick where it runs.
  const sharedWs = state.view.kind === 'shared' ? state.shared.find((w) => w.id === (state.view as { id: string }).id && w.via === 'mesh') : undefined;
  const copyOf = sharedWs ? state.sharedProjects.find((p) => p.owner === sharedWs.owner && p.id === sharedWs.projectId)?.copy : undefined;
  const canRunHere = Boolean(sharedWs && copyOf?.state === 'ready');
  const [runOnState, setRunOn] = useState<RunOn>('owner');
  const runOn: RunOn = canRunHere && sharedWs ? (runOnChoice.get(scopedKey(machine, sharedWs.id)) ?? runOnState) : 'owner';
  // Following along, or the owner's Mac can't hear you right now (offline, or an old Beluga): the box is locked,
  // unless what you say goes to your own Claude in your copy.
  const readOnly = state.view.kind === 'shared' && state.view.tab === 'chat' && runOn !== 'here' && (sharedWs?.role === 'view' || Boolean(state.waiting));
  // A new worktree: the branch it starts from and its name (empty: named from the task).
  const draftProject = state.view.kind === 'draft_worktree' ? state.view.projectId : undefined;
  // New work (a new chat or worktree): Runs on picks where it goes.
  const newWork = state.view.kind === 'draft_worktree' || state.view.kind === 'draft' ? { project: state.view.projectId === 'chats' ? undefined : state.view.projectId, folder: state.view.kind === 'draft' ? state.view.dir || undefined : undefined } : undefined;
  const startDeps = useStartDeps();
  // New work Runs on sends to a factory: its Runs With too (BLG-1544).
  const newRunsOn = useRunsOn(newWork?.project);
  const pickedFactory = useFactoryPicked(newWork ? newRunsOn.value : undefined);
  const runsWithHere = useRunsWithHere(pickedFactory);
  // On a factory (BLG-1589): the model selector picks the account too.
  const factoryHere = useFactoryHere() ?? pickedFactory;
  // Starter prompts (BLG-1510): a new chat's or worktree's first message carries its place's (a project's by name, or Chats').
  const starterPlace = newWork && !shared ? { project: newWork.project ? state.projects.find((p) => p.id === newWork.project && p.root)?.name : undefined } : undefined;
  /** The starter prompts left on in the box, by id; the box forgets its picks once they went. */
  const takeStarters = (): { starters?: string[] } => {
    if (!starterPlace) return {};
    const starters = startersPicked(boxKey, client.store.getState().prefs.starters, starterPlace);
    forgetStarters(boxKey);
    return { starters };
  };
  // A started worktree's Runs on (BLG-1413): a pick there moves it with your next message.
  const viewWsId = state.view.kind === 'workspace' ? state.view.id : undefined;
  const startedWs = useMemo(() => (viewWsId ? state.projects.flatMap((p) => p.workspaces).find((w) => w.id === viewWsId) : undefined), [state.projects, viewWsId]);
  const switching = useWorktreeSwitch(shared ? undefined : startedWs);
  const choiceKey = draftProject ? scopedKey(machine, draftProject) : undefined;
  const [worktree, setWorktreeState] = useState<WorktreeChoice>(() => (choiceKey && worktreeChoices.get(choiceKey)) || { name: '' });
  useEffect(() => setWorktreeState((choiceKey && worktreeChoices.get(choiceKey)) || { name: '' }), [choiceKey]);
  const setWorktree = (choice: WorktreeChoice): void => {
    if (choiceKey) worktreeChoices.set(choiceKey, choice);
    setWorktreeState(choice);
  };  // The model picker on a new chat's or worktree's page: what it picks is that one's alone, never Settings'.
  const [, repick] = useState(0);
  const chatPick = state.view.kind === 'draft' ? chatPicks.get(boxKey) : undefined;
  const draftPicker = draftProject
    ? { draft: { ...(worktree.agent ? { agent: worktree.agent } : {}), ...(worktree.model ? { model: worktree.model } : {}), ...(worktree.effort ? { effort: worktree.effort } : {}) }, onDraft: (p: DraftPick) => setWorktree({ ...withoutPick(worktree), ...p }), agents: true }
    : state.view.kind === 'draft'
      ? { ...(chatPick ? { draft: chatPick } : {}), onDraft: (p: DraftPick) => (chatPicks.set(boxKey, p), repick((n) => n + 1)), agents: true }
      : {};

  // A side question (/btw): "/btw " turns the box into one; it's answered in the card above, never in the chat.
  // Only where its agent has one (it forks the conversation's session: Claude's, OpenCode's; not Codex's).
  const btwHere = useApp((st) => runtimeHas(runtimeHere(st.projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === channel)?.agent, st.self), 'btw'));
  const canBtw = channel.startsWith('ws:') && !shared && btwHere;
  // A schedule for this chat (BLG-400, BLG-1023): '/schedule ' turns the box into one (schedule-mode.tsx).
  // Not in a Your Mac chat Beluga made for itself (a sentinel run's).
  const canScheduleHere = useApp((st) => canSchedule(channel, Boolean(shared), st.assistant.chats));
  const [asideIn, setAsideIn] = useState<string | undefined>(undefined);
  const aside = canBtw && asideIn === channel;
  const sched = useScheduleMode({ channel, can: canScheduleHere, words: () => ui.get().buffer, clear: () => ui.patch({ buffer: '', cursor: 0 }) });
  // Who builds a plan made here: only while planning, and only with someone else to pick (BLG-1023).
  const builds = channel.startsWith('ws:') && mode !== 'act' && !sched.on && buildWith.show;
  const btwOpen = useApp((st) => Boolean(st.btw?.[channel]));
  const canCreate = Boolean(buffer.trim() && !buffer.trim().startsWith('/')) || Boolean(worktree.name.trim()) || Boolean(worktree.task);

  // "@" typed in the middle of the words too: what's typed up to the caret.
  const caret = useCaret(buffer, ref);
  const typedTo = typeof caret === 'number' ? buffer.slice(0, caret) : buffer;
  // "@src/au" in a worktree: its folders and files (loaded as you type into a folder).
  const wsId = worktreeOf(channel);
  const atDir = wsId ? mentionDir(typedTo) : undefined;
  useEffect(() => {
    if (wsId && atDir !== undefined) void api.files.loadDir({ owner: state.selfId, share: shareNameOf(wsId), path: atDir });
  }, [wsId, atDir, state.selfId]);
  // "@BLG-24": a task on your board (not in a workspace someone shared with you: their Claude has its own).
  const mentionWorld = useMentionWorld(channel, { tasks: !shared, project: state.project });
  // "@login": a chat of yours, or one shared with you (in a friend's worktree too: a copy of yours can go along, see send).
  const chats = useChatMentions(channel, typedMention(typedTo) !== undefined);
  // "/fron…": Claude's skills and custom commands here, beside Beluga's commands.
  const skills = useSkills(channel, !shared && buffer.startsWith('/') && !buffer.includes(' '));
  // A picked "/name " shows as a chip (BLG-1187).
  const commandNames = useMemo(() => [...BELUGA_COMMAND_NAMES, ...skills.map((k) => k.name)], [skills]);
  // On Codex they're translated: each says what doesn't carry over (BLG-461).
  const skillsOn = useApp((st) => (fallbackFor(runtimeHere(st.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId)?.agent, st.self), 'skills') ? 'mapped' : 'native'));

  // Your agents (which run on this Mac), for the room's "@codex" (BLG-520).
  const runtimes = useApp((st) => st.runtimes);
  // In a friend's worktree, "@claude" is yours (reading theirs from here, or in your copy) and "@claude:<them>" theirs.
  const sharedOwner = shared ? state.shared.find((w) => w.id === (state.view as { id: string }).id)?.owner : undefined;
  const ownerName = sharedOwner ? peerName({ ...state, network: { friends: state.friends } }, sharedOwner) : undefined;
  const claudeHere = !ownerName
    ? undefined
    : runOn === 'here'
      ? { hint: 'ask your agent, in your copy' }
      : { hint: `ask your agent: it reads ${ownerName}’s worktree from here`, owner: { name: ownerName, hint: `ask ${ownerName}’s agent, in their worktree` } };
  // Suggestions as you type: commands, people and Claudes, workspaces, folders, tasks.
  // An API key pasted here (BLG-965): a card offers to keep it in Beluga, the message saying $NAME instead.
  const newChatIn = state.view.kind === 'draft' ? state.projects.find((p) => p.id === (state.view as { projectId: string }).projectId) : undefined;
  const keyTarget = targetOf(channel, {
    ...(draftProject ? { draftProject } : {}),
    ...(state.view.kind === 'draft' ? { newChatProject: { id: state.view.projectId, name: newChatIn?.name ?? 'the project', root: newChatIn?.root ?? '' } } : {}),
    worktree: state.projects.some((p) => p.workspaces.some((w) => `ws:${w.id}` === channel && w.kind === 'worktree')),
  });
  // `resend`: Send pressed while a paste was still being looked at, and it held no key.
  const resendRef = useRef<() => void>(() => undefined);
  // The latest Send, for one held while a long paste was kept as a file (see att.whenSaved).
  const sendLatest = useRef<(secondary?: boolean, copied?: boolean) => void>(() => undefined);
  // The box's words set as typing would (set() comes further down).
  const setRef = useRef<(text: string) => void>(() => undefined);
  const keys = useKeyPaste({ target: shared ? undefined : keyTarget, box: boxKey, agent: agentHere, text: () => ui.get().buffer, setText: (t) => setRef.current(t), input: ref, resend: () => resendRef.current(), inputClass: s.input ?? '' });
  const suggestions: Suggestion[] = useMemo(
    () =>
      !buffer
        ? []
        : suggestAt(buffer, caret, (head) => suggest(head, {
            peers: state.peers,
            selfId: state.selfId,
            dirCache: state.dirCache,
            listLocalDirs: (dir) => state.dirCache[localDirKey(dir)] ?? [],
            workspaces: state.view.kind === 'room' ? workspaceMentions(state.projects) : [],
            // In the room: each agent by name, with its mark ("@codex", "@bob:codex", BLG-520).
            ...(state.view.kind === 'room' ? { agentTags: roomAgentTags(state.peers, state.selfId, runtimes) } : {}),
            friends: state.friends,
            projects: state.projects.filter((p) => p.root),
            ...(wsId ? { entries: (dir: string) => state.dirCache[`${state.selfId}:${shareNameOf(wsId)}/${dir}`] } : {}),
            ...(mentionWorld.tasks ? { tasks: mentionWorld.tasks } : {}),
            chats,
            skills,
            skillsOn,
            ...(canBtw && canScheduleHere ? {} : { without: [...(canBtw ? [] : ['btw']), ...(canScheduleHere ? [] : ['schedule'])] }),
            ...(claudeHere ? { claudeHere } : {}),
            // This chat's keys first (BLG-965): "@" puts `$NAME` in the words, a chip.
            ...(keys.chatKeys.length ? { keys: keys.chatKeys } : {}),
          })),
    [keys.chatKeys, buffer, caret, state.peers, state.selfId, state.dirCache, state.view.kind, state.projects, state.friends, wsId, mentionWorld.tasks, chats, skills, skillsOn, canBtw, canScheduleHere, runtimes, claudeHere?.hint],
  );
  const sug = useSuggestions(suggestions, buffer, (picked) => accept(picked));

  // Folders to suggest for "/project add …", and shared files for "/open …".
  const localDir = localDirOf(buffer);
  useEffect(() => {
    if (localDir !== undefined) void api.local.listDirs(localDir);
  }, [localDir]);
  const target = openTarget(buffer, state.peers);
  const targetKey = target ? `${target.owner}:${target.share}/${target.path}` : '';
  useEffect(() => {
    if (target) void api.files.loadDir(target);
  }, [targetKey]);

  // Grow with what you write, up to a dozen lines.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 12 * 20 + 16)}px`;
  }, [buffer]);
  // Each chat keeps its own unsent words: going to another puts its words in the box, never these.
  useLayoutEffect(() => {
    if (boxOf !== undefined && boxOf !== boxKey) {
      const text = drafts.get(boxKey) ?? '';
      ui.patch({ buffer: text, cursor: text.length, historyIndex: -1 });
      sug.reset();
    }
    boxOf = boxKey;
  }, [boxKey]);
  // A chat's row dropped here: its chip at the cursor. It waits in the words: it never sends.
  useDraftChips(draftKey, (words) => {
    const text = ui.get().buffer;
    const at = ref.current?.value === text ? ref.current.selectionStart : text.length;
    const next = withChatWords(text, at, boxChats(words));
    ui.patch({ buffer: next.text, cursor: next.caret });
    caretAfterDraw(ref, next.caret);
  });
  useEffect(() => {
    const text = ui.get().buffer;
    if (text) drafts.set(boxKey, text);
    else drafts.delete(boxKey);
  }, [boxKey, buffer]);
  useEffect(() => {
    // Chats side by side: only the focused one's box takes the keyboard (layout/split/pane-context.ts).
    const focus = (): void => {
      if (answersHere(ref.current)) ref.current?.focus();
    };
    document.addEventListener('beluga:focus-composer', focus);
    return () => document.removeEventListener('beluga:focus-composer', focus);
  }, []);
  // A box drawn again while you typed in it (a PR's worktree made under you) keeps your caret and focus.
  const keyNow = useRef(boxKey);
  keyNow.current = boxKey;
  useLayoutEffect(() => {
    const el = ref.current;
    const was = carets.get(keyNow.current);
    carets.delete(keyNow.current);
    if (el && was && was.end <= el.value.length) {
      el.focus();
      el.setSelectionRange(was.start, was.end);
    }
    return () => {
      if (el && document.activeElement === el) carets.set(keyNow.current, { start: el.selectionStart, end: el.selectionEnd });
    };
  }, []);
  // Chats side by side: only a chat new to the focused pane takes the keyboard, never one just
  // focused by a click (that click may be selecting words in it) nor one beside it.
  const shownView = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = JSON.stringify(state.view);
    const again = shownView.current === key;
    shownView.current = key;
    if (!autoFocus || !answersHere(ref.current)) return;
    if (again && ref.current?.closest('[data-chat-pane]')) return;
    ref.current?.focus();
  }, [state.view, autoFocus]);

  /** The message you were just warned holds a secret. */
  const secretWarned = useRef<string | undefined>(undefined);
  const set = (raw: string): void => {
    const btw = canBtw && !aside ? /^\/btw\s+/.exec(raw) : null;
    if (btw) setAsideIn(channel);
    // "/schedule " turns the box into a schedule (BLG-1023): the rest is the message it sends.
    const later = !btw && canScheduleHere && !sched.on ? /^\/schedule\s+/.exec(raw) : null;
    if (later) sched.enter();
    const cut = btw ?? later;
    const text = cut ? raw.slice(cut[0].length) : raw;
    ui.patch({ buffer: text, cursor: text.length });
    sug.reset();
  };
  setRef.current = set;
  /** The first message of a new worktree starts it (on the chosen branch, with the chosen name). */
  const createWorktree = (projectId: string, text: string): void => {
    if (worktree.task) return startOnTask(projectId, worktree.task, text);
    const name = worktree.name.trim();
    // Seen as its terminal (Settings › Terminal): the terminal opens on this message (BLG-553).
    const terminal = Boolean(text.trim()) && sendsToTerminal(client.store.getState(), getPrefs(), 'draft', worktree.agent?.runtime);
    // Started in the mode the picker shows (Act, Plan First or Plan with Tasks).
    const mode = worktreeMode({ terminal, plan: client.store.getState().planMode.draft === true, tasks: armed });
    // Straight to main (BLG-973): picked here, else as last time in this project.
    const land = thenOpts(worktree.land, client.store.getState().projects.find((p) => p.id === projectId));
    // Based on: picked here, else as last time in this project (BLG-1034).
    const base = baseOf(worktree, projectId);
    // Its own model and effort, picked on its page (unset: Settings').
    const own = { ...(worktree.model ? { model: worktree.model } : {}), ...(worktree.effort ? { effort: worktree.effort } : {}), ...runsWithHere() };
    // Instant or full copy (BLG-1051): only when picked here; else the project's setting, on whichever computer makes it.
    const opts = { ...(base ? { base } : {}), ...(name ? { name } : {}), ...(worktree.agent ? { agent: worktree.agent } : {}), ...own, ...mode, ...land, ...(worktree.copy ? { copy: worktree.copy } : {}) };
    // Runs on one of your computers (BLG-788): made there, in the same project, and opened at once.
    // Held (the computer Runs on names can't take it now): nothing starts, the words stay in the box.
    const sent = sendToComputer(startDeps, projectId, worktree.agent?.runtime, { kind: 'worktree', text, opts });
    if (sent === 'held') return keepWords(text);
    // Its words left the box when it was sent; its branch and name go with them.
    worktreeChoices.delete(scopedKey(machine, projectId));
    setWorktreeState({ name: '' });
    disarm();
    if (sent === 'sent') return;
    // Its row and "Making…" page show at once (BLG-942), whatever the daemon is busy with; a failure takes them away again.
    // The draft's words went with it: forgotten now, as the page changes in this same moment (no render in between to do it).
    drafts.delete(boxKey);
    const ahead = makeAhead(client, projectId, name || text || 'worktree', { ...(base ? { base } : {}), ...(worktree.agent ? { agent: worktree.agent } : {}), asked: text });
    // Started in Advanced Planning: its page shows that from the start, before the daemon has made its plan.
    const comingKey = ahead && mode.tasks ? scopedKey(machine, `ws:${ahead.id}`) : undefined;
    if (comingKey) plansComing.expect(comingKey);
    // Keys pasted into this message and kept (BLG-965) are the worktree's own before it starts (held until it's made).
    const vars = heldFor(boxKey, text);
    void api.workspaces.startWorktree(projectId, text, { ...takeStarters(), ...(base ? { base } : {}), ...(name ? { name } : {}), ...(worktree.agent ? { agent: worktree.agent } : {}), ...own, ...mode, ...land, ...(worktree.copy ? { copy: worktree.copy } : {}), ...(ahead ? { id: ahead.id } : {}), ...(vars.length ? { vars } : {}) }).then(() => forgetHeld(boxKey), (err: unknown) => {
      if (comingKey) plansComing.settle(comingKey);
      ahead?.drop();
      keepWords(text);
      toast(client, `Couldn't create the worktree: ${errorText(err)}`, 'error');
    });
  };
  /**
   * A board task picked in the Name field: the board starts it (a worktree named after it, linked
   * to it, In Progress) and its agent gets the brief, with the words in the box after it.
   */
  const startOnTask = (projectId: string, task: string, text: string): void => {
    const st = client.store.getState();
    const planning = armed ? { mode: 'tasks' as const } : st.planMode.draft === true ? { mode: 'plan' as const } : {};
    const base = baseOf(worktree, projectId);
    worktreeChoices.delete(scopedKey(machine, projectId));
    setWorktreeState({ name: '' });
    disarm();
    drafts.delete(boxKey);
    void api.board.start(task, { claude: true, ...takeStarters(), ...(base ? { base } : {}), ...(worktree.agent ? { agent: worktree.agent } : {}), ...planning, ...(text.trim() ? { note: text } : {}) }).catch((err: unknown) => {
      keepWords(text);
      setWorktree({ ...worktree, task });
      toast(client, `Couldn't start ${task}: ${errorText(err)}`, 'error');
    });
  };
  /** Held for a computer that can't take it now: the words go back in the box, nothing was sent. */
  const keepWords = (text: string): void => {
    if (!ui.get().buffer) ui.patch({ buffer: text, cursor: text.length });
  };
  const deliver = (text: string, urgent: boolean): void => {
    if (readOnly) return;
    if (runOn === 'here' && sharedWs && !text.startsWith('/')) {
      set('');
      void api.sharing.runHere(sharedWs.owner, sharedWs.id, text).catch((err: unknown) => toast(client, `Couldn’t start it here: ${errorText(err)}`, 'error'));
      return;
    }
    // /invite adds a friend, or adds friends to what's on screen (BLG-203): done here, where the view is known.
    if (handleInvite(client, ui, text)) return;
    const scheduled = canScheduleHere ? scheduleCommand(text) : undefined;
    if (scheduled !== undefined) return scheduleWith(scheduled);
    if (draftProject && !text.startsWith('/')) return createWorktree(draftProject, text);
    // Runs on picked another computer: it moves there first, and this message goes to its agent there.
    if (switching && !text.startsWith('/') && switching.send(text, keepWords)) return;
    // A new chat (in a project, outside one, or in a folder), Runs on one of your computers (BLG-788,
    // BLG-841): started there; held, never here instead, when the computer named can't take it.
    const v = client.store.getState().view;
    let pick: NewPick | undefined;
    if (v.kind === 'draft' && !text.startsWith('/')) {
      // Its agent, model and effort were this chat's alone (#686): the next new chat starts as Settings says.
      // On another computer (Runs on), they and the Plan mode go along: it starts there as it would here.
      const own = chatPicks.get(boxKey) ?? {};
      const picked: NewPick = { ...(own.agent ? { agent: own.agent } : {}), ...(own.model ? { model: own.model } : {}), ...(own.effort ? { effort: own.effort } : {}), ...runsWithHere() };
      const plan = client.store.getState().planMode.draft === true;
      // Advanced Planning: the chat starts as the plan's home (a computer on an older Beluga plans first instead).
      const tasks = armed && canPlanTasks;
      const sent = sendToComputer(startDeps, v.projectId, own.agent?.runtime, { kind: 'chat', text, pick: { ...picked, ...(plan || tasks ? { plan: true } : {}), ...(tasks ? { tasks } : {}) } }, v.dir || undefined);
      if (sent === 'held') return keepWords(text);
      chatPicks.delete(boxKey);
      if (tasks) disarm();
      if (sent === 'sent') return;
      // Here: with the starter prompts left on in the box (another computer sends its own).
      pick = { ...picked, ...takeStarters(), ...(tasks ? { tasks } : {}) };
    }
    if (to && !text.startsWith('/')) {
      ui.patch({ to: undefined });
      return actions.submit(`${recipientPrefix(to)}${text}`, urgent, pick);
    }
    // Plan with Tasks, first message: the plan is made now, and this is what Claude plans from.
    if (armed && v.kind !== 'draft' && !text.startsWith('/')) {
      // The picker stays on Advanced Planning while the plan is made and reaches the app.
      plansComing.expect(tasksKey);
      api.plans.here(channel).then(
        () => (disarm(), actions.submit(text, urgent, pick)),
        (err: unknown) => {
          plansComing.settle(tasksKey);
          redraw((n) => n + 1);
          if (!ui.get().buffer) ui.patch({ buffer: text, cursor: text.length });
          toast(client, errorText(err), 'error');
        },
      );
      return;
    }
    actions.submit(text, urgent, pick);
  };
  /** Chats of yours that the words name, when this chat is another person's and goes to their agent. */
  const ownChatsNamed = (typed: string): Array<{ readonly ref: string; readonly title: string }> => {
    if (state.view.kind !== 'shared' || runOn === 'here' || typed.startsWith('/')) return [];
    const now = client.store.getState();
    const mine = chatMentionsIn(typed).flatMap((m) => {
      const ref = parseChatRef(m.ref);
      const chat = ref && ref.owner === now.selfId ? resolveChat(now, ref) : undefined;
      return chat && chat.state !== 'removed' ? [{ ref: m.ref, title: chat.title ?? m.title }] : [];
    });
    return mine.filter((c, i) => mine.findIndex((x) => x.ref === c.ref) === i);
  };
  const shareCopyPerson = state.view.kind === 'shared' ? peerName(state, state.view.owner) : '';
  /** Share Copy: each copy is made now and waits as a file, then goes with the message. False when one couldn't be made. */
  const shareCopies = async (ours: ReadonlyArray<{ readonly ref: string; readonly title: string }>): Promise<boolean> => {
    try {
      for (const c of ours) {
        const copy = await api.chats.snapshot(c.ref);
        if (!copy) throw new Error(`“${c.title}” is not a chat of yours`);
        att.addCopy(copy);
      }
      return true;
    } catch (err) {
      toast(client, `Couldn’t make the copy: ${errorText(err)}`, 'error');
      return false;
    }
  };
  /** `copied`: you answered the copy question for these words already. */
  const send = (secondary = false, copied = false): void => {
    const urgent = sendsUrgent(prefs.sendDuringTurn, { busy: queueing, canSteer, secondary });
    // A key card is asking: Send keeps the keys first (the message then says $NAME), never sends a key by accident.
    if (keys.asking) return keys.keep();
    // A long paste still being kept as a file (BLG-988): it's waited for (moments), then this Send goes.
    if (att.whenSaved(() => sendLatest.current(secondary, copied))) return;
    const typed = buffer.trim();
    if (sched.on) {
      if (!typed) return;
      // Made: the words leave the box (the mode ends with them). Refused: they stay, the toast says why.
      void sched.schedule(plainWords(typed, client.store.getState())).then((made) => {
        if (made) ui.patch({ buffer: '', cursor: 0, history: [...ui.get().history, `/schedule ${typed}`].slice(-200), historyIndex: -1 });
      });
      return;
    }
    if (aside) {
      if (!typed) return;
      askBtw(client, api, channel, plainWords(typed, client.store.getState()));
      setAsideIn(undefined);
      ui.patch({ buffer: '', cursor: 0, history: [...ui.get().history, `/btw ${typed}`].slice(-200), historyIndex: -1 });
      return;
    }
    // A password on its way to the whole room: stop once and say where it belongs (sending again sends it).
    const secret = state.view.kind === 'room' && !typed.startsWith('/') ? secretIn(typed) : undefined;
    if (secret && secretWarned.current !== typed) {
      secretWarned.current = typed;
      toast(client, `That looks like ${secret}, and everyone in the room would see it. Put it in Settings › Environment instead: your ${agent} uses it from there. Send again to share it anyway.`, 'warn');
      return;
    }
    secretWarned.current = undefined;
    // Chats of yours named in a chat another person owns: their agent can't read them, so you say if a copy goes (BLG-152).
    const ours = copied ? [] : ownChatsNamed(plainWords(typed, client.store.getState()));
    if (ours.length) {
      openSheet({ kind: 'share_copy', titles: ours.map((c) => c.title), person: shareCopyPerson, share: () => void shareCopies(ours).then((ok) => ok && send(secondary, true)), without: () => send(secondary, true) });
      return;
    }
    // Images stay where you referenced them in the words; any you took the reference out of go after them.
    const { text: words, images, shown, putBack: putFilesBack } = att.take(typed);
    // Comments on the changes waiting above the box go after the words (views/diff-comments.ts).
    const notes = typed.startsWith('/') ? undefined : takeComments(draftKey);
    const text = withComments(words, notes?.comments ?? []);
    const putBack = (): void => {
      putFilesBack();
      notes?.putBack();
    };
    if (!text && !(draftProject && (worktree.name.trim() || worktree.task))) {
      if (draftProject) toast(client, 'Describe the task, or give the worktree a name', 'info');
      return;
    }
    if (!text && draftProject) return createWorktree(draftProject, '');
    // The words fly from the box into the chat (or into the queue while Claude works): see flight.ts.
    if (typed && !typed.startsWith('/') && !draftProject && !pending) {
      const live = state.log.some((l) => l.type === 'agent' && l.channel === channel && isRunning(l.status));
      launchFlight({ channel, target: queueing && compose.typing && !urgent ? 'queue' : 'chat', text: typed, from: ref.current, live });
      // Steering joins the turn Claude is on (no new card to wait for).
      if (compose.typing && !compose.busy) {
        const here = state.log.filter((l) => l.channel === channel);
        expectClaude(channel, here.filter((l) => l.type === 'agent').length, lastMineIn(here, state.selfId));
      }
    }
    ui.patch({ buffer: '', cursor: 0, history: [...ui.get().history, typed].slice(-200), historyIndex: -1 });
    // Image chips become links to the images (Beluga keeps them) before the message goes.
    if (text.includes('[image ') && !text.startsWith('/')) {
      // An image still being saved is waited for (it showed in the box at once).
      att
        .saved(images)
        .then((real) => api.attachments.expand(text, channel, [...real], [...shown]))
        .then(
        (expanded) => deliver(expanded, urgent),
        (err: unknown) => {
          // Put the message and its images back so nothing is lost.
          if (!ui.get().buffer) ui.patch({ buffer: typed, cursor: typed.length });
          putBack();
          toast(client, `Couldn't send the images: ${errorText(err)}`, 'error');
        },
      );
      return;
    }
    deliver(text, urgent);
  };
  // The latest Send, for one held while a paste was looked at (see useKeyPaste).
  resendRef.current = () => send(false);
  sendLatest.current = send;
  // Speaking instead of typing (Settings › Voice): the words come here when this is the box you're in; Send right away sends them as ↩ would.
  useDictationTarget(ref, () => send(false), draftKey);
  const dictation = useDictation();
  const talking = dictation.kind !== 'off' && dictatingInto(ref.current);
  /** A queued message pulled back to edit: into the box, ahead of anything already there. */
  const editQueued = async (sent: string): Promise<void> => {
    // Its images wait above the box again, each an "[image N]" in the words (not the link it went as).
    const prompt = await att.restore(sent);
    const toClaude = channel === 'room' && state.peers.length > 1 && !prompt.startsWith('@') ? `@claude ${prompt}` : prompt;
    const current = ui.get().buffer.trim();
    set(current ? `${toClaude}\n${current}` : toClaude);
    ref.current?.focus();
  };
  const editAnswer = useRef(editQueued);
  editAnswer.current = editQueued;
  useEffect(() => {
    const edit = (e: Event): void => void editAnswer.current((e as CustomEvent<string>).detail);
    document.addEventListener(EDIT_ANSWER_EVENT, edit);
    return () => document.removeEventListener(EDIT_ANSWER_EVENT, edit);
  }, []);
  const sendKeys = prefs.sendWith === 'enter' ? '↩' : chordLabel('Cmd+Enter');
  /** The box as a schedule, with these words in it (what came after a sent '/schedule'). */
  function scheduleWith(words: string): void {
    sched.enter();
    ui.patch({ buffer: words, cursor: words.length });
  }
  function accept(picked: Suggestion): void {
    if (picked.enter === 'submit') {
      ui.patch({ buffer: '', cursor: 0 });
      // A friend picked for "/invite": handled here like a typed one (BLG-340), not by the daemon.
      if (handleInvite(client, ui, picked.value)) return;
      const scheduled = canScheduleHere ? scheduleCommand(picked.value) : undefined;
      if (scheduled !== undefined) return scheduleWith(scheduled);
      actions.submit(picked.value);
      return;
    }
    if (picked.kind === 'key') keys.pop(picked.label.replace(/^\$/, ''));
    // A chat picked: its mention written short, a chip with its title.
    const written = picked.kind === 'chat' ? boxChats(picked.value) : picked.value;
    set(written);
    // Picked in the middle of the words: the caret right after it, the rest as it was.
    if (picked.caret !== undefined) caretAfterDraw(ref, caretAfter(picked, written));
  }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter while an input method is composing (Japanese, Chinese…) picks the characters.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (keys.onKey(e)) return;
    // Shift-Tab switches between acting and planning first, as in Claude Code (not focus).
    if (isShortcut('composer-mode', e) && !shared && !planHome) {
      e.preventDefault();
      setMode(nextMode(mode));
      return;
    }
    const modKey = e.metaKey || e.ctrlKey;
    if (sug.onKeyDown(e)) return;
    if (att.onRefKey(e)) return;
    // A message that starts with a time: Tab makes it a schedule, esc hides the offer (BLG-1376).
    if (e.key === 'Tab' && !e.shiftKey && !modKey && !aside && !pending && sched.take()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && !aside && !pending && sched.decline()) return;
    // Backspace in an empty side question: back to an ordinary message.
    if (aside && e.key === 'Backspace' && !buffer) {
      e.preventDefault();
      setAsideIn(undefined);
      return;
    }
    // The same for a schedule.
    if (sched.on && e.key === 'Backspace' && !buffer) {
      e.preventDefault();
      sched.leave();
      return;
    }
    if (e.key === 'Escape') {
      // A schedule: esc gives back the time words that are its When, or with none, leaves it.
      if (sched.on) sched.escape();
      else if (aside) setAsideIn(undefined);
      else if (pending) ui.patch({ pending: undefined, buffer: '' });
      else if (to) ui.patch({ to: undefined });
      else if (btwOpen && !buffer) void api.session.btwDismiss(channel);
      else if (state.view.kind === 'draft' || state.view.kind === 'draft_worktree') client.store.dispatch({ type: 'view', view: state.view.back });
      return;
    }
    // ⇧⌥↩: the steered message Claude hasn't read yet goes now (its step stops); what's in the box stays.
    if (unread && isShortcut('composer-send-now', e)) {
      e.preventDefault();
      sendSteerNow(client, unread.request);
      return;
    }
    // ⌥↩ uses the other send action during a turn (outside one, with Queue as the default, it goes first in line).
    if (isShortcut('composer-steer', e)) {
      e.preventDefault();
      send(true);
      return;
    }
    if (e.key === 'Enter') {
      const sends = prefs.sendWith === 'enter' ? !e.shiftKey && !modKey : modKey;
      // A ⌥ chord that isn't steering is no Send.
      if (e.altKey) return;
      if (sends) {
        e.preventDefault();
        send(false);
      }
      return;
    }
    // ↑ on an empty box brings back what you sent last.
    if (e.key === 'ArrowUp' && !buffer) {
      const h = ui.get().history;
      if (h.length) {
        e.preventDefault();
        set(h[h.length - 1]!);
      }
    }
  };
  const askingFor = pending
    ? pending.kind === 'peer_run'
      ? 'Command'
      : pending.kind === 'remote'
        ? 'Task'
        : pending.kind === 'setup' || pending.kind === 'run'
          ? `${pending.kind[0]!.toUpperCase()}${pending.kind.slice(1)} command`
          : `New ${pending.kind}`
    : undefined;

  return (
    <div className={s.wrap}>
      {att.dropTarget}
      {sug.list}
      <RunsThereStrip />
      {canBtw ? <BtwCard channel={channel} /> : null}
      <QueueTray queue={queue} selfName={state.self?.name ?? ''} onEdit={(prompt) => void editQueued(prompt)} />
      {keys.card}
      <div
        ref={boxRef}
        style={effects ? (fireVars(prefs.maxFire) as React.CSSProperties) : undefined}
        data-fire={burning ? prefs.maxFire.show : undefined}
        className={cx(s.box, burning ? (prefs.maxFire.border ? m.max : m.maxPlain) : effects && m.fxOnly, pending && s.asking, readOnly && s.readOnly, att.dropping && s.dropping, (plan || tasksMode || aside || sched.on || answering === 'plan') && s.planning)}
        data-plan={plan || tasksMode || aside || sched.on || answering === 'plan' || undefined}
        data-mode={sched.on ? 'schedule' : aside ? 'btw' : answering === 'plan' ? 'plan' : mode}
        data-chat-box={shared ? (readOnly ? undefined : draftKey) : (isAddressableChannel(channel) || state.view.kind === 'draft' || state.view.kind === 'draft_worktree') ? draftKey : undefined}
        {...att.dropProps}
      >
        {effects ? <MaxFire box={boxRef} input={ref} /> : null}
        {sched.on ? (
          sched.banner
        ) : aside ? (
          <div className={s.planBanner} role="status">
            <span className={s.planTag}>
              <Icon name="sparkles" size={11} />
              By the way
            </span>
            <span className={s.planHint}>A side question: answered above, {agentHere} keeps working and won’t remember it</span>
            <span className={s.flex} />
            <span className={s.planKeys}>
              <Kbd>esc</Kbd> to leave
            </span>
          </div>
        ) : answering === 'plan' ? (
          <div className={s.planBanner} role="status">
            <span className={s.planTag}>
              <Icon name="wand" size={11} />
              Plan Review
            </span>
            <span className={s.planHint}>What you write goes back to {agentHere} as changes to the plan</span>
          </div>
        ) : mode !== 'act' ? (
          <div className={s.planBanner} role="status">
            <span className={s.planTag}>
              <Icon name={mode === 'tasks' ? 'graph' : 'wand'} size={11} />
              {mode === 'plan' ? 'Planning' : MODE_INFO[mode].label}
            </span>
            <span className={s.planHint}>
              {MODE_INFO[mode].banner}
              {buildWith.builder ? `; then ${agentName(buildWith.builder)} builds it` : ''}
            </span>
            <span className={s.flex} />
            {mode === 'tasks' && livePlan ? planBeside ? null : (
              <button type="button" className={s.planLink} onClick={() => actions.run({ type: 'view', view: { kind: 'plan', id: livePlan.id } })}>
                Open Plan
              </button>
            ) : planHome ? null : (
              <span className={s.planKeys}>
                <Kbd>{shortcutKeys('composer-mode')}</Kbd> to act
              </span>
            )}
          </div>
        ) : !pending && !aside ? (
          sched.offer
        ) : null}
        {draftProject ? <WorktreeDraft projectId={draftProject} choice={worktree} onChange={setWorktree} /> : null}
        {/* Starter prompts that go with a new chat's or worktree's first message (BLG-1510). */}
        {starterPlace && !sched.on && !aside && !pending ? <StarterLine box={boxKey} place={starterPlace} command={buffer.trimStart().startsWith('/')} /> : null}
        {to ? (
          <div className={s.askChip} aria-label={`To ${recipientLabel(to)}`}>
            To {recipientLabel(to)}
            <button type="button" aria-label="Don’t address it" onClick={() => ui.patch({ to: undefined })}>
              <Icon name="x" size={10} />
            </button>
          </div>
        ) : null}
        {askingFor ? (
          <div className={s.askChip}>
            {askingFor}
            <button type="button" aria-label="Cancel" onClick={() => ui.patch({ pending: undefined, buffer: '' })}>
              <Icon name="x" size={10} />
            </button>
          </div>
        ) : null}
        {att.waiting}
        <CommentCards box={draftKey} />
        <MentionedTasks text={buffer} world={mentionWorld} />
        <MentionedChats text={buffer} world={mentionWorld} />
        <DictationStrip box={ref} />
        <div className={s.inputWrap}>
          {keys.marks}
          <MentionHighlighter text={buffer} world={mentionWorld} input={ref} className={s.input ?? ""} keys={keys.names} entering={keys.entering} commands={commandNames} time={sched.span} />
          <textarea
            ref={ref}
            className={`${s.input} ${s.overHighlight} selectable`}
            data-composer
            rows={1}
            value={buffer}
            disabled={readOnly}
            placeholder={sched.on ? 'What to send into this chat then…' : aside ? `Ask ${agentHere} something on the side…` : to ? `Message ${recipientLabel(to)}` : mode === 'tasks' && !livePlan?.body && !livePlan?.draft?.milestones.length ? `Describe what to build: ${agent} plans it into milestones and tasks` : state.placeholder}
            onChange={(e) => {
              const before = buffer;
              set(e.target.value);
              // In a schedule, the Space typed right after a time at the start makes it the When (BLG-1267).
              sched.typed(before, e.target.value, e.target.selectionStart);
            }}
            onKeyDown={onKey}
            onPaste={(e) => {
              keys.onPaste(e);
              att.onPaste(e);
            }}
            spellCheck
          />
          {keys.ghost}
        </div>
        <div className={s.bar}>
          {planHome && homePlan ? (
            <ActionsDropdown
              align="start"
              items={[
                { label: 'Open the Plan', onSelect: () => actions.run({ type: 'view', view: { kind: 'plan', id: homePlan.id } }) },
                // While it's a draft nothing is on the board: it can go (asked first when it has something in it).
                ...(tasksMode ? [{ label: 'Discard the Draft', danger: true, separate: true, onSelect: () => setMode('act') }] : []),
                ...(buildWith.show ? [buildWith.item] : []),
                autopilot.item,
              ]}
            >
              <button type="button" className={cx(s.chip, s.chipOn)} title="This conversation is the plan’s own: its agent plans and runs it here" aria-label={`Mode: ${MODE_INFO.tasks.label}`}>
                <Icon name="graph" size={12} />
                <span className={s.chipLabel}>{tasksMode ? MODE_INFO.tasks.label : 'Plan'}</span>
                <Icon name="chevronDown" size={9} />
              </button>
            </ActionsDropdown>
          ) : sched.on ? (
            // Scheduling: one chip says when it sends; its menu changes that, or sends now instead.
            sched.chip
          ) : !shared ? (
            <ActionsDropdown
              align="start"
              items={[
                // The modes (BLG-1023): how what you send is taken. One is picked; Schedule is one of them.
                ...(['act', 'plan', 'tasks'] as const)
                  .filter((m) => m !== 'tasks' || canPlanTasks || tasksMode)
                  .map((m) => ({ label: MODE_INFO[m].label, hint: MODE_INFO[m].hint, checked: !sched.on && mode === m, onSelect: () => { sched.leave(); setMode(m); } })),
                ...(sched.item ? [sched.item] : []),
                // Then this chat's switches, which hold in any mode: who builds a plan, and Full Autopilot.
                ...(builds ? [buildWith.item] : []),
                ...(channel.startsWith('ws:') ? [{ ...autopilot.item, separate: !builds }] : []),
              ]}
            >
              <button type="button" className={cx(s.chip, mode !== 'act' && s.chipOn)} title={mode === 'tasks' ? MODE_INFO[mode].hint : `${MODE_INFO[mode].hint} (${shortcutKeys('composer-mode') ?? 'Settings › Keyboard'} switches acting and planning first)`} aria-label={`Mode: ${MODE_INFO[mode].label}`}>
                <Icon name={mode === 'tasks' ? 'graph' : 'wand'} size={12} />
                <span className={s.chipLabel}>{MODE_INFO[mode].label}</span>
                <Icon name="chevronDown" size={9} />
              </button>
            </ActionsDropdown>
          ) : null}
          {/* Planning, built by another agent: who, beside the mode (× to have the agent here build it). */}
          {builds && buildWith.builder ? <BuildWithChip builder={buildWith.builder} clear={buildWith.clear} /> : null}
          {!shared ? <AutopilotChip channel={channel} /> : null}
          {canRunHere && sharedWs ? <RunOnChip wsId={sharedWs.id} ownerName={state.sharedProjects.find((p) => p.owner === sharedWs.owner)?.ownerName ?? 'Their'} value={runOn} onChange={setRunOn} /> : null}
          {!shared ? <ModelPicker channel={channel} {...draftPicker} {...(newWork?.project ? { project: newWork.project } : {})} factory={factoryHere} /> : null}
          {/* Where new work runs (BLG-786); a chat that runs somewhere already says where. Only with a computer paired. */}
          {shared ? null : newWork ? <RunsOnPicker {...(newWork.project ? { project: newWork.project } : {})} {...(worktree.agent?.runtime && draftProject ? { runtime: worktree.agent.runtime } : {})} {...(newWork.folder ? { folder: newWork.folder } : {})} /> : switching ? <RunsOnSwitch control={switching} busy={compose.busy} /> : <RunsOnLabel inBox />}
          {burning && effortHere === 'max' ? (
            <Tip label={`Max effort: ${agentHere} thinks as hard as it can`}>
              <span className={m.tag}>
                <Icon name="flame" size={11} className={m.flicker} />
                Max
              </span>
            </Tip>
          ) : null}
          <span className={s.flex} />
          {/* Your MCP servers, on the box's right beside how full the context is (BLG-252). */}
          {!shared ? <McpChip /> : null}
          {keys.button}
          {channel !== 'draft' ? <ContextMeter channel={channel} /> : null}
          {/* While you talk, only your voice's control shows: two square buttons side by side stopped Claude by mistake. */}
          {compose.busy && !talking ? (
            <Tip label={`Stop ${agentHere} here · your queued messages come back to the box`} keys={shortcutKeys('conv-stop')}>
              <button type="button" className={s.stop} aria-label={`Stop ${agentHere}`} onClick={() => stopClaude({ client, ui, actions }, channel)}>
                <span className={s.stopMark} />
              </button>
            </Tip>
          ) : null}
          {!readOnly ? <MicButton box={ref} /> : null}
          {draftProject ? (
            <Tip label={worktree.task ? `Start ${worktree.task} in a new worktree: ${worktree.agent ? agentName(worktree.agent) : agent} gets its brief${buffer.trim() ? ' and your words' : ''}` : worktree.name.trim() && !buffer.trim() ? `Create ${worktree.name.trim()} without a task` : `Make the branch and folder, then ${worktree.agent ? agentName(worktree.agent) : agent} starts on the task`} keys={sendKeys}>
              <button type="button" className={cx(d.create, canCreate && d.createReady)} onClick={() => send(false)} aria-disabled={!canCreate}>
                <Icon name="branch" size={12} />
                Create Worktree
                <span className={d.createKey}>{sendKeys}</span>
              </button>
            </Tip>
          ) : sched.on ? (
            sched.button(() => send(false), sendKeys)
          ) : aside ? (
            <Tip label="Ask on the side: the answer shows above the box, the conversation never sees it" keys={sendKeys}>
              <button type="button" className={cx(s.send, buffer.trim() && s.sendReady)} onClick={() => send(false)} aria-label="Ask on the side" disabled={!buffer.trim()}>
                <Icon name="send" size={14} />
              </button>
            </Tip>
          ) : answering ? (
            <Tip label={answerSend(answering, agentHere).tip} keys={sendKeys}>
              <button type="button" className={cx(s.split, s.answer, ready && s.splitReady)} onClick={() => send(false)} disabled={!ready}>
                <Icon name="send" size={12} />
                <span className={s.chipLabel}>{answerSend(answering, agentHere).label}</span>
              </button>
            </Tip>
          ) : queueing ? (
            <div className={cx(s.split, buffer.trim() && s.splitReady)} role="group" aria-label={`${agentHere} is working`}>
              <Tip label={actionTip(mainAction)} keys={sendKeys}>
                <button type="button" className={s.splitMain} aria-label={upFirst(mainAction)} onClick={() => send(false)} disabled={!ready}>
                  <Icon name={mainAction === 'steer' ? 'send' : 'clock'} size={12} />
                  <span className={s.chipLabel}>{upFirst(mainAction)}</span>
                </button>
              </Tip>
              {canSteer ? <Tip label={actionTip(otherAction)} keys={shortcutKeys('composer-steer')}>
                <button type="button" className={s.splitAlt} onClick={() => send(true)} disabled={!ready}>
                  {upFirst(otherAction)}
                </button>
              </Tip> : null}
            </div>
          ) : (
            <Tip label={prefs.sendWith === 'enter' ? `Send · Shift+${returnName()} for a new line` : `Send · ${cmdReturn()}`} keys={prefs.sendWith === 'enter' ? '↩' : chordLabel('Cmd+Enter')}>
              <button type="button" className={cx(s.send, ready && s.sendReady)} onClick={() => send(false)} aria-label="Send" disabled={!ready}>
                <Icon name="send" size={14} />
              </button>
            </Tip>
          )}
        </div>
      </div>
      {/* Keys are shown only when they change what Return does (Mac apps don't keep a legend up). */}
      {(queueing && !aside && !sched.on) || draftProject ? (
      <div className={s.legend}>
        {queueing ? (
          <>
            <Kbd>{sendKeys}</Kbd> {mainAction} ·{canSteer && shortcutKeys('composer-steer') ? (
              <>
                {' '}
                <Kbd>{shortcutKeys('composer-steer')}</Kbd> {otherAction} ·
              </>
            ) : null}
            {steerBlock ? ` ${steerBlockNote(steerBlock)} · ` : null}
            {unread && shortcutKeys('composer-send-now') ? (
              <>
                {' '}
                <Kbd>{shortcutKeys('composer-send-now')}</Kbd> send now ·
              </>
            ) : null}
            {shortcutKeys('conv-stop') ? (
              <>
                {' '}
                <Kbd>{shortcutKeys('conv-stop')}</Kbd> stop
              </>
            ) : null}
            {canBtw ? (
              <>
                {' '}
                · <Kbd>/btw</Kbd> ask on the side
              </>
            ) : null}
          </>
        ) : (
          <>
            <Kbd>{sendKeys}</Kbd> create the worktree · <Kbd>esc</Kbd> cancel
          </>
        )}
      </div>
      ) : null}
    </div>
  );
}
