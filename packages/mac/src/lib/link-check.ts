/**
 * Surface check: a program (.exe, .msi, .app…) clicked in the chat always asks first (Run, Show in its
 * folder, Copy Path), since an agent wrote the path. Other files and web links open on the click.
 * No DOM (tests/link-check.test.ts).
 */

/** Programs and installers, on Windows, a Mac and Linux: the viewer has nothing to show of one. */
const PROGRAM = /\.(?:exe|msi|com|scr|lnk|cpl|msc|appref-ms|app|pkg|mpkg|appimage)$/i;

/** Whether the path is a program. A Mac's .app is a folder on disk, so one written with its "/" counts too. */
export const isProgram = (path: string): boolean => PROGRAM.test(path.replace(/[\\/]+$/, ''));
