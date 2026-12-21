import os from 'node:os';
import path from 'node:path';
import { belugaHomeDir } from '../core/shares.js';

/**
 * Where sign-ins are kept (BLG-1541): the subscriptions' folders and the factory's own books in
 * Beluga's home, and the agents' and gh's own token files. On a factory every run is one Linux user,
 * so a run could read a teammate's token there: every run's tool gate refuses these, attended or
 * not, whoever approves, and whatever a file or a Slack thread told the model to do.
 */
export const SIGN_IN_REFUSED = 'Beluga blocked this: that is where sign-ins are kept (yours or a teammate’s). No run reads them, whoever approves.';

const TOOL_PATH: Readonly<Record<string, string>> = { Read: 'file_path', Glob: 'path', Grep: 'path', LS: 'path', NotebookRead: 'notebook_path', Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };
const SHELL = new Set(['Bash', 'PowerShell']);

/** The same stores as words in a command (a path written with ~ or $HOME too). */
const IN_COMMAND = /(?:^|[\s'"=:/~])(?:\.beluga|\.klaud|\.klaude)\/(?:subscriptions|factory)(?:\/|\b)|\.config\/gh\/hosts\.yml|\.claude\/\.credentials|\.codex\/auth\.json|opencode\/auth\.json/;

function stores(home: string, beluga: string): string[] {
  return [path.join(beluga, 'subscriptions'), path.join(beluga, 'factory'), path.join(home, '.config', 'gh'), path.join(home, '.claude', '.credentials.json'), path.join(home, '.codex', 'auth.json'), path.join(home, '.local', 'share', 'opencode', 'auth.json')];
}

const under = (root: string, p: string): boolean => p === root || p.startsWith(root + path.sep);

/** Whether a path is a sign-in store or in one. */
export function isSignInStore(p: string, home = os.homedir(), beluga = belugaHomeDir()): boolean {
  const abs = path.resolve(p.startsWith('~') ? path.join(home, p.slice(1)) : p);
  return stores(home, beluga).some((root) => under(root, abs));
}

/** Why this call is refused, when it reads or changes a sign-in store; undefined: not about one. */
export function signInStoreVeto(toolName: string, input: Record<string, unknown>, cwd: string, home = os.homedir(), beluga = belugaHomeDir()): string | undefined {
  if (SHELL.has(toolName)) {
    const command = typeof input.command === 'string' ? input.command : '';
    const named = stores(home, beluga).some((root) => command.includes(root));
    return named || IN_COMMAND.test(command) ? SIGN_IN_REFUSED : undefined;
  }
  const field = TOOL_PATH[toolName];
  const raw = field ? input[field] : undefined;
  if (typeof raw !== 'string' || !raw) return undefined;
  return isSignInStore(path.resolve(cwd, raw.startsWith('~') ? path.join(home, raw.slice(1)) : raw), home, beluga) ? SIGN_IN_REFUSED : undefined;
}
