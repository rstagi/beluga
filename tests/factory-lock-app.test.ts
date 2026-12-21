import { describe, expect, it, vi } from 'vitest';
import { type LockHost, factoryLock, factoryLockHarden, factoryLockStatusJson, factoryUnlock, linuxSession } from '../src/cli/factory-lock.js';
import { HARDEN_STEPS } from '../src/factory/lock-check.js';
import { METHODS } from '../src/ipc/api.js';
import { isLockMethod } from '../src/shared/factory.js';
import { type DeviceLockStatus, actionsFor, deviceLockOffered, lockSentences, parseStatus, suggestedDomain, whatChanges } from '../packages/mac/src/factory/device/device-lock-model.js';

/**
 * Lock the factory from the app on its own screen (BLG-1585): the page is offered only to a window
 * on the factory's own computer, and the command it runs refuses whatever the console refuses,
 * the factory's remote Desktop included.
 */

const LOCAL = { inApp: true, webServed: false, endpointUrl: 'ws://127.0.0.1:7777' };

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } };
};
const host = (over: Partial<LockHost> = {}): LockHost & { written: string[] } => {
  const written: string[] = [];
  return { platform: 'linux', env: {}, isAdmin: () => true, session: () => ({ local: true, why: 'the device’s console (wayland)' }), read: () => undefined, write: (_d, _f, t) => void written.push(t), untrusted: () => undefined, now: () => 42, written, ...over };
};

const status = (over: Partial<DeviceLockStatus> = {}): DeviceLockStatus => ({
  factory: true,
  file: '/etc/beluga/factory-lock.json',
  lock: { state: 'none' },
  here: { atDevice: true, why: 'the device’s console (wayland)' },
  platform: 'linux',
  tailscale: { connected: true, tailnet: 'tail1.ts.net', login: 'ada@company.com' },
  ...over,
});

describe('where the Device Lock page is offered', () => {
  it('only to a window of the app on the factory’s own computer, never to a driving app', () => {
    expect(deviceLockOffered(LOCAL)).toBe(true);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'ws://localhost:7777/' })).toBe(true);
    // A member's app driving the factory: its pane is a computer of theirs, through their own daemon.
    expect(deviceLockOffered({ ...LOCAL, machine: '0123456789abcdef' })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'ws://127.0.0.1:7777/machine/0123456789abcdef' })).toBe(false);
    // A browser, or the daemon's web port from elsewhere.
    expect(deviceLockOffered({ ...LOCAL, inApp: false })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, webServed: true })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'wss://build-box.tail1.ts.net/ws' })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'not a url' })).toBe(false);
  });

  it('offers actions only at the device: lock while unlocked, the rest once locked', () => {
    expect(actionsFor(status(), true)).toEqual(['check', 'lock']);
    expect(actionsFor(status({ lock: { state: 'locked', domains: ['company.com'] } }), true)).toEqual(['check', 'harden', 'unlock']);
    expect(actionsFor(status(), false)).toEqual([]);
    expect(actionsFor(status({ factory: false }), true)).toEqual([]);
    expect(actionsFor(status({ here: { atDevice: false, why: 'a virtual screen with no seat (a remote desktop)' } }), true)).toEqual([]);
    // Where the app has no administrator prompt Beluga trusts: the check, and the command to run.
    expect(actionsFor(status({ platform: 'darwin' }), true)).toEqual(['check']);
  });

  it('says what the lock is, suggests the domain, and says what each action changes', () => {
    expect(suggestedDomain('Ada@Company.com')).toBe('company.com');
    expect(suggestedDomain(undefined)).toBe('');
    expect(lockSentences(status({ lock: { state: 'locked', domains: ['company.com'], since: 5 } }), () => '19 Dec 2026')).toMatch(/only over company\.com’s Tailscale.*locked on 19 Dec 2026.*administrator password/);
    expect(whatChanges('lock', 'company.com')).toMatch(/administrator’s password; Beluga never sees it/);
    expect(whatChanges('harden', '')).toMatch(/ufw allow in on tailscale0/);
  });
});

describe('the command the page runs', () => {
  const none = (): undefined => undefined;

  it('refuses a session on the remote Desktop as it refuses ssh', () => {
    // The factory's Desktop: Xvnc started by the daemon, outside any login session.
    expect(linuxSession('0::/user.slice/user-1000.slice/user@1000.service/app.slice/beluga.service', none, none).local).toBe(false);
    // A virtual screen a display manager started: a session with no seat.
    expect(linuxSession('0::/user.slice/user-1000.slice/session-7.scope', () => 'Remote=no\nService=lightdm\nType=x11\nSeat=\n', none)).toEqual({ local: false, why: 'a virtual screen with no seat (a remote desktop)' });
    expect(linuxSession('0::/user.slice/user-1000.slice/session-8.scope', () => 'Remote=no\nService=xrdp-sesman\nType=x11\nSeat=seat0\n', none).local).toBe(false);
    expect(linuxSession('0::/user.slice/user-1000.slice/session-3.scope', () => 'Remote=yes\nService=sshd\nType=tty\nSeat=\n', none).local).toBe(false);
    // The device's own screen and keyboard.
    expect(linuxSession('0::/user.slice/user-1000.slice/session-2.scope', () => 'Remote=no\nService=gdm-password\nType=wayland\nSeat=seat0\n', none).local).toBe(true);

    for (const why of ['a virtual screen with no seat (a remote desktop)', 'an ssh session']) {
      const h = host({ session: () => ({ local: false, why }) });
      const a = io();
      expect(factoryLock({ tailscale: true, domain: 'company.com' }, a.io, h)).toBe(1);
      expect(a.err.join('')).toMatch(/Use the device’s own screen and keyboard/);
      const b = io();
      expect(factoryUnlock(b.io, h)).toBe(1);
      expect(b.err.join('')).toMatch(/Use the device’s own screen and keyboard/);
      expect(h.written).toEqual([]);
    }
  });

  it('status --json tells the page whether this session is at the device, and this device’s Tailscale', async () => {
    const a = io();
    await factoryLockStatusJson(a.io, host({ session: () => ({ local: false, why: 'an ssh session' }), read: () => JSON.stringify({ require: 'tailscale', domains: ['company.com'], graceHours: 0, since: 9 }) }), async () => ({ connected: true, tailnet: 'tail1.ts.net', login: 'ada@company.com' }));
    const s = parseStatus(a.out.join(''))!;
    expect(s.lock).toMatchObject({ state: 'locked', domains: ['company.com'], since: 9 });
    expect(s.here).toEqual({ atDevice: false, why: 'an ssh session' });
    expect(s.tailscale.tailnet).toBe('tail1.ts.net');
    expect(actionsFor(s, true)).toEqual([]);
  });

  it('harden --yes skips only the question: the page asked first, and the guards still hold', async () => {
    const ran: string[][] = [];
    const ask = vi.fn(async () => 'n');
    const reading = { platform: 'linux' as const, listeners: [], tailscale: { ips: ['100.64.0.1'], tagged: true }, firewall: { tool: 'ufw' as const, active: false, tailscaleIn: false, anywhere: [] }, now: 0 };
    const deps = { read: async () => reading, run: async (s: readonly string[]) => (ran.push([...s]), { code: 0, out: '', err: '' }) };
    expect(await factoryLockHarden(io().io, ask, host(), deps, true)).toBe(0);
    expect(ask).not.toHaveBeenCalled();
    expect(ran).toEqual(HARDEN_STEPS.map((s) => [...s]));
    ran.length = 0;
    expect(await factoryLockHarden(io().io, ask, host({ session: () => ({ local: false, why: 'a remote desktop' }) }), deps, true)).toBe(1);
    expect(ran).toEqual([]);
  });

  it('still has no daemon method for the lock', () => {
    expect(METHODS.filter(isLockMethod)).toEqual([]);
  });
});
