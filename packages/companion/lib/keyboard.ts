import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import type { SharedValue } from 'react-native-reanimated';

/** How far the keyboard is up, 0 to 1, frame by frame (lib/keyboard.web.ts: always 0, the browser moves the page itself). */
export function useKeyboardProgress(): SharedValue<number> {
  return useReanimatedKeyboardAnimation().progress;
}
