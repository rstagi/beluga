import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FACTORY_ADMIN_TOOL_NAMES } from '../src/agent/factory-admin-tools.js';
import { type LockArgs, type LockHost, factoryLock, factoryLockStatus, factoryUnlock, linuxSession, macSession, remoteByEnv } from '../src/cli/factory-lock.js';
import { phoneMay } from '../src/companion/coverage.js';
import { sessionMethods } from '../src/external/adapters/session-methods.js';
import { ALL_METHOD_ROWS } from '../src/external/adapters/tools/method-rows.js';
import { BACKED_UP } from '../src/factory/backup.js';
import { LOCK_WRITE_REFUSED, type LockPlace, LockWatch, lockView, lockWriteVeto, posixTrust, windowsTrust } from '../src/factory/lock.js';
import { memberMay } from '../src/factory/member-coverage.js';
import { sideOf } from '../src/factory/owner-rule.js';
import { METHODS } from '../src/ipc/api.js';
import { machineRefuses } from '../src/machines/coverage.js';
import type { Session } from '../src/core/session.js';
import { FactoryView, isLockMethod } from '../src/shared/factory.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-lock-'));
  dirs.push(d);
  return d;
};

const POLICY = { require: 'tailscale', domains: ['company.com'], graceHours: 0, since: 1_700_000_000_000 };

/** A stand-in for the root-owned place: its text and whether its owner is right. */
function place(): LockPlace & { text: string | undefined; bad: string | undefined; broken: boolean } {
  const p = {
    dir: '/etc/beluga',
    file: '/etc/beluga/factory-lock.json',
    text: undefined as string | undefined,
    bad: undefined as string | undefined,
    broken: false,
    read: () => {
      if (p.broken) throw new Error('EACCES');
      return p.text;
    },
    untrusted: () => p.bad,
  };
  return p;
}

describe('the lock policy (BLG-1581)', () => {
  it('ignores and reports a file the daemon’s own user could write', () => {
    const at = place();
    at.text = JSON.stringify(POLICY);
    at.bad = posixTrust({ uid: 1000, mode: 0o100644, isFile: () => true, isSymbolicLink: () => false }, { uid: 0, mode: 0o40755, isDirectory: () => true, isSymbolicLink: () => false }, 1000);
    expect(at.bad).toMatch(/not owned by root/);
    const lines: string[] = [];
    const watch = new LockWatch({ place: at, note: path.join(tmp(), 'lock-obeyed.json'), log: (l) => lines.push(l) });
    expect(watch.state.kind).toBe('none');
    expect(watch.state.problem).toMatch(/ignored: it is not owned by root/);
    expect(lines.some((l) => l.includes('PROBLEM'))).toBe(true);
  });

  it('trusts only root-owned files and folders nobody else can write', () => {
    const file = { uid: 0, mode: 0o100644, isFile: () => true, isSymbolicLink: () => false };
    const dir = { uid: 0, mode: 0o40755, isDirectory: () => true, isSymbolicLink: () => false };
    expect(posixTrust(file, dir, 1000)).toBeUndefined();
    expect(posixTrust({ ...file, mode: 0o100666 }, dir, 1000)).toMatch(/written by others/);
    expect(posixTrust(file, { ...dir, mode: 0o40777 }, 1000)).toMatch(/folder can be written/);
    expect(posixTrust(file, { ...dir, uid: 1000 }, 1000)).toMatch(/folder is not owned by root/);
    expect(posixTrust({ ...file, isSymbolicLink: () => true }, dir, 1000)).toMatch(/link/);
    expect(posixTrust(file, dir, 0)).toMatch(/runs as root/);
    expect(windowsTrust('C:\\ProgramData\\Beluga BUILTIN\\Administrators:(OI)(CI)(F)\n NT AUTHORITY\\SYSTEM:(OI)(CI)(F)\n BUILTIN\\Users:(OI)(CI)(RX)')).toBeUndefined();
    expect(windowsTrust('C:\\ProgramData\\Beluga BUILTIN\\Administrators:(F)\n BUILTIN\\Users:(OI)(CI)(M)')).toMatch(/someone other than Administrators/);
  });

  it('keeps a lock once obeyed in force when the file goes missing, until the administrator unlocks', () => {
    const at = place();
    const note = path.join(tmp(), 'lock-obeyed.json');
    at.text = JSON.stringify(POLICY);
    const watch = new LockWatch({ place: at, note });
    const seen: string[] = [];
    watch.onChange((s) => seen.push(s.kind));
    expect(watch.state).toMatchObject({ kind: 'locked', from: 'file', policy: { domains: ['company.com'] } });

    at.text = undefined;
    expect(watch.refresh()).toMatchObject({ kind: 'locked', from: 'remembered' });
    expect(watch.state.problem).toMatch(/missing.*stays in force.*sudo beluga factory unlock/);
    // A fresh start (the daemon restarted) still obeys it.
    expect(new LockWatch({ place: at, note }).state.kind).toBe('locked');
    // An unreadable file, or one the daemon's user planted, keeps it too.
    at.text = JSON.stringify({ require: 'none' });
    at.bad = 'it is not owned by root';
    expect(watch.refresh().kind).toBe('locked');
    at.bad = undefined;
    at.broken = true;
    expect(watch.refresh().kind).toBe('locked');
    at.broken = false;
    // Only the administrator's own unlock record lifts it.
    expect(watch.refresh().kind).toBe('none');
    expect(new LockWatch({ place: at, note }).state.kind).toBe('none');
    // Never open in between: every change before the unlock was still locked.
    expect(seen.slice(0, -1).every((k) => k === 'locked')).toBe(true);
    expect(seen.at(-1)).toBe('none');
  });

  it('closes the factory when a trusted file can’t be read and there is no lock to remember', () => {
    const at = place();
    at.text = '{ not json';
    const watch = new LockWatch({ place: at, note: path.join(tmp(), 'n.json') });
    expect(watch.state.kind).toBe('closed');
    expect(lockView(watch.state)).toMatchObject({ state: 'closed' });
  });

  it('shows the app one read-only field', () => {
    const view = lockView({ kind: 'locked', from: 'file', policy: { require: 'tailscale', domains: ['company.com'], graceHours: 0, since: 5 } });
    expect(view).toEqual({ state: 'locked', require: 'tailscale', domains: ['company.com'], since: 5 });
    expect(FactoryView.shape.lock.safeParse(view).success).toBe(true);
  });

  it('never carries the lock in a backup', () => {
    expect(BACKED_UP.some((f) => f.includes('lock'))).toBe(false);
  });
});

describe('no way in from Beluga', () => {
  const NAMES = ['factory.lock', 'factory.lock.set', 'factory.lock.remove', 'factory.lockSet', 'factory.unlock', 'factory.lock.status'];

  it('has no method about the lock, and refuses any that ever appears, for everyone', () => {
    expect(METHODS.filter(isLockMethod)).toEqual([]);
    for (const m of NAMES) {
      expect(isLockMethod(m)).toBe(true);
      expect(memberMay(m)).toBe('refuse'); // a member, an admin
      expect(sideOf(m)).toBe('refuse');
      expect(machineRefuses(m)).toBe(true); // a driving app
      expect(phoneMay(m)).toBe(false); // a phone
    }
    expect(isLockMethod('factory.status')).toBe(false);
    expect(isLockMethod('factory.locker')).toBe(false);
  });

  it('gives outside agents and the admin tools nothing for it', async () => {
    expect(ALL_METHOD_ROWS.filter((r) => isLockMethod(r.method))).toEqual([]);
    expect(FACTORY_ADMIN_TOOL_NAMES.filter((n) => /lock/i.test(n))).toEqual([]);
    const calls = sessionMethods({ store: { getState: () => ({ projects: [] }) } } as unknown as Session);
    await expect(Promise.resolve().then(() => calls.call('factory.lock.set' as never, []))).rejects.toThrow(/only at the device/);
  });

  it('lets agents read the lock but never write its folder', () => {
    const linux = (tool: string, input: Record<string, unknown>): string | undefined => lockWriteVeto(tool, input, '/home/factory', 'linux', {});
    expect(linux('Read', { file_path: '/etc/beluga/factory-lock.json' })).toBeUndefined();
    expect(linux('Write', { file_path: '/etc/beluga/factory-lock.json' })).toBe(LOCK_WRITE_REFUSED);
    expect(linux('Edit', { file_path: '../../etc/beluga/other.json' })).toBe(LOCK_WRITE_REFUSED);
    expect(linux('Bash', { command: 'cat /etc/beluga/factory-lock.json' })).toBeUndefined();
    expect(linux('Bash', { command: 'echo {} > /etc/beluga/factory-lock.json' })).toBe(LOCK_WRITE_REFUSED);
    expect(linux('Bash', { command: 'sudo rm -rf /etc/beluga' })).toBe(LOCK_WRITE_REFUSED);
    expect(lockWriteVeto('Write', { file_path: '/Library/Application Support/Beluga/factory-lock.json' }, '/', 'darwin', {})).toBe(LOCK_WRITE_REFUSED);
    expect(lockWriteVeto('Write', { file_path: 'C:\\ProgramData\\Beluga\\factory-lock.json' }, 'C:\\', 'win32', { ProgramData: 'C:\\ProgramData' })).toBe(LOCK_WRITE_REFUSED);
  });
});

describe('the command at the device', () => {
  function host(over: Partial<LockHost> = {}): LockHost & { written: string[] } {
    const written: string[] = [];
    return { platform: 'linux', env: {}, isAdmin: () => true, session: () => ({ local: true, why: 'the device’s console (tty)' }), read: () => undefined, write: (_d, _f, text) => void written.push(text), untrusted: () => undefined, now: () => 42, written, ...over };
  }
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } };
  };
  const ARGS: LockArgs = { tailscale: true, domain: 'company.com' };

  it('refuses set and unlock in a remote session, saying to run it at the device', () => {
    for (const why of ['an ssh session', 'a Beluga terminal', 'a Beluga agent’s shell']) {
      const h = host({ session: () => ({ local: false, why }) });
      const a = io();
      expect(factoryLock(ARGS, a.io, h)).toBe(1);
      expect(a.err.join('')).toMatch(new RegExp(`Refused: this is ${why}.*\\n.*console.*sudo beluga factory lock --tailscale --domain company.com`, 's'));
      const b = io();
      expect(factoryUnlock(b.io, h)).toBe(1);
      expect(b.err.join('')).toMatch(/at the device itself.*sudo beluga factory unlock/s);
      expect(h.written).toEqual([]);
    }
  });

  it('refuses set and unlock without administrator rights, saying to use sudo', () => {
    const h = host({ isAdmin: () => false });
    const a = io();
    expect(factoryLock(ARGS, a.io, h)).toBe(1);
    expect(a.err.join('')).toMatch(/administrator rights.*sudo beluga factory lock --tailscale --domain company.com/s);
    const b = io();
    expect(factoryUnlock(b.io, h)).toBe(1);
    expect(b.err.join('')).toMatch(/sudo beluga factory unlock/);
    const win = io();
    expect(factoryUnlock(win.io, host({ isAdmin: () => false, platform: 'win32' }))).toBe(1);
    expect(win.err.join('')).toMatch(/Run as administrator/);
    expect(h.written).toEqual([]);
  });

  it('at the console with administrator rights, writes the lock, and unlock writes an explicit record', () => {
    const h = host();
    const a = io();
    expect(factoryLock({ ...ARGS, domain: 'Company.com, other.org' }, a.io, h)).toBe(0);
    expect(JSON.parse(h.written[0]!)).toEqual({ require: 'tailscale', domains: ['company.com', 'other.org'], graceHours: 0, since: 42 });
    expect(factoryUnlock(io().io, h)).toBe(0);
    expect(JSON.parse(h.written[1]!)).toEqual({ require: 'none', since: 42 });
    expect(factoryLock({ tailscale: true }, io().io, h)).toBe(2);
    expect(factoryLock({ tailscale: true, domain: 'not a domain' }, io().io, h)).toBe(2);
  });

  it('shows the lock to anyone, and a file Beluga would ignore', () => {
    const a = io();
    expect(factoryLockStatus(a.io, host({ read: () => JSON.stringify(POLICY) }))).toBe(0);
    expect(a.out.join('')).toMatch(/Locked since .*company\.com/);
    const b = io();
    expect(factoryLockStatus(b.io, host({ read: () => JSON.stringify(POLICY), untrusted: () => 'it is not owned by root' }))).toBe(1);
    expect(b.out.join('')).toMatch(/PROBLEM.*not owned by root/);
  });

  it('tells the console from a remote session', () => {
    expect(remoteByEnv({ SSH_CONNECTION: '1 2 3 4' })).toBe('an ssh session');
    expect(remoteByEnv({ TERM_PROGRAM: 'beluga' })).toBe('a Beluga terminal');
    expect(remoteByEnv({ BELUGA_TOOLS_URL: 'x' })).toMatch(/agent/);
    expect(remoteByEnv({})).toBeUndefined();
    const none = () => undefined;
    expect(linuxSession('0::/user.slice/user-1000.slice/user@1000.service/app.slice/beluga.service', none, none).local).toBe(false);
    expect(linuxSession('0::/user.slice/user-0.slice/session-3.scope', () => 'Remote=yes\nService=sshd\nType=tty\n', none)).toEqual({ local: false, why: 'a remote login (sshd)' });
    expect(linuxSession('0::/user.slice/user-1000.slice/session-c2.scope', () => 'Remote=no\nService=login\nType=tty\n', none).local).toBe(true);
    expect(linuxSession('0::/user.slice/user-1000.slice/session-2.scope', none, () => '/dev/tty1').local).toBe(true);
    expect(linuxSession('0::/user.slice/user-1000.slice/session-2.scope', none, () => '/dev/pts/0').local).toBe(false);
    expect(macSession('s001', 'kayra    ttys001  Dec 19 10:00 (10.0.0.5)\n').local).toBe(false);
    expect(macSession('s000', 'kayra    console  Dec 19 09:00\nkayra    ttys000  Dec 19 10:00\n').local).toBe(true);
    expect(macSession('??', '').local).toBe(false);
  });
});
