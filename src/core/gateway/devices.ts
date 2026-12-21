import type { ShellReply } from './serve.js';

/**
 * Your own devices as the gateway sees them (BLG-1414): your other Mac, your Windows PC, a computer
 * you drive. Your agent finds them by name in who_can and runs a command or gets a file there with
 * run_on and get_file, over the link your devices already use (src/machines), as you: you own them,
 * so nobody is asked. The machines side fills this port (machines/own-devices.ts).
 */

/** Task peer ids for your devices start with this (never a network peer id). */
export const DEVICE_PREFIX = 'device:';

export const isDevicePeer = (peerId: string): boolean => peerId.startsWith(DEVICE_PREFIX);

/** One device of yours, as who_can lists it. */
export interface OwnDevice {
  /** Its machine id (machines.json). */
  readonly id: string;
  /** The name the app shows for it. */
  readonly name: string;
  readonly online: boolean;
  /** "online", "offline · last seen 3 h ago", "not asked yet". */
  readonly status: string;
  readonly platform?: string;
  readonly projects: readonly string[];
  /** Why it can't take a command or a file now, in plain words (it's closed to your devices, or speaks another protocol). */
  readonly cannot?: string;
  readonly beluga?: string;
}

export interface DeviceRunAsk {
  readonly command: string;
  readonly cwd?: string;
  readonly timeoutSec: number;
}

/** A job for the agent on one of your devices (BLG-1420, ask_person): a chat of its own there takes it. */
export interface DeviceJob {
  /** This side's task id: the same one starts one chat there. */
  readonly id: string;
  readonly ask: string;
  readonly summary?: string;
  /** One of its projects, by name. */
  readonly project?: string;
  /** This device and the chat that asks (its card there says where it came from). */
  readonly from: { readonly device: string; readonly name: string; readonly chat?: string; readonly title?: string; readonly agent?: string };
}

/** How a job there went: its chat's final answer, or why it ended without one. */
export interface DeviceJobResult {
  readonly status: 'done' | 'failed';
  readonly answer: string;
}

export interface DevicePort {
  list(): readonly OwnDevice[];
  /** Run one command there (no input); rejects with plain words when the device can't be reached. */
  run(id: string, ask: DeviceRunAsk): Promise<ShellReply>;
  /** Copy a file there (its whole path) to `to` on this computer → its size. */
  fetch(id: string, file: string, to: string, signal: AbortSignal): Promise<number>;
  /**
   * Hand a job to the agent there (a chat of its own there takes it) and wait for its answer.
   * `started` hears the chat's title once it took it. Rejects with plain words when the device
   * can't be reached, or stays unreachable too long while it works.
   */
  ask(id: string, job: DeviceJob, started: (title: string) => void, signal: AbortSignal): Promise<DeviceJobResult>;
  /** Work over one link to it: its daemon's methods, called as you (a move: BLG-1536). */
  link?<T>(id: string, work: (remote: { call(method: string, ...args: unknown[]): Promise<unknown> }) => Promise<T>): Promise<T>;
}
