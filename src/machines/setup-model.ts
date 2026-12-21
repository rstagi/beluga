import { z } from 'zod';
import type { ReadyPlatform } from './ready-model.js';

/**
 * Set Up a computer from another device (BLG-1408), as plain data: what isn't ready there (gh and
 * Claude Code, missing or signed out), how each gets installed the system's own way (winget on
 * Windows, brew or a user-level download on a Mac, a user-level download on Linux), the steps with
 * their words, and the sign-in link and code each tool prints. No I/O here (setup.ts runs it on the
 * computer); browser-safe, so the app and the phone say the same.
 */

export const SETUP_ITEMS = ['gh', 'claude', 'desktop'] as const;
export type SetupItem = (typeof SETUP_ITEMS)[number];

/** How an item is there now: not installed, installed and signed out, or ready. */
export type ItemState = 'missing' | 'signed_out' | 'ready';

export const SETUP_STEP_STATES = ['todo', 'active', 'waiting', 'done', 'failed', 'skipped'] as const;

/** A sign-in that waits on you: the link to open on the device in front of you, and the code to give it (gh), or to paste back (Claude). */
export const SetupSignIn = z.object({
  url: z.string().url().max(2000),
  /** gh's one-time code, typed on GitHub's page. */
  code: z.string().max(40).optional(),
  /** Claude: its page shows a code that you paste back here. */
  paste: z.literal(true).optional(),
});
export type SetupSignIn = z.infer<typeof SetupSignIn>;

export const SetupStep = z.object({
  id: z.string().max(40),
  item: z.enum(SETUP_ITEMS),
  kind: z.enum(['install', 'signIn']),
  /** "Install gh", "Sign Claude in". */
  label: z.string().max(100),
  state: z.enum(SETUP_STEP_STATES),
  /** "With winget", "Checking the code…". */
  detail: z.string().max(300).optional(),
  error: z.string().max(500).optional(),
  signIn: SetupSignIn.optional(),
});
export type SetupStep = z.infer<typeof SetupStep>;

/** One Set Up on a computer, as your app and phone follow it. */
export const SetupRun = z.object({
  id: z.string().uuid(),
  /** The computer's own name. */
  computer: z.string().max(64),
  state: z.enum(['running', 'waiting', 'done', 'failed']),
  steps: z.array(SetupStep).max(8),
  at: z.number().int().min(0),
});
export type SetupRun = z.infer<typeof SetupRun>;

/** What your app asks of a computer's Set Up: start one, how one is going, paste Claude's code, or stop. */
export const SetupAsk = z.object({
  start: z.literal(true).optional(),
  /** Start Set Up for a desktop (BLG-1534): Xvnc and a desktop session, the system's own way. Only when asked. */
  desktop: z.literal(true).optional(),
  id: z.string().uuid().optional(),
  paste: z.string().trim().min(1).max(2000).optional(),
  stop: z.literal(true).optional(),
});
export type SetupAsk = z.infer<typeof SetupAsk>;

const WORDS: Readonly<Record<SetupItem, { readonly name: string; readonly short: string }>> = {
  gh: { name: 'gh', short: 'gh' },
  claude: { name: 'Claude Code', short: 'Claude' },
  desktop: { name: 'a desktop', short: 'the desktop' },
};

/** Items that are installed but never signed in. */
const NO_SIGN_IN: ReadonlySet<SetupItem> = new Set(['desktop']);

/** The steps for what isn't ready: every install first, then each sign-in. An item not given isn't asked about (the desktop, unless asked for). */
export function setupSteps(states: Readonly<Partial<Record<SetupItem, ItemState>>>): SetupStep[] {
  const installs = SETUP_ITEMS.filter((i) => states[i] === 'missing').map((item): SetupStep => ({ id: `${item}.install`, item, kind: 'install', label: `Install ${WORDS[item].name}`, state: 'todo' }));
  const signIns = SETUP_ITEMS.filter((i) => states[i] !== undefined && states[i] !== 'ready' && !NO_SIGN_IN.has(i)).map((item): SetupStep => ({ id: `${item}.signIn`, item, kind: 'signIn', label: `Sign ${WORDS[item].short} in`, state: 'todo' }));
  return [...installs, ...signIns];
}

/** What a computer says of itself (its MachineInfo's parts) → what Set Up would do there; empty: it's ready. */
export function notReadyOf(info: { readonly gh: 'signed_in' | 'signed_out' | 'missing'; readonly runtimes: ReadonlyArray<{ readonly id: string; readonly state: string }> } | undefined): Array<{ readonly item: SetupItem; readonly state: Exclude<ItemState, 'ready'> }> {
  if (!info) return [];
  const claude = info.runtimes.find((r) => r.id === 'claude')?.state;
  return [
    ...(info.gh === 'signed_in' ? [] : [{ item: 'gh' as const, state: info.gh === 'missing' ? ('missing' as const) : ('signed_out' as const) }]),
    ...(claude === 'ready' ? [] : [{ item: 'claude' as const, state: claude === 'signed_out' ? ('signed_out' as const) : ('missing' as const) }]),
  ];
}

/** "gh and Claude", "gh". */
export function itemsWords(items: readonly SetupItem[]): string {
  const names = items.map((i) => WORDS[i].short);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/** What a computer's system offers for installing. */
export interface SetupSystem {
  readonly platform: ReadyPlatform;
  readonly brew: boolean;
  readonly winget: boolean;
  /** Linux: its package manager, and whether Beluga runs as root there (no sudo then). */
  readonly linuxPackages?: 'apt' | 'dnf' | 'zypper' | 'pacman';
  readonly root?: boolean;
}

/** A desktop's packages, per Linux package manager: TigerVNC's Xvnc and vncpasswd, Xfce, and D-Bus for its session. */
const DESKTOP_PACKAGES: Readonly<Record<NonNullable<SetupSystem['linuxPackages']>, readonly string[]>> = {
  apt: ['install', '-y', '--no-install-recommends', 'tigervnc-standalone-server', 'tigervnc-tools', 'xfce4', 'xfce4-terminal', 'dbus-x11'],
  dnf: ['install', '-y', 'tigervnc-server', 'xfce4-session', 'xfwm4', 'xfdesktop', 'xfce4-panel', 'xfce4-terminal', 'dbus-x11'],
  zypper: ['--non-interactive', 'install', 'xorg-x11-Xvnc', 'tigervnc', 'xfce4-session', 'xfwm4', 'xfdesktop', 'xfce4-panel', 'xfce4-terminal', 'dbus-1-x11'],
  pacman: ['-S', '--noconfirm', '--needed', 'tigervnc', 'xfce4', 'dbus'],
};
const PM_FILE: Readonly<Record<NonNullable<SetupSystem['linuxPackages']>, string>> = { apt: 'apt-get', dnf: 'dnf', zypper: 'zypper', pacman: 'pacman' };

/** The desktop's packages with the system's own package manager: as root, or through sudo that doesn't ask (-n). */
function desktopWay(sys: SetupSystem, computer: string): InstallWay {
  const words = 'a desktop (TigerVNC and Xfce)';
  if (sys.platform !== 'linux') return { words, why: `${computer} has its own screen: Start Desktop is for Linux computers` };
  if (!sys.linuxPackages) return { words, why: `Beluga doesn’t know ${computer}’s package manager: install TigerVNC (Xvnc, vncpasswd) and Xfce there, then Start Desktop` };
  const file = PM_FILE[sys.linuxPackages];
  const args = DESKTOP_PACKAGES[sys.linuxPackages];
  const sudo = sys.root ? '' : 'sudo -n ';
  const update = sys.linuxPackages === 'apt' ? `${sudo}apt-get update -q\n` : '';
  return { words: `${words} with ${file}`, command: { sh: `set -e\n${update}${sudo}env DEBIAN_FRONTEND=noninteractive ${file} ${args.join(' ')}` } };
}

/** A program with its arguments (no shell), or a POSIX script run in a login shell. */
export type SetupCommand = { readonly file: string; readonly args: readonly string[] } | { readonly sh: string };

/** How an item gets installed there, or why it can't be from here. */
export type InstallWay = { readonly words: string; readonly command: SetupCommand } | { readonly words: string; readonly why: string };

const WINGET_FLAGS = ['-e', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'];
const winget = (id: string): SetupCommand => ({ file: 'winget', args: ['install', '--id', id, ...WINGET_FLAGS] });

/** gh's latest release, for you only, into ~/.local/bin (no sudo): GitHub's own build for this system. */
function ghDownload(os: 'linux' | 'macOS'): string {
  const fetch =
    os === 'linux'
      ? 'curl -fsSL "https://github.com/cli/cli/releases/download/v$v/gh_${v}_linux_$a.tar.gz" | tar -xz -C "$d"'
      : 'curl -fsSL -o "$d/gh.zip" "https://github.com/cli/cli/releases/download/v$v/gh_${v}_macOS_$a.zip" && unzip -q "$d/gh.zip" -d "$d"';
  return [
    'set -e',
    'v=$(curl -fsSL https://api.github.com/repos/cli/cli/releases/latest | sed -n \'s/.*"tag_name": *"v\\([^"]*\\)".*/\\1/p\' | head -n1)',
    '[ -n "$v" ] || { echo "Could not find gh\'s latest release"; exit 1; }',
    'case "$(uname -m)" in x86_64|amd64) a=amd64;; aarch64|arm64) a=arm64;; armv6l|armv7l) a=armv6;; *) a=386;; esac',
    'd=$(mktemp -d)',
    fetch,
    'mkdir -p "$HOME/.local/bin"',
    'cp "$d"/gh_*/bin/gh "$HOME/.local/bin/gh"',
    'rm -rf "$d"',
  ].join('\n');
}

/** Claude Code's own installer, for you only (it keeps itself up to date). */
const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';

/** The way to install `item` on `sys`: its package manager when it has one that fits, else a user-level download. */
export function installWay(item: SetupItem, sys: SetupSystem, computer: string): InstallWay {
  if (item === 'desktop') return desktopWay(sys, computer);
  if (sys.platform === 'windows') {
    if (!sys.winget) return { words: `${WORDS[item].name} with winget`, why: `${computer} has no winget: install App Installer from the Microsoft Store there, then Set Up again` };
    return { words: `${WORDS[item].name} with winget`, command: winget(item === 'gh' ? 'GitHub.cli' : 'Anthropic.ClaudeCode') };
  }
  if (item === 'claude') return { words: 'Claude Code with its installer, for you only', command: { sh: CLAUDE_INSTALL } };
  if (sys.platform === 'macos' && sys.brew) return { words: 'gh with Homebrew', command: { file: 'brew', args: ['install', 'gh'] } };
  return { words: 'gh from GitHub, for you only', command: { sh: ghDownload(sys.platform === 'macos' ? 'macOS' : 'linux') } };
}

/** An installer's failure, in plain words. */
export function installTrouble(way: Pick<InstallWay, 'words'>, output: string, computer: string): string {
  if (/administrator|elevat|access is denied|0x80070005|password is required/i.test(output)) return `${way.words} needs an administrator on ${computer}: approve it there, then Set Up again`;
  if (/could not resolve host|network is unreachable|timed out|no internet|0x80072ee7/i.test(output)) return `${computer} can’t download ${way.words} right now`;
  const last = output.trim().split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return `Installing ${way.words} failed on ${computer}${last ? `: ${last.slice(0, 200)}` : ''}`;
}

const GH_DEVICE = 'https://github.com/login/device';

/**
 * gh's device sign-in as it prints it → the link and code; none until it has said the code.
 * Older gh: "First copy your one-time code: 8FF6-8DD1". gh 2.108+: "One-time code (8FF6-8DD1) copied to clipboard".
 * A later rewording still works once gh has printed the device link: the code is then the one XXXX-XXXX on a code line.
 */
export function ghDeviceCode(output: string): SetupSignIn | undefined {
  const labelled = /one-time code\W*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(output)?.[1];
  const loose = /\/login\/device\b/.test(output) ? /code\b[^\n]*?\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(output)?.[1] : undefined;
  const code = labelled ?? loose;
  if (!code) return undefined;
  const url = /(https:\/\/[^\s]+\/login\/device)\b/.exec(output)?.[1] ?? GH_DEVICE;
  return { url, code: code.toUpperCase() };
}

/** Claude Code's sign-in link as `claude auth login` prints it ("visit: https://…/oauth/authorize?…"); none until it has. */
export function claudeSignInLink(output: string): SetupSignIn | undefined {
  const url = /(https:\/\/[^\s]+\/oauth\/authorize\?[^\s]+)/.exec(output)?.[1];
  return url ? { url, paste: true } : undefined;
}

/** What a sign-in said when it ended badly: its last line, in its own words. */
export function signInTrouble(item: SetupItem, output: string, computer: string): string {
  const last = output
    .trim()
    .split('\n')
    .map((l) => l.replace(/^.*Paste code here if prompted >\s*/, '').trim())
    .filter(Boolean)
    .pop();
  return `${WORDS[item].short} didn’t sign in on ${computer}${last ? `: ${last.slice(0, 240)}` : ''}`;
}

/** A step changed (a new run; nothing changed in place). */
export function withSetupStep(run: SetupRun, id: string, patch: Partial<Omit<SetupStep, 'id' | 'item' | 'kind'>>): SetupRun {
  const steps = run.steps.map((s) => (s.id === id ? dropUndefined({ ...s, ...patch }) : s));
  const waiting = steps.some((s) => s.state === 'waiting');
  const state = run.state === 'done' || run.state === 'failed' ? run.state : waiting ? 'waiting' : 'running';
  return { ...run, steps, state };
}

const dropUndefined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** The step waiting on you, if one is. */
export const waitingStep = (run: Pick<SetupRun, 'steps'>): SetupStep | undefined => run.steps.find((s) => s.state === 'waiting' && s.signIn);

/** What it's doing, said once: "Setting up build-box: Install gh", "Sign gh in on build-box: enter 8FF6-8DD1 at github.com/login/device". */
export function setupLine(run: Pick<SetupRun, 'computer' | 'steps' | 'state'>): string {
  if (run.state === 'done') return `${run.computer} is set up`;
  const failed = run.steps.find((s) => s.state === 'failed');
  if (failed) return failed.error ?? `${failed.label} failed on ${run.computer}`;
  const waiting = waitingStep(run);
  if (waiting?.signIn) return waiting.signIn.code ? `${waiting.label} on ${run.computer}: enter ${waiting.signIn.code} at ${hostOf(waiting.signIn.url)}` : `${waiting.label} on ${run.computer}: open the link, sign in, and paste the code it shows`;
  const active = run.steps.find((s) => s.state === 'active');
  return `Setting up ${run.computer}${active ? `: ${active.label}` : ''}`;
}

/** "github.com/login/device". */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url;
  }
}

/** Claude's code as people copy it: one line, no spaces around it. */
export function cleanCode(text: string): string {
  return text.replace(/\s+/g, '');
}
