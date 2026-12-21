import { useLocalSearchParams } from 'expo-router';
import { resetWords } from '../../../../src/shared/run-failure';
import { KeyboardLift } from '../../components/KeyboardLift';
import { Activity, Bot, CalendarClock, Rocket, Camera, ChevronRight, Map as MapIcon, CircleCheck, CircleX, Clock, Cpu, FolderTree, GitMerge, History, Images, Laptop, MessagesSquare, Monitor, Network, OctagonX, Plus, Send, Square, SquareTerminal, Trash2, Undo2, X } from 'lucide-react-native';
import { AgentList, Breathe, LivePanel, StepsFold } from '../../components/Live';
import { ThreadsSheet, threadsSummary } from '../../components/ThreadsSheet';
import { SchedulesSheet } from '../../components/ChatSchedules';
import { schedulesSummary } from '../../lib/schedules';
import { BranchBand, MergeBand, MergeSheet } from '../../components/Merge';
import { InlineThing } from '../../components/render/Inline';
import { chatMentionsAsTitles, parseChatRef } from '../../lib/render';
import { openOnMac } from '../../lib/mac';
import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Composer, QueueTray } from '../../components/Composer';
import { AgentChips, Prose, convHref } from '../../components/Conv';
import { Options } from '../../components/Options';
import { QuickReactions, ReactionChips } from '../../components/Reactions';
import { FilesSheet, OutputsTopic, TurnOutputs } from '../../components/Outputs';
import { DeleteMacChat, MacChatsSheet, newMacChat } from '../../components/MacChats';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { EditPromptSheet } from '../../components/EditPrompt';
import { AgentPickerSheet } from '../../components/AgentPicker';
import { agentMark, markIcon, markOfName, runtimeMark } from '../../components/AgentMark';
import { Avatar, Card, IconBadge, More, Press, T, type Tone } from '../../components/ui';
import { ago, useComputer, useComputerWords, useSupports, useView, useVisibleNeeds } from '../../lib/hooks';
import { OnComputer, useOn } from '../../lib/scope';
import { calls } from '../../lib/link/calls';
import { convAbilities, scoped } from '../../lib/link/scoped';
import { type ConvSummary, type ConvView, type HomeView, type WorkView, type OutputView, type SubAgentView, type Topic, type TurnView, isMacTopic } from '../../lib/link/protocol';
import { type Send as Pending, sends, useSends, whereOf } from '../../lib/sends';
import { SendStatus } from '../../components/SendStatus';
import { SubAgentSheet } from '../../components/SubAgents';
import { ContextBar, JumpToLatest, NeedsDock } from '../../components/ConvChrome';
import { RemindSheet, TRIAGE_LOOK, triage, useMoves } from '../../components/Triage';
import { movedCategory, settledWords, triageOptions, whenWords } from '../../lib/triage';
import { store } from '../../lib/store';
import { upload } from '../../lib/pick';
import { color } from '../../lib/theme';
import { router } from 'expo-router';

/**
 * One conversation: your messages, Claude's answers as cards (code folded into chips), the live
 * step, sub-agents as chips (tap: a sheet with their steps and outputs), what it waits on you for,
 * and a composer with Send and Stop.
 */

/** An empty Your Mac: three first things to ask, one tap each (the composer is there too). */
function MacStarters({ topic, on }: { readonly topic: Topic; readonly on?: string }) {
  const w = useComputerWords();
  const starters = [
    { label: 'Send me a screenshot', Icon: Camera, tone: 'sky' as Tone, text: 'Take a screenshot of my screen and send it to me.' },
    { label: 'What’s using my CPU?', Icon: Cpu, tone: 'peach' as Tone, text: 'What’s using my CPU and memory right now?' },
    { label: 'What’s running?', Icon: Activity, tone: 'mint' as Tone, text: 'What’s running in Beluga right now, across my projects?' },
  ];
  return (
    <Animated.View entering={FadeIn.duration(260)} style={{ alignItems: 'center', gap: 14, marginTop: 40 }}>
      <IconBadge Icon={Laptop} tone="sky" size={56} />
      <T v="heading">Ask {w.your}</T>
      <T v="callout" style={{ textAlign: 'center', paddingHorizontal: 24 }}>
        Your agent for the whole {w.word}, not one project. The same conversation as on {w.your}.
      </T>
      <View style={{ gap: 8, alignSelf: 'stretch', marginTop: 6 }}>
        {starters.map((s) => (
          <Press key={s.label} scaleTo={0.985} onPress={() => sends.message(topic, s.text, calls.send(topic, s.text), on ? { on } : {})}>
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 14 }}>
              <IconBadge Icon={s.Icon} tone={s.tone} size={30} />
              <T v="body">{s.label}</T>
            </Card>
          </Press>
        ))}
      </View>
    </Animated.View>
  );
}

/** A conversation, on your Mac or (`?on=`) on one of your computers, over its own link (BLG-810). */
export default function ConversationScreen() {
  const { on } = useLocalSearchParams<{ on?: string }>();
  return (
    <OnComputer.Provider value={on || undefined}>
      <Conversation />
    </OnComputer.Provider>
  );
}

function Conversation() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const { id } = useLocalSearchParams<{ id: string }>();
  // One of your computers': its calls go over its link, nothing waits for it, and what only your Mac does is left out.
  const on = useOn();
  const computer = useComputer(on);
  const away = on && computer?.phase !== 'open' ? `${computer?.computer.name ?? 'That computer'} is away: this is what your phone kept.` : undefined;
  const { call, where } = scoped(store, on);
  const topic = `conv:${decodeURIComponent(id ?? '')}` as Topic;
  const conv = useView<ConvView>(topic);
  const c = conv?.data;
  const needs = useVisibleNeeds(on ? store.placeNeeds(on, c?.needsYou) : c?.needsYou);
  /** What you sent that the Mac's view doesn't show yet (lib/sends.ts). */
  const pending = useSends(whereOf(topic, on));
  const insets = useSafeAreaInsets();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const [agent, setAgent] = useState<SubAgentView | undefined>();
  const [olderBusy, setOlderBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  /** A steered message of yours Claude hasn't read yet, long-pressed: its sheet offers Send now. */
  const [unread, setUnread] = useState<TurnView | undefined>();
  // A steered message you took back: its words, back in the box.
  const [refill, setRefill] = useState<{ text: string; key: number } | undefined>();
  /** Your message, long-pressed to edit it (1.28): Rewind Here or New Fork. */
  const [editing, setEditing] = useState<TurnView | undefined>();
  const [picking, setPicking] = useState(false);
  const canEdit = useSupports('editPrompt');
  // 1.41 (BLG-702): a person's message in the room's or a workspace's chat takes emoji reactions.
  const reacts = useSupports('reactions');
  // 1.58 (BLG-981): Full Autopilot in a worktree or chat of a project: a stand-in agent answers for you.
  const autopilotOk = useSupports('autopilot');
  const supportsCancel = useSupports('cancelSteer');
  const [reacting, setReacting] = useState<TurnView | undefined>();
  const react = (t: TurnView, emoji: string, on: boolean): void => void call(calls.reactTurn(topic, t.id, emoji, on), { queue: false }).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
  const chipsOf = (t: TurnView) => (reacts && t.reactions?.length ? <ReactionChips reactions={t.reactions} mine={t.who === 'you'} onToggle={(e, on) => react(t, e, on)} onWho={(text) => store.toast({ text, tone: 'info' })} /> : null);
  const reactPress = (t: TurnView) => (reacts && t.reactable ? () => setReacting(t) : undefined);
  const older = async () => {
    if (!c) return;
    setOlderBusy(true);
    await call(calls.older(topic, c.turns[0]?.id ?? '')).catch(() => undefined);
    setOlderBusy(false);
  };

  // Keep the newest in view while you're at the end; leave you be when you've scrolled up.
  // The first time it opens on the newest, at once (no scroll down through the history); then it follows.
  const opened = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const [fresh, setFresh] = useState(false);
  const follow = () => {
    if (!opened.current) {
      if (c) opened.current = true;
      scroll.current?.scrollToEnd({ animated: false });
      return;
    }
    if (atEnd.current) scroll.current?.scrollToEnd({ animated: true });
    else setFresh(true);
  };
  const jump = () => {
    atEnd.current = true;
    setFresh(false);
    setShowJump(false);
    scroll.current?.scrollToEnd({ animated: true });
  };
  const liveAgent = agent && c ? c.turns.flatMap((t) => t.subagents ?? []).find((a) => a.id === agent.id) ?? agent : agent;
  // The viewer swipes through this worktree's outputs (all of them, since 1.3; else the turns').
  const all: OutputView[] = c ? (c.outputs ?? c.turns.flatMap((t) => [...(t.outputs ?? []), ...(t.subagents ?? []).flatMap((a) => a.outputs)])) : [];
  const [outputsOpen, setOutputsOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  // The chat's last schedule went: the sheet closes, so it doesn't open by itself when one comes back.
  if (schedulesOpen && !c?.schedules?.length) setSchedulesOpen(false);
  // What waits its turn is in the queue above the composer, not a turn of its own.
  const turns = c ? c.turns.filter((t) => !(c.queue && t.who === 'claude' && t.status === 'queued')) : [];
  // A worktree (or chat folder) of yours has files to read and terminals to share with the Mac (1.7).
  const can = convAbilities(scoped(store, on), { topic, agent: c?.agent, mergeable: c?.mergeable, branch: c?.branch, macTopic: isMacTopic(topic), askedTask: topic.startsWith('conv:task:') });
  const hasFolder = can.hasFolder;
  // Your Mac's chats (1.14): a list to switch between in the header, New chat and Delete under •••.
  const canChats = useSupports('macChats');
  const macChats = canChats && can.macChats;
  const home = useView<HomeView>(macChats ? 'home' : undefined);
  // Where this chat sits in Chats (Inbox, Working, Later, Settled): its ••• settles or snoozes it (BLG-1446).
  const sorts = useSupports('triage');
  const work = useView<WorkView>(sorts && !on ? 'work' : undefined);
  const moves = useMoves();
  const summary = work?.data.categories ? work.data.projects.flatMap((p) => p.conversations).find((x) => x.topic === topic) : undefined;
  const filed = summary ? { ...summary, category: movedCategory(summary, moves) } : undefined;
  const [reminding, setReminding] = useState(false);
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/' as never));
  const chatCount = home?.data.macChats?.length ?? 0;
  const [chatsOpen, setChatsOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** A request you asked of a friend's Claude: Stop cancels it (no run of yours to stop), Remove forgets it. */
  const askedTask = topic.startsWith('conv:task:') ? topic.slice('conv:task:'.length) : undefined;

  return (
    <OutputsTopic.Provider value={topic}>
      <Screen>
        <Header
          scrolled={scrolled}
          back
          title={c?.title ?? 'Conversation'}
          at={conv?.at}
          meta={<ConvMeta where={isMacTopic(topic) ? (c?.title === w.Your ? undefined : w.Your) : c?.project} working={Boolean(c?.working)} />}
          right={
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {macChats ? (
                <Press onPress={() => setChatsOpen(true)} accessibilityLabel={`${w.Your}’s chats, ${chatCount}`} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 34, paddingHorizontal: 10, borderRadius: 17, backgroundColor: color.sunken }}>
                  <MessagesSquare color={color.text2} size={16} />
                  {chatCount > 1 ? (
                    <T v="caption" c={color.text2} style={{ fontWeight: '700' }}>
                      {chatCount}
                    </T>
                  ) : null}
                </Press>
              ) : null}
              <More onPress={() => setMenu(true)} label="Conversation options" />
            </View>
          }
          below={
            // Where the work stands, in one line of chips: branch, plan, sub-agents, files.
            <ContextBar
              branch={!c?.merge && c?.branch ? <BranchBand compact topic={topic} branch={c.branch} canMerge={can.branchMerge} onMerge={() => setMergeOpen(true)} /> : undefined}
              plan={c?.plan}
              turns={turns}
              outputs={all}
              onAgent={setAgent}
              onOutputs={() => setOutputsOpen(true)}
            />
          }
        />
        <KeyboardLift>
          {/* A merge under way stays in view: it has its own next step (resolve, check again). */}
          {c?.merge ? (
            <View style={{ paddingHorizontal: 14, paddingTop: 6, paddingBottom: 8 }}>
              <MergeBand topic={topic} merge={c.merge} onCheck={() => setMergeOpen(true)} />
            </View>
          ) : null}
          <View style={{ flex: 1 }}>
          <ScrollView
            ref={scroll}
            onContentSizeChange={follow}
            onScroll={(e) => {
              onScroll(e);
              const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
              const end = contentOffset.y + layoutMeasurement.height > contentSize.height - 80;
              atEnd.current = end;
              if (end !== showJump) setShowJump(!end);
              if (end && fresh) setFresh(false);
            }}
            scrollEventThrottle={64}
            contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 18, gap: 16 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
          >
            {c?.more ? (
              <Press
                onPress={() => void older()}
                style={{ alignSelf: 'center', paddingHorizontal: 14, height: 30, borderRadius: 15, justifyContent: 'center', backgroundColor: color.sunken }}
              >
                <T v="caption" c={color.text2}>
                  {olderBusy ? 'Loading…' : 'Earlier messages'}
                </T>
              </Press>
            ) : null}
            {!c ? <T v="callout" style={{ textAlign: 'center', marginTop: 40 }}>Opening the conversation…</T> : null}
            {c && isMacTopic(topic) && !turns.length && !pending.length ? <MacStarters topic={topic} {...where} /> : null}
            {turns.map((t, i) => (
              <Animated.View key={t.id} entering={i > turns.length - 3 ? FadeIn.duration(180) : undefined}>
                {t.dialogue ? (
                  <DialogueTurn d={t.dialogue} />
                ) : t.taskRun ? (
                  <TaskRunTurn id={t.id} r={t.taskRun} topic={topic} />
                ) : t.who === 'you' ? (
                  <YourTurn t={t} time={showTime(turns, i)} chatLinks={c?.chatLinks === true} chips={chipsOf(t)} onLongPress={t.steer?.waiting === 'next_step' ? () => setUnread(t) : t.edit && canEdit ? () => setEditing(t) : reactPress(t)} />
                ) : t.who === 'friend' && reactPress(t) ? (
                  <Press onLongPress={reactPress(t)} haptics={false} scaleTo={0.99}>
                    <ClaudeTurn t={t} all={all} onAgent={setAgent} topic={topic} runtime={c?.agent?.runtime} chatLinks={c?.chatLinks === true} chips={chipsOf(t)} />
                  </Press>
                ) : (
                  <ClaudeTurn t={t} all={all} onAgent={setAgent} topic={topic} runtime={c?.agent?.runtime} chatLinks={c?.chatLinks === true} chips={chipsOf(t)} />
                )}
              </Animated.View>
            ))}
            {pending.map((p) => (
              <Animated.View key={p.id} entering={FadeIn.duration(180)}>
                <PendingTurn s={p} />
              </Animated.View>
            ))}
            {/* Where this chat stands in Chats, at the end of its messages: done with it, or not now. */}
            {filed && c && !c.working && !needs.length && !pending.length ? <FiledLine chat={filed} onLater={() => setReminding(true)} onSettled={leave} /> : null}
          </ScrollView>
          <JumpToLatest visible={showJump} fresh={fresh} onPress={jump} />
          </View>
          {/* What waits on you: docked above the composer, one at a time, folds away. */}
          <NeedsDock needs={needs} topic={topic} />
          <Composer
            {...(refill ? { refill } : {})}
            placeholder={c?.waiting ?? (c?.working ? 'What’s next for your agent…' : 'Reply to your agent…')}
            working={c?.working}
            // The room: "@codex", "@bob:codex" as you type @ (BLG-520).
            {...(c?.tags?.length ? { tags: c.tags } : {})}
            disabled={away ?? (c?.askedBy ? `${c.askedBy} asked for this. Its questions and approvals go to ${c.askedBy}.` : c?.terminal ? `${c.terminal.label}’s terminal on ${w.your} is driving this conversation.` : c && !c.canSend ? 'You can read this conversation, not write in it.' : undefined)}
            disabledAction={
              away
                ? undefined
                : c?.askedBy
                  ? { label: 'Take Over Here', onPress: () => void call(calls.takeOverHere(topic)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' })) }
                  : c?.terminal
                    ? { label: 'Take Over', onPress: () => void call(calls.takeOver(topic)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' })) }
                    : undefined
            }
            photos={!on}
            onSend={(text, photos) => {
              atEnd.current = true;
              // Photos go up first (`put`), then the message names them; on the Mac it waits its
              // turn while Claude works, as a queued message does.
              if (photos.length) return sends.message(topic, text, async () => calls.send(topic, text, await Promise.all(photos.map(upload))), { photo: true });
              // While Claude works, Send queues (after), as on the Mac; Steer is a long-press away.
              const msg = c?.working && !topic.startsWith('conv:task:') ? calls.queue(topic, text) : calls.send(topic, text);
              sends.message(topic, text, msg, where);
            }}
            onSteer={
              topic.startsWith('conv:task:')
                ? undefined
                : (text) => {
                    atEnd.current = true;
                    sends.message(topic, text, calls.steer(topic, text), where);
                  }
            }
            onStop={() => void call(askedTask ? calls.cancelTask(askedTask) : calls.stop(topic))}
            bottom={insets.bottom}
            above={
              c?.queue?.length ? (
                <QueueTray
                  queue={c.queue}
                  onSteer={(qid) => void call(calls.steerQueued(qid)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }))}
                  onRemove={(qid) => void call(calls.unqueue(qid)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }))}
                />
              ) : null
            }
          />
        </KeyboardLift>
        <SubAgentSheet topic={topic} turn={agent ? c?.turns.find((t) => t.subagents?.some((a) => a.id === agent.id))?.id : undefined} agent={liveAgent} onClose={() => setAgent(undefined)} />
        <FilesSheet items={all} visible={outputsOpen} onClose={() => setOutputsOpen(false)} title="Files" sub={`${all.length} from this ${hasFolder ? 'worktree' : 'chat'}: screenshots, logs, reports and scratch files`} />
        {c?.mergeable ? <MergeSheet topic={topic} visible={mergeOpen} onClose={() => setMergeOpen(false)} /> : null}
        <EditPromptSheet turn={editing} onClose={() => setEditing(undefined)} />
        <ThreadsSheet threadFamily={c?.threadFamily} visible={threadsOpen} onClose={() => setThreadsOpen(false)} />
        <SchedulesSheet schedules={c?.schedules} visible={schedulesOpen} onClose={() => setSchedulesOpen(false)} />
        <Options
          visible={Boolean(reacting)}
          onClose={() => setReacting(undefined)}
          head={
            reacting ? (
              <QuickReactions
                quick={c?.quick}
                reactions={reacting.reactions}
                onPick={(e, on) => {
                  const t = reacting;
                  setReacting(undefined);
                  react(t, e, on);
                }}
              />
            ) : undefined
          }
          options={[]}
        />
        <RemindSheet chat={reminding ? filed : undefined} onClose={() => setReminding(false)} after={leave} />
        <AgentPickerSheet topic={topic} picker={c?.agent} visible={picking} onClose={() => setPicking(false)} />
        <Options
          visible={Boolean(unread)}
          onClose={() => setUnread(undefined)}
          title="Your agent hasn't read this yet"
          options={[
            {
              Icon: Send,
              label: 'Send now',
              sub: 'Stops your agent’s current step so it reads this next',
              tone: 'peach',
              onPress: () => {
                const request = unread?.steer?.request;
                if (request) void call(calls.steerNow(request)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
              },
            },
            {
              Icon: Undo2,
              label: 'Cancel',
              sub: 'Takes it back before your agent reads it; its words go back in the box',
              tone: 'rose',
              hidden: !supportsCancel,
              onPress: () => {
                const request = unread?.steer?.request;
                if (!request) return;
                void call(calls.cancelSteer(request))
                  .then((r) => {
                    const back = r as { cancelled?: boolean; prompt?: string } | undefined;
                    if (back?.cancelled && back.prompt) setRefill({ text: back.prompt, key: Date.now() });
                  })
                  .catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
              },
            },
          ]}
        />
        <Options
          visible={menu}
          onClose={() => setMenu(false)}
          title={c?.title}
          options={[
            // Done with it, or not now: first, as in Chats; Settle and Later go back to the list.
            ...(filed ? triageOptions(filed).map((o) => ({ ...TRIAGE_LOOK[o], label: o === 'snooze' ? 'Remind Me Later' : TRIAGE_LOOK[o].label, onPress: () => (o === 'snooze' ? setReminding(true) : (triage(filed, o), o === 'settle' ? leave() : undefined)) })) : []),
            { Icon: c?.agent ? markIcon(runtimeMark(c.agent.runtime)) : Bot, label: `Agent · ${c?.agent?.label ?? ''}`, sub: 'Pick the agent and model for this conversation', tone: 'lavender', hidden: !can.agentPicker, onPress: () => setPicking(true) },
            { Icon: Plus, label: 'New chat', sub: `A fresh chat with ${w.your}, a new tab there too`, tone: 'sky', hidden: !macChats, onPress: () => newMacChat((h) => router.replace(h as never)) },
            {
              Icon: Rocket,
              label: c?.autopilot ? 'Full Autopilot · On' : 'Full Autopilot',
              sub: c?.autopilot?.plan ? `On for the plan “${c.autopilot.plan}”: switch it on the plan` : c?.autopilot ? 'A stand-in agent answers for you. Tap to answer yourself again' : 'Never waits for you: a stand-in agent answers what your agent asks',
              tone: c?.autopilot ? 'lavender' : 'plain',
              hidden: !autopilotOk || !topic.startsWith('conv:ws:') || Boolean(c?.autopilot?.plan),
              onPress: () => void call(calls.setAutopilot(topic, !c?.autopilot)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' })),
            },
            { Icon: Square, label: askedTask ? 'Stop asking' : 'Stop the agent', tone: 'rose', hidden: !c?.working, onPress: () => void call(askedTask ? calls.cancelTask(askedTask) : calls.stop(topic)) },
            { Icon: CalendarClock, label: 'Schedules', sub: schedulesSummary(c?.schedules), tone: 'sky', hidden: !c?.schedules?.length, onPress: () => setSchedulesOpen(true) },
            { Icon: Network, label: 'Threads', sub: threadsSummary(c?.threadFamily), tone: 'lavender', hidden: !c?.threadFamily, onPress: () => setThreadsOpen(true) },
            { Icon: Images, label: 'Outputs', sub: all.length ? `${all.length} from this worktree` : 'Nothing yet', tone: 'sky', hidden: !all.length, onPress: () => setOutputsOpen(true) },
            { Icon: GitMerge, label: 'Merge…', sub: 'Into your main folder, checked first', tone: 'lavender', hidden: !can.merge, onPress: () => setMergeOpen(true) },
            { Icon: FolderTree, label: 'Files', sub: 'Browse and read this worktree, read only', tone: 'sky', hidden: !can.files, onPress: () => router.push({ pathname: '/files', params: { topic, name: c?.title ?? 'Worktree' } }) },
            { Icon: SquareTerminal, label: 'Terminal', sub: `The same terminal as on ${w.your}`, tone: 'lavender', hidden: !can.terminal, onPress: () => router.push({ pathname: '/terminal', params: { topic, title: c?.title ?? '' } }) },
            { Icon: History, label: 'Earlier messages', tone: 'sky', hidden: !c?.more, onPress: () => void older() },
            { Icon: MapIcon, label: c?.plan?.earlier === 1 ? 'Earlier plan' : 'Earlier plans', sub: c?.plan?.earlier ? `${c.plan.earlier} closed or done, read only` : undefined, tone: 'lavender', hidden: !c?.plan?.earlier, onPress: () => router.push({ pathname: '/plans', params: { home: topic } }) },
            { Icon: Monitor, label: `Open on ${w.your}`, sub: 'Code, changes and the full history', tone: 'plain', hidden: !can.openOnMac, onPress: () => void openOnMac({ topic }) },
            { Icon: Trash2, label: 'Delete this chat', sub: `For good, here and on ${w.your}`, tone: 'rose', hidden: !macChats, onPress: () => setDeleting(true) },
            {
              Icon: Trash2,
              label: 'Remove',
              sub: c?.working ? 'Stops asking, then takes it off your lists' : `Takes it off your lists, here and on ${w.your}`,
              tone: 'rose',
              hidden: !can.forget,
              onPress: () => void call(calls.forgetTask(askedTask!)).then(() => (router.canGoBack() ? router.back() : router.replace('/' as never))),
            },
          ]}
        />
        {macChats ? (
          <>
            <MacChatsSheet visible={chatsOpen} onClose={() => setChatsOpen(false)} current={topic} />
            <DeleteMacChat topic={deleting ? topic : undefined} onClose={() => setDeleting(false)} after={() => (router.canGoBack() ? router.back() : router.replace('/' as never))} />
          </>
        ) : null}
      </Screen>
    </OutputsTopic.Provider>
  );
}

/** Your message. Steered into Claude's turn and not read yet: dimmed, with a clock (long-press: Send now, or Cancel from 1.43); else long-press edits it (1.28). */
/**
 * The end of a chat that's resting: in the Inbox, "Done with this?" with Settle and Later; in Later,
 * when it reminds you, with Show now; settled, why, with To inbox. A line in the list, never pinned.
 */
function FiledLine({ chat, onLater, onSettled }: { readonly chat: ConvSummary; readonly onLater: () => void; readonly onSettled: () => void }) {
  const cat = chat.category ?? 'active';
  if (cat === 'working') return null;
  const words = cat === 'snoozed' ? (chat.snoozedUntil ? `Later · reminds you ${whenWords(chat.snoozedUntil)}` : 'Later') : cat === 'settled' ? settledWords(chat.settledWhy) : 'Done with this chat?';
  const actions = cat === 'active' ? (['settle', 'snooze'] as const) : cat === 'snoozed' ? (['wake'] as const) : (['unsettle'] as const);
  return (
    <Animated.View entering={FadeIn.duration(200)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 6 }}>
      <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: color.hairlineStrong }} />
      <T v="caption">{words}</T>
      {actions.map((o) => {
        const look = TRIAGE_LOOK[o];
        return (
          <Press key={o} onPress={() => (o === 'snooze' ? onLater() : (triage(chat, o), o === 'settle' ? onSettled() : undefined))} accessibilityLabel={look.label} hitSlop={4} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 11, borderRadius: 15, backgroundColor: color.sunken }}>
            <look.Icon color={color.text2} size={13} />
            <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
              {look.label}
            </T>
          </Press>
        );
      })}
      <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: color.hairlineStrong }} />
    </Animated.View>
  );
}

/** A time under your message only where it says something: the last one, or before a long pause. */
const showTime = (turns: readonly TurnView[], i: number): boolean => {
  const next = turns[i + 1];
  return !next || next.ts - turns[i]!.ts > 15 * 60_000;
};

/** Under the title: where it is (the project, or your Mac) and, while it works, that it does. */
function ConvMeta({ where, working }: { readonly where?: string | undefined; readonly working: boolean }) {
  if (!where && !working) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {where ? (
        <T v="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
          {where}
        </T>
      ) : null}
      {working ? (
        <Animated.View entering={FadeIn.duration(160)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          {where ? <T v="caption">·</T> : null}
          <Breathe>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color.ok }} />
          </Breathe>
          <T v="caption" c={color.text2}>
            Working
          </T>
        </Animated.View>
      ) : null}
    </View>
  );
}

function YourTurn({ t, time = true, chatLinks, onLongPress, chips }: { t: TurnView; time?: boolean; chatLinks: boolean; onLongPress?: (() => void) | undefined; chips?: React.ReactNode }) {
  const waiting = t.steer?.waiting;
  // A chat you named is its chip, as on the Mac (BLG-306); an older Mac's words stay words. With the Mac's chat links off: its title, no chip.
  const chats = useSupports('chatLinks') && chatLinks;
  const prose = chats ? t.prose : { ...t.prose, text: chatMentionsAsTitles(t.prose.text) };
  return (
    <Press onLongPress={onLongPress} disabled={!onLongPress} scaleTo={0.99} style={{ alignItems: 'flex-end', paddingLeft: 48 }}>
      {t.via ? (
        <T v="caption" style={{ marginBottom: 4, marginRight: 4 }}>
          {`Sent by ${t.via}`}
        </T>
      ) : null}
      <View style={{ backgroundColor: color.card, borderRadius: 20, borderBottomRightRadius: 6, paddingVertical: 10, paddingHorizontal: 14, opacity: waiting ? 0.6 : 1 }}>
        <Prose prose={prose} size={15} tasks chats={chats} />
      </View>
      {chips ? <View style={{ marginTop: 4 }}>{chips}</View> : null}
      {waiting ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, marginRight: 4 }}>
          <Clock color={color.text2} size={12} />
          <T v="caption">{waiting === 'stopping' ? 'Sent · your agent is stopping its step to read it' : 'Sent · your agent reads it after its current step'}</T>
        </View>
      ) : time ? (
        <T v="caption" style={{ marginTop: 4, marginRight: 4 }}>
          {ago(t.ts)}
        </T>
      ) : null}
    </Press>
  );
}

/** Yours, before the Mac's view has it: sending, waiting for the Mac, or not sent (Retry, Remove). */
function PendingTurn({ s }: { s: Pending }) {
  return (
    <View style={{ alignItems: 'flex-end', paddingLeft: 48 }}>
      <View style={{ backgroundColor: color.card, borderRadius: 20, borderBottomRightRadius: 6, paddingVertical: 10, paddingHorizontal: 14, opacity: s.state === 'failed' ? 1 : 0.6, borderWidth: s.state === 'failed' ? 1 : 0, borderColor: color.error }}>
        <T v="body" style={{ fontSize: 15 }}>
          {s.text || 'Photo'}
        </T>
      </View>
      <SendStatus s={s} />
    </View>
  );
}

/** 1.34 (BLG-466): where a dialogue between agents begins: what it's about, how far it is, and Stop / Continue. */
const TASK_RUN_TONE: Readonly<Record<NonNullable<TurnView['taskRun']>['tone'], Tone>> = { ok: 'mint', warn: 'butter', error: 'rose', muted: 'plain' };
const TASK_RUN_ICON = { ok: CircleCheck, warn: Clock, error: CircleX, muted: Square } as const;

/**
 * A task this chat started ended its run or asks something (BLG-1422): Beluga's compact row, as on
 * the Mac, never your message. The task, what happened and the first line of what its agent said
 * (tap for the rest). Its worktree opens from the row; the × only takes the row out of the chat.
 */
function TaskRunTurn({ id, r, topic }: { id: string; r: NonNullable<TurnView['taskRun']>; topic: Topic }) {
  const [open, setOpen] = useState(false);
  const said = r.said?.trim() ?? '';
  const first = said.split('\n').find((l) => l.trim())?.trim() ?? '';
  const more = said.length > first.length;
  const dismiss = (): void => void store.call(calls.dismissTaskRun(topic, id)).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 4 }} accessibilityLabel={`Beluga: ${r.key} ${r.what}`}>
      <IconBadge Icon={TASK_RUN_ICON[r.tone]} tone={TASK_RUN_TONE[r.tone]} size={24} />
      <Press haptics={false} scaleTo={1} onPress={more ? () => setOpen((v) => !v) : r.open ? () => router.push(convHref(r.open!) as never) : undefined} style={{ flex: 1, gap: 2 }}>
        <T v="callout" c={color.text2}>
          <T v="callout" c={color.text} style={{ fontWeight: '600' }}>
            {r.key}
          </T>
          {r.title ? ` ${r.title}` : ''} {r.what}
        </T>
        {first ? (
          <T v="caption" c={color.text2} numberOfLines={open ? undefined : 1}>
            {open ? said : first}
          </T>
        ) : null}
        <T v="caption">{more ? (open ? 'Less · ' : 'More · ') : ''}A task this chat started · sent by Beluga</T>
        {r.open && more ? (
          <Press onPress={() => router.push(convHref(r.open!) as never)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 4 }}>
            <T v="caption" c={color.text2} style={{ fontWeight: '600' }}>
              Open Worktree
            </T>
            <ChevronRight color={color.text3} size={14} />
          </Press>
        ) : null}
      </Press>
      <Press onPress={dismiss} accessibilityLabel={`Dismiss this notice about ${r.key}`} hitSlop={10} style={{ padding: 4 }}>
        <X color={color.text3} size={16} />
      </Press>
    </View>
  );
}

function DialogueTurn({ d }: { d: NonNullable<TurnView['dialogue']> }) {
  const act = (call: ReturnType<typeof calls.dialogueStop>): void => void store.call(call).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
  return (
    <Card style={{ padding: 14, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <MessagesSquare color={color.text2} size={15} />
        <T v="caption" c={color.text} style={{ fontWeight: '700' }}>
          {d.mode}
        </T>
        <T v="caption" style={{ flex: 1 }} numberOfLines={1}>
          {d.who}
        </T>
      </View>
      <T v="callout" c={color.text}>
        {d.topic}
      </T>
      <T v="caption">{[d.progress, d.budget, d.status].filter(Boolean).join(' · ')}</T>
      {d.canStop || d.canContinue ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {d.canContinue ? (
            <Press onPress={() => act(calls.dialogueContinue(d.id))} style={{ paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center', backgroundColor: color.sunken }}>
              <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
                Continue
              </T>
            </Press>
          ) : null}
          {d.canStop ? (
            <Press onPress={() => act(calls.dialogueStop(d.id))} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 32, borderRadius: 16, backgroundColor: color.sunken }}>
              <OctagonX color={color.text2} size={14} />
              <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
                Stop
              </T>
            </Press>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

/** A message from an agent in another chat (1.45): a card with its source, never your bubble. */
function FromChatCard({ origin, topic, turn, chats }: { origin: NonNullable<TurnView['origin']>; topic: Topic; turn: string; chats: boolean }) {
  const on = useSupports('chatLinks');
  const ref = parseChatRef(origin.ref);
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: color.hairline, backgroundColor: color.code }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <T v="caption" style={{ fontWeight: '600' }}>
          From
        </T>
        {origin.sentinel ? (
          <T v="caption">Sentinel {origin.sentinel}</T>
        ) : (
          <>
            {on && ref ? <InlineThing el={{ kind: 'chat', ref }} /> : <T v="caption">{origin.title}</T>}
            <T v="caption">· {origin.agent}, an agent</T>
          </>
        )}
      </View>
      <Prose prose={origin.prose} at={{ topic, turn }} chats={chats} />
    </View>
  );
}

/** An agent's turn, under its name with its mark (BLG-498: the agent the Mac sends; an older Mac's, by the name, else the conversation's runtime). */
function ClaudeTurn({ t, all, onAgent, topic, runtime, chatLinks, chips }: { t: TurnView; all: OutputView[]; onAgent: (a: SubAgentView) => void; topic: Topic; runtime?: string | undefined; chatLinks: boolean; chips?: React.ReactNode }) {
  // A chat it names by its ref is the chat's chip, as on the Mac; with the Mac's chat links off, words as before.
  const chats = useSupports('chatLinks') && chatLinks;
  const working = t.status === 'working';
  const outs = t.outputs ?? [];
  const mins = t.endTs ? Math.max(1, Math.round((t.endTs - t.ts) / 60000)) : undefined;
  // No card around Claude's answer: it takes the screen's full width, your bubbles sit on the right.
  return (
    <View style={{ gap: 12, paddingTop: 2 }}>
      {t.origin ? <FromChatCard origin={t.origin} topic={topic} turn={t.id} chats={chats} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Avatar name={t.name} size={26} {...(t.who === 'claude' ? { mark: t.agent ? agentMark(t.agent) : markOfName(t.name, runtime) } : {})} />
        <T v="callout" c={color.text} style={{ fontWeight: '700' }}>
          {t.name}
        </T>
        <T v="caption" style={{ flex: 1 }} numberOfLines={1}>
          {t.via ? `Sent by ${t.via}${t.steps || mins ? ' · ' : ''}` : ''}
          {t.steps ? `${t.steps} ${t.steps === 1 ? 'step' : 'steps'}` : ''}
          {mins ? ` · ${mins} min` : ''}
        </T>
        <T v="caption">{ago(t.ts)}</T>
      </View>
      {t.prose.text ? <Prose prose={t.prose} at={{ topic, turn: t.id }} tasks chats={chats} /> : null}
      {chips}
      {working ? <LivePanel t={t} /> : <StepsFold t={t} />}
      {t.subagents?.length ? (
        working || t.subagents.length <= 3 ? (
          <AgentList agents={t.subagents} onOpen={onAgent} />
        ) : (
          <View style={{ gap: 8 }}>
            <T v="caption" style={{ fontWeight: '600' }}>
              {t.subagents.length} sub-agents
            </T>
            <AgentChips agents={t.subagents} onOpen={onAgent} />
          </View>
        )
      ) : null}
      {outs.length ? (
        <Animated.View entering={FadeIn}>
          <TurnOutputs items={outs} words={t.prose.text} />
        </Animated.View>
      ) : null}
      {t.status === 'failed' || t.status === 'stopped' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {t.status === 'failed' ? <CircleX color={color.error} size={14} /> : <OctagonX color={color.text2} size={14} />}
          <T v="caption" c={t.status === 'failed' ? color.error : color.text2}>
            {t.status === 'failed' ? 'Failed' : 'Stopped'}
          </T>
        </View>
      ) : null}
      {t.resumesAt ? (
        // 1.42 (BLG-757): stopped on your usage limit; Beluga tells it to continue once the limit resets.
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Clock color={color.text2} size={14} />
          <T v="caption" c={color.text2}>
            Continues on its own at {resetWords(t.resumesAt)}
          </T>
        </View>
      ) : null}
    </View>
  );
}
