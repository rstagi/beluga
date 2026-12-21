import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { claudeCodeDir, claudeCodeReady, useClaudeCodeFromPath } from './claude-code.js';

/**
 * Claude Code from PATH (#891, Settings › Advanced): the `claude` you installed yourself, instead
 * of the ~300 MB copy Beluga downloads. Off until you turn it on. It's used only once it starts
 * with Beluga's Agent SDK (the same check a newer managed one passes); else the managed one runs,
 * and you're told why. Once it's in use, the managed copies go: they come back only if needed.
 */

/** Where a `claude` is on this PATH, or undefined. Windows: only claude.exe (spawn can't start npm's claude.cmd). */
export function findClaudeOnPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, isExe: (file: string) => boolean = executableFile): string | undefined {
  const name = platform === 'win32' ? 'claude.exe' : 'claude';
  const list = (platform === 'win32' ? (env.Path ?? env.PATH) : env.PATH) ?? '';
  const sep = platform === 'win32' ? ';' : ':';
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  for (const dir of list.split(sep)) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!clean) continue;
    const file = join(clean, name);
    if (isExe(file)) return file;
  }
  return undefined;
}

function executableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** What turning it on came to: in use (its path), or why the managed one runs. */
export type FromPathOutcome = { readonly bin: string } | { readonly why: string };

export interface FromPathDeps {
  /** Whether Beluga's SDK can run this binary (runtime/claude/probe.ts). */
  readonly works: (bin: string) => Promise<boolean>;
  readonly find?: () => string | undefined;
  readonly home?: string;
  /** The managed copy, fetched when PATH's isn't used (claudeCodeReady). */
  readonly ready?: () => Promise<void>;
}

/**
 * Use PATH's Claude Code (`on`), or the managed one. On: found, checked, then used from the next
 * run, and the managed copies removed. Off, or it didn't check out: the managed one (fetched now).
 */
export async function applyClaudeFromPath(on: boolean, deps: FromPathDeps): Promise<FromPathOutcome | undefined> {
  const ready = deps.ready ?? (() => claudeCodeReady());
  if (!on) {
    useClaudeCodeFromPath(undefined);
    await ready().catch(() => undefined);
    return undefined;
  }
  const found = (deps.find ?? findClaudeOnPath)();
  let outcome: FromPathOutcome;
  if (!found) outcome = { why: 'No Claude Code on PATH (install it, or turn this off).' };
  else {
    const bin = realOf(found);
    outcome = (await deps.works(bin).catch(() => false)) ? { bin } : { why: `The Claude Code at ${bin} didn’t start with this Beluga (update it, or turn this off).` };
  }
  if ('bin' in outcome) {
    useClaudeCodeFromPath(outcome.bin);
    await removeManaged(deps.home ?? belugaHome());
  } else {
    useClaudeCodeFromPath(undefined);
    await ready().catch(() => undefined);
  }
  return outcome;
}

const realOf = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

/** The managed copies (version folders); one still running stays (Windows), and goes another time. */
async function removeManaged(home: string): Promise<void> {
  const dir = claudeCodeDir(home);
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(names.filter((n) => /^\d+\.\d+\.\d+$/.test(n)).map((n) => rm(path.join(dir, n), { recursive: true, force: true }).catch(() => undefined)));
}

/**
 * Follow the setting (`on()`, asked at once and at each `changed()`): one apply at a time, and
 * only when the setting really changed. `said`: what turning it on came to, for the screens.
 */
export function followClaudeFromPath(on: () => boolean, deps: FromPathDeps & { readonly said?: (outcome: FromPathOutcome) => void }): { changed(): void } {
  let applied: boolean | undefined;
  let busy: Promise<void> = Promise.resolve();
  const changed = (): void => {
    const want = on();
    if (want === applied) return;
    applied = want;
    busy = busy.then(async () => {
      const outcome = await applyClaudeFromPath(want, deps);
      if (outcome) deps.said?.(outcome);
    });
  };
  changed();
  return { changed };
}

