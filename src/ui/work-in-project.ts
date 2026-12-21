import type { Project } from '../workspaces/types.js';

/**
 * What the Work in a Project sheet starts with (Mac): the project the conversation is about (one it
 * names, the chat's own, else the one you worked in last), and as Task what you asked last, unless
 * that was a question (then nothing: a question is no task). Pure and browser-safe.
 */

interface Said {
  readonly type: string;
  readonly channel: string;
  readonly from?: string;
  readonly text?: string;
}

/** A message that asks rather than tells. */
const QUESTION = /\?\s*$|^\s*(what|how|why|where|who|which|when|can|could|does|do|is|are|should|would|will)\b/i;

export function workInDefaults(projects: readonly Project[], log: readonly Said[], chatId: string, selfId: string | undefined): { readonly projectId: string | undefined; readonly task: string } {
  const channel = `ws:${chatId}`;
  const mine = log.filter((l) => l.channel === channel && l.type === 'chat');
  const words = mine.map((l) => l.text ?? '').join('\n').toLowerCase();
  const withRoot = projects.filter((p) => p.root);
  const named = (name: string): boolean => new RegExp(`(^|[^\\w-])@?${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`).test(words);
  const own = withRoot.find((p) => p.workspaces.some((w) => w.id === chatId));
  const last = (p: Project): number => Math.max(0, ...p.workspaces.map((w) => w.createdAt));
  const about = withRoot.filter((p) => named(p.name)).sort((a, b) => last(b) - last(a))[0];
  const recent = [...withRoot].sort((a, b) => last(b) - last(a))[0];
  const asked = [...mine].reverse().find((l) => l.from === selfId)?.text?.trim() ?? '';
  return { projectId: (about ?? own ?? recent)?.id, task: QUESTION.test(asked) ? '' : asked };
}
