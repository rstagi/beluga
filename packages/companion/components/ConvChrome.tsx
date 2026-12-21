import { router } from 'expo-router';
import { ArrowDown, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleAlert, Images, Map as MapIcon, X } from 'lucide-react-native';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown } from 'react-native-reanimated';
import type { ConvView, OutputView, SubAgentView, TurnView } from '../lib/link/protocol';
import type { ShownNeed } from '../lib/link/needs';
import { color, elevation } from '../lib/theme';
import { Breathe } from './Live';
import { kindOf, NeedButtons, NeedFace, answer, openDetail } from './Needs';
import { ago } from '../lib/hooks';
import { store } from '../lib/store';
import { Options } from './Options';
import { agentTone, stripAgents } from './SubAgents';
import { haptic, Press, T, toneBg, toneInk } from './ui';

/**
 * The parts around a conversation that aren't its messages (BLG-1446): one line of chips under the
 * header for where the work stands (branch, plan, sub-agents, files), a dock above the composer for
 * what waits on you, and a button back to the newest message. Each is small until you open it, and
 * each can be put away: the messages keep the screen.
 */

/** A chip of the context line: an icon, a word or two, one tap to what it's about. */
export function ContextChip({ Icon, label, detail, onPress, tone = 'plain', live = false, a11y }: { readonly Icon: typeof Bot; readonly label: string; readonly detail?: string | undefined; readonly onPress: () => void; readonly tone?: 'plain' | 'rose' | 'butter'; readonly live?: boolean; readonly a11y?: string }) {
  const ink = tone === 'plain' ? color.text2 : toneInk(tone);
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y ?? [label, detail].filter(Boolean).join(', ')} hitSlop={4} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: toneBg(tone), maxWidth: 230 }}>
      <Breathe on={live}>
        <Icon color={ink} size={14} strokeWidth={1.9} />
      </Breathe>
      <T v="caption" c={tone === 'plain' ? color.text : ink} numberOfLines={1} style={{ fontWeight: '600', flexShrink: 1 }}>
        {label}
      </T>
      {detail ? (
        <T v="caption" c={ink} style={{ fontVariant: ['tabular-nums'] }}>
          {detail}
        </T>
      ) : null}
    </Press>
  );
}

/**
 * Under the header, one line you can swipe sideways: the branch and its next step, the plan this
 * chat runs, its sub-agents at work, and the files it made. Nothing here is a band of its own.
 */
export function ContextBar({ branch, plan, turns, outputs, onAgent, onOutputs }: { readonly branch?: ReactNode; readonly plan?: ConvView['plan']; readonly turns: readonly TurnView[]; readonly outputs: readonly OutputView[]; readonly onAgent: (a: SubAgentView) => void; readonly onOutputs: () => void }) {
  const [agentsOpen, setAgentsOpen] = useState(false);
  const agents = stripAgents(turns);
  const running = agents.filter((a) => a.status === 'running').length;
  if (!branch && !plan && !agents.length && !outputs.length) return null;
  return (
    <Animated.View entering={FadeIn.duration(200)} style={{ paddingBottom: 8 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 14, gap: 8, alignItems: 'center' }}>
        {branch}
        {plan ? (
          <ContextChip
            Icon={MapIcon}
            label={plan.title}
            detail={plan.milestones ? `${plan.done}/${plan.total}` : undefined}
            a11y={`Open the plan ${plan.title}`}
            onPress={() => router.push(`/plan/${plan.topic.slice('plan:'.length)}`)}
          />
        ) : null}
        {agents.length ? (
          <ContextChip Icon={Bot} live={running > 0} label={running ? `${running} working` : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`} a11y={`Sub-agents: ${agents.length}, ${running} working`} onPress={() => (agents.length === 1 ? onAgent(agents[0]!) : setAgentsOpen(true))} />
        ) : null}
        {outputs.length ? <ContextChip Icon={Images} label={`${outputs.length} ${outputs.length === 1 ? 'file' : 'files'}`} a11y={`Outputs, ${outputs.length}`} onPress={onOutputs} /> : null}
      </ScrollView>
      <AgentsSheet agents={agents} visible={agentsOpen} onClose={() => setAgentsOpen(false)} onOpen={onAgent} />
    </Animated.View>
  );
}

/** The sub-agents at work, one row each; a tap opens that one's sheet. */
function AgentsSheet({ agents, visible, onClose, onOpen }: { readonly agents: readonly SubAgentView[]; readonly visible: boolean; readonly onClose: () => void; readonly onOpen: (a: SubAgentView) => void }) {
  return (
    <Options
      window
      visible={visible}
      onClose={onClose}
      title="Sub-agents"
      options={agents.map((a) => ({
        Icon: a.status === 'done' ? Check : a.status === 'failed' ? CircleAlert : Bot,
        label: a.title,
        sub: agentWhen(a),
        tone: agentTone(a.status),
        onPress: () => onOpen(a),
      }))}
    />
  );
}

function agentWhen(a: SubAgentView): string {
  const word = a.status === 'running' ? 'Working' : a.status === 'failed' ? 'Failed' : 'Done';
  const from = a.startedAt;
  const mins = from ? Math.max(1, Math.round(((a.endTs ?? Date.now()) - from) / 60000)) : undefined;
  return mins ? `${word} · ${mins} min` : word;
}

/**
 * What the conversation waits on you for, docked above the composer instead of piled at the end
 * of the messages: one at a time (‹ 1 of 3 ›), answered in place. The handle folds it to one
 * line, so the messages get the screen back; a new one opens it again. Its × dismisses that one.
 */
/** Docks you folded, by conversation: it stays folded when you come back, until something new needs you. */
const folded = new Set<string>();

export function NeedsDock({ needs, topic }: { readonly needs: readonly ShownNeed[]; readonly topic: string }) {
  const { height } = useWindowDimensions();
  const [open, setOpenState] = useState(!folded.has(topic));
  const setOpen = (next: boolean | ((o: boolean) => boolean)): void =>
    setOpenState((o) => {
      const v = typeof next === 'function' ? next(o) : next;
      if (v) folded.delete(topic);
      else folded.add(topic);
      return v;
    });
  const [at, setAt] = useState(0);
  const i = Math.min(at, Math.max(0, needs.length - 1));
  const n = needs[i];
  // Something new to answer opens the dock again, on it.
  const seen = useRef(new Set(needs.map((x) => x.id)));
  useEffect(() => {
    const fresh = needs.findIndex((x) => !seen.current.has(x.id));
    for (const x of needs) seen.current.add(x.id);
    if (fresh >= 0) {
      setOpen(true);
      setAt(fresh);
    }
  }, [needs.map((x) => x.id).join('|')]);
  if (!n) return null;
  const k = kindOf(n.kind);
  const many = needs.length > 1;
  const toggle = () => {
    haptic.tap();
    setOpen((o) => !o);
  };
  return (
    <Animated.View entering={FadeInDown.duration(220)} exiting={FadeOutDown.duration(160)} style={{ marginHorizontal: 10, marginBottom: 2, borderRadius: 22, backgroundColor: elevation.card.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong, overflow: 'hidden' }}>
      {open ? (
        <>
          {/* One row: what kind and from whom (tap: all of it), which of how many, dismiss, fold. */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 14, paddingRight: 6, paddingTop: 8 }}>
            <Press haptics={false} onPress={() => openDetail(n)} accessibilityLabel={`${k.label}. More options`} style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <k.Icon color={toneInk(k.tone)} size={17} />
              <T v="caption" c={color.text} numberOfLines={1} style={{ fontWeight: '700', flexShrink: 0 }}>
                {k.label}
              </T>
              <T v="caption" numberOfLines={1} style={{ flexShrink: 1 }}>
                {[n.from, ago(n.askedAt)].filter(Boolean).join(' · ')}
              </T>
            </Press>
            {many ? (
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Press onPress={() => setAt(Math.max(0, i - 1))} disabled={i === 0} accessibilityLabel="Previous" hitSlop={4} style={{ width: 28, height: 32, alignItems: 'center', justifyContent: 'center', opacity: i === 0 ? 0.3 : 1 }}>
                  <ChevronLeft color={color.text2} size={17} />
                </Press>
                <T v="caption" style={{ fontWeight: '600', fontVariant: ['tabular-nums'] }}>{`${i + 1}/${needs.length}`}</T>
                <Press onPress={() => setAt(Math.min(needs.length - 1, i + 1))} disabled={i >= needs.length - 1} accessibilityLabel="Next" hitSlop={4} style={{ width: 28, height: 32, alignItems: 'center', justifyContent: 'center', opacity: i >= needs.length - 1 ? 0.3 : 1 }}>
                  <ChevronRight color={color.text2} size={17} />
                </Press>
              </View>
            ) : null}
            {/* Dismiss: off the list (here and on the Mac) without answering it. */}
            <Press onPress={() => (haptic.commit(), store.dismiss(n))} accessibilityLabel="Dismiss" hitSlop={4} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}>
              <X color={color.text3} size={17} />
            </Press>
            <Press onPress={toggle} accessibilityLabel="Later: fold it away" hitSlop={4} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken }}>
              <ChevronDown color={color.text2} size={17} />
            </Press>
          </View>
          <ScrollView style={{ maxHeight: height * 0.34 }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 14, gap: 12 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Animated.View key={n.id} entering={FadeIn.duration(160)} style={{ gap: 12 }}>
              <NeedFace item={n} bare />
              <NeedButtons item={n} onAnswer={(t) => answer(n, t)} />
            </Animated.View>
          </ScrollView>
        </>
      ) : (
        // Folded: one line, the newest on top of its count; a tap opens it again.
        <Press onPress={toggle} accessibilityLabel={`Needs you: ${n.title}. Open`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 14 }}>
          <k.Icon color={toneInk(k.tone)} size={17} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T v="callout" c={color.text} numberOfLines={1} style={{ fontWeight: '600' }}>
              {n.title}
            </T>
            <T v="caption" numberOfLines={1}>
              {many ? `${k.label} · ${needs.length} need you` : k.label}
            </T>
          </View>
          <ChevronUp color={color.text2} size={17} />
        </Press>
      )}
    </Animated.View>
  );
}

/** Back to the newest message, when you've scrolled up; a dot once something new came in below. */
export function JumpToLatest({ visible, fresh, onPress }: { readonly visible: boolean; readonly fresh: boolean; readonly onPress: () => void }) {
  if (!visible) return null;
  return (
    <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(140)} style={{ position: 'absolute', right: 14, bottom: 10 }}>
      <Press onPress={onPress} accessibilityLabel="Go to the newest message" hitSlop={6} style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: elevation.raised.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong }}>
        <ArrowDown color={color.text} size={18} />
        {fresh ? <View style={{ position: 'absolute', top: 2, right: 2, width: 9, height: 9, borderRadius: 5, backgroundColor: color.info, borderWidth: 1.5, borderColor: elevation.raised.surface }} /> : null}
      </Press>
    </Animated.View>
  );
}
