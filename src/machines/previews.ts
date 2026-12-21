import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isSecretPath } from '../core/shares.js';

/**
 * Small previews of pictures on your other computers (BLG-1424). A chat there shows a screenshot by
 * its path there; to draw it, your app asks that computer for a preview the size the chat draws it
 * (PREVIEW_PX on its longest side, JPEG), a few tens of KB, instead of the whole file. The whole
 * file moves only when you open it big, copy its path, or open or show it (copies.ts). Your app
 * keeps each preview (copies.ts) and says which version it has, so a picture that did not change is
 * answered with no bytes.
 */

/** A chat draws a picture at most 360 CSS px wide: twice that on a Retina screen. */
export const PREVIEW_PX = 720;
/** A JPEG this good shows text in a screenshot clearly at that size. */
const QUALITY = 72;
/** A picture already this small, in a format every screen draws, is its own preview. */
const AS_IS_BYTES = 96 * 1024;
const AS_IS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
/** What a preview is made of: the pictures sips (on a Mac) or Beluga itself (elsewhere) reads. */
const PICTURES = new Set([...AS_IS, '.svg', '.heic', '.heif', '.tif', '.tiff', '.bmp']);
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** The version of the picture your app already has a preview of. */
export interface PreviewHave {
  readonly total: number;
  readonly mtime: number;
}

/** A preview of a picture there, or `same`: your app's preview is still the one (no bytes). */
export type Preview =
  | { readonly same: true; readonly total: number; readonly mtime: number }
  | { readonly same?: false; readonly b64: string; readonly mime: string; readonly total: number; readonly mtime: number };

/** Makes `src` at most `px` on its longest side, as a JPEG at `dest`. */
export type Shrinker = (src: string, dest: string, px: number) => Promise<void>;

const run = (cmd: string, args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => execFile(cmd, args, { timeout: 20_000, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(String(out)))));

/** The Mac's own sips: never made bigger than it is. */
const sipsShrinker: Shrinker = async (src, dest, px) => {
  const out = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', src]);
  const side = Math.max(...[...out.matchAll(/pixel(?:Width|Height):\s*(\d+)/g)].map((m) => Number(m[1])), 0);
  const edge = side > 0 ? Math.min(px, side) : px;
  await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(QUALITY), '-Z', String(edge), src, '--out', dest]);
};

/** Windows and Linux: Beluga reads the picture itself (PNG, JPEG, GIF, SVG). */
const jsShrinker: Shrinker = async (src, dest, px) => {
  const { shrinkImageFile } = await import('../image/shrink.js');
  await shrinkImageFile(src, dest, px, 'jpeg', QUALITY);
};

export const shrinkerFor = (platform: NodeJS.Platform = process.platform): Shrinker => (platform === 'darwin' ? sipsShrinker : jsShrinker);

/**
 * On the computer: a preview of the picture `file` (its whole path), at most `px` on its longest
 * side. When `have` is still its version, only that is said. Never a secret, only pictures.
 */
export async function previewHere(file: string, px: number, have?: PreviewHave, shrink: Shrinker = shrinkerFor()): Promise<Preview> {
  if (!path.isAbsolute(file)) throw new Error('Name the picture by its whole path');
  if (isSecretPath(file)) throw new Error('That file is private');
  const ext = path.extname(file).toLowerCase();
  if (!PICTURES.has(ext)) throw new Error('Only a picture has a preview');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Only a picture has a preview');
  const version = { total: info.size, mtime: Math.floor(info.mtimeMs) };
  if (have && have.total === version.total && have.mtime === version.mtime) return { same: true, ...version };
  if (info.size <= AS_IS_BYTES && AS_IS.has(ext)) return { b64: (await readFile(file)).toString('base64'), mime: MIME[ext] ?? 'image/png', ...version };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beluga-preview-'));
  try {
    const dest = path.join(dir, 'preview.jpg');
    await shrink(file, dest, px).catch(() => {
      throw new Error('Could not make a preview of that picture');
    });
    return { b64: (await readFile(dest)).toString('base64'), mime: 'image/jpeg', ...version };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
