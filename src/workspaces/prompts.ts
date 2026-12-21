import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { belugaHome } from './store.js';
import { EDITABLE_PROMPTS, type EditablePromptId, OWN_INSTRUCTIONS_HINT, type PromptState, editablePrompt, fillPrompt, withoutComments } from '../shared/editable-prompts.js';

/**
 * Your copies of the editable prompts (BLG-1509): ~/.beluga/prompts/<id>.md. A copy equal to the
 * built-in text, or empty, counts as none. `.built-in.json` remembers which built-in text each
 * copy started from, so a copy made before Beluga changed that text shows as stale.
 */
export const promptsDir = (): string => path.join(belugaHome(), 'prompts');
export const promptFile = (id: EditablePromptId): string => path.join(promptsDir(), `${id}.md`);
/** The current built-in text, written beside a stale copy to compare. */
export const builtInFile = (id: EditablePromptId): string => path.join(promptsDir(), `${id}.built-in.md`);
const basedOnFile = (): string => path.join(promptsDir(), '.built-in.json');

const hashOf = (text: string): string => createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

function readBasedOn(): Readonly<Record<string, string>> {
  try {
    const raw: unknown = JSON.parse(readFileSync(basedOnFile(), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
  } catch {
    return {};
  }
}

function writeBasedOn(id: EditablePromptId, hash: string | undefined): void {
  const { [id]: _old, ...rest } = readBasedOn();
  const next = hash ? { ...rest, [id]: hash } : rest;
  mkdirSync(promptsDir(), { recursive: true });
  const tmp = `${basedOnFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, basedOnFile());
}

/** Your copy of one prompt, when it says something other than the built-in text. */
export function customPrompt(id: EditablePromptId, file = promptFile(id)): string | undefined {
  try {
    const text = withoutComments(readFileSync(file, 'utf8'));
    return text && text !== editablePrompt(id).text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The text Beluga sends for one prompt: yours, else the built-in one, filled in. */
export const promptText = (id: EditablePromptId, vars: Readonly<Record<string, string>> = {}): string => fillPrompt(customPrompt(id) ?? editablePrompt(id).text, vars);

/** Make sure your copy exists (the built-in text the first time), to open in an editor. */
export function ensurePromptFile(id: EditablePromptId, file = promptFile(id)): string {
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    const text = editablePrompt(id).text;
    writeFileSync(file, `${text || OWN_INSTRUCTIONS_HINT}\n`);
    if (file === promptFile(id)) writeBasedOn(id, hashOf(text));
  }
  return file;
}

/**
 * Your copy is stale when the built-in text changed since it started (or since you last opened
 * it): then you may want to bring the new parts in. A copy with no record (made before Beluga kept
 * one) counts as stale too: nobody can say what it started from.
 */
export function promptStates(): PromptState[] {
  const basedOn = readBasedOn();
  return EDITABLE_PROMPTS.map(({ id, text }) => {
    const custom = Boolean(customPrompt(id));
    return { id, custom, stale: custom && text.trim() !== '' && basedOn[id] !== hashOf(text) };
  });
}

/** A stale copy: write the current built-in text beside it to compare, and count it as seen. */
export function showBuiltIn(id: EditablePromptId): string {
  const file = builtInFile(id);
  const text = editablePrompt(id).text;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${text}\n`);
  writeBasedOn(id, hashOf(text));
  return file;
}

/** Back to the built-in text: your copy goes. */
export function resetPrompt(id: EditablePromptId): void {
  rmSync(promptFile(id), { force: true });
  rmSync(builtInFile(id), { force: true });
  if (readBasedOn()[id]) writeBasedOn(id, undefined);
}
