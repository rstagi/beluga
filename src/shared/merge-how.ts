/** How a merged pull request went into its base (BLG-1451): a rebase or a squash writes new commits there. */
export type MergeHowMethod = 'rebase' | 'squash' | 'merge';

/** "rebased, 2 commits": how a merged PR went in, in words (empty when unknown). */
export function mergedHowText(m: { readonly method?: MergeHowMethod; readonly commits?: number }): string {
  if (!m.method) return '';
  const n = m.commits;
  const count = n === undefined ? '' : n === 1 ? '1 commit' : `${n} commits`;
  if (m.method === 'squash') return n !== undefined && n > 1 ? `squashed ${count} into one` : 'squashed';
  const how = m.method === 'rebase' ? 'rebased' : 'with a merge commit';
  return count ? `${how}, ${count}` : how;
}
