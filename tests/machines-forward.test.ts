import { EventEmitter } from 'node:events';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TunnelMux, listenNear, portInUse, serveMemberModels, serveTunnels } from '../src/machines/forward.js';
import { runnerPorts } from '../src/shared/factory-models.js';
import type { MessageSocket } from '../src/net/transport.js';

/** Byte tunnels to a computer (BLG-802): the port here, and what each side lets be opened. */

const stops: Array<() => void> = [];
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

/** Two ends of a link in memory, as an end-to-end link would carry text frames. */
function pair(): [MessageSocket, MessageSocket] {
  const make = (): MessageSocket & EventEmitter => {
    const e = new EventEmitter() as MessageSocket & EventEmitter & { other?: EventEmitter; open: boolean };
    e.open = true;
    Object.defineProperty(e, 'isOpen', { get: () => e.open });
    e.send = (text: string) => void setImmediate(() => e.other?.emit('message', text));
    e.close = () => {
      e.open = false;
      e.emit('close', 1000);
    };
    e.terminate = e.close;
    e.ping = () => undefined;
    return e;
  };
  const a = make() as ReturnType<typeof make> & { other?: EventEmitter };
  const b = make() as ReturnType<typeof make> & { other?: EventEmitter };
  a.other = b;
  b.other = a;
  return [a, b];
}

/** A free port this moment. */
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

describe('listening here', () => {
  it('takes the same port when it’s free, the next free one when it isn’t', async () => {
    const port = await freePort();
    const first = await listenNear(port, (s) => s.end());
    stops.push(first.close);
    expect(first.port).toBe(port);
    const second = await listenNear(port, (s) => s.end());
    stops.push(second.close);
    expect(second.port).toBeGreaterThan(port);
  });

  /** Someone's own server here on `host`, answering `own`. */
  async function ownServer(host: string): Promise<number> {
    // The probe hangs up at once: the server's side hears a reset.
    const s = net.createServer((sock) => sock.on('error', () => undefined).end('own'));
    await new Promise<void>((r) => s.listen({ host, port: 0, ...(host === '::' ? { ipv6Only: false } : {}) }, r));
    stops.push(() => void s.close());
    return (s.address() as net.AddressInfo).port;
  }

  const read = (host: string, port: number): Promise<string> =>
    new Promise((resolve) => {
      const c = net.connect(port, host);
      let text = '';
      c.on('data', (d) => (text += String(d)));
      c.on('close', () => resolve(text));
      c.on('error', () => resolve(`refused on ${host}`));
    });

  for (const host of ['::', '0.0.0.0'] as const) {
    it(`never covers a server here on ${host}: the forward takes a later port, and localhost still reaches it`, async () => {
      const port = await ownServer(host);
      expect(await portInUse(port)).toBe(true);
      const fwd = await listenNear(port, (s) => s.on('error', () => undefined).end('forward'));
      stops.push(fwd.close);
      expect(fwd.port).toBeGreaterThan(port);
      expect(await read('127.0.0.1', port)).toBe('own');
      if (host === '::') expect(await read('::1', port)).toBe('own');
      expect(await read('127.0.0.1', fwd.port)).toBe('forward');
    });
  }

  it('a port held on 127.0.0.1 alone still falls back', async () => {
    const port = await ownServer('127.0.0.1');
    const fwd = await listenNear(port, (s) => s.on('error', () => undefined).end('forward'));
    stops.push(fwd.close);
    expect(fwd.port).toBeGreaterThan(port);
    expect(await read('127.0.0.1', port)).toBe('own');
  });
});

describe('sharing a port the computer already uses', () => {
  it('is refused in plain words, and what runs there keeps it', async () => {
    const [appEnd, computerEnd] = pair();
    const port = await (async () => {
      const s = net.createServer((sock) => sock.on('error', () => undefined).end('the computer’s own'));
      await new Promise<void>((r) => s.listen({ host: '::', port: 0, ipv6Only: false }, r));
      stops.push(() => void s.close());
      return (s.address() as net.AddressInfo).port;
    })();
    const app = new TunnelMux(appEnd, { side: 'a', mayOpen: () => true });
    serveTunnels(computerEnd, { name: () => 'mini' });
    await expect(app.listen(port, true)).rejects.toThrow(`mini already uses port ${port}: stop what runs on it there, or share another port`);
    const got = await new Promise<string>((resolve) => {
      const c = net.connect(port, '127.0.0.1');
      let text = '';
      c.on('data', (d) => (text += String(d)));
      c.on('close', () => resolve(text));
    });
    expect(got).toBe('the computer’s own');
  });
});

describe('what each side lets be opened', () => {
  it('this Mac opens only a port shared with that computer; the computer’s side carries any', async () => {
    const [appEnd, computerEnd] = pair();
    let opened = 0;
    const target = net.createServer((s) => {
      opened += 1;
      s.end('from here');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    stops.push(() => target.close());
    const port = (target.address() as net.AddressInfo).port;
    // The app's side, sharing nothing; the computer asks it to open a port anyway.
    new TunnelMux(appEnd, { side: 'a', mayOpen: () => false });
    const computer = serveTunnels(computerEnd);
    const local = net.createServer((sock) => computer.carry(sock, port));
    await new Promise<void>((r) => local.listen(0, '127.0.0.1', r));
    stops.push(() => local.close());
    const got = await new Promise<string>((resolve) => {
      const c = net.connect((local.address() as net.AddressInfo).port, '127.0.0.1');
      let text = '';
      c.on('data', (d) => (text += String(d)));
      c.on('close', () => resolve(text));
      c.on('error', () => resolve(text));
    });
    expect(got).toBe('');
    expect(opened).toBe(0);
  });

  it('a computer may not pick an id of the app’s side', async () => {
    const [appEnd, computerEnd] = pair();
    const said: string[] = [];
    computerEnd.on('message', (t) => said.push(t));
    new TunnelMux(appEnd, { side: 'a', mayOpen: () => true, connect: () => new net.Socket() });
    computerEnd.send(JSON.stringify({ t: 'open', id: 'a1', port: 80 }));
    // Waits for the answer rather than a fixed 20 ms: a busy runner (Windows CI) takes longer.
    await vi.waitFor(() => expect(said.map((t) => JSON.parse(t).t)).toEqual(['close']), { timeout: 5_000 });
    // And nothing else comes after it.
    await new Promise((r) => setTimeout(r, 20));
    expect(said.map((t) => JSON.parse(t).t)).toEqual(['close']);
  });
});

describe('one stream to a port there, for this daemon’s own use (BLG-1521)', () => {
  /** An echo server on the computer, and the app's side of a tunnels link to it. */
  async function setUp(): Promise<{ app: TunnelMux; port: number; serverSide: Promise<net.Socket> }> {
    const [appEnd, computerEnd] = pair();
    let accepted!: (s: net.Socket) => void;
    const serverSide = new Promise<net.Socket>((r) => (accepted = r));
    const server = net.createServer((s) => {
      s.on('error', () => undefined);
      s.on('data', (d) => s.write(`echo:${String(d)}`));
      accepted(s);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    stops.push(() => server.close());
    serveTunnels(computerEnd, { connect: (p) => net.connect(p, '127.0.0.1') });
    const app = new TunnelMux(appEnd, { side: 'a', mayOpen: () => false });
    return { app, port: (server.address() as net.AddressInfo).port, serverSide };
  }

  it('carries bytes both ways, and closes there when this end does', async () => {
    const { app, port, serverSide } = await setUp();
    const stream = app.open(port);
    const got = new Promise<string>((resolve) => stream.once('data', (d: Buffer) => resolve(String(d))));
    stream.write('hello');
    expect(await got).toBe('echo:hello');
    const there = await serverSide;
    const closedThere = new Promise<void>((r) => there.once('close', () => r()));
    stream.end();
    await closedThere;
    await vi.waitFor(() => expect(app.size).toBe(0));
  });

  it('closes here when the server there hangs up', async () => {
    const { app, port, serverSide } = await setUp();
    const stream = app.open(port);
    stream.on('data', () => undefined);
    stream.write('hi');
    const closedHere = new Promise<void>((r) => stream.once('close', () => r()));
    (await serverSide).end();
    await closedHere;
    expect(stream.destroyed).toBe(true);
    await vi.waitFor(() => expect(app.size).toBe(0));
  });
});

describe('a factory’s models for a member (BLG-1626)', () => {
  /** A server on the factory's loopback that echoes, and a member's link to the factory. */
  async function echo(): Promise<number> {
    const server = net.createServer((s) => s.on('error', () => undefined).on('data', (d) => s.write(`echo:${String(d)}`)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    stops.push(() => server.close());
    return (server.address() as net.AddressInfo).port;
  }

  const talk = (app: TunnelMux, port: number): Promise<string> =>
    new Promise((resolve) => {
      const stream = app.open(port);
      let text = '';
      stream.on('data', (d: Buffer) => {
        text += String(d);
        stream.end();
      });
      stream.on('error', () => undefined);
      stream.once('close', () => resolve(text));
      stream.write('hi');
    });

  it('opens only its own local runners’ loopback ports, as they are now', async () => {
    const runner = await echo();
    const other = await echo();
    const [appEnd, factoryEnd] = pair();
    let runners = [{ id: 'local-1', kind: 'local' as const, endpoint: `http://127.0.0.1:${runner}/v1`, model: 'qwen3.8-flash-next', label: 'qwen' }];
    serveMemberModels(factoryEnd, () => new Set(runnerPorts(runners).map((p) => p.port)), { connect: (p) => net.connect(p, '127.0.0.1') });
    const app = new TunnelMux(appEnd, { side: 'a', mayOpen: () => false });
    expect(await talk(app, runner)).toBe('echo:hi');
    // Any other port there (sshd, a database) stays shut.
    expect(await talk(app, other)).toBe('');
    // The runner removed: its port shuts too.
    runners = [];
    expect(await talk(app, runner)).toBe('');
  });

  it('never asks to listen for a member', async () => {
    const [appEnd, factoryEnd] = pair();
    serveMemberModels(factoryEnd, () => new Set([8080]));
    const app = new TunnelMux(appEnd, { side: 'a', mayOpen: () => false });
    await expect(app.listen(8080, true)).rejects.toThrow(/Not here/);
  });

  it('takes only http runners on the loopback, one per port with its path', () => {
    const local = (endpoint: string, model: string) => ({ id: model, kind: 'local' as const, endpoint, model, label: model });
    expect(
      runnerPorts([
        local('http://127.0.0.1:8080/v1', 'a'),
        local('http://localhost:8080/v1/', 'b'),
        local('http://[::1]:11434', 'c'),
        local('http://10.0.0.5:8080/v1', 'lan'),
        local('https://127.0.0.1:8443/v1', 'tls'),
        { id: 'github', kind: 'github', label: 'GitHub' },
      ]),
    ).toEqual([
      { port: 8080, prefix: '/v1', models: ['a', 'b'] },
      { port: 11434, prefix: '', models: ['c'] },
    ]);
  });
});
