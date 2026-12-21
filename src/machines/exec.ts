import { promises as fs } from 'node:fs';
import os from 'node:os';
import { mentionsSecret } from '../agent/policy.js';
import type { ShellReply } from '../core/gateway/serve.js';
import { tilde } from '../core/paths.js';
import { type ShellRunner, keepTail, runShell } from '../core/peer-run.js';
import { expandPath } from '../core/remote-work.js';
import { isSecretPath } from '../core/shares.js';
import type { Store } from '../core/store.js';
import { MAX_SHELL_SECONDS } from '../protocol.js';

/**
 * On this device: one command your agent on another device of yours asked to run here (BLG-1414,
 * `machines.exec` over your devices' link). You own both, so nothing asks; the link itself is only
 * open to your devices, and only while Let My Other Devices Run Work Here is on. Secrets stay off
 * limits as for every command, and a quiet line says it ran, so nothing runs here unseen.
 */

export interface ExecAsk {
  readonly command: string;
  /** The folder (~ is home); none: home. */
  readonly cwd?: string;
  readonly timeoutSec?: number;
}

export interface ExecDeps {
  readonly store: Pick<Store, 'dispatch'>;
  readonly run?: ShellRunner;
  readonly home?: string;
}

const DEFAULT_SECONDS = 120;

export async function execHere(ask: ExecAsk, deps: ExecDeps): Promise<ShellReply> {
  const home = deps.home ?? os.homedir();
  if (mentionsSecret(ask.command)) return { ok: false, error: 'Beluga never runs commands that touch secrets (.env files, keys, credentials)' };
  const dir = ask.cwd ? expandPath(ask.cwd, home) : home;
  const cwd = await fs.realpath(dir).catch(() => dir);
  if (isSecretPath(dir) || isSecretPath(cwd)) return { ok: false, error: 'That folder holds secrets, so Beluga never runs commands there' };
  const info = await fs.stat(cwd).catch(() => undefined);
  if (!info?.isDirectory()) return { ok: false, error: `There is no folder at ${ask.cwd ?? dir}` };
  const seconds = Math.min(MAX_SHELL_SECONDS, Math.max(1, Math.round(ask.timeoutSec ?? DEFAULT_SECONDS)));
  const res = await (deps.run ?? runShell)(ask.command, cwd, seconds * 1000);
  const kept = keepTail(res.output);
  const place = tilde(cwd, home);
  const short = ask.command.replace(/\s+/g, ' ').trim().slice(0, 80);
  const text = `Your agent on another device of yours ran \`${short}\` in ${place}${res.timedOut ? ' (timed out)' : res.exitCode ? ` (exit ${res.exitCode})` : ''}`;
  deps.store.dispatch({ type: 'system', text });
  return { ok: true, output: kept.text, truncated: res.truncated || kept.truncated, timedOut: res.timedOut, cwd: place, ms: res.ms, ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}) };
}
