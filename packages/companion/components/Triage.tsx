import { AlarmClock, Check, Inbox, type LucideIcon, Sun } from 'lucide-react-native';
import { createContext, type ReactNode, useContext, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withDelay, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { remindPresets } from '../../../src/shared/remind';
import { type Call, calls } from '../lib/link/calls';
import type { ConvSummary } from '../lib/link/protocol';
import { store } from '../lib/store';
import { spring } from '../lib/theme';
import { type CategoryKey, type TriageOption, whenWords } from '../lib/triage';
import { Options } from './Options';
import { haptic, T, toneBg, toneInk, type Tone } from './ui';

/**
 * Settling and snoozing chats (BLG-1446), the same from a row's swipe, its long-press and a chat's
 * •••: the row moves at once (`useMoves`), a toast says where it went with Undo, and Remind Me
 * Later asks when in one sheet.
 */

/** Each action as it's drawn: its icon, its word, its tone. */
export const TRIAGE_LOOK: Record<TriageOption, { readonly Icon: LucideIcon; readonly label: string; readonly sub: string; readonly tone: Tone }> = {
  settle: { Icon: Check, label: 'Settle', sub: 'Out of your inbox until something new happens', tone: 'mint' },
  snooze: { Icon: AlarmClock, label: 'Later', sub: 'Quiet until a time you pick, then a reminder', tone: 'butter' },
  wake: { Icon: Sun, label: 'Show now', sub: 'Back to your inbox now, no reminder', tone: 'sky' },
  unsettle: { Icon: Inbox, label: 'To inbox', sub: 'Back to your inbox', tone: 'sky' },
};

// ---- what you just moved, until the Mac's view says the same

let moves = new Map<string, { readonly to: CategoryKey; readonly at: number }>();
const listeners = new Set<() => void>();
const move = (topic: string, to: CategoryKey): void => {
  moves = new Map(moves).set(topic, { to, at: Date.now() });
  for (const l of listeners) l();
};
/** The chats you just moved and where to (lib/triage.ts `movedCategory` applies them). */
export function useMoves(): ReadonlyMap<string, { readonly to: CategoryKey; readonly at: number }> {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => moves,
  );
}

/** A category changes only while the Mac can answer: a queued reminder could come before it arrives. */
function send(call: Call, undo?: () => void): Promise<boolean> {
  return store.call(call, { queue: false }).then(
    () => true,
    (e: Error) => {
      undo?.();
      store.toast({ text: e.message, tone: 'error' });
      return false;
    },
  );
}

/** Settle, wake or un-settle a chat now; Later goes through `RemindSheet` (it needs a time). */
export function triage(c: Pick<ConvSummary, 'topic' | 'title' | 'category'>, how: Exclude<TriageOption, 'snooze'>): void {
  haptic.commit();
  const was = (c.category ?? 'active') as CategoryKey;
  const back = () => move(c.topic, was);
  if (how === 'settle') {
    move(c.topic, 'settled');
    void send(calls.settle(c.topic), back).then((ok) => ok && store.toast({ text: `Settled “${c.title}”`, tone: 'ok', action: { label: 'Undo', run: () => (move(c.topic, 'active'), void send(calls.unsettle(c.topic))) } }));
    return;
  }
  move(c.topic, 'active');
  void send(how === 'wake' ? calls.wake(c.topic) : calls.unsettle(c.topic), back).then((ok) => ok && store.toast({ text: `“${c.title}” is back in your inbox`, tone: 'info' }));
}

/** Later: one tap on when (In 1 hour, Tomorrow morning…), then it's quiet until then, with Undo. */
export function RemindSheet({ chat, onClose, after }: { readonly chat: Pick<ConvSummary, 'topic' | 'title' | 'category'> | undefined; readonly onClose: () => void; readonly after?: () => void }) {
  return (
    <Options
      window
      visible={Boolean(chat)}
      onClose={onClose}
      title="Remind me"
      options={
        chat
          ? remindPresets(Date.now()).map((p) => ({
              Icon: AlarmClock,
              label: p.label,
              sub: whenWords(p.at),
              onPress: () => {
                haptic.commit();
                const was = (chat.category ?? 'active') as CategoryKey;
                move(chat.topic, 'snoozed');
                void send(calls.snooze(chat.topic, p.at), () => move(chat.topic, was)).then(
                  (ok) => ok && store.toast({ text: `Later: reminds you ${whenWords(p.at)}`, tone: 'info', action: { label: 'Undo', run: () => (move(chat.topic, was), void send(calls.wake(chat.topic))) } }),
                );
                after?.();
              },
            }))
          : []
      }
    />
  );
}

/** Was this row just swiped? Its tap waits: letting go of a swipe is not a tap on the row. */
const Swiped = createContext<() => boolean>(() => false);
export const useSwiped = (): (() => boolean) => useContext(Swiped);

/** How far a swipe goes before letting go does it, as a share of the row's width. */
const COMMIT = 0.28;

/**
 * A row you swipe, as in Mail: to the left for its trailing action (Settle), to the right for its
 * leading one (Later). Past the line the action's color fills in and the phone ticks; letting go
 * there does it. Short of it, the row springs back. A tap still opens the row.
 */
export function SwipeRow({ children, left, right, onLeft, onRight }: { readonly children: ReactNode; readonly left?: TriageOption | undefined; readonly right?: TriageOption | undefined; readonly onLeft?: () => void; readonly onRight?: () => void }) {
  const [width, setWidth] = useState(0);
  const x = useSharedValue(0);
  const armed = useSharedValue(0);
  const fire = (dir: 'left' | 'right') => (dir === 'left' ? onLeft?.() : onRight?.());
  const lastSwipe = useRef(0);
  const mark = () => {
    lastSwipe.current = Date.now();
  };
  const pan = usePanGesture({
    onActivate: () => {
      'worklet';
      scheduleOnRN(mark);
    },
    activeOffsetX: [-14, 14],
    failOffsetY: [-10, 10],
    enabled: Boolean(left || right),
    onUpdate: (e) => {
      'worklet';
      const t = e.translationX;
      // Only toward a side that has an action; past the line it drags heavier.
      const v = (t < 0 && !left) || (t > 0 && !right) ? t * 0.12 : t;
      const line = width * COMMIT;
      x.value = Math.abs(v) > line ? Math.sign(v) * (line + (Math.abs(v) - line) * 0.35) : v;
      const now = (left && x.value < -line) || (right && x.value > line) ? 1 : 0;
      if (now !== armed.value) {
        armed.value = now;
        scheduleOnRN(haptic.tap);
      }
    },
    onDeactivate: (e) => {
      'worklet';
      scheduleOnRN(mark);
      const line = width * COMMIT;
      const goLeft = Boolean(left) && (x.value < -line || (x.value < -40 && e.velocityX < -900));
      const goRight = Boolean(right) && (x.value > line || (x.value > 40 && e.velocityX > 900));
      armed.value = 0;
      if (goLeft && left !== undefined) {
        // Settle and the like slide out (the list drops the row); Later springs back and asks when.
        // Out, then back in place a moment later (by then the list has moved the row elsewhere).
        x.value = withSequence(withTiming(-width, { duration: 180 }), withDelay(700, withTiming(0, { duration: 0 })));
        scheduleOnRN(fire, 'left');
      } else if (goRight) {
        x.value = withSpring(0, spring.snappy);
        scheduleOnRN(fire, 'right');
      } else x.value = withSpring(0, spring.snappy);
    },
  });
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const leadStyle = useAnimatedStyle(() => ({ opacity: x.value > 0 ? interpolate(x.value, [0, width * COMMIT], [0.35, 1], 'clamp') : 0 }));
  const trailStyle = useAnimatedStyle(() => ({ opacity: x.value < 0 ? interpolate(-x.value, [0, width * COMMIT], [0.35, 1], 'clamp') : 0 }));
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ overflow: 'hidden' }}>
      {right ? <Behind option={right} side="lead" style={leadStyle} /> : null}
      {left ? <Behind option={left} side="trail" style={trailStyle} /> : null}
      <GestureDetector gesture={pan}>
        <Animated.View style={row}>
          <Swiped.Provider value={() => Date.now() - lastSwipe.current < 450}>{children}</Swiped.Provider>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** What a swipe uncovers: the action's tone edge to edge, its icon and word at the side it comes from. */
function Behind({ option, side, style }: { readonly option: TriageOption; readonly side: 'lead' | 'trail'; readonly style: object }) {
  const look = TRIAGE_LOOK[option];
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: toneBg(look.tone), flexDirection: 'row', alignItems: 'center', justifyContent: side === 'lead' ? 'flex-start' : 'flex-end', paddingHorizontal: 22, gap: 8 }, style]}>
      <look.Icon color={toneInk(look.tone)} size={18} strokeWidth={2} />
      <T v="callout" c={toneInk(look.tone)} style={{ fontWeight: '700' }}>
        {look.label}
      </T>
    </Animated.View>
  );
}
