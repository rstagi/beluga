import { execFile } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { copyFile, cp, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Copy-on-write clones of a folder's contents (BLG-1051): the files share their blocks with the
 * originals until one side changes them, so a clone of gigabytes takes seconds and no space.
 *
 * On a Mac each top-level entry is one clonefile(2) of the whole folder (APFS clones a directory
 * in one call; `cp -c -R`, a call per file, is several times slower), called through osascript,
 * which every Mac has. On Linux it's `cp --reflink=always` (btrfs, XFS, bcachefs). On Windows it's
 * Windows' own file copy, which block-clones on ReFS (a Dev Drive) since Windows 11's Moment 5
 * update (BLG-1061): it's only used once a probe saw a copy there take no space, so on a drive or
 * a Windows that doesn't clone, nothing changes.
 */

/** statfs's type for APFS on macOS. */
const APFS = 0x1a;
/** clonefile's flag to clone a symlink itself, not what it points to. */
const CLONE_NOFOLLOW = 1;
const PARALLEL = 8;
const JXA = `ObjC.bindFunction('clonefile', ['int', ['char *', 'char *', 'unsigned int']]);
function run(argv) { const out = []; for (let i = 0; i < argv.length; i += 2) out.push($.clonefile(argv[i], argv[i + 1], ${CLONE_NOFOLLOW})); return out.join(' '); }`;

const exec = (cmd: string, args: readonly string[], timeoutMs: number): Promise<{ ok: boolean; out: string; err: string }> =>
  new Promise((resolve) => {
    execFile(cmd, [...args], { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout ?? ''), err: String(stderr || error?.message || '') }));
  });

/** The nearest folder of `p` that exists (worktrees' folder may not be made yet). */
function existing(p: string): string {
  let at = path.resolve(p);
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

const devOf = (p: string): number | undefined => {
  try {
    return statSync(existing(p)).dev;
  } catch {
    return undefined;
  }
};

/** Per disk: it clones (kept), or when it was last found not to (asked again after a while: a probe can fail once). */
const reflinkProbes = new Map<number, true | number>();
const PROBE_AGAIN_MS = 10 * 60_000;

/** Whether `cp --reflink=always` works on the disk `dir` is on. */
async function reflinks(dir: string, dev: number): Promise<boolean> {
  const known = reflinkProbes.get(dev);
  if (known === true) return true;
  if (typeof known === 'number' && Date.now() - known < PROBE_AGAIN_MS) return false;
  const at = existing(dir);
  const probe = path.join(at, `.beluga-clone-probe-${process.pid}`);
  let ok = false;
  try {
    writeFileSync(probe, 'probe');
    ok = (await exec('cp', ['--reflink=always', probe, `${probe}-2`], 10_000)).ok;
  } catch {
    ok = false;
  } finally {
    rmSync(probe, { force: true });
    rmSync(`${probe}-2`, { force: true });
  }
  reflinkProbes.set(dev, ok ? true : Date.now());
  return ok;
}

/** Whether files under `from` can be cloned into `to`, and in words why not. */
const realOf = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

/** Whether copying a file on the drive at `dir` takes no space (Windows; tried once per drive). */
export type CloneProbe = (dir: string) => Promise<boolean>;

const winProbes = new Map<string, Promise<boolean>>();
const PROBE_BYTES = 32 * 1024 * 1024;

/**
 * Windows block-clones a copy on ReFS (a Dev Drive): a 32 MB file copied there takes (almost) no
 * space. Measured with the drive's free space around the copy: another program writing meanwhile
 * can only make it say no (then full copies are made, as before).
 */
async function windowsClones(dir: string): Promise<boolean> {
  const at = existing(dir);
  const probe = path.join(at, `.beluga-clone-probe-${process.pid}`);
  const free = (): number => {
    const st = statfsSync(at);
    return st.bavail * st.bsize;
  };
  try {
    writeFileSync(probe, Buffer.alloc(PROBE_BYTES, 1));
    const before = free();
    await copyFile(probe, `${probe}-2`);
    return before - free() < PROBE_BYTES / 8;
  } catch {
    return false;
  } finally {
    rmSync(probe, { force: true });
    rmSync(`${probe}-2`, { force: true });
  }
}

export async function canClone(from: string, to: string, platform: NodeJS.Platform = process.platform, probe: CloneProbe = windowsClones): Promise<{ ok: boolean; why?: string }> {
  if (platform === 'win32') {
    // Where the files really are: a project moved onto a Dev Drive keeps its old path as a junction (BLG-1069).
    const drive = (p: string): string => path.win32.parse(path.win32.resolve(realOf(p))).root.toLowerCase();
    if (drive(from) !== drive(to)) return { ok: false, why: 'the project is on another drive than its worktrees' };
    const key = drive(to);
    if (!winProbes.has(key)) winProbes.set(key, probe(to));
    return (await winProbes.get(key)) ? { ok: true } : { ok: false, why: 'its drive can’t make instant copies (a Dev Drive can)' };
  }
  const a = devOf(from);
  const b = devOf(to);
  if (a === undefined || b === undefined) return { ok: false, why: 'the project’s folder can’t be read' };
  if (a !== b) return { ok: false, why: 'the project is on another disk than Beluga’s worktrees' };
  if (platform === 'darwin') {
    try {
      return statfsSync(existing(from)).type === APFS ? { ok: true } : { ok: false, why: 'the project’s disk isn’t APFS' };
    } catch {
      return { ok: false, why: 'the project’s disk can’t be read' };
    }
  }
  return (await reflinks(to, a)) ? { ok: true } : { ok: false, why: 'the project’s disk can’t clone files' };
}

export interface CloneResult {
  readonly ok: boolean;
  readonly error?: string;
}

/**
 * Clone `entries` (names in `from`) into `to`, which exists: each lands at the same name there.
 * Nothing already in `to` by those names. On failure what was made of them is removed again.
 */
export async function cloneEntries(from: string, to: string, entries: readonly string[], opts: { platform?: NodeJS.Platform; timeoutMs?: number } = {}): Promise<CloneResult> {
  const platform = opts.platform ?? process.platform;
  const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  if (!entries.length) return { ok: true };
  const undo = async (error: string): Promise<CloneResult> => {
    await Promise.all(entries.map((e) => rm(path.join(to, e), { recursive: true, force: true }).catch(() => undefined)));
    return { ok: false, error };
  };
  if (platform === 'darwin') {
    const pairs = entries.flatMap((e) => [path.join(from, e), path.join(to, e)]);
    const r = await exec('osascript', ['-l', 'JavaScript', '-e', JXA, ...pairs], timeoutMs);
    const codes = r.out.trim().split(/\s+/);
    if (!r.ok || codes.length !== entries.length || codes.some((c) => c !== '0')) return undo(r.err.trim() || `clonefile said ${r.out.trim() || 'nothing'}`);
    return { ok: true };
  }
  if (platform === 'win32') {
    // Windows' own copy, file by file (it block-clones on a Dev Drive and keeps each file's modification time).
    const queue = [...entries];
    let failed: string | undefined;
    const worker = async (): Promise<void> => {
      for (let e = queue.shift(); e !== undefined && !failed; e = queue.shift()) {
        await cp(path.join(from, e), path.join(to, e), { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false }).catch((err: unknown) => {
          failed = err instanceof Error ? err.message : `couldn't copy ${e}`;
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, entries.length) }, worker));
    return failed ? undo(failed) : { ok: true };
  }
  const queue = [...entries];
  let failed: string | undefined;
  const worker = async (): Promise<void> => {
    for (let e = queue.shift(); e !== undefined && !failed; e = queue.shift()) {
      const r = await exec('cp', ['-R', '-P', '-p', '--reflink=always', path.join(from, e), path.join(to, e)], timeoutMs);
      if (!r.ok) failed = r.err.trim() || `couldn't clone ${e}`;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, entries.length) }, worker));
  return failed ? undo(failed) : { ok: true };
}

/** Folders that wrote the main folder's own path into themselves: a copy would build (or install) into the main folder. */
const BAKED_IN = ['CMakeCache.txt', 'pyvenv.cfg'];

/** A Python virtual environment: its scripts run the main folder's Python and install there. */
export const isVenv = (root: string, rel: string): boolean => existsSync(path.join(root, rel, 'pyvenv.cfg'));

/**
 * Folders a clone of a checkout leaves out (paths under it, "/"-separated): what only means
 * something while an app has the main folder open, and folders that wrote the main folder's own
 * path into themselves (a CMake build, a Python venv), which would build or install into the
 * main folder from the copy. Looked for down to LEAVE_OUT_DEPTH folders, as deep as dep-reuse.ts
 * looks for venvs to bring back.
 */
export function leaveOut(root: string): string[] {
  const out: string[] = [];
  const has = (rel: string): boolean => existsSync(path.join(root, rel));
  // Unity: Temp/ and its lock exist only while the editor has the project open; Logs/ is its log.
  if (has('ProjectSettings/ProjectVersion.txt')) out.push(...['Temp', 'Logs', 'UserSettings/Layouts'].filter(has));
  let level = [''];
  for (let depth = 0; depth < LEAVE_OUT_DEPTH; depth++) {
    level = level.flatMap((rel) => safeList(path.join(root, rel)).filter((n) => !NOT_LOOKED_IN.has(n)).map((n) => (rel ? `${rel}/${n}` : n)));
    for (const rel of level) if (BAKED_IN.some((f) => has(`${rel}/${f}`))) out.push(rel);
    // What's left out isn't looked into.
    level = level.filter((rel) => !out.includes(rel));
  }
  return [...new Set(out)];
}

/** How deep (in folders) leaveOut looks: a venv at packages/api/.venv is 3 down. */
export const LEAVE_OUT_DEPTH = 3;
const NOT_LOOKED_IN = new Set(['.git', '.beluga', 'node_modules', '__pycache__']);

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** Free space where `dir` is (or would be), in bytes. */
export function freeSpace(dir: string): number {
  try {
    const st = statfsSync(existing(dir));
    return st.bavail * st.bsize;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
