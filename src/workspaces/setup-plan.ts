import { createWriteStream, mkdirSync, readFileSync, type WriteStream } from 'node:fs';
import path from 'node:path';
import { type SetupUnit, instrumentSetup, setupSteps, singleUnits } from '../shared/setup-progress.js';

/**
 * How a setup command runs (BLG-1457): its steps with progress markers, independent sub-package
 * npm installs at once, npm without its network checks, and its whole output kept on disk.
 */

/** `npm ci` / `npm install` in a sub-package (`--prefix packages/mac`). */
const NPM_SUB = /^npm\s+(?:ci|install|i)(?:\s+--(?:prefer-offline|no-audit|no-fund|silent|quiet))*\s+--prefix(?:=|\s+)(\S+)(?:\s+--(?:prefer-offline|no-audit|no-fund|silent|quiet))*$/;

/**
 * For every npm the setup runs: the cache first (a lockfile install checks each package's
 * integrity anyway), no audit or funding calls, and no progress bar (several at once would mix).
 */
export const SETUP_NPM_ENV: Readonly<Record<string, string>> = {
  npm_config_prefer_offline: 'true',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_progress: 'false',
  npm_config_update_notifier: 'false',
};

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

const norm = (rel: string): string => path.posix.normalize(rel.replace(/\\/g, '/').replace(/^["']|["']$/g, '')).replace(/\/$/, '');

/**
 * Whether a sub-package installs on its own: its package.json reads, it has no workspaces, and
 * none of its dependencies is a local folder (file:, link:, workspace:) that another install
 * of the group may be writing.
 */
export function installsAlone(dir: string, rel: string): boolean {
  const text = read(path.join(dir, rel, 'package.json'));
  if (!text) return false;
  try {
    const pkg = JSON.parse(text) as Record<string, unknown>;
    if (pkg.workspaces) return false;
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const deps = (pkg[key] ?? {}) as Record<string, unknown>;
      if (Object.values(deps).some((v) => typeof v === 'string' && /^(?:file:|link:|workspace:|\.{0,2}\/)/.test(v))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The command's units: steps one after another, except that two or more npm installs in a row,
 * each in its own sub-package that installs alone, run at once. The root install (no --prefix)
 * always runs by itself, first, as written: a sub-package's scripts may use what it installs.
 */
export function planSetup(command: string, dir: string, alone: (dir: string, rel: string) => boolean = installsAlone): SetupUnit[] {
  const steps = setupSteps(command);
  const units: SetupUnit[] = [];
  let group: { from: number; commands: string[]; prefixes: Set<string> } | undefined;
  const flush = (): void => {
    if (!group) return;
    units.push({ from: group.from, to: group.from + group.commands.length - 1, commands: group.commands });
    group = undefined;
  };
  steps.forEach((step, i) => {
    const m = NPM_SUB.exec(step);
    const rel = m ? norm(m[1]!) : undefined;
    const fits = rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel) && alone(dir, rel);
    // Nested in one another (packages/a and packages/a/b): one after the other.
    const nested = fits && group && [...group.prefixes].some((p) => p === rel || p.startsWith(`${rel}/`) || rel!.startsWith(`${p}/`));
    if (!fits || nested) {
      flush();
      if (fits) group = { from: i + 1, commands: [step], prefixes: new Set([rel!]) };
      else units.push({ from: i + 1, to: i + 1, commands: [step] });
      return;
    }
    if (!group) group = { from: i + 1, commands: [], prefixes: new Set() };
    group.commands.push(step);
    group.prefixes.add(rel!);
  });
  flush();
  return units;
}

/** What the shell runs: with step markers (and installs at once) in a posix shell, as written elsewhere. */
export function setupScript(command: string, dir: string, posix: boolean): { readonly script: string; readonly units: readonly SetupUnit[] } {
  if (!posix) return { script: command, units: singleUnits(setupSteps(command)) };
  const units = planSetup(command, dir);
  return { script: instrumentSetup(units), units };
}

/** Where a setup's output is kept: `<home>/logs/setup/<name>.log`. */
export function setupLogPath(belugaHome: string, name: string): string {
  return path.join(belugaHome, 'logs', 'setup', `${name.replace(/[^\w.-]+/g, '_')}.log`);
}

/** The log file, written as output comes (never in the way: a disk error only stops the log). */
export function openSetupLog(file: string, header: string): { write(chunk: string): void; end(footer?: string): void } {
  let out: WriteStream | undefined;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    out = createWriteStream(file, { flags: 'w' });
    out.on('error', () => (out = undefined));
    out.write(`${header}\n`);
  } catch {
    out = undefined;
  }
  return {
    write: (chunk) => void out?.write(chunk),
    end: (footer) => {
      if (footer) out?.write(`\n${footer}\n`);
      out?.end();
      out = undefined;
    },
  };
}
