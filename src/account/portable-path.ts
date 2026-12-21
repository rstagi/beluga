import { IDENTITY_FILE, NETWORK_DIRS, NETWORK_FILES } from '../machines/network-files.js';

/**
 * The paths inside an account file (BLG-1343). They are always written with `/` and are relative to
 * ~/.beluga, so a file saved on a Mac signs in on Linux or Windows: each name must be one that all
 * three systems can make. The store joins the segments with the system's own separator.
 */

const MAX_PATH = 400;
const MAX_SEGMENT_BYTES = 255;
// Names Windows keeps for devices, with or without an extension (CON, con.txt, LPT1.json…).
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
// Characters Windows refuses in a name, and every control character.
const FORBIDDEN = /[<>:"|?*\\\u0000-\u001f]/;

const ACCOUNT_FILES: readonly string[] = [IDENTITY_FILE, ...NETWORK_FILES];
const ACCOUNT_DIRS: readonly string[] = NETWORK_DIRS;

/** Why `rel` can't be a path in an account file, or undefined when it can. */
export function unportableReason(rel: string): string | undefined {
  if (rel.length === 0 || rel.length > MAX_PATH) return 'its path is empty or too long';
  if (rel.startsWith('/') || /^[a-z]:/i.test(rel)) return 'its path is not inside your Beluga folder';
  const segments = rel.split('/');
  for (const s of segments) {
    if (s === '' || s === '.' || s === '..') return 'its path is not inside your Beluga folder';
    if (FORBIDDEN.test(s)) return 'its name has a character that some systems refuse';
    if (/[. ]$/.test(s)) return 'its name ends with a dot or a space, which Windows refuses';
    if (RESERVED.test(s)) return 'its name is kept by Windows for a device';
    if (Buffer.byteLength(s, 'utf8') > MAX_SEGMENT_BYTES) return 'its name is too long';
  }
  const inAccount = ACCOUNT_FILES.includes(rel) || (segments.length > 1 && ACCOUNT_DIRS.includes(segments[0] ?? ''));
  return inAccount ? undefined : 'it is not part of your account';
}

/** The parts of a checked path, to join with the system's own separator (path.join, path.win32.join). */
export function accountPathSegments(rel: string): string[] {
  const why = unportableReason(rel);
  if (why) throw new Error(`"${rel}" can't be part of an account file: ${why}.`);
  return rel.split('/');
}

/**
 * The key two paths share on a system that ignores case and Unicode form (macOS, Windows): two
 * files with the same key would land on one file there.
 */
export const portableKey = (rel: string): string => rel.normalize('NFC').toLowerCase();
