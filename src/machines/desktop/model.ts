import type { AskedBy } from '../../shared/asked-by.js';

/**
 * A computer's own desktop (BLG-1534), as plain data: how Xvnc is started (it never listens beyond
 * 127.0.0.1 and always asks for the password file), which desktop session runs in it, and what
 * status says. No I/O here (desktop.ts runs it); the app reads the same status.
 */

/** Xvnc's display size when it starts; the viewer resizes it later (ExtendedDesktopSize). */
export const START_GEOMETRY = '1600x1000';
/** It stops after this long without anyone using it. */
export const IDLE_MS = 2 * 60 * 60_000;
/** Take Control shows on the controller's side this long before it passes. */
export const TAKE_MS = 5_000;
/** The loopback address, the only one Xvnc listens on. */
export const LOOPBACK = '127.0.0.1';

export interface XvncInput {
  /** The file descriptor Xvnc writes its display number to (-displayfd): it picks a free display itself. */
  readonly displayFd: number;
  /** A free port on 127.0.0.1 for VNC. */
  readonly port: number;
  /** The VNC password file (vncpasswd -f, 0600), made new at each start. */
  readonly passwordFile: string;
  readonly geometry?: string;
}

/** Xvnc's arguments: loopback only (-localhost and -interface), VNC password always, no X over TCP. */
export function xvncArgs(input: XvncInput): string[] {
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) throw new Error(`Not a port: ${input.port}`);
  if (!input.passwordFile) throw new Error('The desktop needs its password file');
  return [
    '-displayfd',
    String(input.displayFd),
    '-localhost',
    '-interface',
    LOOPBACK,
    '-rfbport',
    String(input.port),
    '-rfbauth',
    input.passwordFile,
    '-SecurityTypes',
    'VncAuth',
    '-nolisten',
    'tcp',
    '-geometry',
    input.geometry ?? START_GEOMETRY,
    '-depth',
    '24',
    '-AlwaysShared',
    '-AcceptSetDesktopSize',
  ];
}

/** The desktop sessions Beluga knows, best first: Xfce (it runs well in Xvnc), GNOME Flashback, then a bare window manager. */
export const SESSIONS = [
  { id: 'xfce', name: 'Xfce', program: 'startxfce4', args: [] },
  { id: 'gnome-flashback', name: 'GNOME Flashback', program: 'gnome-session', args: ['--session=gnome-flashback-metacity'], needs: 'gnome-flashback' },
  { id: 'openbox', name: 'Openbox', program: 'openbox-session', args: [] },
  { id: 'xfwm4', name: 'Xfwm', program: 'xfwm4', args: [] },
  { id: 'fluxbox', name: 'Fluxbox', program: 'fluxbox', args: [] },
  { id: 'metacity', name: 'Metacity', program: 'metacity', args: [] },
  { id: 'twm', name: 'twm', program: 'twm', args: [] },
] as const;
export type DesktopSession = (typeof SESSIONS)[number];

/** The best session installed here, or none (`has` says whether a program is on this computer). */
export function pickSession(has: (program: string) => boolean): DesktopSession | undefined {
  return SESSIONS.find((s) => has(s.program) && (!('needs' in s) || has(s.needs)));
}

/** The programs a desktop needs before it can start, missing here. */
export function missingPrograms(has: (program: string) => boolean): string[] {
  return [...(['Xvnc', 'vncpasswd'] as const).filter((p) => !has(p)), ...(pickSession(has) ? [] : ['a desktop session'])];
}

export type DesktopState = 'off' | 'starting' | 'on' | 'failed';

/** Who: a device of yours, a factory's member, or this computer's own screen. */
export type DesktopPerson = Pick<AskedBy, 'kind' | 'id' | 'name'>;

/** The desktop as status says it, to everyone who may see it. */
export interface DesktopStatus {
  readonly state: DesktopState;
  /** This computer's VNC port (on 127.0.0.1 there, reached only through Beluga's link). */
  readonly port?: number;
  /** The VNC password for you: the full one while you control it, the view-only one otherwise. */
  readonly password?: string;
  /** On your screen (BLG-1535): the viewer's ws:// URL on 127.0.0.1, carried over Beluga's link; good once. */
  readonly url?: string;
  /** Whether the password above lets you click and type. */
  readonly control?: boolean;
  readonly display?: string;
  /** "Xfce". */
  readonly session?: string;
  readonly startedBy?: DesktopPerson;
  readonly controller?: DesktopPerson;
  /** Someone asked to take control: it passes to them at `passesAt`. */
  readonly asking?: { readonly by: DesktopPerson; readonly passesAt: number };
  readonly since?: number;
  /** Why it isn't on: what is missing, or how it failed. */
  readonly error?: string;
  /** Programs Set Up would install (empty: none missing). */
  readonly missing?: readonly string[];
}

/** Same person. */
export const samePerson = (a: DesktopPerson | undefined, b: DesktopPerson | undefined): boolean => Boolean(a && b && a.kind === b.kind && a.id === b.id);

/** Xvnc's -displayfd output ("1\n") → ":1"; none until it has said a number. */
export function displayOf(output: string): string | undefined {
  const n = /^\s*(\d+)\s*$/m.exec(output)?.[1];
  return n === undefined ? undefined : `:${n}`;
}

/** A VNC password: 8 characters (VNC uses the first 8), from random bytes. */
export function vncPassword(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  if (bytes.length < 8) throw new Error('A VNC password needs 8 random bytes');
  return Array.from(bytes.slice(0, 8), (b) => alphabet[b % alphabet.length]).join('');
}
