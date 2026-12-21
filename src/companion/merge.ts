import { shortBranch } from '../shared/branch-label.js';
import path from 'node:path';
import type { Session } from '../core/session.js';
import { reviewMerge } from '../workspaces/merge-review.js';
import type { MergePreview } from '../workspaces/merge-preview.js';
import type { MergeCheckView, MergeView } from './protocol.js';
import { plainLine } from './strip.js';
import { YOUR_COMPUTER } from '../shared/assistant.js';

/**
 * Merging a worktree from the phone (BLG-67), on the Mac's own path: the checks of its Merge sheet
 * (git.mergePreview + reviewMerge), the merge itself (the workspace controller's merge, as
 * workspaces.merge), and on conflicts Claude asked to resolve them in that worktree (as Solve merge
 * conflict does, workspaces.askClaudeToMerge). Where each merge stands is kept here (per worktree)
 * and shown in its conversation's view, so the phone follows every step live.
 *
 * Files go to the phone by name only, and the main folder's path never does.
 */

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
/** A file by its name (no folders, nothing of the Mac's paths). */
const named = (files: readonly string[]): string[] => files.slice(0, 100).map((f) => clip(path.basename(f), 300));

/** The worktree a `conv:ws:<id>` topic is, when it's one of yours that can merge. */
export function worktreeOf(s: Session, topic: string): string {
  const id = topic.startsWith('conv:ws:') ? topic.slice('conv:ws:'.length) : '';
  const ws = id ? s.workspaces?.manager.find(id) : undefined;
  if (!ws || ws.kind !== 'worktree' || !ws.branch || ws.archived) throw new Error('Only a worktree of yours can be merged');
  return id;
}

/** What merging would do, and what stands in the way, in the Mac's own words (folders left out). */
export function mergeCheckOf(p: MergePreview): MergeCheckView {
  const plain: MergePreview = { ...p, folderChanges: named(p.folderChanges), ...(p.folderOverlap ? { folderOverlap: named(p.folderOverlap) } : {}), ...(p.conflicts ? { conflicts: named(p.conflicts) } : {}) };
  const review = reviewMerge(plain);
  return {
    from: clip(p.from, 200),
    into: clip(shortBranch(p.into), 200),
    commits: p.commitCount,
    files: p.files,
    subjects: p.commits.slice(0, 5).map((c) => clip(plainLine(c.subject, 300), 300)),
    checks: review.checks.slice(0, 12).map((c) => ({ id: c.id, tone: c.tone, text: clip(c.text, 500), ...(c.fix ? { fix: c.fix } : {}) })),
    canMerge: review.canMerge,
    confirm: clip(review.confirm, 60),
    ...(plain.conflicts?.length ? { conflicts: [...plain.conflicts] } : {}),
  };
}

export interface MergeBook {
  get(id: string): MergeView | undefined;
  set(id: string, merge: MergeView | undefined): void;
}

/** Look before merging (the Merge sheet's checks). */
export async function mergeCheck(s: Session, topic: string): Promise<MergeCheckView> {
  const id = worktreeOf(s, topic);
  return mergeCheckOf(await s.workspaces!.manager.mergePreview(id));
}

/** Merge it, as the Mac's Merge does; the conversation's view says how it went. */
export async function merge(s: Session, book: MergeBook, topic: string): Promise<MergeView> {
  const id = worktreeOf(s, topic);
  book.set(id, { phase: 'merging', at: Date.now() });
  // What stopped it is told as the PC tells it (a Plastic merge refuses in words: a file locked, a binary changed on both sides) (B2-83).
  let threw = '';
  const result = await s.workspaces!.merge(id).catch((err: unknown) => void (threw = (err instanceof Error ? err.message : String(err)).split('\n')[0]!.trim()));
  const at = Date.now();
  const done: MergeView = !result
    ? { phase: 'blocked', at, why: threw ? clip(`It couldn’t merge: ${threw}`, 500) : `It couldn’t merge: check it on ${YOUR_COMPUTER}` }
    : result.ok
      ? { phase: 'merged', at }
      : result.reason === 'conflict'
        ? { phase: 'conflicts', at, conflicts: named(result.files) }
        : result.reason === 'wrong_branch'
          ? { phase: 'blocked', at, why: `Your main folder is on ${result.current}, not ${result.expected}. Switch it back first.` }
          : { phase: 'blocked', at, why: `Your main folder has uncommitted changes that clash with this merge (${named(result.files).slice(0, 3).join(', ')}). Nothing was merged. Move them to a worktree on ${YOUR_COMPUTER} first.` };
  book.set(id, done);
  return done;
}

/** Claude merges it in that worktree's conversation and resolves the conflicts (Solve merge conflict). */
export async function resolve(s: Session, book: MergeBook, topic: string): Promise<MergeView> {
  const id = worktreeOf(s, topic);
  const files = s.store.getState().conflicts[id] ?? book.get(id)?.conflicts ?? [];
  // A Plastic task's agent can't always be asked (it is working, or Plastic can't bring the branch in): the phone says why (B2-78).
  const why = await s.workspaces!.askClaudeToMerge(id, files);
  const view: MergeView = why ? { phase: 'blocked', at: Date.now(), why: clip(`Your agent wasn’t asked: ${why}`, 500) } : { phase: 'resolving', at: Date.now(), ...(files.length ? { conflicts: named(files) } : {}) };
  book.set(id, view);
  return view;
}
