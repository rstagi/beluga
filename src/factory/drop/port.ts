import { type ControlCall, type ViewMessage, answer, viewOf } from './control.js';
import type { DropCore } from './core.js';
import type { Isolation } from './supervisor.js';

/** What the factory's daemon needs of its drop (BLG-1565): the process (supervisor.ts), or one in-process in tests. */
export interface DropPort {
  start(): Promise<string>;
  readonly address: string | undefined;
  readonly isolation: Isolation;
  setView(view: ViewMessage): void;
  call<T = unknown>(call: ControlCall): Promise<T>;
  stop(): Promise<void>;
}

/** A drop in this process, on `core` (tests; its listener is started by the caller). */
export function inProcessDrop(core: DropCore, address: () => string, rekey: () => Promise<string> = async () => address()): DropPort {
  return {
    start: async () => address(),
    get address() {
      return address();
    },
    isolation: 'process',
    setView: (view) => {
      core.view = viewOf(view, address());
    },
    call: <T>(call: ControlCall) => answer({ core, address, rekey }, call) as Promise<T>,
    stop: async () => undefined,
  };
}
