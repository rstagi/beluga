/**
 * A chat that gets a worktree to work in (work_in_project). When its agent can't tell which project
 * the work is for, Beluga asks you on a card of its own: the likely projects first, New project (a
 * scratch project for work that fits none), and Not now. With Settings › Agent › When a chat needs to
 * change files on Ask me first, it asks before each one.
 */
import type { ClaudeAnswer, ClaudeQuestion } from '../protocol.js';

/** How many projects the card offers (Other… lets you type any). */
const SHOWN = 3;
export const MOVE_NOT_NOW = 'Not now';
/** A new scratch project (core/workspace-controller newScratchProject). */
export const MOVE_NEW_PROJECT = 'New project';
export const MOVE_YES = 'Work there';
export const MOVE_WHERE = 'Where do you want to work on this?';

const card = (question: string, options: ReadonlyArray<{ label: string; description: string }>): ClaudeQuestion => ({
  kind: 'question',
  questions: [{ question, header: 'Beluga', multiSelect: false, options: [...options] }],
});

/** Where should the chat go: `projects` likely first (the card shows the first few). */
export function moveQuestion(projects: readonly string[]): ClaudeQuestion {
  return card(MOVE_WHERE, [
    ...projects.slice(0, SHOWN).map((name) => ({ label: name, description: `This chat works in a new worktree of ${name}, with the whole conversation.` })),
    { label: MOVE_NEW_PROJECT, description: 'A new project of its own, in Beluga’s scratch folder. Keep it later, or throw it away.' },
    { label: MOVE_NOT_NOW, description: 'This chat changes no files for now.' },
  ]);
}

/** The project picked (typed in Other… too), or MOVE_NEW_PROJECT; undefined: Not now, or skipped. */
export function movePick(answer: ClaudeAnswer): string | undefined {
  if (answer.kind !== 'answers') return undefined;
  const picked = Object.values(answer.answers)[0]?.trim();
  return picked && picked !== MOVE_NOT_NOW ? picked : undefined;
}

/** Ask first (Settings › Agent): may the chat move into `project`? */
export function moveConfirmQuestion(project: string): ClaudeQuestion {
  return card(`Work in a new worktree of ${project}?`, [
    { label: MOVE_YES, description: 'This chat works in a new worktree, on its own branch, with the whole conversation.' },
    { label: MOVE_NOT_NOW, description: 'This chat changes no files for now.' },
  ]);
}

export const moveConfirmed = (answer: ClaudeAnswer): boolean => answer.kind === 'answers' && Object.values(answer.answers)[0]?.trim() === MOVE_YES;
