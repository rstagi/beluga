// Types for scripts/check-computer-wording.mjs (used by the tests).

export const MAC_WORDS: RegExp;
export const MARKER: string;
export const CHECKED_DIRS: readonly string[];
export const EXEMPT_FILES: readonly string[];
export const EXEMPT_DIRS: readonly string[];
export function isChecked(rel: string): boolean;
export function offendingLines(lines: readonly string[], only?: ReadonlySet<number>): Array<{ line: number; text: string }>;
export function addedLines(diff: string): Map<string, Set<number>>;
export function check(root: string, opts?: { base?: string; all?: boolean }): string[];
