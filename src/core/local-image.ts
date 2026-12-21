import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isSecretPath } from './shares.js';

/**
 * A picture on this computer that a chat names by its path, read in one go for your own screens
 * (BLG-1515). Before, a screen asked where it was, then its version, then its bytes, which came
 * through the loopback a piece at a time: three trips, each one waiting behind anything the daemon
 * was doing. Now one trip, and none of its bytes when the screen already has this version.
 */

const PICTURE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
/** The same limit as a picture a document shows (room-files.ts). */
export const MAX_LOCAL_IMAGE_BYTES = 10 * 1024 * 1024;

export interface ImageVersion {
  readonly size: number;
  readonly mtime: number;
}

/** The picture's bytes, or `same` when `have` is still its version (no bytes). */
export type LocalImage = (ImageVersion & { readonly same: true }) | (ImageVersion & { readonly same?: false; readonly mediaType: string; readonly data: string });

/** Reads the picture `file` (its whole path). Never a secret, only pictures, only so big. */
export async function readLocalImage(file: string, have?: ImageVersion): Promise<LocalImage> {
  if (!path.isAbsolute(file)) throw new Error('Name the picture by its whole path');
  const mediaType = PICTURE_TYPES[path.extname(file).toLowerCase()];
  if (!mediaType) throw new Error('Not an image');
  // A link to a secret is refused like the secret itself.
  if (isSecretPath(file) || isSecretPath(await realpath(file))) throw new Error('That file is private');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Not an image');
  const version = { size: info.size, mtime: info.mtimeMs };
  if (have && have.size === version.size && have.mtime === version.mtime) return { same: true, ...version };
  if (info.size > MAX_LOCAL_IMAGE_BYTES) throw new Error('File is too large');
  return { ...version, mediaType, data: (await readFile(file)).toString('base64') };
}
