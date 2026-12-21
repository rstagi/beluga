/**
 * The Device Lock page (BLG-1585), as pure rules: where it is offered, what it says and what each
 * action changes. The page runs `beluga factory lock` through the app's native shell on the
 * factory's own computer; no daemon method exists for the lock.
 */

/** How this window is connected (never what the state says). */
export interface WindowConnection {
  /** Inside the Beluga app (not a browser). */
  readonly inApp: boolean;
  /** Served by a daemon's web port (`beluga web`): maybe a browser on another computer. */
  readonly webServed: boolean;
  /** The views are of another computer (a pane driving it through this app's daemon). */
  readonly machine?: string;
  /** The socket this window's own client talks to. */
  readonly endpointUrl: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Only a window of the app on the same computer as its daemon, joined over 127.0.0.1. Never a driving app. */
export function deviceLockOffered(c: WindowConnection): boolean {
  if (!c.inApp || c.webServed || c.machine !== undefined) return false;
  try {
    const url = new URL(c.endpointUrl);
    return LOOPBACK.has(url.hostname) && !url.pathname.startsWith('/machine/');
  } catch {
    return false;
  }
}

/** What `beluga factory lock status --json` says. */
export interface DeviceLockStatus {
  readonly factory: boolean;
  readonly file: string;
  readonly lock: { readonly state: 'none' | 'locked' | 'unreadable'; readonly domains?: readonly string[]; readonly tailnet?: string; readonly since?: number; readonly problem?: string };
  readonly here: { readonly atDevice: boolean; readonly why: string };
  readonly platform: string;
  readonly tailscale: { readonly connected: boolean; readonly name?: string; readonly tailnet?: string; readonly login?: string; readonly why?: string };
}

export function parseStatus(out: string): DeviceLockStatus | undefined {
  try {
    const s = JSON.parse(out.trim().split('\n').at(-1) ?? '') as DeviceLockStatus;
    return s && typeof s === 'object' && s.lock && s.here && s.tailscale ? s : undefined;
  } catch {
    return undefined;
  }
}

export type DeviceLockAction = 'lock' | 'check' | 'harden' | 'unlock';

export const NOT_AT_DEVICE = 'Use the device’s own screen and keyboard.';

/** The actions this screen offers now: none away from the device; lock while unlocked; the rest once locked. */
export function actionsFor(s: DeviceLockStatus | undefined, offered: boolean): readonly DeviceLockAction[] {
  if (!offered || !s?.factory || !s.here.atDevice) return [];
  if (s.lock.state === 'none') return s.platform === 'linux' ? ['check', 'lock'] : ['check'];
  return s.platform === 'linux' ? ['check', 'harden', 'unlock'] : ['check'];
}

/** What the lock is, in two plain sentences. */
export function lockSentences(s: DeviceLockStatus, date: (ms: number) => string): string {
  if (s.lock.state === 'locked') {
    const who = (s.lock.domains ?? []).join(', ');
    return `This factory is reached only over ${who}’s Tailscale, by members whose login is at ${who}.${s.lock.since ? ` It was locked on ${date(s.lock.since)}, and only someone at this device with its administrator password can change it.` : ' Only someone at this device with its administrator password can change it.'}`;
  }
  if (s.lock.state === 'unreadable') return 'The lock file on this device can’t be read, so nobody gets in. Lock it again here, or remove the lock.';
  return 'Lock this factory to your company’s Tailscale: then only members whose company login is on your tailnet reach it. Whoever leaves the company loses it at once, and nobody can loosen that from Beluga.';
}

/** The company domain to suggest: this device's own Tailscale login's. */
export const suggestedDomain = (login: string | undefined): string => (login?.includes('@') ? login.slice(login.lastIndexOf('@') + 1).toLowerCase() : '');

/** Exactly what an action changes, shown before it asks. */
export function whatChanges(action: DeviceLockAction, domain: string): string {
  if (action === 'lock') return `Writes the lock to this device’s system folder, readable by everyone and changeable only by an administrator. From then on only members whose Tailscale login is at ${domain} reach the factory, over the tailnet only. Your system asks for an administrator’s password; Beluga never sees it.`;
  if (action === 'harden') return 'Turns on the firewall so only the tailnet comes in: ufw allow in on tailscale0, allow 41641/udp, deny everything else coming in, allow going out, then enable. It doesn’t change the ssh server or a model server. Your system asks for an administrator’s password.';
  if (action === 'unlock') return 'Removes the lock: the factory is reached the usual way again, by its members only. Your system asks for an administrator’s password.';
  return 'Lists what still listens beyond the tailnet, and the line that closes each. It changes nothing.';
}
