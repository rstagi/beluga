/**
 * How a branch is written in a label (decision short-branch-label): a Plastic branch by its own
 * name with its slash ("/dev" for "/main/dev"), never its full path and never a bare "main". The
 * full path stays where the name is data (cm calls, an agent's prompt, an MCP reply) and in the
 * tooltip. A git branch is written as it is.
 */
export function shortBranch(branch: string): string {
  if (!branch.startsWith('/')) return branch;
  const parts = branch.split('/').filter(Boolean);
  return parts.length ? `/${parts[parts.length - 1]}` : branch;
}

/**
 * The same for a list (a branch picker): two branches with the same own name get as many of their
 * parents as tells them apart ("/a/fix" and "/b/fix").
 */
export function shortBranches(branches: readonly string[]): string[] {
  const parts = branches.map((b) => (b.startsWith('/') ? b.split('/').filter(Boolean) : undefined));
  const label = (p: readonly string[], levels: number): string => `/${p.slice(-levels).join('/')}`;
  return branches.map((branch, n) => {
    const mine = parts[n];
    if (!mine?.length) return branch;
    for (let levels = 1; levels < mine.length; levels++) {
      const text = label(mine, levels);
      if (!parts.some((other, m) => m !== n && other?.length && branches[m] !== branch && label(other, levels) === text)) return text;
    }
    return branch;
  });
}

/** A branch picker's rows: the short name, and the full path under it (and searched) when the name was shortened. */
export function branchRows(branches: readonly string[]): Array<{ readonly value: string; readonly label: string; readonly description?: string; readonly keywords?: readonly string[] }> {
  const names = shortBranches(branches);
  return branches.map((b, n) => ({ value: b, label: names[n] ?? b, ...(names[n] !== b ? { description: b, keywords: [b] } : {}) }));
}
