import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, hasRemote, tryGit } from '../../workspaces/git.js';
import type { CmRunner } from '../../workspaces/plastic.js';
import { branchOnServer } from '../../workspaces/plastic-tasks.js';
import type { PlanBranches } from './move.js';

/**
 * A moving plan's branches between two clones of its project (BLG-806): pushed to their origin
 * when the project has one (the other computer fetches them), else carried in a git bundle over
 * the link. Fetching never overwrites a branch there that went another way (no force).
 */

/** A bundle bigger than this doesn't go over the link: the project needs an origin to move it. */
export const MAX_BUNDLE = 64 * 1024 * 1024;
const PUSH_MS = 120_000;

/** The branches that are here (a passed task's may be gone). */
export async function localBranches(root: string, branches: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const b of branches) if ((await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) !== undefined) out.push(b);
  return out;
}

/**
 * Send them off: pushed to origin, or bundled. `cm`: a Plastic project's (no git), whose branches
 * are on its server already (each turn checks in there): the server is the origin.
 */
export async function sendBranches(root: string, branches: readonly string[], cm?: CmRunner): Promise<PlanBranches | undefined> {
  if (cm) return branches.length ? { branches: [...branches], via: 'origin' } : undefined;
  const here = await localBranches(root, branches);
  if (!here.length) return undefined;
  if (await hasRemote(root)) {
    try {
      await git(root, ['push', 'origin', ...here.map((b) => `refs/heads/${b}:refs/heads/${b}`)], PUSH_MS);
    } catch (err) {
      // A branch whose history changed here (a rebase) is refused by origin: say what to do, for a plan or a worktree (BLG-1426).
      throw new Error(`Couldn’t push ${here.length === 1 ? `its branch ${here[0]}` : `its branches (${here.join(', ')})`} to origin: ${firstLine(err)}. If its history changed here, push it to origin yourself, then move it again`);
    }
    return { branches: here, via: 'origin' };
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-move-'));
  try {
    const file = path.join(dir, 'plan.bundle');
    await git(root, ['bundle', 'create', file, ...here], PUSH_MS);
    if (statSync(file).size > MAX_BUNDLE) throw new Error('Its branches are too big to send over the link: give the project an origin (a GitHub repo) and move it again');
    return { branches: here, via: 'bundle', bundle: readFileSync(file).toString('base64') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Take them in here → the branches that weren't here before (taken out again if the move doesn't
 * finish). Each branch on its own: one here that went another way (or is checked out) stays as it
 * is, and the rest still come.
 */
export async function takeBranches(root: string, sent: PlanBranches, { force = false, cm }: { force?: boolean; cm?: CmRunner } = {}): Promise<string[]> {
  if (cm) {
    // A Plastic project's: nothing to fetch, the server has them (or the move stops here).
    if (sent.via !== 'origin') throw new Error('A Plastic project’s branches come from its server, not a bundle (update Beluga on both computers)');
    for (const b of sent.branches) if (!(await branchOnServer(cm, root, b))) throw new Error(`The Plastic server doesn’t have ${b}: check it in on the other computer, then move it again`);
    return [];
  }
  const before = new Set(await localBranches(root, sent.branches));
  const dir = sent.via === 'bundle' ? mkdtempSync(path.join(tmpdir(), 'beluga-move-')) : undefined;
  try {
    const from = dir ? path.join(dir, 'plan.bundle') : 'origin';
    if (dir && sent.via === 'bundle') writeFileSync(from, Buffer.from(sent.bundle, 'base64'), { mode: 0o600 });
    for (const b of sent.branches) {
      // `force`: what's sent is the one true copy (a worktree moving back, BLG-1426): a branch left here by its
      // earlier move is brought up to it even after a rebase there, and one that can't be is said, never kept quietly.
      await git(root, ['fetch', from, `${force ? '+' : ''}refs/heads/${b}:refs/heads/${b}`], PUSH_MS).catch((err: unknown) => {
        if (before.has(b) && !force) return;
        if (before.has(b)) throw new Error(`Its branch ${b} is here already and couldn’t be brought up to date (is it checked out in another worktree here?): ${said(err)}`);
        throw new Error(dir ? `Couldn’t take in its branch ${b}: ${said(err)}` : `Couldn’t fetch its branch ${b} from origin: ${said(err)}`);
      });
    }
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  return sent.branches.filter((b) => !before.has(b));
}

/** Branches a move brought that it didn't finish: taken out again (only ones it made). */
export async function dropBranches(root: string, branches: readonly string[]): Promise<void> {
  for (const b of branches) await tryGit(root, ['branch', '-D', b]);
}

const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;

/** What git said that matters: its error or fatal line, else its first (fetch's first line is only "From …"). */
const said = (err: unknown): string => {
  const lines = (err instanceof Error ? err.message : String(err)).split('\n');
  return (lines.find((l) => /^\s*(error|fatal|!)/.test(l)) ?? lines[0]!).trim();
};
