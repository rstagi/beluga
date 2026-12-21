import { describe, expect, it } from 'vitest';
import { addedLines, isChecked, offendingLines } from '../scripts/check-computer-wording.mjs';

/** The lint on added lines (#895): shared text names the computer it runs on, never "this Mac" on a PC. */
describe('check-computer-wording', () => {
  const flagged = (line: string): boolean => offendingLines([line]).length > 0;

  it('catches the Mac words #895 found', () => {
    expect(flagged('detail={`It’s of ${lost}, which isn’t a worktree on this Mac (any more).`}')).toBe(true);
    expect(flagged("? 'A synced folder: adds go both ways while both Macs are online.'")).toBe(true);
    expect(flagged('Your friends, chats and devices are kept there. Sign in on the Mac, in Settings › Account.')).toBe(true);
    expect(flagged('const why = `merged into main on this Mac, not pushed`;')).toBe(true);
    expect(flagged('detail="Drop files here from Finder."')).toBe(true);
  });

  it('lets through words for every computer, things named Mac, comments and marked lines', () => {
    expect(flagged('const why = `merged into main on ${THIS_COMPUTER}, not pushed`;')).toBe(false);
    expect(flagged("'Add your other Mac or PC'")).toBe(false);
    expect(flagged("'Start a task on a Mac mini'")).toBe(false);
    expect(flagged('// only on this Mac')).toBe(false);
    expect(flagged("'Allow it in System Settings' // computer-wording: mac")).toBe(false);
    expect(offendingLines(['// computer-wording: mac', "'Allow it in System Settings'"])).toEqual([]);
    expect(offendingLines(['/*', " 'on this Mac'", '*/', "'on this Mac'"])).toEqual([{ line: 4, text: "'on this Mac'" }]);
  });

  it('reads only the added lines it is given', () => {
    const lines = ["'on this Mac'", 'ok', "'your Mac'"];
    expect(offendingLines(lines, new Set([3])).map((o) => o.line)).toEqual([3]);
  });

  it('reads a zero-context diff into added line numbers per file', () => {
    const diff = [
      'diff --git a/src/core/a.ts b/src/core/a.ts',
      '--- a/src/core/a.ts',
      '+++ b/src/core/a.ts',
      '@@ -10,0 +11,2 @@',
      '+one',
      '+two',
      '@@ -40 +42 @@',
      '-old',
      '+new',
      'diff --git a/src/core/gone.ts b/src/core/gone.ts',
      '--- a/src/core/gone.ts',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
    ].join('\n');
    expect([...addedLines(diff)].map(([f, n]) => [f, [...n]])).toEqual([['src/core/a.ts', [11, 12, 42]]]);
  });

  it('checks shared screen code, not tests, the words themselves or other folders', () => {
    expect(isChecked('packages/mac/src/components/preview/PreviewNotice.tsx')).toBe(true);
    expect(isChecked('packages/companion/app/(tabs)/index.tsx')).toBe(true);
    expect(isChecked('src/core/board/board.ts')).toBe(true);
    expect(isChecked('src/shared/assistant.ts')).toBe(false);
    expect(isChecked('src/core/board/board.test.ts')).toBe(false);
    expect(isChecked('packages/mac/src-tauri/src/main.rs')).toBe(false);
    expect(isChecked('docs/how-it-works.md')).toBe(false);
  });
});
