/**
 * Which of your computers starts a Slack mention (docs/slack.md, Which computer): of those online
 * now (this one and the others linked to it), the ones that have the project, then the one you
 * used last. A computer nobody uses (a server) comes after any you used. With nothing to tell them
 * apart, the usual rule for work from elsewhere decides (machines/own-work.ts). Every computer that
 * knows the same picks the same. Pure.
 */

export interface ComputerHere {
  /** Its address on the network. */
  readonly address: string;
  /** Its projects, by name. */
  readonly projects: readonly string[];
  /** When someone last used it (keyboard or mouse), ms; none: not known (a server, an older Beluga). */
  readonly used?: number | undefined;
}

export interface PickInput {
  readonly self: ComputerHere;
  readonly others: readonly ComputerHere[];
  /** The project the mention goes to, when known. */
  readonly project?: string | undefined;
  /** The usual pick for work from elsewhere (an address), when no one was used. */
  readonly fallback: string;
}

export function pickComputer(p: PickInput): string {
  const all = [p.self, ...p.others];
  const having = p.project ? all.filter((c) => c.projects.includes(p.project!)) : [];
  const pool = having.length ? having : all;
  const used = pool.filter((c) => c.used !== undefined).sort((a, b) => b.used! - a.used! || a.address.localeCompare(b.address));
  if (used.length) return used[0]!.address;
  if (pool.some((c) => c.address === p.fallback)) return p.fallback;
  return [...pool].sort((a, b) => a.address.localeCompare(b.address))[0]!.address;
}
