import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { clearDaemonInfo, releaseLock, runningDaemon } from '../src/daemon/files.js';
import { type RunningDaemon, startDaemon } from '../src/daemon/main.js';
import { IPC_VERSION, encodeFrame } from '../src/ipc/protocol.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import type { MessageSocket } from '../src/net/transport.js';
import { waitFor } from './helpers.js';

/**
 * Closing Beluga's window (BLG-1425): the app hides the window and its page's screen may go, but
 * the engine the app started (--keep-alive) keeps running, and so does the link one of your other
 * devices has to it: work that device starts here keeps going, and its questions still ring there.
 */

const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  releaseLock();
});

/** The engine's end of a device link, in memory: it keeps what the engine sends. */
class LinkEnd extends EventEmitter implements MessageSocket {
  isOpen = true;
  readonly heard: string[] = [];
  send(data: string): void {
    if (this.isOpen) this.heard.push(data);
  }
  close(code = 1000): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.emit('close', code);
  }
  terminate(): void {
    this.close(1006);
  }
  ping(): void {}
}

const MACBOOK = { kind: 'device', id: 'a1b2c3d4e5f60718', name: 'MacBook' } as const;

describe('closing the window', () => {
  it('keeps the engine and your other device’s link to it', async () => {
    const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '1.0.0', keepAlive: true, lingerMs: 30, firstClientMs: 30 });
    running.push(d);
    // The window's page, and your MacBook linked to this computer.
    const window = await SocketClient.connect({ url: `ws://127.0.0.1:${d.port}`, token: d.token, kind: 'mac', version: '1.0.0' });
    const link = new LinkEnd();
    d.server.adoptMachine(link, encodeFrame({ t: 'hello', token: 'x'.repeat(32), ipc: IPC_VERSION, kind: 'mac', version: '1.0.0', caps: [] }), MACBOOK);
    await waitFor(() => d.server.clients.size === 2 && d.core.session.store.getState().askers[MACBOOK.id] === true);

    // Close: the window's screen goes, and well past the time a screen-less engine would wait.
    window.close();
    await waitFor(() => d.server.clients.size === 1);
    await new Promise((r) => setTimeout(r, 150));

    expect(runningDaemon()).toMatchObject({ port: d.port, keepAlive: true });
    expect(link.isOpen).toBe(true);
    expect(d.server.clients.list().map((c) => c.kind)).toEqual(['machine']);
    // The MacBook still counts as here, so its work's questions ring on it.
    expect(d.core.session.store.getState().askers[MACBOOK.id]).toBe(true);

    // And it still drives this computer: a call over the link is answered.
    const before = link.heard.length;
    link.emit('message', encodeFrame({ t: 'call', id: 'c1', method: 'session.copyLastAnswer', args: [] }));
    await waitFor(() => link.heard.slice(before).some((f) => f.includes('"c1"')));
  });
});
