import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeFrame, parseClientFrame, parseDaemonFrame } from '../src/ipc/protocol.js';
import { MachineDoor } from '../src/machines/door.js';
import type { Machines } from '../src/machines/machines.js';
import { MAX_PER_COMPUTER, MachineOutbox, OUTBOX_FILE, type Sent } from '../src/machines/outbox.js';
import { waitFor } from './helpers.js';

/** BLG-1333: words sent to an offline computer wait, and send themselves in order when it's back. */

const MINI = '0123456789abcdef';
const BOX = 'fedcba9876543210';
const file = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-outbox-')), OUTBOX_FILE);
const submit = (text: string, channel = 'ws:a1') => [text, { channel }] as const;

describe('the outbox', () => {
  it('keeps messages per computer and conversation, oldest first, and a restart keeps them', () => {
    const f = file();
    const box = new MachineOutbox(f, { now: () => 5 });
    const one = box.add(MINI, 'session.submit', submit('first'));
    box.add(MINI, 'session.submit', submit('second'));
    box.add(MINI, 'session.submit', submit('elsewhere', 'ws:b2'));
    box.add(BOX, 'session.submit', submit('other computer'));
    expect(box.list(MINI, 'ws:a1').map((i) => i.text)).toEqual(['first', 'second']);
    expect(box.list(MINI)).toHaveLength(3);
    const again = new MachineOutbox(f);
    expect(again.list(MINI, 'ws:a1')).toEqual([
      { id: one, channel: 'ws:a1', text: 'first', at: 5 },
      expect.objectContaining({ text: 'second' }),
    ]);
  });

  it('Cancel removes one, and only it', () => {
    const box = new MachineOutbox(file());
    const one = box.add(MINI, 'session.submit', submit('first'));
    box.add(MINI, 'session.submit', submit('second'));
    expect(box.cancel(one)).toBe(true);
    expect(box.cancel(one)).toBe(false);
    expect(box.list(MINI).map((i) => i.text)).toEqual(['second']);
  });

  it('only messages wait; and it’s capped', () => {
    const box = new MachineOutbox(file());
    expect(() => box.add(MINI, 'workspaces.stop', ['x'])).toThrow(/doesn’t wait/);
    expect(() => box.add(MINI, 'session.submit', submit('x'.repeat(70_000)))).toThrow(/too long/);
    for (let i = 0; i < MAX_PER_COMPUTER; i++) box.add(MINI, 'session.submit', submit(`${i}`));
    expect(() => box.add(MINI, 'session.submit', submit('one more'))).toThrow(/already wait/);
  });

  it('keeps what your phone asks of a computer it can’t reach: a question, a message, a new worktree (BLG-1432)', async () => {
    const box = new MachineOutbox(file());
    box.add(MINI, 'companion.ask', [{ target: { project: 'p1' }, text: 'How does login work?' }]);
    box.add(MINI, 'companion.ask', [{ target: { topic: 'conv:ws:a1' }, text: 'And the tests?' }]);
    box.add(MINI, 'workspaces.startWorktree', ['p1', 'Fix the redirect', { quiet: true }]);
    expect(box.list(MINI).map((i) => [i.channel, i.text])).toEqual([
      ['new', 'How does login work?'],
      ['ws:a1', 'And the tests?'],
      ['new', 'Fix the redirect'],
    ]);
    expect(box.list(MINI, 'ws:a1').map((i) => i.text)).toEqual(['And the tests?']);
    const sent: string[] = [];
    expect(await box.flush(MINI, async (method) => (sent.push(method), 'sent'))).toBe(3);
    expect(sent).toEqual(['companion.ask', 'companion.ask', 'workspaces.startWorktree']);
  });

  it('sends in order; a link that’s gone stops it and the rest wait; a refused one is dropped', async () => {
    const box = new MachineOutbox(file());
    for (const t of ['a', 'b', 'c', 'd']) box.add(MINI, 'session.submit', submit(t));
    const sent: string[] = [];
    const answers: Sent[] = ['sent', 'refused', 'unreachable'];
    expect(await box.flush(MINI, async (_m, args) => (sent.push(args[0] as string), answers.shift() ?? 'sent'))).toBe(1);
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(box.list(MINI).map((i) => i.text)).toEqual(['c', 'd']);
    expect(await box.flush(MINI, async () => 'sent')).toBe(2);
    expect(box.list(MINI)).toEqual([]);
  });
});

/** A link to the computer, as the test drives it. */
class FakeLink extends EventEmitter {
  isOpen = true;
  readonly sent: string[] = [];
  send(text: string): void {
    this.sent.push(text);
  }
  close(): void {
    this.isOpen = false;
    this.emit('close', 1000);
  }
  terminate(): void {
    this.close();
  }
  ping(): void {}
}

/** The app's screen on the computer. */
class FakeScreen extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly got: string[] = [];
  send(text: string): void {
    this.got.push(text);
  }
  close(): void {
    this.readyState = 3;
  }
  say(frame: object): void {
    this.emit('message', Buffer.from(encodeFrame(frame as never)), false);
  }
}

describe('the door, with the computer offline', () => {
  it('a message waits, shows as waiting, and goes in order once the computer says welcome', async () => {
    const outbox = new MachineOutbox(file());
    let dial: (link: FakeLink) => void = () => undefined;
    let tries = 0;
    const machines = {
      book: { get: () => ({ name: 'mini' }) },
      drives: () => true,
      openLink: () => {
        tries += 1;
        // Offline at first; the second try waits until the test brings the computer back.
        return tries === 1 ? Promise.reject(new Error('asleep')) : new Promise<FakeLink>((resolve) => (dial = resolve));
      },
    } as unknown as Machines;
    const door = new MachineDoor(machines, { outbox, backoffMs: [10] });
    const screen = new FakeScreen();
    door.open(MINI, screen as never, { t: 'hello', token: 't', caps: [] } as never);
    await waitFor(() => tries === 2);

    screen.say({ t: 'call', id: 'c1', method: 'session.submit', args: submit('hello there') });
    screen.say({ t: 'call', id: 'c2', method: 'session.submit', args: submit('and this') });
    screen.say({ t: 'call', id: 'c3', method: 'workspaces.stop', args: ['a1'] });
    const results = screen.got.map((t) => parseDaemonFrame(t)).filter((f) => f.t === 'result');
    expect(results).toEqual([
      expect.objectContaining({ id: 'c1', ok: true, value: { waiting: expect.any(String) } }),
      expect.objectContaining({ id: 'c2', ok: true }),
      // A call that changes things at once still fails fast.
      expect.objectContaining({ id: 'c3', ok: false, error: expect.stringContaining('can’t be reached') }),
    ]);
    expect(outbox.list(MINI, 'ws:a1').map((i) => i.text)).toEqual(['hello there', 'and this']);

    // Back: it says welcome, and what waited goes, one at a time, in order.
    const link = new FakeLink();
    dial(link);
    await waitFor(() => link.sent.length === 1);
    link.emit('message', encodeFrame({ t: 'welcome', clientId: 'x', version: '0.9.0', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 }));
    const calls = (): { id: string; args: unknown[] }[] => link.sent.map((t) => parseClientFrame(t)).flatMap((f) => (f?.t === 'call' ? [{ id: f.id, args: f.args }] : []));
    await waitFor(() => calls().length === 1);
    expect(calls()[0]!.args[0]).toBe('hello there');
    link.emit('message', encodeFrame({ t: 'result', id: calls()[0]!.id, ok: true, value: undefined }));
    await waitFor(() => calls().length === 2);
    expect(calls()[1]!.args[0]).toBe('and this');
    link.emit('message', encodeFrame({ t: 'result', id: calls()[1]!.id, ok: true, value: undefined }));
    await waitFor(() => outbox.list(MINI).length === 0);
    door.closeAll('done');
  });
});
