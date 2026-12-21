import { describe, expect, it } from 'vitest';
import { isProgram } from '../packages/mac/src/lib/link-check.js';

/** A program clicked in the chat asks first (Surface check); anything else opens on the click (B2-63). */
describe('a program named in the chat', () => {
  it('is a Windows, Mac or Linux program or installer', () => {
    for (const p of ['C:\\Tools\\setup.exe', 'C:\\x\\a.MSI', 'C:\\x\\Tool.lnk', '/Applications/X.app', '/x/setup.pkg', '/home/me/Tool.AppImage']) expect(isProgram(p)).toBe(true);
  });

  it('is a Mac app written as the folder it is on disk', () => {
    expect(isProgram('/Applications/X.app/')).toBe(true);
  });

  it('is never a file people open to read, a script, or a plain folder', () => {
    for (const p of ['C:\\x\\notes.txt', 'src/app.ts', 'scripts/build.py', 'scripts\\build.ps1', '/x/shot.png', '/Applications/', 'C:\\Tools\\']) expect(isProgram(p)).toBe(false);
  });
});
