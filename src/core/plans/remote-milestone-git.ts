import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentRef } from '../../protocol.js';
import { SCRATCH_DIR } from '../../shared/scratch-dir.js';
import { git, tryGit } from '../../workspaces/git.js';
import { MOVE_CHUNK, MoveTransfers } from '../move-transfer.js';
import { isSecretPath } from '../shares.js';
import type { LogItem } from '../store.js';
import { ScratchFiles, type ScratchFile, applyWip, landScratch } from '../worktree-carry.js';
import type { WorktreePackage } from '../worktree-move.js';
import { CARRIED_PATCH } from './carry.js';
import { dropBranches, sendBranches, takeBranches } from './move-git.js';

/**
 * A milestone built on another computer (BLG-1559), the git and package side. Out: the plan's
 * branch as it is now becomes the milestone's branch, sent there as a worktree package (the one
 * Continue On sends), so that computer's own `workspaces.moveLand` makes its worktree. Home: that
 * worktree comes back as a snapshot package (its branch, changes not committed, scratch folder,
 * conversation) and lands here as a worktree on the same branch, whole or not at all. Then what
 * changed only in form there (line endings, a lockfile rewritten) is listed for the check, and file
 * names that differ only by case are refused.
 */

/** Another computer's daemon, as a move talks to it (machines/move-plan.ts's MoveCaller). */
export interface RemoteCaller {
  call(method: string, ...args: unknown[]): Promise<unknown>;
}

/** Lockfiles a rewrite on another system may only reformat. */
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'Cargo.lock', 'Gemfile.lock', 'poetry.lock', 'composer.lock', 'Podfile.lock', 'go.sum', 'Package.resolved', 'flake.lock']);
/** At most this many changed files are compared for form (a huge milestone lists none past it). */
const FORM_MAX = 2_000;

/** The milestone's branch, from the plan's as it is now (made once; one that's there is kept: its work so far). */
export async function branchOut(root: string, branch: string, base: string): Promise<void> {
  if ((await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) !== undefined) return;
  await git(root, ['branch', branch, base]);
}

/** The package that makes the milestone's worktree there (Continue On's, with no conversation yet). */
export async function outPackage(root: string, opts: { readonly name: string; readonly branch: string; readonly agent?: AgentRef; readonly project: { readonly name: string; readonly origin?: string } }): Promise<WorktreePackage> {
  const sent = await sendBranches(root, [opts.branch]);
  if (!sent) throw new Error(`Its branch ${opts.branch} isn’t here`);
  return { version: 1, ws: { name: opts.name, branch: opts.branch, ...(opts.agent ? { agent: opts.agent, ...(opts.agent.model ? { model: opts.agent.model } : {}) } : {}) }, history: [], git: sent, project: opts.project };
}

/** A package sent there in pieces (as workspaces.moveReceive takes them) → its token there. */
export async function sendPackage(remote: RemoteCaller, pkg: unknown): Promise<string> {
  const text = JSON.stringify(pkg);
  const token = randomUUID();
  const chunks = Math.max(1, Math.ceil(text.length / MOVE_CHUNK));
  for (let n = 0; n < chunks; n++) await remote.call('workspaces.moveReceive', token, n, chunks, text.slice(n * MOVE_CHUNK, (n + 1) * MOVE_CHUNK));
  return token;
}

/** Its worktree there as it is now (nothing committed or archived there), fetched here in pieces → the package. */
export async function fetchHome(remote: RemoteCaller, worktree: string, hereName: string): Promise<unknown> {
  const packed = (await remote.call('workspaces.movePack', worktree, { to: hereName, snapshot: true })) as { token: string; chunks: number };
  const transfers = new MoveTransfers();
  const token = randomUUID();
  for (let n = 0; n < packed.chunks; n++) transfers.receive(token, n, packed.chunks, (await remote.call('workspaces.moveChunk', packed.token, n)) as string);
  return transfers.take(token);
}

const HomePackage = z
  .object({
    ws: z.object({ name: z.string().min(1).max(200), branch: z.string().max(250).regex(/^[\w./-]+$/) }).passthrough(),
    history: z.array(z.object({ id: z.string(), channel: z.string(), type: z.string() }).passthrough()).max(50_000),
    git: z.union([z.object({ branches: z.array(z.string()).max(1), via: z.literal('origin') }), z.object({ branches: z.array(z.string()).max(1), via: z.literal('bundle'), bundle: z.string() })]),
    wip: z.string().optional(),
    scratch: ScratchFiles.optional(),
    scratchLeft: z.number().int().min(0).optional(),
  })
  .passthrough();

export interface LandHomeDeps {
  /** The plan's repository here. */
  readonly root: string;
  /** A worktree here on `branch` (made there before) → its id and folder. */
  readonly makeWorktree: (name: string, branch: string) => Promise<{ readonly id: string; readonly path: string }>;
  /** Taken out again: a landing that didn't finish. */
  readonly dropWorktree: (id: string) => Promise<void>;
  /** Its conversation kept with it. */
  readonly saveHistory: (id: string, items: LogItem[]) => void;
  readonly now?: () => number;
}

export interface LandedHome {
  readonly worktree: string;
  readonly path: string;
  readonly branch: string;
  /** What happened, in words (for the plan's activity). */
  readonly said: string;
}

/** Files a change list names that are secrets (a .env there): never brought home. */
const patchFiles = (wip: string): string[] => [...Buffer.from(wip, 'base64').toString('utf8').matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[2]!);

/**
 * The milestone's work landed here, whole or not at all: its branch (every commit with its author
 * and message), a worktree on it, its changes not committed (or, when they no longer apply, kept as
 * CARRIED_PATCH in its scratch folder), its scratch files, its conversation marked with where it ran.
 * A landing that fails takes out what it made, so the next try starts clean.
 */
export async function landHome(deps: LandHomeDeps, raw: unknown, from: string): Promise<LandedHome> {
  const parsed = HomePackage.safeParse(raw);
  if (!parsed.success) throw new Error(`What came back from ${from} isn’t a worktree this Beluga can read (update Beluga on both computers)`);
  const pkg = parsed.data as unknown as WorktreePackage;
  const branch = pkg.ws.branch;
  // Brought up to the one there even after a rebase there: it's the one true copy of this milestone's work.
  const made = await takeBranches(deps.root, pkg.git, { force: true });
  let ws: { readonly id: string; readonly path: string } | undefined;
  try {
    ws = await deps.makeWorktree(pkg.ws.name, branch);
    const said: string[] = [`its branch ${branch}`];
    const scratch = (pkg.scratch ?? []).filter((f) => !isSecretPath(f.path));
    if (scratch.length) {
      landScratch(ws.path, scratch as ScratchFile[]);
      said.push(`${scratch.length} scratch file${scratch.length === 1 ? '' : 's'}`);
    }
    if (pkg.wip) said.push(await landWip(ws.path, pkg.wip, from));
    const left = pkg.scratchLeft ? `; ${pkg.scratchLeft} scratch file${pkg.scratchLeft === 1 ? '' : 's'} too big to bring stay on ${from}` : '';
    const at = (deps.now ?? Date.now)();
    const channel = `ws:${ws.id}`;
    deps.saveHistory(ws.id, [...pkg.history.map((l) => ({ ...l, channel }) as LogItem), { id: `built-on-${at}`, type: 'system', channel, text: `Built on ${from}: its work came here with ${said.join(', ')}${left}.`, ts: at, level: 'info' } as LogItem]);
    return { worktree: ws.id, path: ws.path, branch, said: `brought it home from ${from} with ${said.join(', ')}${left}` };
  } catch (err) {
    if (ws) await deps.dropWorktree(ws.id).catch(() => undefined);
    await dropBranches(deps.root, made);
    throw err;
  }
}

/** Changes not committed there, applied as they were; when they no longer apply (or touch a secret), kept beside as a patch, never lost. → in words. */
async function landWip(dir: string, wip: string, from: string): Promise<string> {
  const secret = patchFiles(wip).filter(isSecretPath);
  if (secret.length) return `its changes not committed left on ${from} (they touch ${secret.join(', ')})`;
  try {
    await applyWip(dir, wip);
    return 'its changes not committed';
  } catch {
    const keep = path.join(dir, SCRATCH_DIR);
    mkdirSync(keep, { recursive: true });
    writeFileSync(path.join(keep, CARRIED_PATCH), Buffer.from(wip, 'base64'), { mode: 0o600 });
    return `its changes not committed kept as ${SCRATCH_DIR}/${CARRIED_PATCH} (they didn’t apply)`;
  }
}

/** A file's text at a commit; none: not there. */
const textAt = (root: string, rev: string, file: string): Promise<string | undefined> => tryGit(root, ['show', `${rev}:${file}`]);

/** The same lockfile, only written another way: equal once parsed (JSON) or once its line endings and blank lines are set aside. */
function sameLockfile(name: string, a: string, b: string): boolean {
  if (name.endsWith('.json') || name === 'Package.resolved' || name === 'flake.lock' || name === 'composer.lock') {
    try {
      return JSON.stringify(sorted(JSON.parse(a))) === JSON.stringify(sorted(JSON.parse(b)));
    } catch {
      return false;
    }
  }
  const norm = (t: string): string => t.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).filter(Boolean).join('\n');
  return norm(a) === norm(b);
}

const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, sorted(x)])) : v);

/**
 * Files the milestone's branch changed only in form, against where it started from the plan's
 * branch: only their line endings, or a lockfile rewritten without a real change. Listed at the
 * check, so the checker or you decide; never merged silently.
 */
export async function formOnlyChanges(root: string, base: string, branch: string): Promise<string[]> {
  const from = (await tryGit(root, ['merge-base', base, branch]))?.trim();
  if (!from) return [];
  const changed = ((await tryGit(root, ['diff', '--name-only', '--diff-filter=M', '--no-renames', from, branch])) ?? '').split('\n').filter(Boolean).slice(0, FORM_MAX);
  const out: string[] = [];
  for (const file of changed) {
    const [a, b] = await Promise.all([textAt(root, from, file), textAt(root, branch, file)]);
    if (a === undefined || b === undefined) continue;
    const name = file.split('/').at(-1)!;
    if (a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n') || (LOCKFILES.has(name) && sameLockfile(name, a, b))) out.push(file);
  }
  return out;
}

/** File names on the branch that differ only by case (a Linux computer can make both; a Mac or Windows can't hold them). → each group, joined. */
export async function caseClashes(root: string, branch: string): Promise<string[]> {
  const files = ((await tryGit(root, ['ls-tree', '-r', '--name-only', branch])) ?? '').split('\n').filter(Boolean);
  const by = new Map<string, string[]>();
  for (const f of files) by.set(f.toLowerCase(), [...(by.get(f.toLowerCase()) ?? []), f]);
  return [...by.values()].filter((g) => g.length > 1).map((g) => g.join(' and '));
}
