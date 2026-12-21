import { isAncestor, tryGit } from './git.js';
import { type UpdateOutcome, splitBase, updateDefault } from './sync.js';

/**
 * Before a worktree is squashed into main in the main folder (BLG-1470): when the branch started
 * from newer commits on its remote base ("origin/main") than main here has, main is fast-forwarded
 * to that base first. Otherwise `merge --squash` would fold the remote's commits into the squash
 * too, and Push main would then conflict with them on the remote for good.
 */
export type CatchUp =
  /** `updated`: how many commits main moved forward (0: nothing needed). */
  | { readonly kind: 'ok'; readonly updated: number }
  /** Main couldn't be brought up to date: nothing changed, and the merge shouldn't go ahead. */
  | { readonly kind: 'blocked'; readonly message: string };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export async function catchUpForMerge(repo: string, branch: string, base: string): Promise<CatchUp> {
  const { remote, branch: target } = await splitBase(repo, base);
  // A local base (no remote) or a main folder on another branch: the merge itself says what's wrong.
  if (!remote) return { kind: 'ok', updated: 0 };
  const current = (await tryGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim();
  if (current !== target) return { kind: 'ok', updated: 0 };
  const start = (await tryGit(repo, ['merge-base', branch, base]))?.trim();
  if (!start || (await isAncestor(repo, start, `refs/heads/${target}`))) return { kind: 'ok', updated: 0 };
  // The branch was made from the remote-tracking ref already here: no fetch needed.
  const out = await updateDefault(repo, base, { fetch: false, carry: true });
  if (out.kind === 'updated') return { kind: 'ok', updated: out.commits };
  if (out.kind === 'up_to_date') return { kind: 'ok', updated: 0 };
  return { kind: 'blocked', message: blockedWords(out, branch, target, base) };
}

/** Why main couldn't catch up, and what to do, in a line. */
function blockedWords(out: UpdateOutcome, branch: string, target: string, base: string): string {
  const behind = `${branch} starts from newer commits on ${base} than ${target} has in the main folder`;
  switch (out.kind) {
    case 'diverged':
      return `${behind}, and ${target} has ${plural(out.ahead, 'commit')} of its own. Push ${target} first (it goes on top of ${base}), then merge again.`;
    case 'dirty':
      return `${behind}. Your changes there (${out.files.slice(0, 3).join(', ')}${out.files.length > 3 ? '…' : ''}) are in the way of updating it: commit or stash them, then merge again.`;
    case 'busy':
      return `${behind}, and a ${out.operation} is stopped halfway there. Finish it, then merge again.`;
    case 'failed':
      return `${behind}, and updating it didn’t work: ${out.message}`;
    default:
      return `${behind}. Update ${target} first, then merge again.`;
  }
}
