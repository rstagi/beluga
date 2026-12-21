import { type SharedValue, useSharedValue } from 'react-native-reanimated';

/** The web build: the browser moves the page for its keyboard, so nothing here follows it. */
export function useKeyboardProgress(): SharedValue<number> {
  return useSharedValue(0);
}
