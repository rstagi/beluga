import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { PrCheck, PrFork, PullRequest } from '../core/work-store.js';
import { GIT_IN_ENGLISH, gitEnv, pullHeadRef } from './git.js';
import { belugaEnv, runnable } from '../core/beluga-env.js';
import { type GitSetup, type GitTroubleKind, classifyGitError, httpsRemoteOf } from '../shared/git-trouble.js';
import { rememberSshRoute, sshArgsFor, withSshRoutes } from './ssh-routes.js';
import { type GitHubRepo, PR_TARGET_KEY, ghRepoEnv, gitCommonDir, originRepo, originRepoEnv, prTargetOf, pullOfBranch, repoSlug } from './github.js';
import { cnbCreatePr, cnbFindPr, cnbListPrs, cnbMergePr, cnbRepoOf } from './cnb.js';
import { azureRepoOf } from './azure.js';
import { azureCreatePr, azureDisableAutoComplete, azureFindPr, azureListPrs, azureMarkReady, azureMergePr, azurePrBranches } from './azure-api.js';
export { describePr } from '../shared/format.js';
import { prTitleRuleText } from '../shared/naming.js';
import { DEFAULT_PR_PROMPT, fillPrompt } from '../shared/editable-prompts.js';
import { customPrompt, ensurePromptFile, promptFile, promptText, resetPrompt } from './prompts.js';

/**
 * What Claude does when you click PR. Edit it in Settings › Agent › Prompts (saved to
 * ~/.beluga/prompts/pull-request.md, workspaces/prompts.ts). {{branch}}, {{base}},
 * {{baseBranch}} and {{project}} are filled in.
 */
export { DEFAULT_PR_PROMPT };

export const prPromptFile = (): string => promptFile('pull-request');

/** Your customized instructions, if you saved any. */
export const customPrPrompt = (file = prPromptFile()): string | undefined => customPrompt('pull-request', file);

/** Make sure the file exists (with the built-in text) so it can be opened in an editor. */
export const ensurePrPromptFile = (file = prPromptFile()): string => ensurePromptFile('pull-request', file);

export const resetPrPrompt = (): void => resetPrompt('pull-request');

export interface PrContext {
  readonly branch: string;
  readonly base: string;
  readonly project: string;
  /** Project-specific additions from beluga.json. */
  readonly projectPrompt?: string;
  /** What you typed for this one PR ("/pr mention the migration"). */
  readonly extra?: string;
  /** The title rule in force (shared/naming.ts: the project's, else Settings'; BLG-1033). */
  readonly titleRule?: string;
}

/** The full prompt Claude gets for one PR. */
export function buildPrPrompt(ctx: PrContext, template = customPrPrompt() ?? DEFAULT_PR_PROMPT): string {
  const baseBranch = ctx.base.replace(/^origin\//, '');
  const filled = fillPrompt(template, { branch: ctx.branch, baseBranch, base: ctx.base, project: ctx.project });
  const project = ctx.projectPrompt?.trim() ? `\n\nProject guidelines for pull requests (from the project's beluga.json):\n${ctx.projectPrompt.trim()}` : '';
  const title = ctx.titleRule?.trim() ? `\n\n${prTitleRuleText(ctx.titleRule)}` : '';
  const extra = ctx.extra?.trim() ? `\n\nFor this pull request, also: ${ctx.extra.trim()}` : '';
  return `${filled}${project}${title}${extra}`;
}

/**
 * GitHub says the PR conflicts with its base: Claude brings the base in, resolves, and pushes. A PR
 * on a fork's original (`original`) conflicts with the original's branch, fetched from there.
 */
export const resolvePrConflictsPrompt = (pr: PullRequest, base: string, original?: { readonly url: string; readonly branch: string }): string =>
  promptText('resolve-conflicts', {
    number: String(pr.number),
    url: pr.url,
    against: original ? `${original.url.replace(/^https:\/\/[^/]+\//, '')}'s ${original.branch}` : base,
    bringIn: original ? `\`git fetch ${original.url}.git ${original.branch}\` (no new remote) and \`git merge FETCH_HEAD\`` : `\`git fetch origin\` and \`git merge origin/${base}\``,
  });

/** After its PR merged, you carry on here but the branch has newer commits: Claude catches it up with the base. */
export const catchUpPrompt = (pr: PullRequest, base: string): string => promptText('catch-up', { number: String(pr.number), base });

/** Ask Claude to fix the failing checks on a PR. */
export const fixChecksPrompt = (pr: PullRequest): string => promptText('fix-checks', { number: String(pr.number), url: pr.url });

// Never wait on a username prompt nobody can answer (the daemon has no terminal): fail and say so.
const QUIET_ENV = { ...GIT_IN_ENGLISH, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };

const run = (cmd: string, args: readonly string[], cwd: string, timeoutMs = 20_000, extraEnv: Readonly<Record<string, string>> = {}): Promise<string> =>
  new Promise((resolve, reject) => {
    // git that reaches a remote goes over SSH where https was found not to work (ssh-routes.ts).
    execFile(...runnable(cmd, cmd === 'git' ? withSshRoutes(args) : args), { windowsHide: true, cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...extraEnv, ...QUIET_ENV } }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
  });

/** Where Homebrew puts programs: a Mac app started from the Dock gets a PATH without them. */
export const HOMEBREW_BINS = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

/** How a system lists PATH's folders: ";" between them on Windows, ":" elsewhere. */
const pathDirs = (pathEnv: string, platform: NodeJS.Platform): string[] => pathEnv.split(platform === 'win32' ? ';' : ':').filter(Boolean);

/**
 * Where Windows installers put programs: the GitHub CLI's own installer (for everyone or one user),
 * winget's links, scoop's shims and Chocolatey's bin. A daemon started before an install keeps its old
 * PATH, so gh installed since read as missing and every project showed "Merge to main".
 */
export function windowsBins(env: NodeJS.ProcessEnv = process.env): string[] {
  const join = path.win32.join;
  const home = env.USERPROFILE;
  const local = env.LOCALAPPDATA ?? (home ? join(home, 'AppData', 'Local') : undefined);
  return [
    join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI'),
    env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'GitHub CLI') : undefined,
    local ? join(local, 'Programs', 'GitHub CLI') : undefined,
    local ? join(local, 'Microsoft', 'WinGet', 'Links') : undefined,
    env.SCOOP ? join(env.SCOOP, 'shims') : home ? join(home, 'scoop', 'shims') : undefined,
    join(env.ProgramData ?? 'C:\\ProgramData', 'chocolatey', 'bin'),
  ].filter((d): d is string => Boolean(d));
}

/**
 * The first `name` on `pathEnv`, else in Homebrew's folders (Windows: its installers' folders), as a full
 * path (undefined: none). On Windows a program is found with the endings PATHEXT lists (gh.exe for "gh"),
 * as cmd finds it.
 */
export function findTool(name: string, pathEnv = process.env.PATH ?? '', exists: (file: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform, pathExt = process.env.PATHEXT, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const win = platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const dirs = [...pathDirs(pathEnv, platform), ...(win ? windowsBins(env) : HOMEBREW_BINS)];
  const endings = win && !/\.\w+$/.test(name) ? (pathExt || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e: string) => e.toLowerCase()) : [''];
  for (const dir of [...new Set(dirs)]) {
    for (const ending of endings) {
      const file = join(dir, `${name}${ending}`);
      if (exists(file)) return file;
    }
  }
  return undefined;
}

/** How to run `name`: by its name when it's on PATH, else its full path in Homebrew's (Windows: installers') folders (else the name, which fails with ENOENT). */
export function toolCommand(name: string, pathEnv = process.env.PATH ?? '', exists: (file: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const found = findTool(name, pathEnv, exists, platform, env.PATHEXT, env);
  if (!found) return name;
  const win = platform === 'win32';
  // Windows writes PATH's folders with a trailing "\\" or in any letter case: the same folder.
  const same = (dir: string): string => (win ? dir.replace(/[\\/]+$/, '').toLowerCase() : dir);
  const dir = same((win ? path.win32 : path.posix).dirname(found));
  return pathDirs(pathEnv, platform).some((d) => same(d) === dir) ? name : found;
}

/** The GitHub CLI to run: BELUGA_GH (the Mac app's end-to-end tests point it at a stand-in), else gh on PATH or in Homebrew's folders. */
const gh = (): string => belugaEnv('GH') || toolCommand('gh');

/** Run the GitHub CLI in `dir`, on origin's repository (a fork's own, not the original: see ghRepoEnv) → what it printed. Throws gh's error. */
export const runGh = (args: readonly string[], dir: string, timeoutMs = 30_000): Promise<string> => run(gh(), args, dir, timeoutMs, ghRepoEnv(dir));

export type GhState = 'ok' | 'logged_out' | 'missing';
let ghReady: Promise<GhState> | undefined;
/**
 * The GitHub CLI: installed and logged in, installed but logged out, or missing (checked once; forgetGh asks again).
 * `gh auth token` reads the saved login on this Mac (what it prints is dropped). Not `gh auth status`: that asks
 * github.com, so a daemon started offline (after wake, a bad network) read as logged out until a restart, and every
 * project looked "not on GitHub" (BLG-1199).
 */
export function ghState(): Promise<GhState> {
  ghReady ??= run(gh(), ['auth', 'token'], process.cwd(), 8000).then(
    (): GhState => 'ok',
    (err: unknown): GhState => (/ENOENT/.test(err instanceof Error ? err.message : String(err)) ? 'missing' : 'logged_out'),
  );
  return ghReady;
}

/** Whether the GitHub CLI is installed and signed in (checked once). */
export const hasGh = (): Promise<boolean> => ghState().then((s) => s === 'ok');

/** Ask about gh again next time (it was just installed or logged in to). */
export function forgetGh(): void {
  ghReady = undefined;
}

/** What Beluga knows about this Mac's way to GitHub from `dir`: gh, Homebrew, the origin remote (for explainGitTrouble). */
export async function gitSetup(dir: string): Promise<GitSetup> {
  const [state, remote] = await Promise.all([ghState(), run('git', ['remote', 'get-url', 'origin'], dir, 5000).then((u) => u.trim() || undefined, () => undefined)]);
  const brew = findTool('brew');
  const ghCommand = gh();
  return {
    gh: state,
    ...(brew ? { brew: path.dirname(brew) } : {}),
    // The terminal's own PATH usually has it; a full path when it's only in Homebrew's folder.
    ...(ghCommand !== 'gh' ? { ghCommand } : {}),
    ...(remote ? { remote } : {}),
  };
}

/** git's options that make one command use gh's GitHub login (nothing is saved). */
const ghCredentials = (): string[] => ['-c', 'credential.helper=', '-c', `credential.helper=!"${gh()}" auth git-credential`];

/**
 * Switch a project's origin to HTTPS for good, with gh's login for it in that repository only
 * (asked first, on the Mac). Returns the URL it had, so it can be changed back.
 */
export async function useHttpsRemote(dir: string): Promise<{ from: string; to: string }> {
  const from = (await run('git', ['remote', 'get-url', 'origin'], dir, 5000)).trim();
  const to = httpsRemoteOf(from);
  if (!to) throw new Error(`origin isn’t an SSH address Beluga can turn into HTTPS (${from})`);
  await run('git', ['remote', 'set-url', 'origin', to], dir, 5000);
  const key = `credential.${new URL(to).origin}.helper`;
  // An empty helper first: only gh's answers for this host here (a stale keychain password won't be tried first).
  await run('git', ['config', '--local', '--replace-all', key, ''], dir, 5000);
  await run('git', ['config', '--local', '--add', key, `!"${gh()}" auth git-credential`], dir, 5000);
  return { from, to };
}

/** One entry of gh's statusCheckRollup: a CheckRun (Actions job) or a StatusContext (commit status). */
interface GhCheck {
  readonly __typename?: string;
  readonly name?: string;
  readonly context?: string;
  readonly workflowName?: string;
  readonly status?: string;
  readonly conclusion?: string;
  readonly state?: string;
  readonly detailsUrl?: string;
  readonly targetUrl?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
}

/** Fold gh's statusCheckRollup into one word. */
export function checksState(checks: readonly GhCheck[] | undefined): PullRequest['checks'] {
  if (!checks?.length) return 'none';
  const states = checks.map((c) => (c.conclusion || c.state || c.status || '').toUpperCase());
  if (states.some((s) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(s))) return 'failing';
  if (states.some((s) => ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED', ''].includes(s))) return 'pending';
  return 'passing';
}

/** At most this many checks are kept per PR (a matrix build can have hundreds). */
const MAX_CHECKS = 100;
/** GitHub's "not set" time for a check that hasn't started or finished. */
const time = (t: string | undefined): string | undefined => (t && !t.startsWith('0001-') ? t : undefined);

/** Each check in gh's statusCheckRollup, the same shape for Actions jobs and commit statuses. */
export function parseChecks(checks: readonly GhCheck[] | undefined): PrCheck[] {
  return (checks ?? []).slice(0, MAX_CHECKS).map((c): PrCheck => {
    const status = (c.status ?? '').toUpperCase();
    const commit = (c.state ?? '').toUpperCase();
    const isStatus = c.__typename === 'StatusContext' || (!c.status && Boolean(c.state));
    const state: PrCheck['state'] = isStatus
      ? commit === 'PENDING' ? 'in_progress' : commit === 'EXPECTED' || !commit ? 'queued' : 'completed'
      : status === 'COMPLETED' || (!status && c.conclusion) ? 'completed' : status === 'IN_PROGRESS' ? 'in_progress' : 'queued';
    const conclusion = state !== 'completed' ? undefined : isStatus ? commit.toLowerCase() : (c.conclusion ?? '').toLowerCase() || undefined;
    const url = c.detailsUrl || c.targetUrl;
    const startedAt = time(c.startedAt);
    const completedAt = state === 'completed' ? time(c.completedAt) : undefined;
    return {
      name: c.name || c.context || 'check',
      ...(c.workflowName ? { workflow: c.workflowName } : {}),
      state,
      ...(conclusion ? { conclusion } : {}),
      ...(url ? { url } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(completedAt ? { completedAt } : {}),
    };
  });
}

interface GhPr {
  number?: number;
  url?: string;
  state?: string;
  title?: string;
  isDraft?: boolean;
  statusCheckRollup?: GhCheck[];
  reviewDecision?: string;
  headRefName?: string;
  mergeable?: string;
  mergeStateStatus?: string;
  autoMergeRequest?: unknown;
  headRefOid?: string;
  mergedAt?: string;
  mergeCommit?: { oid?: string } | null;
  isCrossRepository?: boolean;
  maintainerCanModify?: boolean;
  headRepository?: { name?: string } | null;
  headRepositoryOwner?: { login?: string } | null;
}

/** The fork a pull request comes from, when gh was asked (FORK_FIELDS) and it is one. */
function forkOf(raw: GhPr): PrFork | undefined {
  const owner = raw.headRepositoryOwner?.login;
  const repo = raw.headRepository?.name;
  if (raw.isCrossRepository !== true || !owner || !repo || !raw.headRefName) return undefined;
  return { owner, repo, branch: raw.headRefName, canPush: raw.maintainerCanModify === true };
}

function toPr(raw: GhPr): PullRequest | undefined {
  if (typeof raw.number !== 'number' || typeof raw.url !== 'string') return undefined;
  const state = raw.state === 'MERGED' || raw.state === 'CLOSED' ? raw.state : 'OPEN';
  const review = raw.reviewDecision === 'APPROVED' || raw.reviewDecision === 'CHANGES_REQUESTED' || raw.reviewDecision === 'REVIEW_REQUIRED' ? raw.reviewDecision : undefined;
  const checkRuns = parseChecks(raw.statusCheckRollup);
  const open = state === 'OPEN';
  const mergedAt = state === 'MERGED' && typeof raw.mergedAt === 'string' ? Date.parse(raw.mergedAt) : NaN;
  const fork = forkOf(raw);
  return {
    number: raw.number,
    url: raw.url,
    state,
    title: raw.title ?? '',
    draft: Boolean(raw.isDraft),
    checks: checksState(raw.statusCheckRollup),
    ...(checkRuns.length ? { checkRuns } : {}),
    ...(review ? { review } : {}),
    ...(open && raw.mergeable === 'CONFLICTING' ? { conflicts: true } : {}),
    ...(open && raw.autoMergeRequest ? { autoMerge: true } : {}),
    ...(typeof raw.headRefOid === 'string' && raw.headRefOid ? { head: raw.headRefOid } : {}),
    ...(Number.isFinite(mergedAt) ? { mergedAt } : {}),
    ...(state === 'MERGED' && typeof raw.mergeCommit?.oid === 'string' && /^[0-9a-f]{7,64}$/i.test(raw.mergeCommit.oid) ? { mergeCommit: raw.mergeCommit.oid } : {}),
    ...(fork ? { fork } : {}),
    ...(open ? mergeStateOf(raw) : {}),
  };
}

/**
 * GitHub's merge state, when it stands in the way. `checking`: GitHub hasn't worked out yet whether
 * it merges cleanly (mergeable UNKNOWN, as on a PR that was just opened or pushed to), so it is
 * neither Ready nor Conflicts until the next look says which.
 */
function mergeStateOf(raw: GhPr): { mergeState?: 'behind' | 'blocked' | 'checking' } {
  if (raw.mergeable === 'CONFLICTING') return {};
  if (raw.mergeStateStatus === 'BEHIND') return { mergeState: 'behind' };
  if (raw.mergeStateStatus === 'BLOCKED') return { mergeState: 'blocked' };
  if (raw.mergeable === 'UNKNOWN') return { mergeState: 'checking' };
  return {};
}

/** Parse `gh pr view --json …` output. */
export function parsePr(json: string): PullRequest | undefined {
  try {
    return toPr(JSON.parse(json) as GhPr);
  } catch {
    return undefined;
  }
}

/**
 * Parse `gh pr list --state all --json …` output into each branch's PR: its open one, or else
 * the newest. Undefined when gh's answer isn't a list.
 */
export function parsePrList(json: string): Map<string, PullRequest> | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(raw)) return undefined;
  const out = new Map<string, PullRequest>();
  for (const item of raw as GhPr[]) {
    const pr = item && typeof item.headRefName === 'string' ? toPr(item) : undefined;
    if (!pr) continue;
    const had = out.get(item.headRefName!);
    const open = (p: PullRequest): number => (p.state === 'OPEN' ? 1 : 0);
    if (!had || open(pr) > open(had) || (open(pr) === open(had) && pr.number > had.number)) out.set(item.headRefName!, pr);
  }
  return out;
}

const PR_FIELDS = 'number,url,state,title,isDraft,statusCheckRollup,reviewDecision,mergeable,mergeStateStatus,autoMergeRequest,headRefOid,mergedAt,mergeCommit';
/** What says where a fork's pull request lives (PullRequest.fork). */
const FORK_FIELDS = 'isCrossRepository,maintainerCanModify,headRepository,headRepositoryOwner,headRefName';
/** How many PRs one `gh pr list` asks for. */
export const PR_LIST_LIMIT = 60;

/**
 * Push a worktree's branch for its pull request. A branch whose last PR was squash-merged and that
 * carried on from the base (Beluga moves it there after a merge) no longer follows GitHub's copy,
 * so git refuses (non-fast-forward). When GitHub's copy is exactly that merged PR's head, nothing
 * there is new: it's replaced, with a lease on that very commit so anything pushed since is never
 * lost. Any other refusal says git's reason, not its first line ("To https://github.com/…").
 */
export async function pushForPr(dir: string, head: string, opts: { readonly https?: boolean } = {}): Promise<'pushed' | 'replaced'> {
  return opts.https ? pushOnce(dir, head, opts) : orOverSsh(dir, (pre) => pushOnce(dir, head, { pre }));
}

/** What says https couldn't get in, where SSH may: no login, a broken https helper, or the "not found" GitHub tells a private repository's visitor without one. */
const SSH_MAY_HELP: ReadonlySet<GitTroubleKind> = new Set(['https_auth', 'https_broken', 'no_access']);

/**
 * `attempt`, and when it fails because https can't get into an https origin on GitHub, GitLab or
 * Bitbucket, once more over SSH (someone who only uses SSH keys): when that works, every command
 * that reaches origin goes over SSH from then on (ssh-routes.ts). SSH failing too throws the first
 * failure, whose words (and card) are about https.
 */
async function orOverSsh<T>(dir: string, attempt: (pre: readonly string[]) => Promise<T>, remote = 'origin'): Promise<T> {
  try {
    return await attempt([]);
  } catch (err) {
    const raw = err instanceof PushError ? err.raw : err instanceof Error ? err.message : String(err);
    const kind = classifyGitError(raw);
    if (!kind || !SSH_MAY_HELP.has(kind)) throw err;
    const url = (await run('git', ['remote', 'get-url', remote], dir, 5000).catch(() => '')).trim();
    const ssh = sshArgsFor(url);
    if (!ssh) throw err;
    const out = await attempt(ssh).catch(() => {
      throw err;
    });
    rememberSshRoute(url, kind === 'https_broken');
    return out;
  }
}

async function pushOnce(dir: string, head: string, opts: { readonly https?: boolean; readonly pre?: readonly string[] }): Promise<'pushed' | 'replaced'> {
  // Over HTTPS with gh's login, this once (the SSH key isn't working): to origin's HTTPS address, origin itself unchanged.
  const url = opts.https ? httpsRemoteOf((await run('git', ['remote', 'get-url', 'origin'], dir, 5000)).trim()) : undefined;
  if (opts.https && !url) throw new Error('origin isn’t an SSH address Beluga can push to over HTTPS');
  const to = url ?? 'origin';
  const pre = url ? ghCredentials() : [...(opts.pre ?? [])];
  const push = (...args: string[]): Promise<string> => run('git', [...pre, 'push', ...(url ? [] : ['-u']), ...args, to, `${head}:${head}`], dir, 120_000);
  // Pushed to a URL, git doesn't move origin/<head> or set the upstream: do it, so the branch reads as pushed.
  const track = async (): Promise<void> => {
    if (!url) return;
    const sha = (await run('git', ['rev-parse', head], dir, 5000).catch(() => '')).trim();
    if (sha) await run('git', ['update-ref', `refs/remotes/origin/${head}`, sha], dir, 5000).catch(() => undefined);
    await run('git', ['branch', `--set-upstream-to=origin/${head}`, head], dir, 5000).catch(() => undefined);
  };
  try {
    await push();
    await track();
    return 'pushed';
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (!/non-fast-forward|\[rejected\]|fetch first/.test(why)) throw new PushError(pushWhy(why), why);
    const remote = (await run('git', [...pre, 'ls-remote', to, `refs/heads/${head}`], dir, 30_000).catch(() => '')).trim().split(/\s+/)[0];
    const last = await mergedHead(dir, head);
    if (!remote || !last || last !== remote) throw new Error(`GitHub has commits on ${head} that this worktree doesn’t: bring them in first (git pull), or check who pushed there`);
    await push(`--force-with-lease=${head}:${remote}`).catch((again: unknown) => {
      const raw = again instanceof Error ? again.message : String(again);
      throw new PushError(pushWhy(raw), raw);
    });
    await track();
    return 'replaced';
  }
}

/**
 * Push HEAD to a fork's pull request (BLG-948), which its author lets maintainers edit: straight to
 * its branch on the fork, over HTTPS with gh's login (the one Beluga already asks GitHub with), never
 * forced. Then the kept head moves along, so those commits read as on the pull request at once.
 */
export async function pushToFork(dir: string, fork: Pick<PrFork, 'owner' | 'repo' | 'branch'>, pull: number): Promise<void> {
  const origin = originRepo(dir);
  if (!origin) throw new Error('origin isn’t on GitHub, so there’s no fork to push to');
  const url = `https://${origin.host}/${fork.owner}/${fork.repo}.git`;
  try {
    await run('git', [...ghCredentials(), 'push', url, `HEAD:refs/heads/${fork.branch}`], dir, 120_000);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new PushError(pushWhy(raw), raw);
  }
  const sha = (await run('git', ['rev-parse', 'HEAD'], dir, 5000).catch(() => '')).trim();
  if (sha) await run('git', ['update-ref', pullHeadRef(pull), sha], dir, 5000).catch(() => undefined);
}

export type BaseMergeResult = { readonly ok: true; readonly how: 'fast_forward' | 'merge_commit'; readonly sha: string } | { readonly ok: false; readonly reason: 'conflict'; readonly files: readonly string[] } | { readonly ok: false; readonly reason: 'moved' };

/**
 * Merge a worktree's branch straight into origin's `base`, with no pull request: the latest
 * origin/<base> is fetched, then fast-forwarded to `head` when it can be, or else a merge commit
 * (origin/<base> first, `head` second) is made with `git merge-tree`, so no checkout, not even the
 * main folder's, changes. Then it's pushed, never forced: someone pushing to `base` in between
 * ('moved') or a conflict leaves GitHub as it was.
 */
export async function mergeToBase(dir: string, head: string, base: string, opts: { readonly https?: boolean } = {}): Promise<BaseMergeResult> {
  return opts.https ? mergeToBaseOnce(dir, head, base, opts) : orOverSsh(dir, (pre) => mergeToBaseOnce(dir, head, base, { pre }));
}

async function mergeToBaseOnce(dir: string, head: string, base: string, opts: { readonly https?: boolean; readonly pre?: readonly string[] }): Promise<BaseMergeResult> {
  const url = opts.https ? httpsRemoteOf((await run('git', ['remote', 'get-url', 'origin'], dir, 5000)).trim()) : undefined;
  if (opts.https && !url) throw new Error('origin isn’t an SSH address Beluga can push to over HTTPS');
  const to = url ?? 'origin';
  const pre = url ? ghCredentials() : [...(opts.pre ?? [])];
  const tracking = `refs/remotes/origin/${base}`;
  try {
    await run('git', [...pre, 'fetch', to, `+refs/heads/${base}:${tracking}`], dir, 120_000);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new PushError(pushWhy(raw), raw);
  }
  const theirs = (await run('git', ['rev-parse', tracking], dir, 5000)).trim();
  const ours = (await run('git', ['rev-parse', head], dir, 5000)).trim();
  const ancestor = await run('git', ['merge-base', '--is-ancestor', theirs, ours], dir, 10_000).then(
    () => true,
    () => false,
  );
  let sha = ours;
  if (!ancestor) {
    const tree = await gitOut(['merge-tree', '--write-tree', '--name-only', '--no-messages', theirs, ours], dir);
    const [oid, ...files] = tree.stdout.split('\n').filter(Boolean);
    if (tree.code === 1) return { ok: false, reason: 'conflict', files };
    if (tree.code !== 0 || !oid) throw new Error(tree.stderr.trim() || 'git merge-tree failed');
    sha = (await run('git', ['commit-tree', oid, '-p', theirs, '-p', ours, '-m', `Merge branch '${head}' into ${base}`], dir, 10_000)).trim();
  }
  try {
    await run('git', [...pre, 'push', to, `${sha}:refs/heads/${base}`], dir, 120_000);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (/non-fast-forward|\[rejected\]|fetch first/.test(raw)) return { ok: false, reason: 'moved' };
    throw new PushError(pushWhy(raw), raw);
  }
  // So the branch reads as landed straight away, before the next fetch.
  await run('git', ['update-ref', tracking, sha], dir, 5000).catch(() => undefined);
  return { ok: true, how: ancestor ? 'fast_forward' : 'merge_commit', sha };
}

/** Run git and keep its exit code and both outputs (merge-tree says "conflicts" with exit 1 on stdout). */
const gitOut = (args: readonly string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    execFile('git', [...args], { windowsHide: true, cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...QUIET_ENV, ...gitEnv(cwd) } }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
  });

/** A failed push: git's reason in a line, and all it said (to tell SSH or login trouble from the rest). */
export class PushError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
  }
}

/** The head commit of the branch's last pull request, if it was merged (gh's newest PR for the branch). */
async function mergedHead(dir: string, head: string): Promise<string | undefined> {
  const out = await runGh(['pr', 'view', prOfBranch(dir, head), '--json', 'state,headRefOid'], dir, 20_000).catch(() => undefined);
  if (!out) return undefined;
  try {
    const pr = JSON.parse(out) as { state?: string; headRefOid?: string };
    return pr.state === 'MERGED' && typeof pr.headRefOid === 'string' ? pr.headRefOid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why `git push` failed, in a line: the refusal ("! [rejected] … (non-fast-forward)") or the error
 * ("fatal: …", "error: …", "remote: …"), never "To https://…" or a hint.
 */
export function pushWhy(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const refused = lines.find((l) => /^!\s*\[(remote )?rejected\]/.test(l));
  if (refused && /non-fast-forward|fetch first/.test(refused)) return 'GitHub’s copy of the branch has commits this worktree doesn’t (non-fast-forward)';
  const line = refused ?? lines.find((l) => /^(fatal|error|remote):/i.test(l) && !/failed to push some refs/.test(l)) ?? lines.find((l) => !/^(To |hint:)/.test(l)) ?? lines[0];
  return (line ?? 'git push failed').replace(/^!\s*/, '').slice(0, 300);
}

/**
 * How gh names a branch's pull request: the branch, or "owner:branch" when it went to a fork's
 * original (a PR from another repository is only found by its owner too).
 */
export function prHead(dir: string, branch: string): string {
  const origin = prTargetOf(dir, branch) ? originRepo(dir) : undefined;
  return origin ? `${origin.owner}:${branch}` : branch;
}

/** What `gh pr view` is given for a branch's pull request: its number when the branch follows one (a fork's), else prHead. */
function prOfBranch(dir: string, branch: string): string {
  return String(pullOfBranch(dir, branch) ?? prHead(dir, branch));
}

/**
 * Send the branch's pull request to `to` (a fork's original) from now on, or back to origin
 * (undefined): kept in the branch's git config, where every gh call about it looks (ghRepoEnv).
 */
export async function setPrTarget(dir: string, branch: string, to: Pick<GitHubRepo, 'host' | 'owner' | 'repo'> | undefined): Promise<void> {
  const key = `branch.${branch}.${PR_TARGET_KEY}`;
  if (to) await run('git', ['config', '--local', key, repoSlug(to)], dir, 5000);
  else if (prTargetOf(dir, branch)) await run('git', ['config', '--local', '--unset-all', key], dir, 5000);
}

/** The pull request for a branch, if there is one. Throws when gh couldn't tell (offline, rate limit…). */
export async function findPr(dir: string, branch: string): Promise<PullRequest | undefined> {
  // On cnb.cool: its OpenAPI, not gh.
  const cnb = cnbRepoOf(dir);
  if (cnb) return cnbFindPr(dir, cnb, branch);
  // On Azure DevOps: its REST API, not gh.
  const azure = azureRepoOf(dir);
  if (azure) return azureFindPr(dir, azure, branch);
  // No GitHub origin (none at all, or a Plastic project's git beside it): gh isn't asked.
  if (!originRepo(dir) || !(await hasGh())) return undefined;
  try {
    // A fork's pull request checked out here: whose fork, and whether it lets maintainers push (BLG-948).
    const fields = pullOfBranch(dir, branch) !== undefined ? `${PR_FIELDS},${FORK_FIELDS}` : PR_FIELDS;
    return parsePr(await runGh(['pr', 'view', prOfBranch(dir, branch), '--json', fields], dir, 20_000));
  } catch (err) {
    if (err instanceof Error && /no pull requests? found/i.test(err.message)) return undefined;
    throw err;
  }
}

/**
 * The repository's recent pull requests (any state) by branch, in one call: cheaper than one
 * `gh pr view` per worktree. Throws when gh couldn't tell.
 */
export async function listPrs(dir: string): Promise<{ prs: Map<string, PullRequest>; full: boolean }> {
  const cnb = cnbRepoOf(dir);
  if (cnb) return cnbListPrs(dir, cnb, PR_LIST_LIMIT);
  const azure = azureRepoOf(dir);
  if (azure) return azureListPrs(dir, azure, PR_LIST_LIMIT);
  if (!originRepo(dir) || !(await hasGh())) return { prs: new Map(), full: false };
  // Origin's, whatever the branch checked out in `dir` sends its own PR to (a PR on the original is looked up by itself).
  const out = await run(gh(), ['pr', 'list', '--state', 'all', '--limit', String(PR_LIST_LIMIT), '--json', `${PR_FIELDS},headRefName`], dir, 30_000, originRepoEnv(dir));
  const prs = parsePrList(out);
  if (!prs) throw new Error('gh pr list gave something unexpected');
  // A full page may have left out an older PR: those branches are looked up one by one.
  const count = (JSON.parse(out) as unknown[]).length;
  return { prs, full: count >= PR_LIST_LIMIT };
}

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export interface MergeOptions {
  readonly method: MergeMethod;
  /** Merge once the required checks and reviews pass (GitHub's auto-merge), not now. */
  readonly auto?: boolean;
  /** Delete the branch on GitHub once merged (the worktree keeps its local branch). */
  readonly deleteBranch?: boolean;
  /** Merge now even though checks or reviews haven't passed (`gh pr merge --admin`: needs admin rights on the repository). */
  readonly admin?: boolean;
  /** Merge only if the pull request's head is still this commit (`gh pr merge --match-head-commit`): what was checked and reviewed. */
  readonly matchHead?: string;
}

/** Why GitHub said no to a merge. */
export type MergeProblem = 'conflicts' | 'rebase' | 'reviews' | 'checks' | 'blocked' | 'auto_off' | 'method' | 'draft' | 'closed' | 'permission' | 'other';

const METHOD_NAME: Record<MergeMethod, string> = { squash: 'Squash merging', merge: 'Merge commits', rebase: 'Rebase merging' };

/** gh's error from `gh pr merge`, as what went wrong and what to do about it. */
export function explainMergeError(error: string, method: MergeMethod = 'squash'): { reason: MergeProblem; message: string } {
  const text = error.trim();
  // Azure DevOps's words (azure-api.ts): the same reasons, said with its name.
  const host = /^Azure DevOps/.test(text) ? 'Azure DevOps' : undefined;
  const say = (reason: MergeProblem, message: string) => ({ reason, message: host ? message.replace(/\bGitHub\b/g, host) : message });
  // --match-head-commit (BLG-840): the PR's head moved since Beluga looked, so GitHub merged nothing.
  if (/head branch was modified|head (commit|sha|ref).*(match|changed|modified)/i.test(text)) return say('other', 'The pull request changed on GitHub since Beluga looked (a new push), so nothing merged. Look at it again, then merge.');
  if (/conflict|cannot be cleanly created|mergeable state is dirty/i.test(text)) return say('conflicts', 'This branch conflicts with the base branch. Solve the conflict (or ask Claude to), push, then merge.');
  // Rebase merging replays each commit on the base: a branch with merge commits in it (main merged in), or one whose
  // commits clash one by one, can't be. Squash merging takes it as one commit, so it goes through.
  if (/can(?:not|.?t) be rebased|not rebaseable|rebase (is )?not possible/i.test(text)) return say('rebase', 'GitHub can’t rebase this branch onto its base: it has merge commits in it, or a commit clashes along the way. Squash and merge takes it as one commit instead.');
  if (/auto.?merge.*(not allowed|disabled|not enabled|isn.t enabled)|enablePullRequestAutoMerge|auto merge is not allowed/i.test(text)) return say('auto_off', "Auto-merge is off for this repository. Turn on “Allow auto-merge” in its GitHub settings, or merge once the checks pass.");
  if (/draft/i.test(text)) return say('draft', 'This pull request is still a draft. Mark it ready for review on GitHub first.');
  if (/approv|review(s)? (is |are )?required|changes requested|review_required/i.test(text)) return say('reviews', 'GitHub needs an approving review before this can merge. Ask for one, or use “Merge When Checks Pass” to merge once it’s approved.');
  if (/status check|checks? (are |is )?(failing|pending|expected|in progress)|required check/i.test(text)) return say('checks', 'Required checks haven’t passed yet. Wait for them, or use “Merge When Checks Pass”.');
  if (/base branch policy|protected branch|branch protection|repository rule|not mergeable/i.test(text)) return say('blocked', 'The branch’s rules don’t allow merging yet (a review or checks are still needed). Use “Merge When Checks Pass” to merge once they’re met.');
  if (/not allowed|disabled|is not permitted/i.test(text) && /merge|squash|rebase/i.test(text)) return say('method', `${METHOD_NAME[method]} isn’t allowed on this repository. Pick another way to merge from the menu.`);
  if (/already (been )?merged|is closed|was closed|not open/i.test(text)) return say('closed', 'This pull request isn’t open anymore.');
  if (/permission|not authorized|forbidden|HTTP 403|must have (write|admin|push)/i.test(text)) return say('permission', 'Your GitHub account can’t merge into this repository.');
  return say('other', `GitHub didn’t merge it: ${text.split('\n').find((l) => l.trim())?.trim() ?? 'no reason given'}`);
}

/** Merge a pull request on GitHub (`gh pr merge`), or ask GitHub to once its requirements pass (`auto`), or now past them (`admin`). Throws gh's error. */
export async function mergePr(dir: string, number: number, opts: MergeOptions): Promise<void> {
  const cnb = cnbRepoOf(dir);
  if (cnb) {
    // cnb.cool merges now or not at all: no "once checks pass".
    if (opts.auto) throw new Error('cnb.cool can’t merge once checks pass: merge it when they have');
    return cnbMergePr(dir, cnb, number, { method: opts.method, ...(opts.admin ? { force: true } : {}) });
  }
  // Azure DevOps: now, or its auto-complete once the branch's policies pass.
  const azure = azureRepoOf(dir);
  // The branch is deleted after, by git (deleteRemoteBranch), as on GitHub: Azure doing it too would make that fail.
  if (azure) return azureMergePr(dir, azure, number, { ...opts, deleteBranch: false });
  await runGh(mergeArgs(number, opts), dir, 60_000);
}

/** `gh pr merge`'s arguments. */
export function mergeArgs(number: number, opts: MergeOptions): string[] {
  return ['pr', 'merge', String(number), `--${opts.method}`, ...(opts.admin ? ['--admin'] : opts.auto ? ['--auto'] : []), ...(opts.matchHead ? ['--match-head-commit', opts.matchHead] : [])];
}

/** Turn off GitHub's auto-merge on a pull request (`gh pr merge --disable-auto`). Throws gh's error. */
export async function disableAutoMerge(dir: string, number: number): Promise<void> {
  const azure = azureRepoOf(dir);
  if (azure) return azureDisableAutoComplete(dir, azure, number);
  await runGh(['pr', 'merge', String(number), '--disable-auto'], dir, 60_000);
}

/** A PR's one-click steps on GitHub: merge its base in (`gh pr update-branch`), or mark a draft ready for review. */
/** Run a workflow run's failed jobs again on the same commit (`gh run rerun <id> --failed`, see branch-state's failedRunIds). Throws gh's error. */
export async function rerunFailed(dir: string, runId: number): Promise<void> {
  await runGh(['run', 'rerun', String(runId), '--failed'], dir, 30_000);
}

/** Stop a workflow run that's still queued or running (`gh run cancel <id>`): a skipped check after Merge Now, Skipping Checks. Throws gh's error. */
export async function cancelRun(dir: string, runId: number): Promise<void> {
  await runGh(['run', 'cancel', String(runId)], dir, 30_000);
}

export type PrStepKind = 'update_branch' | 'ready';

/**
 * Update Branch where the host has none (Azure DevOps): the pull request's base merged into its
 * branch in this worktree, then pushed. A conflict is undone and said, so nothing is left half-merged.
 */
async function updateBranchHere(dir: string, pr: { readonly head: string; readonly base: string }): Promise<void> {
  const current = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir, 5000)).trim();
  if (current !== pr.head) throw new Error(`This worktree is on ${current}, not the pull request’s ${pr.head}`);
  await orOverSsh(dir, (pre) => run('git', [...pre, 'fetch', 'origin', pr.base], dir, 60_000));
  try {
    await run('git', ['merge', '--no-edit', 'FETCH_HEAD'], dir, 60_000);
  } catch (err) {
    await run('git', ['merge', '--abort'], dir, 15_000).catch(() => undefined);
    throw new Error(`Merging ${pr.base} in gives a merge conflict: solve it here (or ask Claude to), then push. ${err instanceof Error ? err.message.split('\n')[0] : ''}`.trim());
  }
  await pushForPr(dir, pr.head);
}

/** Take one of those steps. Throws gh's error. */
export async function prStep(dir: string, number: number, step: PrStepKind): Promise<void> {
  const azure = azureRepoOf(dir);
  if (azure) {
    // Azure DevOps has no "update branch": the base is merged in here, then pushed.
    if (step === 'update_branch') return updateBranchHere(dir, await azurePrBranches(dir, azure, number));
    return azureMarkReady(dir, azure, number);
  }
  await runGh(step === 'ready' ? ['pr', 'ready', String(number)] : ['pr', 'update-branch', String(number)], dir, 60_000);
}

/**
 * Delete a merged branch on GitHub. Not gh's --delete-branch: that also deletes the local branch
 * and checks out the base, which a worktree can't (the base is checked out in the main folder).
 */
export async function deleteRemoteBranch(dir: string, branch: string, remote = 'origin'): Promise<void> {
  await orOverSsh(dir, (pre) => run('git', [...pre, 'push', remote, '--delete', branch], dir, 30_000), remote);
}

/**
 * What this computer last knew the branch to be on origin (its remote-tracking ref), read straight
 * from the repository without running git. It changes when the branch is pushed (or fetched after
 * someone else pushed): the moment a PR is worth looking at again.
 */
export function remoteRef(dir: string, branch: string, remote = 'origin'): string | undefined {
  const read = (file: string): string | undefined => {
    try {
      return readFileSync(file, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const common = gitCommonDir(dir);
  const name = `refs/remotes/${remote}/${branch}`;
  const loose = read(path.join(common, ...name.split('/')));
  if (loose) return loose;
  // `git gc` / `git pack-refs` moves refs into packed-refs: "<sha> <ref>" lines (^ lines peel tags).
  for (const line of read(path.join(common, 'packed-refs'))?.split('\n') ?? []) {
    const [sha, ref] = line.trim().split(' ');
    if (ref === name && sha && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
  }
  return undefined;
}

/** "beluga/fix-login-redirect" → "Fix login redirect". */
export function titleOfBranch(branch: string): string {
  const words = (branch.split('/').pop() ?? branch).replace(/[-_]+/g, ' ').trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : branch;
}

/**
 * A pull request's title and description without Claude, from the branch's commits (newest first,
 * as `git log` gives them): one commit is its subject, several are the branch's name with each listed.
 */
export function prFromCommits(branch: string, subjects: readonly string[]): { title: string; body: string } {
  const list = subjects.map((s) => s.trim()).filter(Boolean);
  if (list.length === 1) return { title: list[0]!, body: '' };
  return { title: titleOfBranch(branch), body: list.length ? list.reverse().map((s) => `- ${s}`).join('\n') : '' };
}

/** The subjects of the commits on HEAD that aren't in `base`, newest first. */
export async function commitSubjects(dir: string, base: string): Promise<string[]> {
  const out = await run('git', ['log', '--format=%s', `${base}..HEAD`], dir);
  return out.split('\n').filter((l) => l.trim());
}

/** GitHub's pull requests for a commit (`repos/{o}/{r}/commits/<sha>/pulls`): whether one merged with `sha` as its head. */
export function mergedPrHeadIs(json: string, sha: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return false;
  }
  if (!Array.isArray(raw)) return false;
  return raw.some((p: unknown) => {
    if (typeof p !== 'object' || p === null) return false;
    const pr = p as { merged_at?: unknown; head?: { sha?: unknown } | null };
    return typeof pr.merged_at === 'string' && pr.merged_at.length > 0 && pr.head?.sha === sha;
  });
}

/**
 * Whether a pull request on GitHub merged with `sha` as its head (BLG-1315): its commits shipped, though
 * its branch is gone and main changed the lines since. Only a yes clears a delete warning: no gh, no
 * GitHub origin, an error or a timeout is a no. The caller bounds how long it waits.
 */
export async function mergedPrAtHead(dir: string, sha: string, timeoutMs = 6_000): Promise<boolean> {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) || cnbRepoOf(dir) || azureRepoOf(dir) || !originRepo(dir) || !(await hasGh())) return false;
  const out = await runGh(['api', `repos/{owner}/{repo}/commits/${sha}/pulls`], dir, timeoutMs).catch(() => undefined);
  return out !== undefined && mergedPrHeadIs(out, sha);
}

/** How a merged pull request reached its base (BLG-1451): the method, and how many of its commits went. */
export interface MergeHow {
  readonly method: MergeMethod;
  readonly commits: number;
}

/**
 * How pull request `number` merged, from its commits' subjects (oldest first, as GitHub lists them:
 * cut at 72 characters with "…") and its merge commit on the base. Two parents is a merge commit; a
 * subject ending in GitHub's " (#number)" is a squash; the last commit's own subject is a rebase (GitHub
 * writes each commit again, so the hashes change); anything else is a squash with its title edited.
 */
export function mergeHowOf(number: number, subjects: readonly string[], merge: { readonly parents: number; readonly subject: string }): MergeHow | undefined {
  if (!subjects.length) return undefined;
  const commits = subjects.length;
  if (merge.parents > 1) return { method: 'merge', commits };
  const subject = merge.subject.trim();
  if (subject.endsWith(`(#${number})`)) return { method: 'squash', commits };
  const last = subjects[commits - 1]!.trim();
  const same = last.endsWith('…') ? subject.startsWith(last.slice(0, -1)) : subject === last;
  return { method: same ? 'rebase' : 'squash', commits };
}

/** Ask GitHub how pull request `number` merged (BLG-1451): undefined when gh can't tell (no gh, not GitHub, an error). */
export async function mergeHow(dir: string, number: number, timeoutMs = 15_000): Promise<MergeHow | undefined> {
  if (cnbRepoOf(dir) || azureRepoOf(dir) || !originRepo(dir) || !(await hasGh())) return undefined;
  try {
    const pr = JSON.parse(await runGh(['pr', 'view', String(number), '--json', 'commits,mergeCommit'], dir, timeoutMs)) as { commits?: Array<{ messageHeadline?: unknown }>; mergeCommit?: { oid?: unknown } | null };
    const oid = pr.mergeCommit?.oid;
    if (typeof oid !== 'string' || !/^[0-9a-f]{7,64}$/i.test(oid)) return undefined;
    const subjects = (pr.commits ?? []).map((c) => (typeof c.messageHeadline === 'string' ? c.messageHeadline : ''));
    const out = await runGh(['api', `repos/{owner}/{repo}/commits/${oid}`, '--jq', '{parents: (.parents | length), subject: (.commit.message | split("\\n")[0])}'], dir, timeoutMs);
    const merge = JSON.parse(out) as { parents?: unknown; subject?: unknown };
    if (typeof merge.parents !== 'number' || typeof merge.subject !== 'string') return undefined;
    return mergeHowOf(number, subjects, { parents: merge.parents, subject: merge.subject });
  } catch {
    return undefined;
  }
}

/**
 * How many commits on HEAD the branch on origin doesn't have (what a merge on GitHub would leave
 * behind). 0 when git can't tell, so a hiccup never stands in the way of a merge.
 */
export async function unpushedCommits(dir: string, branch: string, remote = 'origin'): Promise<number> {
  try {
    return Number((await run('git', ['rev-list', '--count', `refs/remotes/${remote}/${branch}..HEAD`], dir)).trim()) || 0;
  } catch {
    return 0;
  }
}

/**
 * How many commits HEAD merged in from somewhere else that `base` on origin doesn't have (a fork's
 * sync with its original). Squashed, their changes land but the commits don't, so GitHub keeps
 * counting the fork as behind and the next sync conflicts with itself. 0 when git can't tell.
 */
export async function mergedInCommits(dir: string, base: string, remote = 'origin'): Promise<number> {
  const count = async (...flags: string[]): Promise<number> => Number((await run('git', ['rev-list', '--count', ...flags, `refs/remotes/${remote}/${base}..HEAD`], dir, 15_000)).trim()) || 0;
  try {
    // The branch's own commits are its first-parent line; the rest came in through a merge.
    return (await count()) - (await count('--first-parent'));
  } catch {
    return 0;
  }
}

/**
 * Whether a pull request's head (GitHub's headRefOid) holds every commit HEAD has (BLG-840): `carries`
 * true when it's HEAD or HEAD is in it (Update Branch merged the base in on GitHub), false when HEAD
 * has commits it doesn't, undefined when that head isn't a commit here (pushed from elsewhere) or
 * git can't tell. `head`: HEAD's commit.
 */
export async function headCarries(dir: string, prHead: string | undefined): Promise<{ readonly head?: string; readonly carries?: boolean }> {
  const head = (await run('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], dir, 5000).catch(() => '')).trim() || undefined;
  if (!head || !prHead || !/^[0-9a-f]{7,64}$/i.test(prHead)) return head ? { head } : {};
  if (head === prHead) return { head, carries: true };
  const known = await run('git', ['cat-file', '-e', `${prHead}^{commit}`], dir, 5000).then(() => true, () => false);
  if (!known) return { head };
  const carries = await run('git', ['merge-base', '--is-ancestor', head, prHead], dir, 15_000).then(() => true, () => false);
  return { head, carries };
}

/**
 * Push `head` and open a pull request for it into `base` (a plan's branch → main) → the pull
 * request. `to`: into a fork's original instead (pushed to the fork, opened there as owner:branch);
 * without it the branch's PR goes to origin again.
 */
export async function createPr(dir: string, pr: { readonly base: string; readonly head: string; readonly title: string; readonly body: string; readonly draft?: boolean; readonly https?: boolean; readonly to?: Pick<GitHubRepo, 'host' | 'owner' | 'repo'> }): Promise<PullRequest> {
  const cnb = cnbRepoOf(dir);
  if (cnb) {
    await pushForPr(dir, pr.head, pr.https ? { https: true } : {});
    const existing = await cnbFindPr(dir, cnb, pr.head).catch(() => undefined);
    if (existing?.state === 'OPEN') return existing;
    return cnbCreatePr(dir, cnb, { base: pr.base, head: pr.head, title: pr.title, body: pr.body });
  }
  const azure = azureRepoOf(dir);
  if (azure) {
    await pushForPr(dir, pr.head, pr.https ? { https: true } : {});
    const existing = await azureFindPr(dir, azure, pr.head).catch(() => undefined);
    if (existing?.state === 'OPEN') return existing;
    return azureCreatePr(dir, azure, { base: pr.base, head: pr.head, title: pr.title, body: pr.body, ...(pr.draft ? { draft: true } : {}) });
  }
  const state = await ghState();
  if (state === 'missing') throw new Error('The GitHub CLI (gh) isn’t installed');
  if (state === 'logged_out') throw new Error('The GitHub CLI isn’t logged in: gh auth login');
  if (pr.to && !originRepo(dir)) throw new Error('origin isn’t on GitHub, so there’s no fork to open it from');
  await pushForPr(dir, pr.head, pr.https ? { https: true } : {});
  await setPrTarget(dir, pr.head, pr.to);
  // Each call to GitHub takes seconds: no look first (gh says when one is open already), and the new one is read from gh's answer.
  let out: string;
  try {
    out = await runGh(['pr', 'create', '--base', pr.base, '--head', prHead(dir, pr.head), '--title', pr.title, '--body', pr.body, ...(pr.draft ? ['--draft'] : [])], dir, 60_000);
  } catch (err) {
    if (!PR_EXISTS.test(err instanceof Error ? err.message : String(err))) throw err;
    const existing = await findPr(dir, pr.head);
    if (existing?.state === 'OPEN') return existing;
    throw err;
  }
  const made = newPrOf(out, pr, await run('git', ['rev-parse', '--verify', '--quiet', `${pr.head}^{commit}`], dir, 5000).catch(() => ''));
  if (made) return made;
  const found = await findPr(dir, pr.head);
  if (!found) throw new Error('GitHub didn’t show the new pull request');
  return found;
}

/** What `gh pr create` says when the branch has an open pull request already. */
const PR_EXISTS = /pull request for branch .* already exists/i;

/**
 * The pull request `gh pr create` just opened, from the URL it prints: open, its checks not known
 * yet (the next look fills them in). Undefined when there's no URL in what it said.
 */
export function newPrOf(out: string, pr: { readonly title: string; readonly draft?: boolean }, head = ''): PullRequest | undefined {
  const url = /https?:\/\/\S+\/pull\/(\d+)/.exec(out);
  if (!url) return undefined;
  const sha = head.trim();
  return { number: Number(url[1]), url: url[0], state: 'OPEN', title: pr.title, draft: Boolean(pr.draft), checks: 'none', ...(/^[0-9a-f]{40,64}$/.test(sha) ? { head: sha } : {}) };
}
