import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { DevicePort, OwnDevice } from '../../src/core/gateway/devices.js';
import { Gateway } from '../../src/core/gateway/gateway.js';
import { Store, initialState } from '../../src/core/store.js';
import { encodeFrame } from '../../src/ipc/protocol.js';
import type { MachineRecord } from '../../src/machines/book.js';
import type { MachineView } from '../../src/machines/machines.js';
import { ownDevicesPort } from '../../src/machines/own-devices.js';
import type { MessageSocket } from '../../src/net/transport.js';

/**
 * Your own devices for your agent (BLG-1414): who_can lists them by name, run_on and get_file reach
 * them as you and the result comes back as a friend's does, and one that can't take it says why.
 */

const pc: OwnDevice = { id: 'pc1', name: 'DESKTOP-JJENJP1', online: true, status: 'online', platform: 'windows', projects: ['beluga'] };

function gateway(devices: readonly OwnDevice[], port: Partial<DevicePort>): { gw: Gateway; resumes: string[] } {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: 'me', isHost: false });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-own-devices-'));
  const resumes: string[] = [];
  const full: DevicePort = {
    list: () => devices,
    run: async () => ({ ok: false, error: 'no run' }),
    fetch: async () => 0,
    ask: async () => ({ status: 'failed', answer: 'no ask' }),
    ...port,
  };
  const gw = new Gateway({
    store,
    dir,
    scratch: dir,
    selfId: () => 'me',
    selfName: () => 'Kay',
    agent: () => undefined,
    approve: () => {
      throw new Error('Nothing asks for your own devices');
    },
    resume: (_channel, prompt) => void resumes.push(prompt),
    projectRoot: () => undefined,
    projects: () => [],
    loadNote: () => '',
    saveNote: () => undefined,
    devices: () => full,
  });
  return { gw, resumes };
}

describe('your own devices in the gateway', () => {
  it('who_can lists them as yours, and run_on by name brings the output back to your agent', async () => {
    let asked: unknown;
    const { gw, resumes } = gateway([pc], {
      run: async (id, ask) => {
        asked = { id, ...ask };
        return { ok: true, exitCode: 0, output: 'log line', cwd: '~', ms: 5 };
      },
    });
    const listed = gw.whoCan('shell').find((c) => c.name === pc.name);
    expect(listed).toMatchObject({ via: 'device', yours: true, your_trust: 'full', asks_you_first: false, fits: true, projects: ['beluga'] });
    const t = gw.ask({ person: 'desktop-jjenjp1', kind: 'run', command: 'type beluga.log', ask: 'type beluga.log', by: 'agent', conversation: 'room' });
    expect(t.state).toBe('working');
    // Nobody waits with wait_for: your agent's conversation goes on with the result, as with a friend's.
    await vi.waitFor(() => expect(gw.get(t.id)?.state).toBe('done'));
    const done = gw.get(t.id)!;
    expect(asked).toEqual({ id: 'pc1', command: 'type beluga.log', timeoutSec: 120 });
    expect(done.state).toBe('done');
    expect(done.result?.summary).toContain('Exit code 0 on DESKTOP-JJENJP1');
    expect(done.result?.data).toMatchObject({ exitCode: 0, output: 'log line' });
    expect(resumes).toHaveLength(1);
    expect(resumes[0]).toContain('log line');
    gw.stop();
  });

  it('get_file saves the file under the task, as a friend’s file is', async () => {
    const { gw } = gateway([pc], {
      fetch: async (_id, file, to) => {
        expect(file).toBe('C:\\Users\\kay\\.beluga\\daemon.log');
        await import('node:fs/promises').then((fs) => fs.writeFile(to, 'hello'));
        return 5;
      },
    });
    const t = gw.ask({ person: pc.name, kind: 'file', path: 'C:\\Users\\kay\\.beluga\\daemon.log', ask: '', by: 'agent' });
    const done = await gw.wait(t.id, 2_000);
    expect(done.state).toBe('done');
    const file = done.result?.files[0];
    expect(file?.name).toBe('daemon.log');
    expect(readFileSync(file!.path!, 'utf8')).toBe('hello');
    gw.stop();
  });

  it('ask_person hands a job to the agent there, and its answer comes back into the asking conversation', async () => {
    let job: unknown;
    const { gw, resumes } = gateway([pc], {
      ask: async (id, j, started) => {
        job = { device: id, ...j };
        started('Why the window buttons fail');
        return { status: 'done', answer: 'The buttons fail because of the frameless window.' };
      },
    });
    expect(gw.whoCan('project').find((c) => c.name === pc.name)).toMatchObject({ yours: true, fits: true, claude: true });
    const t = gw.ask({ person: pc.name, ask: 'Find why the window buttons fail', summary: 'debug window buttons', project: 'Beluga', by: 'agent', conversation: 'room' });
    expect(t.kind).toBe('ask');
    await vi.waitFor(() => expect(gw.get(t.id)?.state).toBe('done'));
    expect(job).toMatchObject({ device: 'pc1', ask: 'Find why the window buttons fail', summary: 'debug window buttons', project: 'Beluga', from: { device: 'me', chat: 'me/room' } });
    expect(gw.get(t.id)?.steps.at(-1)).toContain('in its chat “Why the window buttons fail”');
    expect(gw.get(t.id)?.result?.summary).toBe('The buttons fail because of the frameless window.');
    expect(resumes[0]).toContain('frameless window');
    gw.stop();
  });

  it('a device that can’t take it says so in words, never "Nobody called"', async () => {
    const { gw } = gateway([{ ...pc, cannot: 'DESKTOP-JJENJP1 doesn’t run work from your other devices' }, { ...pc, id: 'mac2', name: 'Studio', online: false, status: 'offline' }], {
      run: async () => {
        throw new Error('Studio is offline, so it can’t take this now.');
      },
    });
    expect(() => gw.ask({ person: pc.name, kind: 'run', command: 'ls', ask: 'ls', by: 'agent' })).toThrow(/doesn’t run work/);
    expect(() => gw.ask({ person: 'Studio', ask: 'fix it', project: 'nope', by: 'agent' })).toThrow(/Studio has no project called "nope"/);
    const t = gw.ask({ person: 'studio', kind: 'run', command: 'ls', ask: 'ls', by: 'agent' });
    const done = await gw.wait(t.id, 2_000);
    expect(done.state).toBe('failed');
    expect(done.result?.summary).toMatch(/Studio is offline/);
    expect(() => gw.ask({ person: 'nobody-here', kind: 'run', command: 'ls', ask: 'ls', by: 'agent' })).toThrow(/your own devices/);
    gw.stop();
  });
});

/** A link that answers like a device's daemon: welcome, then a result or a bye. */
function pretendLink(answer: (frame: { t: string; id?: string; method?: string }) => string | 'bye' | undefined): MessageSocket {
  const socket = new EventEmitter() as EventEmitter & { isOpen: boolean; send(t: string): void; close(): void; terminate(): void; ping(): void };
  socket.isOpen = true;
  socket.send = (text: string) => {
    const frame = JSON.parse(text) as { t: string; id?: string; method?: string };
    const reply = frame.t === 'hello' ? encodeFrame({ t: 'welcome', clientId: 'c', version: '1', ipc: 0, snapshot: {} as never, seq: 0, clients: 1 }) : answer(frame);
    if (reply === 'bye') {
      queueMicrotask(() => socket.emit('message', encodeFrame({ t: 'bye', reason: 'PC doesn’t run work from your other devices: turn on Let My Other Devices Run Work Here in its Settings.' })));
      queueMicrotask(() => socket.emit('close', 4003));
      return;
    }
    if (reply) queueMicrotask(() => socket.emit('message', reply));
  };
  socket.close = () => {
    socket.isOpen = false;
  };
  socket.terminate = socket.close;
  socket.ping = () => undefined;
  return socket as unknown as MessageSocket;
}

describe('a job on your device, over its link', () => {
  const record = { name: 'PC', cert: {} } as unknown as MachineRecord;
  const view = { id: 'pc1', name: 'PC', status: 'online', platform: 'windows', pairedAt: 0, skew: 'same' } as unknown as MachineView;
  const job = { id: 't_1', ask: 'fix it', from: { device: 'me', name: 'MacBook' } };

  it('starts a chat there, waits through a dropped link, and brings its answer back', async () => {
    let waits = 0;
    const answer = (f: { id?: string; method?: string }) => {
      if (f.method === 'machines.ask') return encodeFrame({ t: 'result', id: f.id!, ok: true, value: { message: 'm1', chat: 'ws:1', title: 'Fix it' } });
      waits += 1;
      return encodeFrame({ t: 'result', id: f.id!, ok: true, value: waits === 1 ? { state: 'working' } : { state: 'answered', answer: 'Fixed.' } });
    };
    let opens = 0;
    const open = async () => (++opens === 2 ? Promise.reject(new Error('dial failed')) : pretendLink(answer));
    const port = ownDevicesPort({ book: { get: () => record }, drives: () => true, openLink: open, list: () => [view] }, { version: '1', ask: { retryMs: 1, waitSec: 1 } });
    const titles: string[] = [];
    await expect(port.ask('pc1', job, (t) => titles.push(t), new AbortController().signal)).resolves.toEqual({ status: 'done', answer: 'Fixed.' });
    expect(titles).toEqual(['Fix it']);
    expect(opens).toBe(4);
  });

  it('an offline device says so, and one gone too long while it works ends the job in words', async () => {
    const offline = ownDevicesPort({ book: { get: () => record }, drives: () => true, openLink: () => Promise.reject(new Error('dial failed')), list: () => [{ ...view, status: 'offline' }] }, { version: '1' });
    await expect(offline.ask('pc1', job, () => undefined, new AbortController().signal)).rejects.toThrow(/PC is offline/);
    let opens = 0;
    let clock = 0;
    const started = (f: { id?: string }) => encodeFrame({ t: 'result', id: f.id!, ok: true, value: { message: 'm1', chat: 'ws:1', title: 'Fix it' } });
    const gone = ownDevicesPort({ book: { get: () => record }, drives: () => true, openLink: async () => (++opens === 1 ? pretendLink(started) : Promise.reject(new Error('dial failed'))), list: () => [view] }, { version: '1', ask: { retryMs: 1, giveUpMs: 60_000, now: () => (clock += 30_000) } });
    await expect(gone.ask('pc1', job, () => undefined, new AbortController().signal)).rejects.toThrow(/PC went offline while its agent worked on this.*chat “Fix it” there keeps/);
  });
});

describe('the link to your device', () => {
  const record = { name: 'PC', cert: {} } as unknown as MachineRecord;
  const view = { id: 'pc1', name: 'PC', status: 'online', platform: 'windows', pairedAt: 0, skew: 'same' } as unknown as MachineView;
  const links = (open: () => Promise<MessageSocket>, v: MachineView = view) => ({ book: { get: () => record }, drives: () => true, openLink: open, list: () => [v] });

  it('runs a command there and hands back its reply', async () => {
    const port = ownDevicesPort(links(async () => pretendLink((f) => (f.method === 'machines.exec' ? encodeFrame({ t: 'result', id: f.id!, ok: true, value: { ok: true, exitCode: 0, output: 'hi' } }) : undefined))), { version: '1' });
    expect(port.list()[0]).toMatchObject({ id: 'pc1', name: 'PC', online: true });
    await expect(port.run('pc1', { command: 'echo hi', timeoutSec: 5 })).resolves.toMatchObject({ ok: true, output: 'hi' });
  });

  it('says why in words: offline, turned away, or too old', async () => {
    const offline = ownDevicesPort(links(() => Promise.reject(new Error('dial failed')), { ...view, status: 'offline' }), { version: '1' });
    await expect(offline.run('pc1', { command: 'ls', timeoutSec: 5 })).rejects.toThrow(/PC is offline/);
    const closed = ownDevicesPort(links(async () => pretendLink(() => 'bye')), { version: '1' });
    await expect(closed.run('pc1', { command: 'ls', timeoutSec: 5 })).rejects.toThrow(/Let My Other Devices Run Work Here/);
    const old = ownDevicesPort(links(async () => pretendLink((f) => encodeFrame({ t: 'result', id: f.id!, ok: false, error: 'Unknown method machines.exec' }))), { version: '1' });
    await expect(old.run('pc1', { command: 'ls', timeoutSec: 5 })).rejects.toThrow(/older Beluga/);
  });
});
