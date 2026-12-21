import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { uploadsDir } from '../daemon/web-files.js';
import { MAX_UPLOAD_BYTES } from '../shared/uploads.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { checkDrop } from './uploads.js';

/**
 * A folder dropped (or its path pasted) on a chat that runs on another computer of yours
 * (BLG-1436). It can't go by its location as on one computer: this Mac walks it (walkFolder), the
 * app sends each file as it sends a dropped file (machines.upload.send), and the computer puts the
 * files it got back together as the folder (placeFolder), in its uploads. The env send's rules
 * hold for each file: keys and credential files stay here, and so do env files (no ask per file).
 */

/** The most files one folder sends. */
export const MAX_FOLDER_FILES = 500;
/** The most bytes one folder sends, all its files together. */
export const MAX_FOLDER_BYTES = MAX_UPLOAD_BYTES;
/** How deep the walk goes. */
const MAX_DEPTH = 24;
/** Never sent: a repository's history, installed packages, Finder's notes. */
const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db']);

/** One file of a folder: its path here, where it sits in the folder ("sub/a.txt", always with "/"), and its size. */
export interface FolderFile {
  readonly path: string;
  readonly rel: string;
  readonly size: number;
}

/** A folder as it will go: its name, its files, and how many stay here (secrets, links, skipped folders). */
export interface WalkedFolder {
  readonly name: string;
  readonly files: readonly FolderFile[];
  readonly left: number;
}

/** In the app: folder `dir` here, as its files to send. Throws when the folder is refused or too big. */
export async function walkFolder(dir: string): Promise<WalkedFolder> {
  if (!path.isAbsolute(dir)) throw new Error(`Pick a folder on ${THIS_COMPUTER}`);
  const info = await stat(dir);
  if (!info.isDirectory()) throw new Error('That is not a folder');
  const name = path.basename(dir);
  // As a file in it would be: a credential folder (~/.ssh) or Beluga's own stays whole.
  const check = await checkDrop(path.join(dir, 'file'));
  if (check.verdict === 'refuse') throw new Error(`${name} stays on ${THIS_COMPUTER}: ${check.reason}`);
  const files: FolderFile[] = [];
  let left = 0;
  let bytes = 0;
  const tooBig = (): Error => new Error(`${name} is too big to send (up to ${MAX_FOLDER_FILES} files and ${MAX_FOLDER_BYTES / 1024 / 1024} MB); drop the files you need instead`);
  const walk = async (at: string, rel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return void left++;
    const entries = await readdir(at, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(at, e.name);
      const relHere = rel ? `${rel}/${e.name}` : e.name;
      if (SKIP.has(e.name) || e.isSymbolicLink()) {
        left++;
        continue;
      }
      if (e.isDirectory()) {
        await walk(full, relHere, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const verdict = await checkDrop(full);
      if (verdict.verdict !== 'send') {
        left++;
        continue;
      }
      const size = (await lstat(full)).size;
      bytes += size;
      if (files.length >= MAX_FOLDER_FILES || bytes > MAX_FOLDER_BYTES) throw tooBig();
      files.push({ path: full, rel: relHere, size });
    }
  };
  await walk(dir, '', 0);
  return { name, files, left };
}

/** One name in a folder, safe on any computer (Windows too): its own name, with only what can't be in a name changed. */
const safePart = (p: string): string => p.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '_').slice(0, 200);

/** A folder's relative path made safe to write ("a/../b" and the like refused), or undefined. */
export function safeRel(rel: string): string[] | undefined {
  const parts = rel.split('/');
  if (!parts.length || parts.length > MAX_DEPTH + 1) return undefined;
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.includes('\\')) return undefined;
    out.push(safePart(p));
  }
  return out;
}

/** A file the app sent, and where it goes in the folder. */
export interface PlacedFile {
  readonly path: string;
  readonly rel: string;
}

/**
 * On the computer: files your app sent (each already in the uploads, machines.upload.put) moved
 * into one new folder named `name`, each at its place in it → the folder's path. Only files in the
 * uploads move: any other path is refused.
 */
export async function placeFolder(name: string, files: readonly PlacedFile[], root: string = uploadsDir()): Promise<{ readonly path: string }> {
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const inUploads = (p: string): boolean => p.startsWith(realRoot + path.sep);
  // Checked all first: a folder goes whole or not at all.
  const moves: { from: string; to: string[] }[] = [];
  for (const f of files) {
    const to = safeRel(f.rel);
    if (!to) throw new Error(`${f.rel} is not a place in a folder`);
    const real = await realpath(f.path).catch(() => undefined);
    if (!real || !inUploads(real) || !(await stat(real)).isFile()) throw new Error(`${path.basename(f.path)} is not a file you sent`);
    moves.push({ from: real, to });
  }
  const folder = path.join(root, new Date().toISOString().slice(0, 10), randomBytes(6).toString('hex'), safePart(name.split(/[\\/]/).pop() ?? '') || 'folder');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  for (const m of moves) {
    const to = path.join(folder, ...m.to);
    await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await rename(m.from, to);
  }
  return { path: folder };
}
