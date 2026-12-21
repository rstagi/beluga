import { useFocusEffect } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { BackHandler, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardProgress } from '../lib/keyboard';
import { scheduleOnRN } from 'react-native-worklets';
import { color, elevation, spring } from '../lib/theme';
import { KeyboardLift } from './KeyboardLift';

/**
 * A bottom sheet: springs up, dims what's behind, drags down to put away (a flick is enough).
 * Rendered over everything in its screen, so render it at the screen's level, never inside a
 * scrolling list (it would cover only its own patch of the list). Not a separate window: what a
 * sheet opens (the viewer, the reader) must come up over it. On a tab, where the tab bar sits over
 * the screen, `window` puts it in a window of its own above everything (for a sheet that opens
 * nothing). The gesture runs on the UI thread.
 */
export function Sheet({ visible, onDismiss, children, header, maxHeight = 0.86, window = false }: { readonly visible: boolean; readonly onDismiss: () => void; readonly children: ReactNode; /** The top part, which drags the sheet. */ readonly header?: ReactNode; readonly maxHeight?: number; readonly window?: boolean }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const y = useSharedValue(height);
  const drag = useSharedValue(0);
  // With the keyboard up, the home indicator (and Android's bar) is under it: the sheet drops that inset, so the field sits on the keyboard.
  const keyboard = useKeyboardProgress();
  const foot = useAnimatedStyle(() => ({ paddingBottom: 8 + insets.bottom * (1 - keyboard.value) }));

  useEffect(() => {
    if (visible) {
      setMounted(true);
      drag.value = 0;
      y.value = withSpring(0, { stiffness: 300, damping: 32, mass: 0.9 });
    } else if (mounted) {
      // Only once it's fully down: opened again on its way down, the spring up cancels this, and the sheet stays.
      y.value = withTiming(height, { duration: 240 }, (done) => {
        if (done) scheduleOnRN(setMounted, false);
      });
    }
  }, [visible]);

  const close = () => onDismiss();
  // Back puts the sheet away (not the screen under it), while its screen is the one shown: with
  // the viewer opened from the sheet on top, Back closes the viewer first.
  useFocusEffect(
    useCallback(() => {
      if (!visible) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => (onDismiss(), true));
      return () => sub.remove();
    }, [visible, onDismiss]),
  );
  const pan = usePanGesture({
    activeOffsetY: 8,
    failOffsetX: [-20, 20],
    onUpdate: (e) => {
      'worklet';
      drag.value = Math.max(0, e.translationY) + Math.min(0, e.translationY) * 0.15;
    },
    onDeactivate: (e) => {
      'worklet';
      if (drag.value > 120 || e.velocityY > 900) {
        y.value = withTiming(height, { duration: 220 });
        scheduleOnRN(close);
      } else drag.value = withSpring(0, spring.bouncy);
    },
  });

  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: y.value + drag.value }] }));
  const dim = useAnimatedStyle(() => ({ opacity: interpolate(y.value + drag.value, [0, height * 0.6], [1, 0], 'clamp') }));
  if (!mounted) return null;
  const body = (
    <View style={[StyleSheet.absoluteFill, { zIndex: 50 }]} pointerEvents="box-none">
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.scrim }, dim]}>
        <Pressable style={{ flex: 1 }} onPress={close} accessibilityLabel="Close" />
      </Animated.View>
      {/* The card sits at the bottom of a layer the keyboard lifts (as the code entry's screen is), so a field, its chips and Send stay above it (BLG-46). */}
      <KeyboardLift style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <Animated.View style={[{ maxHeight: height * maxHeight, flexShrink: 1 }, sheet]}>
          <Animated.View style={[{ borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: elevation.card.surface, borderWidth: 1, borderBottomWidth: 0, borderColor: elevation.card.border, maxHeight: height * maxHeight, flexShrink: 1, overflow: 'hidden' }, foot]}>
            <GestureDetector gesture={pan}>
              <View>
                <View style={{ alignItems: 'center', paddingTop: 10, paddingBottom: 6 }}>
                  <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: color.hairlineStrong }} />
                </View>
                {header}
              </View>
            </GestureDetector>
            {children}
          </Animated.View>
        </Animated.View>
      </KeyboardLift>
    </View>
  );
  return window ? (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <GestureHandlerRootView style={{ flex: 1 }}>{body}</GestureHandlerRootView>
    </Modal>
  ) : (
    body
  );
}
