import { type DaemonFrame, IPC_VERSION, encodeFrame, parseDaemonFrame } from '../ipc/protocol.js';
import { LINK_TOKEN } from '../machines/door.js';
import type { MessageSocket } from '../net/transport.js';

/**
 * One call on a factory as a member (BLG-1569), over a fresh link of this app's: say hello as a
 * screen of kind cli (the factory adopts it as this member), wait for the welcome, make the call,
 * take its result, and close. What a NeedsYou button or a refresh of the factory's view needs,
 * without a screen of the app open on it.
 */
export function callOverLink(socket: MessageSocket, version: string, method: string, args: readonly unknown[], timeoutMs = 20_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
      socket.close(1000);
    };
    const timer = setTimeout(() => finish(() => reject(new Error('The factory didn’t answer in time'))), timeoutMs);
    timer.unref?.();
    socket.on('message', (text) => {
      let frame: DaemonFrame;
      try {
        frame = parseDaemonFrame(text);
      } catch {
        return;
      }
      if (frame.t === 'welcome') return socket.send(encodeFrame({ t: 'call', id: 'factory-1', method, args: [...args] }));
      if (frame.t === 'bye') return finish(() => reject(new Error(frame.reason)));
      if (frame.t !== 'result' || frame.id !== 'factory-1') return;
      finish(() => (frame.ok ? resolve(frame.value) : reject(new Error(frame.error ?? 'It failed'))));
    });
    socket.once('close', () => finish(() => reject(new Error('The factory closed the link'))));
    socket.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'cli', version, caps: [] }));
  });
}
