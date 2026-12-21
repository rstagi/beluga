import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findMentions, replacePaths } from './path-mentions.js';

/**
 * A Python virtual environment cloned from another checkout, made the new checkout's own
 * (BLG-1065). A venv writes its folder into its scripts (#!/…/.venv/bin/python), its activate
 * files and pyvenv.cfg, and an editable install of the project writes where the project is; each of
 * those names the old checkout. They're rewritten to the new one; compiled caches (which only name
 * it in tracebacks) are dropped and made again. It's only kept when nothing names the old checkout
 * afterwards and its python says it lives in the new place: otherwise it goes, and setup makes one.
 */

const VERIFY_TIMEOUT = 60_000;

/** The interpreter of the venv at `venv`. */
export const venvPython = (venv: string, platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python'));

/** The Python a venv was made from (pyvenv.cfg's home) is still there. */
export function baseInterpreterThere(venv: string): boolean {
  try {
    const home = /^home\s*=\s*(.+)$/m.exec(readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8'))?.[1]?.trim();
    return Boolean(home && existsSync(home));
  } catch {
    return false;
  }
}

const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

/** The ways a folder's path is written down: as it is, resolved, and in a file:// URL (pip's direct_url.json). */
function spellings(from: string, to: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [
    [from, to],
    [real(from), to],
  ];
  // Only where the URL spells it differently (a space is %20 there).
  const url = (p: string): string => {
    const spelled = pathToFileURL(p).pathname;
    return spelled === p ? '' : spelled;
  };
  const encoded = url(from);
  if (encoded) pairs.push([encoded, pathToFileURL(to).pathname]);
  return pairs.filter(([a], i, all) => a && all.findIndex(([b]) => b === a) === i);
}

/** Compiled caches under `dir`: dropped (made again on import), since they hold where their source was. */
async function dropPycache(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map((e) => {
      const at = path.join(dir, e.name);
      if (!e.isDirectory() || e.isSymbolicLink()) return undefined;
      return e.name === '__pycache__' ? rm(at, { recursive: true, force: true }) : dropPycache(at);
    }),
  );
}

const run = (file: string, args: readonly string[], cwd: string): Promise<{ ok: boolean; out: string }> =>
  new Promise((resolve) => {
    execFile(file, [...args], { windowsHide: true, cwd, timeout: VERIFY_TIMEOUT, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', VIRTUAL_ENV: '', PYTHONHOME: '', PYTHONPATH: '' } }, (err, stdout) => resolve({ ok: !err, out: String(stdout ?? '') }));
  });

/**
 * Make the venv at `venv` (cloned from `fromRoot`'s checkout) belong to `toRoot`. → undefined when
 * it does, else why not (the caller removes it then).
 */
export async function moveVenv(venv: string, fromRoot: string, toRoot: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  await dropPycache(venv);
  const pairs = spellings(fromRoot, toRoot);
  const olds = pairs.map(([a]) => a);
  const found = await findMentions(venv, olds);
  for (const rel of found.files) {
    const file = path.join(venv, ...rel.split('/'));
    const bytes = await readFile(file);
    // A compiled file (a launcher, a library) can't be rewritten safely: a path of another length breaks it.
    if (bytes.includes(0)) return `${rel} is a compiled file that names the folder it was installed in`;
    const text = bytes.toString('utf8');
    if (Buffer.from(text, 'utf8').compare(bytes) !== 0) return `${rel} isn't text`;
    await writeFile(file, replacePaths(text, pairs));
  }
  for (const link of found.links) {
    // Longest first, as in the files: "/private/tmp/x" before "/tmp/x".
    const [from, to] = [...pairs].sort(([a], [b]) => b.length - a.length).find(([a]) => link.target === a || link.target.startsWith(a + path.sep)) ?? [];
    if (from === undefined || to === undefined) return `${link.rel} points into the other checkout`;
    const at = path.join(venv, ...link.rel.split('/'));
    await unlink(at);
    await symlink(to + link.target.slice(from.length), at);
  }
  // Nothing may name the old checkout any more.
  const left = await findMentions(venv, olds);
  if (left.files.length || left.links.length) return `${[...left.files, ...left.links.map((l) => l.rel)][0]} still names the other checkout`;
  // And its python must know where it is now.
  const python = venvPython(venv, platform);
  if (!existsSync(python)) return 'it has no python';
  const said = await run(python, ['-c', 'import json, sys; print(json.dumps(sys.prefix))'], toRoot);
  if (!said.ok) return 'its python doesn’t run';
  let prefix: unknown;
  try {
    prefix = JSON.parse(said.out.trim());
  } catch {
    return 'its python doesn’t say where it is';
  }
  if (typeof prefix !== 'string' || real(prefix) !== real(venv)) return `its python says it’s in ${String(prefix)}`;
  return undefined;
}
