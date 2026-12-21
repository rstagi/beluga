import type { Approval } from './store.js';

/** One Always an approval offers: the answer it sends, and the words on its button. */
export interface AlwaysChoice {
  readonly answer: 'always' | 'project';
  readonly label: string;
}

/**
 * The Always buttons an approval offers, from the approval itself (B2-137), so the Mac's card, its
 * other rows, the Inspector and the phone offer the same. None for a chain, a secret asked once, or
 * any other `once` card but your agent's Chrome in a project.
 */
export function alwaysChoices(a: Pick<Approval, 'kind' | 'once' | 'project' | 'words'>): AlwaysChoice[] {
  if (a.kind === 'chain' || a.words) return [];
  const forProject = a.project ? [{ answer: 'project' as const, label: `Always for ${a.project}` }] : [];
  // A .env file: Always for its project, or in every project.
  if (a.kind === 'secret') return a.once ? [] : [...forProject, { answer: 'always', label: 'Always' }];
  if (a.once) return a.kind === 'tool' ? forProject : [];
  return [{ answer: 'always', label: 'Always allow' }];
}
