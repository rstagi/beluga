import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { type ClaudeCodePin, claudeCodeBinary, claudeCodeDir, claudeCodeFromPath, claudeCodePin, currentClaudeCode, installClaudeCode, newerVersion, recordClaudeCode, sameLine, skippedClaudeCode } from './claude-code.js';

/**
 * Claude Code kept current, quietly (BLG-873). A build pins the Claude Code it was made with; a
 * newer one in the same line (0.3.x, the line the build's SDK speaks) is fetched from the same npm
 * package, checked against npm's integrity, and started once with the SDK (asking for its models,
 * no message sent). Only one that answers is used, from the next run on: new models (a new Opus)
 * and the aliases that name them ("opus", the default) come with it, with no Beluga update and
 * nothing to do. One that fails its check is never tried again. Only the Claude Code in use stays
 * on disk (#891); should it go missing, the pin is fetched again (claudeCodeReady).
 */

/** npm's latest of this platform's Claude Code package, as a pin (undefined: couldn't ask). */
export async function latestClaudeCode(get: (url: string) => Promise<unknown> = getJson, platform: string = process.platform, arch: string = process.arch): Promise<ClaudeCodePin | undefined> {
  const name = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
  const meta = (await get(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`).catch(() => undefined)) as { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } } | undefined;
  const version = meta?.version;
  const url = meta?.dist?.tarball;
  const integrity = meta?.dist?.integrity;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return undefined;
  if (typeof url !== 'string' || !url.startsWith('https://registry.npmjs.org/')) return undefined;
  if (typeof integrity !== 'string' || !integrity.startsWith('sha512-')) return undefined;
  return { version, url, integrity };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`npm said ${res.status}`);
  return res.json();
}

export type UpdateOutcome = 'updated' | 'current' | 'skipped' | 'failed';

export interface UpdateDeps {
  /** The build's pin (unset: this build's own claude-code.json). */
  readonly pin?: ClaudeCodePin;
  readonly home?: string;
  readonly latest?: () => Promise<ClaudeCodePin | undefined>;
  readonly install?: typeof installClaudeCode;
  /** Whether Beluga's SDK can run this binary (runtime/claude/probe.ts). */
  readonly works: (bin: string) => Promise<boolean>;
}

let running: Promise<UpdateOutcome> | undefined;

/**
 * Move to npm's newest Claude Code in the pin's line, when it's newer than the one in use and it
 * checks out. `updated`: the next run uses it (refresh the model list); `current`: nothing newer
 * (or no pin: development runs the SDK's own); `skipped`: it failed here before; `failed`: it
 * didn't check out now, and won't be tried again. One update at a time.
 */
export function updateClaudeCode(deps: UpdateDeps): Promise<UpdateOutcome> {
  running ??= update(deps).finally(() => (running = undefined));
  return running;
}

async function update(deps: UpdateDeps): Promise<UpdateOutcome> {
  const pin = deps.pin ?? claudeCodePin();
  // Your own Claude Code from PATH is yours to update (#891): nothing is fetched beside it.
  if (!pin || claudeCodeFromPath()) return 'current';
  const home = deps.home ?? belugaHome();
  const now = currentClaudeCode(pin, home) ?? pin;
  // A copy left from before (a pin an older build kept, a binary Windows held open) goes now.
  await pruneClaudeCode(home, now.version);
  const latest = await (deps.latest ?? latestClaudeCode)();
  if (!latest || !sameLine(latest.version, pin.version) || !newerVersion(latest.version, now.version)) return 'current';
  if (skippedClaudeCode(home).includes(latest.version)) return 'skipped';
  let bin: string;
  try {
    bin = await (deps.install ?? installClaudeCode)(latest, { home, keep: [pin.version, now.version] });
  } catch {
    // A download that failed (offline, a mismatch) is tried again next time.
    return 'failed';
  }
  if (!(await deps.works(bin).catch(() => false))) {
    recordClaudeCode(home, { skipped: latest.version });
    await rm(path.dirname(claudeCodeBinary(latest, home)), { recursive: true, force: true }).catch(() => undefined);
    return 'failed';
  }
  recordClaudeCode(home, { current: latest });
  // Only the one in use stays (#891): each Claude Code is about 300 MB. The pin's isn't kept as a
  // fallback on disk: should the newer one go missing, claudeCodeReady fetches the pin again.
  await pruneClaudeCode(home, latest.version);
  return 'updated';
}

/**
 * Remove every Claude Code but `keep`. One still running (Windows won't delete an open .exe)
 * stays for now and goes at the next check.
 */
async function pruneClaudeCode(home: string, keep: string): Promise<void> {
  const dir = claudeCodeDir(home);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const versions = names.filter((n) => VERSION_DIR.test(n) && n !== keep);
  await Promise.all(versions.map((v) => rm(path.join(dir, v), { recursive: true, force: true }).catch(() => undefined)));
}

/** A version's folder (`0.3.301`), never current.json, skipped.json or a download under way (`.part`). */
const VERSION_DIR = /^\d+\.\d+\.\d+$/;
