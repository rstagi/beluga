import { describe, expect, it } from 'vitest';
import { Desktop, type DesktopDeps, type Running } from '../src/machines/desktop/desktop.js';
import { displayOf, missingPrograms, pickSession, vncPassword, xvncArgs } from '../src/machines/desktop/model.js';
import { installWay, setupSteps } from '../src/machines/setup-model.js';

const argAfter = (args: readonly string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];

describe('Xvnc start arguments', () => {
  it('never listen beyond 127.0.0.1 and always carry the password file', () => {
    for (const port of [5901, 40_123, 65_535]) {
      const args = xvncArgs({ displayFd: 3, port, passwordFile: '/home/b/.beluga/desktop/passwd' });
      expect(args).toContain('-localhost');
      expect(argAfter(args, '-interface')).toBe('127.0.0.1');
      expect(argAfter(args, '-rfbport')).toBe(String(port));
      expect(argAfter(args, '-rfbauth')).toBe('/home/b/.beluga/desktop/passwd');
      expect(argAfter(args, '-SecurityTypes')).toBe('VncAuth');
      expect(argAfter(args, '-nolisten')).toBe('tcp');
      expect(argAfter(args, '-displayfd')).toBe('3');
      expect(args.join(' ')).not.toMatch(/0\.0\.0\.0|None|-rfbunixpath/);
    }
    expect(() => xvncArgs({ displayFd: 3, port: 5901, passwordFile: '' })).toThrow(/password/);
    expect(() => xvncArgs({ displayFd: 3, port: 0, passwordFile: '/p' })).toThrow();
  });

  it('picks Xfce first, then GNOME Flashback, then a bare window manager', () => {
    const with_ = (...p: string[]) => (x: string) => p.includes(x);
    expect(pickSession(with_('startxfce4', 'gnome-session', 'gnome-flashback', 'twm'))?.id).toBe('xfce');
    expect(pickSession(with_('gnome-session', 'twm'))?.id).toBe('twm');
    expect(pickSession(with_('gnome-session', 'gnome-flashback', 'twm'))?.id).toBe('gnome-flashback');
    expect(missingPrograms(with_('Xvnc'))).toEqual(['vncpasswd', 'a desktop session']);
    expect(displayOf('')).toBeUndefined();
    expect(displayOf('7\n')).toBe(':7');
    expect(vncPassword(new Uint8Array(8).fill(1))).toHaveLength(8);
  });
});

describe('desktop Set Up', () => {
  it('installs with the system’s own package manager, through sudo that never asks', () => {
    const apt = installWay('desktop', { platform: 'linux', brew: false, winget: false, linuxPackages: 'apt' }, 'box');
    expect(apt).toMatchObject({ command: { sh: expect.stringContaining('sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y') } });
    expect(JSON.stringify(apt)).toContain('tigervnc-standalone-server');
    const root = installWay('desktop', { platform: 'linux', brew: false, winget: false, linuxPackages: 'dnf', root: true }, 'box');
    expect(JSON.stringify(root)).not.toContain('sudo');
    expect(installWay('desktop', { platform: 'macos', brew: true, winget: false }, 'mac')).toHaveProperty('why');
    expect(setupSteps({ desktop: 'missing' }).map((s) => s.id)).toEqual(['desktop.install']);
    expect(setupSteps({ gh: 'ready', claude: 'ready' })).toEqual([]);
  });
});

function fakeRunning(display = ':1'): Running & { killed: boolean; exit: () => void } {
  const exits: Array<(c: number | null) => void> = [];
  const r = {
    killed: false,
    display: Promise.resolve(display),
    onExit: (l: (c: number | null) => void) => void exits.push(l),
    kill: () => void (r.killed = true),
    exit: () => exits.forEach((l) => l(0)),
  };
  return r;
}

function fakeDeps(over: Partial<DesktopDeps> = {}) {
  const xvnc = fakeRunning();
  const session = fakeRunning();
  const seen: { args?: readonly string[]; display?: string | undefined; passwords?: [string, string] } = {};
  let t = 1000;
  const deps: DesktopDeps = {
    has: () => true,
    freePort: async () => 45_901,
    writePasswords: async (full, view) => ((seen.passwords = [full, view]), '/tmp/passwd'),
    startXvnc: (args) => ((seen.args = args), xvnc),
    startSession: () => session,
    waitForPort: async () => undefined,
    onDisplay: (d) => void (seen.display = d),
    now: () => t,
    takeMs: 5,
    ...over,
  };
  return { deps, xvnc, session, seen, tick: (ms: number) => (t += ms) };
}

const ana = { kind: 'member', id: 'ana', name: 'Ana' } as const;
const bo = { kind: 'member', id: 'bo', name: 'Bo' } as const;

describe('one desktop per computer', () => {
  it('starts once, says who started and controls it, and gives the full password only to the controller', async () => {
    const f = fakeDeps();
    const d = new Desktop(f.deps);
    const first = await d.start(ana);
    expect(first).toMatchObject({ state: 'on', port: 45_901, display: ':1', session: 'Xfce', control: true, startedBy: ana, controller: ana });
    expect(first.password).toBe(f.seen.passwords![0]);
    expect(f.seen.args).toContain('-localhost');
    expect(f.seen.display).toBe(':1');
    const second = await d.start(bo);
    expect(second).toMatchObject({ control: false, controller: ana, password: f.seen.passwords![1] });
    expect(f.seen.passwords![0]).not.toBe(f.seen.passwords![1]);
  });

  it('Take Control shows on the controller’s side for a moment, then passes', async () => {
    const f = fakeDeps();
    const d = new Desktop(f.deps);
    await d.start(ana);
    expect(d.control(bo, true)).toMatchObject({ controller: ana, asking: { by: bo }, control: false });
    expect(d.status(ana).asking?.by).toEqual(bo);
    await new Promise((r) => setTimeout(r, 20));
    expect(d.status(bo)).toMatchObject({ controller: bo, control: true });
    expect(d.status(bo).asking).toBeUndefined();
    // View Only: nobody controls it; the next to take it has it at once.
    expect(d.control(bo, false)).toMatchObject({ control: false });
    expect(d.status(bo).controller).toBeUndefined();
    expect(d.control(ana, true)).toMatchObject({ controller: ana, control: true });
  });

  it('refuses to start with what is missing, and stops everything it started', async () => {
    const missing = new Desktop(fakeDeps({ has: (p) => p !== 'Xvnc' }).deps);
    await expect(missing.start(ana)).rejects.toThrow(/Xvnc.*Set Up/);
    expect(missing.status(ana)).toMatchObject({ state: 'off', missing: ['Xvnc'] });
    const f = fakeDeps();
    const d = new Desktop(f.deps);
    await d.start(ana);
    expect(d.stop()).toEqual({ state: 'off' });
    expect(f.xvnc.killed && f.session.killed).toBe(true);
    expect(f.seen.display).toBeUndefined();
  });

  it('says it failed when Xvnc ends on its own', async () => {
    const f = fakeDeps();
    const d = new Desktop(f.deps);
    await d.start(ana);
    f.xvnc.exit();
    expect(d.status(ana)).toMatchObject({ state: 'failed' });
  });
});

describe('the desktop bridge on this screen', () => {
  it('listens on 127.0.0.1, takes each token once, and carries bytes both ways', async () => {
    const { DesktopBridge } = await import('../src/machines/desktop-bridge.js');
    const { PassThrough, Duplex } = await import('node:stream');
    const { WebSocket } = await import('ws');
    const toComputer = new PassThrough();
    const fromComputer = new PassThrough();
    const opened: Array<[string, number]> = [];
    const bridge = new DesktopBridge({ open: async (id, port) => (opened.push([id, port]), Duplex.from({ readable: fromComputer, writable: toComputer } as never)) });
    try {
      const url = await bridge.url('box', 45_901);
      expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/desktop\/[A-Za-z0-9_-]{32}$/);
      const ws = new WebSocket(url);
      await new Promise((r, j) => ws.once('open', r).once('error', j));
      const got = new Promise<string>((r) => ws.once('message', (b: Buffer) => r(b.toString())));
      fromComputer.write('RFB 003.008\n');
      expect(await got).toBe('RFB 003.008\n');
      const sent = new Promise<string>((r) => toComputer.once('data', (b: Buffer) => r(b.toString())));
      ws.send(Buffer.from('RFB 003.008\n'));
      expect(await sent).toBe('RFB 003.008\n');
      expect(opened).toEqual([['box', 45_901]]);
      ws.close();
      // The same token again, or none: refused.
      for (const bad of [url, url.replace(/[^/]+$/, 'x'.repeat(32))]) {
        const again = new WebSocket(bad);
        await expect(new Promise((r, j) => again.once('open', r).once('error', j))).rejects.toThrow(/403/);
      }
    } finally {
      await bridge.close();
    }
  });
});
