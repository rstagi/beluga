import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { isChatFile, isOwnImageFile, isProofImageFile, realPaste } from '../core/attachments.js';
import { isDotenvPath, isNeverSent, isOnlyBelugaPrivate, isReceivedTaskFile, isSecretPath, realOf } from '../core/shares.js';
import { expandHome } from '../core/home-path.js';
import { isReadOnlyCommand } from './read-only.js';
import { withoutSearchPatterns } from './search-pattern.js';
import { SourceSchema } from '../shared/view-spec.js';
import { type ScriptPlan, planScript } from '../core/views/scripts.js';
import { PLASTIC_MAIN_REASON, SYNC_MAIN_REASON, type SyncScope } from './sync-main.js';

/** Tools that run a shell command in `input.command`: Claude Code's PowerShell tool (CLAUDE_CODE_USE_POWERSHELL_TOOL, Windows) is judged as Bash is. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);
/** An admin's agent's changes to a factory (agent/factory-admin-tools.ts). */
const FACTORY_ADMIN_CHANGES: ReadonlySet<string> = new Set(['factory_install', 'factory_add_project', 'factory_sign_in', 'factory_set_variable', 'factory_set_limits', 'factory_invite'].map((n) => `mcp__beluga__${n}`));

/** Read-only tools and the input field that names their target path. */
const READ_TOOLS: Readonly<Record<string, string>> = {
  Read: 'file_path',
  Glob: 'path',
  Grep: 'path',
  LS: 'path',
  NotebookRead: 'notebook_path',
};

/** File-editing tools and the input field that names the file they change. */
export const WRITE_TOOLS: Readonly<Record<string, string>> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

/** Tools that only touch the chat, plan, or go through the remote owner's own checks. */
const ALWAYS_OK = new Set([
  'TodoWrite',
  'ToolSearch',
  // A skill only loads its instructions; every tool it then uses is gated as usual.
  'Skill',
  // work_in_project is only offered in chats, and decides who must confirm itself.
  ...['send_chat', 'list_peers', 'list_peer_files', 'read_peer_file', 'write_report', 'work_in_project'].map((n) => `mcp__beluga__${n}`),
  // set_project_setup: only your own worktree runs have it, and what it sets asks you before it first runs by itself.
  'mcp__beluga__set_project_setup',
  // end_dialogue: only a chaired dialogue's turn has it (core/dialogues); it only ends that dialogue.
  'mcp__beluga__end_dialogue',
  // The gateway's look-and-wait tools (core/gateway); ask_person and run_on ask, and the gateway checks trust itself.
  ...['who_can', 'wait_for', 'check', 'cancel', 'answer_question'].map((n) => `mcp__beluga__${n}`),
  // The task board: your own runs, and a friend's you trust (BLG-701: only its repo's board, and a
  // Trusted friend's changes ask you, see boardAsks); each change is in the task's activity.
  // task_start refuses a friend's run (core/board/work.ts): it starts a worktree on this Mac.
  // task_archive and task_delete: only your own runs have them (never a friend's, an external agent's or a sentinel run's).
  ...['task_define', 'task_get', 'task_list', 'task_create', 'task_start', 'board_create', 'task_update', 'task_brief_edit', 'task_note', 'task_relate', 'task_attach_proof', 'task_archive', 'task_delete'].map((n) => `mcp__beluga_board__${n}`),
  // Sentinels (core/sentinel): only your own runs have them; a new one starts paused until it's turned on,
  // and a change to what one can do from a sentinel run pauses it. Deleting one, or its runs, just runs.
  // sentinel_test and sentinel_try_source only read: a database read-only, a file, an address without your
  // variables; a command (or an address carrying a $VAR) waits for your yes.
  ...['sentinel_stop', 'sentinel_list', 'sentinel_get', 'sentinel_create', 'sentinel_update', 'sentinel_run', 'sentinel_test', 'sentinel_try_source', 'sentinel_pause', 'sentinel_resume', 'sentinel_runs', 'sentinel_remove', 'sentinel_delete_runs'].map((n) => `mcp__beluga_sentinel__${n}`),
  // Dashboards and numbers (core/sentinel, §10): only your own runs have them; they arrange your
  // dashboards' tiles and read the numbers (a tile removed takes nothing kept with it).
  ...['sentinel_measure', 'dashboard_list', 'dashboard_create', 'dashboard_update', 'dashboard_add_tile', 'dashboard_update_tile', 'dashboard_move_tile', 'dashboard_remove_tile', 'metric_list', 'metric_read', 'dashboard_remove'].map((n) => `mcp__beluga_dashboard__${n}`),
  // Other chats (core/chat-links): only your own runs have them. core/chat-links/access.ts decides each read and send,
  // and guard.ts limits sends. A message approves nothing in the chat that reads it. settle_chat only sorts the run's own chat, and you can un-settle it.
  // merge_worktree and set_autopilot: Beluga controls itself, in runs you asked for only (core/chat-links/self-control.ts).
  ...['list_chats', 'read_chat', 'search_chats', 'send_to_chat', 'wait_for_chat', 'settle_chat', 'merge_worktree', 'set_autopilot'].map((n) => `mcp__beluga_chats__${n}`),
  // A plan's tools: only its home conversation has them (core/plans); changes to an approved plan wait for you.
  ...['plan_get', 'plan_write', 'plan_update', 'plan_gate', 'plan_review', 'plan_start_task', 'plan_message_task', 'plan_stop_task', 'plan_pause', 'plan_open', 'plan_close'].map((n) => `mcp__beluga_plan__${n}`),
  // Child threads (core/threads): only your own runs have them, with the flag on. They start, follow, archive
  // and delete your own chats' threads, under limits; a delete that would lose work needs discard.
  ...['thread_start', 'thread_status', 'thread_message', 'thread_stop', 'thread_archive', 'thread_delete'].map((n) => `mcp__beluga_threads__${n}`),
  // A friend's task only has these when its owner allowed them for that request (core/gateway/serve.ts).
  ...['screenshot', 'device_info'].map((n) => `mcp__beluga_task__${n}`),
  // "Your Mac": only its own conversation has these, in your own runs (core/assistant). They look at
  // this Mac or start work you asked for (a worktree, a task, a plan), the way the board's tools do,
  // or archive a worktree you asked to (lossless; one with Claude still working waits for your yes).
  ...['screenshot', 'device_info', 'list_work', 'start_worktree', 'start_task', 'start_plan', 'archive_worktree'].map((n) => `mcp__beluga_mac__${n}`),
  // Your phone (BLG-150): looking at it never asks (like the Mac's screenshot). Acting on it falls
  // to 'ask', then the owner-approval gate honours the phone's own setting (Off · Ask · Use · Full).
  ...['phone_status', 'phone_screenshot', 'phone_screen', 'phone_apps', 'phone_info', 'phone_pull', 'phone_notifications', 'phone_macro_list'].map((n) => `mcp__beluga_phone__${n}`),
  // Your MCP servers: only your own runs have these. A sign-in only opens its page in your browser: you finish it there.
  ...['mcp_servers', 'mcp_sign_in'].map((n) => `mcp__beluga_mcp__${n}`),
  // Your shared folders: share_list only reads. share_folder and share_stop aren't here: they follow your
  // approvals, and a run someone else asked for asks you before each change (core/share-tools.ts).
  'mcp__beluga_shares__share_list',
  // A preview checked before it's shown: it builds and draws what the agent would show anyway, inside the previews' fence.
  'mcp__beluga_preview__check_preview',
]);

/** The board tools that only look. */
const BOARD_LOOKS = new Set(['mcp__beluga_board__task_get', 'mcp__beluga_board__task_list']);
const asksForBoard = (toolName: string, asks: 'writes' | 'all'): boolean => toolName.startsWith('mcp__beluga_board__') && (asks === 'all' || !BOARD_LOOKS.has(toolName));

/**
 * Shell commands that mention credential stores are refused outright. A name counts when it isn't
 * part of a longer word, so shell punctuation around it (`cat .env|base64`, `(cat .env)`) still matches.
 * A project's .env asks you instead, when it's your own Claude (see Decision 'secret'); its
 * templates (.env.example…) hold no secrets and are just files.
 */
const DOTENV_NAME = /(?<![\w.-])\.env(?!\.(?:example|sample|template|dist|defaults)(?![\w-]))(\.[\w-]+)?(?![\w-])/;
/**
 * The word before the dot in `process\.env`, a pattern's `process.env` (sed, awk, node -e): no .env
 * file. A variable (`$DIR\.env`) or an escape of its own (`\t\.env`) isn't such a word. On Windows
 * `web\.env` is a path, so there it still counts as the file.
 */
const ESCAPED_WORD = /(?:(?<![\w$\\])|\\[bBsSwWnrt])\w+\\+/;
const DOTENV_IN_COMMAND = process.platform === 'win32' ? DOTENV_NAME : new RegExp(`(?=\\.env)(?<!${ESCAPED_WORD.source})${DOTENV_NAME.source}`);
const CREDENTIAL_NAME = /(?<![\w.-])(id_(rsa|ed25519|ecdsa|dsa)|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.netrc|\.git-credentials|credentials(\.json)?)(?![\w-])/;
/** The same for a store's dot: `console\.aws` is a pattern's `console.aws` (see ESCAPED_WORD). */
const CREDENTIAL_IN_COMMAND = process.platform === 'win32' ? CREDENTIAL_NAME : new RegExp(`(?!\\.(?<=${ESCAPED_WORD.source}\\.))${CREDENTIAL_NAME.source}`);
export const SECRET_IN_COMMAND = new RegExp(`${DOTENV_IN_COMMAND.source}|${CREDENTIAL_IN_COMMAND.source}`);
/**
 * Beluga's private files by name, right under its home folder (daemon.json holds the token to the
 * whole API). Only there: a project's .beluga holds reports and scratch, and worktrees live under
 * ~/.beluga/workspaces. In any case, as the Mac's file system ignores it. Not a fence: see docs/security.md.
 */
const BELUGA_FILE_IN_COMMAND = /(?<![\w.-])\.(beluga|klaude?)[\\/]+(\.[\\/]+)*(?:(daemon|identity|env|devices|web-sessions|cli-grant)\.json|subscriptions[\\/][\w./\\-]*(auth|\.claude)\.json)(?![\w-])/i;

/** The name `re` finds in a command, as written or with its quotes and backslashes out. */
const nameIn = (re: RegExp, command: string): string | undefined => (re.exec(command) ?? re.exec(command.replace(/['"\\]/g, '')))?.[0];
const mentions = (re: RegExp, command: string): boolean => nameIn(re, command) !== undefined;
const mentionsCredential = (command: string): boolean => mentions(CREDENTIAL_IN_COMMAND, command) || mentions(BELUGA_FILE_IN_COMMAND, command);
const mentionsAny = (command: string): boolean => mentions(DOTENV_IN_COMMAND, command) || mentionsCredential(command);
/** What a command reads: a search's pattern (`git grep npmrc`) is text it looks for, not a file (search-pattern.ts). */
const readText = (command: string): string => (mentionsAny(command) ? (withoutSearchPatterns(command) ?? command) : command);
/** True when a shell command touches secrets, also through quoting tricks like `".e"nv` or `\.env`. */
export const mentionsSecret = (command: string): boolean => mentionsAny(readText(command));
/** The secret's name a shell command is judged by (see mentionsSecret), for the words of its refusal or its ask. */
export const secretNameIn = (command: string): string | undefined => {
  const text = readText(command);
  return nameIn(BELUGA_FILE_IN_COMMAND, text) ?? nameIn(CREDENTIAL_IN_COMMAND, text) ?? nameIn(DOTENV_IN_COMMAND, text);
};
/** The only secret a shell command touches is a .env file. */
export const mentionsOnlyDotenv = (command: string): boolean => {
  const text = readText(command);
  return mentions(DOTENV_IN_COMMAND, text) && !mentionsCredential(text);
};
/**
 * A shell command your own Claude may run once you say yes: it names a .env file or a credential
 * store (often only a word in a grep pattern), never Beluga's own private files.
 */
export const mentionsAskableSecret = (command: string): boolean => mentionsSecret(command) && !mentions(BELUGA_FILE_IN_COMMAND, command);

/**
 * 'secret': your own Claude wants a .env file, or runs a command that names a credential store;
 * you're asked even when nothing else asks (see AgentRunInput.canUseSecret).
 */
export type Decision = 'allow' | 'deny' | 'ask' | 'secret';

export interface PolicyContext {
  readonly cwd: string;
  readonly roots: readonly string[];
  /** The primary share was marked :rw, so edits inside it don't need approval. */
  readonly autoEdit: boolean;
  /** 'folder': reading outside the shared folders asks the owner; 'full': it just runs. */
  readonly scope?: 'folder' | 'full';
  /**
   * A project's main folder: questions only. Nothing may change there (work happens in
   * worktrees): edits are denied, and shell commands that aren't clearly read-only too.
   */
  readonly askOnly?: boolean;
  /**
   * With askOnly, for one run: Claude is bringing main up to date, so git syncing (and editing
   * files with conflict markers) is allowed too; nothing else changes (see sync-main.ts).
   */
  readonly syncMain?: SyncScope;
  /**
   * With askOnly: a hidden worktree where the plan's Claude fixes a conflict combining the
   * branches a task starts from. Files there may be edited (nothing else changes).
   */
  readonly fixup?: string;
  /** With autoEdit: other worktrees this run works in too (an epic across repos), edited like `cwd`. */
  readonly alsoEdit?: readonly string[];
  /** A guest invited into one project asked: they never reach the room through your Claude. */
  readonly guest?: boolean;
  /** Your own Claude, on your own computer: a .env file asks you (Decision 'secret') instead of being refused. */
  readonly dotenv?: boolean;
  /** A friend's run with the board (BLG-701): its changes ('writes') or every board tool ('all') ask you first. */
  readonly boardAsks?: 'writes' | 'all';
  /**
   * Your own run: you asked, on this computer (never a friend's, a guest's or an external agent's).
   * It may Read an image you attached (an answer to its question links one: core/attachments.ts
   * withImagePaths), though Beluga's own folder stays secret otherwise.
   */
  readonly yourRun?: boolean;
  /**
   * Claude Code's plan folder for this run (~/.claude/plans, or in $CLAUDE_CONFIG_DIR). In plan mode
   * it writes its plan there as Markdown: Claude Code's own note, outside every project, so it may,
   * also from a main folder (#607). Nothing else there, only .md files, and only on runs with full
   * scope (yours): someone else's could rewrite a plan of yours you're about to approve.
   */
  readonly plans?: string;
  /**
   * A Plastic task's run: the cm commands that move its workspace or branches are Beluga's own (runsTaskCm).
   * 'pending': pending changes mode (workspaces/plastic-pending.ts), where a check-in is refused too.
   */
  readonly plasticTask?: boolean | 'pending';
  /**
   * Someone else's run (scope 'folder'): an edit outside the shared folders asks the owner instead
   * of being refused (Settings › People & access, "Edits outside shared folders"). Never for a guest.
   */
  readonly outsideAsks?: boolean;
  /**
   * With yourRun: the pastes Beluga kept for the messages of this run (where they really are,
   * core/attachments.ts pastesNamedIn). It grows as your follow-ups join the run. Only these may be
   * Read; other files in Beluga's folder stay secret (BLG-1248).
   */
  readonly pastes?: ReadonlySet<string>;
  /**
   * A chat with no project: the main folders of your projects. It changes none of them: it moves
   * itself a worktree of one first (work_in_project).
   */
  readonly movesFor?: readonly string[];
}

/**
 * The only cm commands a Plastic task's agent may run: looking, adding to its own check-in, and (CM_UNDO, `cm lock list`) taking back its own
 * changes and seeing locks. Beluga switches, updates, merges and makes branches, labels and shelves.
 */
const TASK_CM_OK = new Set(['status', 'diff', 'add', 'mv', 'rm', 'find', 'checkin', 'ci', 'cat', 'log', 'history', 'ls', 'annotate', 'blame', 'fileinfo']);
/** Undo pending changes: only for paths in the task's own folder, and never in pending changes mode (the owner's pending work is in that folder too). */
const CM_UNDO = new Set(['undo', 'unco', 'undocheckout']);
/** cm (also by its full path, cm.exe, quoted), the word after it, and the rest of that command. */
const CM_CALL = /(?:^|[\s;&|(`'"\\/])cm(?:\.exe)?['"]?\s+['"]?([^\s'";&|()`]+)([^;&|\n)`]*)/gi;
/** True when cm `verb` with `rest` is not the agent's to run. `cwd`: the task's folder, where undo may act; without it, undo is refused. */
const cmRefused = (verb: string, rest: string, noCheckin: boolean, cwd: string | undefined): boolean => {
  if (verb === 'lock') return !/^\s*(list|ls)\b/i.test(rest);
  if (CM_UNDO.has(verb))
    return noCheckin || !cwd || (rest.match(SHELL_WORD) ?? []).map((word) => word.replace(/['"]/g, '')).some((word) => !word.startsWith('-') && !within(cwd, path.resolve(cwd, word)));
  return !TASK_CM_OK.has(verb) || (noCheckin && CM_CHECKIN.has(verb));
};
/**
 * True when a shell command runs cm with a command that is not the agent's, also through quoting tricks like `"cm" switch`.
 * shortcut: a word match, also inside an echo, and undo's paths are taken from the folder the run started in (a `cd` first is not followed);
 * refusing too much here only costs a retry.
 */
export const runsTaskCm = (command: string, noCheckin = false, cwd?: string): boolean => {
  const calls = (c: string) => [...c.matchAll(CM_CALL)].map((m) => ({ verb: m[1]!.toLowerCase(), rest: m[2] ?? '' }));
  const undos = (cs: { verb: string }[]) => cs.filter((c) => CM_UNDO.has(c.verb)).length;
  const unquoted = command.replace(/['"]/g, '');
  const kept = [calls(command), calls(unquoted)];
  // Without backslashes `c\m` shows as cm, but paths are no longer paths: undo's paths are checked in the forms above, and an undo only this form sees is refused.
  const bare = calls(unquoted.replace(/\\/g, ''));
  return (
    kept.some((cs) => cs.some((c) => cmRefused(c.verb, c.rest, noCheckin, cwd))) ||
    bare.some((c) => !CM_UNDO.has(c.verb) && cmRefused(c.verb, c.rest, noCheckin, cwd)) ||
    undos(bare) > undos(kept[1]!)
  );
};
/** What `cm diff` compares and prints as text: changesets, branches, labels and shelves. A file or a revision opens Plastic's diff window. */
const CM_DIFF_TEXT = /^(cs|changeset|br|branch|lb|label|sh|shelve):/i;
const CM_DIFF = /(?:^|[\s;&|(`'"\\/])cm(?:\.exe)?['"]?\s+diff\b((?:[^;&|\n)`'"]|"[^"]*"|'[^']*')*)/gi;
/** A shell word, with its quoted parts kept whole (`--format="{status} {path}"` is one word). */
const SHELL_WORD = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
/**
 * True when a shell command runs `cm diff` in a form that opens Plastic's diff window, where the turn
 * would wait until someone closes it (B2-106): anything but changesets, branches, labels or shelves.
 */
export const opensCmWindow = (command: string): boolean =>
  [...command.matchAll(CM_DIFF)].some((m) => {
    const what = (m[1]!.match(SHELL_WORD) ?? []).map((word) => word.replace(/['"]/g, '')).filter((word) => !word.startsWith('-'));
    return !what.length || what.some((word) => !CM_DIFF_TEXT.test(word));
  });
/** What sends work to the Plastic server: refused in pending changes mode, where only the owner checks in. */
const CM_CHECKIN = new Set(['checkin', 'ci']);

/** A Write or Edit of a plan file in Claude Code's plan folder (`ctx.plans`): where it really is, or undefined. */
export function planFileOf(toolName: string, input: Record<string, unknown>, ctx: Pick<PolicyContext, 'cwd' | 'plans' | 'scope'>): string | undefined {
  const field = WRITE_TOOLS[toolName];
  if (!ctx.plans || ctx.scope !== 'full' || !field) return undefined;
  const target = resolveTarget(ctx.cwd, input[field]);
  return isPlanPath(target, ctx.plans) ? target : undefined;
}

/** A Markdown file in the plan folder, where it really is (a link there to another file is that file). */
export const isPlanPath = (target: string, plans: string): boolean => {
  const real = realOf(target);
  return path.extname(real).toLowerCase() === '.md' && within(plans, target) && !secretAt(target);
};

/** `yourRun` for a run's policy: only you asked (a friend's run has no canUseSecret; an external agent's is asOwner). */
export const isYourRun = (input: { readonly canUseSecret?: unknown; readonly guest?: boolean; readonly asOwner?: boolean }): boolean => Boolean(input.canUseSecret) && !input.guest && !input.asOwner;

/**
 * `target` is `root` or inside it. Windows paths match without regard to letter case, as Windows
 * does (C:\Code\App and c:\code\app are one folder); a Mac and Linux compare them as they are.
 */
export const insideFolder = (root: string, target: string, platform: NodeJS.Platform = process.platform): boolean => {
  const win = platform === 'win32';
  const sep = win ? '\\' : '/';
  const r = win ? root.toLowerCase() : root;
  const t = win ? target.toLowerCase() : target;
  return t === r || t.startsWith(r + sep);
};
const inside = (root: string, target: string): boolean => insideFolder(root, target);
/** Inside a folder where it really is (links followed), so a link in a shared folder can't reach past it (BLG-414). */
const within = (root: string, target: string): boolean => inside(realOf(path.resolve(root)), realOf(target));
/** A secret by its name or by where it really is (a harmless-looking link to a key is still the key). */
const secretAt = (target: string): boolean => isSecretPath(target) || isSecretPath(realOf(target));
const resolveTarget = (cwd: string, raw: unknown): string => path.resolve(cwd, typeof raw === 'string' && raw ? raw : '.');

/** File tools that open or change one file they name (never a folder search, which may open many). */
const ONE_FILE_TOOLS = new Set(['Read', 'NotebookRead', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * Your own Claude's file tool on one credential file (a key, a cloud login, a token file): the file,
 * so you're asked about it once, every time (Decision 'secret', no Always). A .env file has its own ask
 * (touchesDotenv). Beluga's own files and the keychains are never asked about: they stay refused.
 */
export function credentialFileOf(toolName: string, input: Record<string, unknown>, ctx: Pick<PolicyContext, 'cwd' | 'dotenv'>): string | undefined {
  if (!ctx.dotenv || !ONE_FILE_TOOLS.has(toolName)) return undefined;
  const raw = input[READ_TOOLS[toolName] ?? WRITE_TOOLS[toolName] ?? ''];
  if (typeof raw !== 'string' || !raw) return undefined;
  const target = resolveTarget(ctx.cwd, raw);
  const both = [target, realOf(target)];
  // A secret a friend sent you (isReceivedTaskFile) has its own ask below.
  if (both.some(isNeverSent) || both.every(isDotenvPath) || isReceivedTaskFile(target)) return undefined;
  return both.some(isSecretPath) ? target : undefined;
}

/**
 * Files that make something run later, as you: git hooks and config, Claude Code's settings and MCP
 * servers, editor tasks, direnv, npm scripts, make, shell start-up files, login items, CI (BLG-413).
 * Changing one from someone else's request asks you every time, so "may edit files" never quietly
 * becomes "may run commands".
 */
const CODE_DIRS = new Set(['.git', '.githooks', '.husky', '.claude', '.vscode', '.idea', '.devcontainer']);
const CODE_FILES = /^(\.mcp\.json|\.envrc|package\.json|makefile|gnumakefile|justfile|\.pre-commit-config\.ya?ml|\.zshrc|\.zshenv|\.zprofile|\.zlogin|\.bashrc|\.bash_profile|\.profile|.+\.command)$/;
const CODE_PATHS = /(^|\/)(library\/launch(agents|daemons)|\.github\/workflows)(\/|$)/;
const runsCodeAt = (p: string): boolean => {
  const segments = p.split(/[\\/]/).filter(Boolean).map((s) => s.toLowerCase());
  return segments.some((s) => CODE_DIRS.has(s)) || CODE_FILES.test(segments.at(-1) ?? '') || CODE_PATHS.test(segments.join('/'));
};
export const runsCode = (p: string): boolean => runsCodeAt(p) || runsCodeAt(realOf(path.resolve(p)));

/** This edit changes a file that runs code (see runsCode): its approval is once, never Always. */
export function writesCode(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
  const field = WRITE_TOOLS[toolName];
  const raw = field === undefined ? undefined : input[field];
  return typeof raw === 'string' && raw !== '' && (runsCodeAt(raw) || runsCode(path.resolve(cwd, raw)));
}

/** Directory searches: they read files they find, not only the path the arguments name. */
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'LS']);
/** How many entries a directory search is walked before it stops (node_modules and .git are skipped). */
const MAX_SEARCH_SCAN = 20_000;
/**
 * One tool call judges its folder up to four times (the hook and canUseTool, each narrowing then
 * deciding): a walk is kept this long, so a folder is walked once per call, not four times.
 */
const SEARCH_SCAN_TTL_MS = 2_000;
/** Folders kept at once: a few searches in flight, never a growing map. */
const SEARCH_SCAN_KEEP = 16;
/**
 * Names a broad directory search must leave out, the same files Codex denies (codex/sandbox.ts).
 * One ripgrep glob: a basename anywhere, or a directory and everything in it.
 */
const SEARCH_SECRET_GLOBS = [
  '.env*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.keystore',
  '*.jks',
  'id_rsa*',
  'id_ed25519*',
  'id_ecdsa*',
  'id_dsa*',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.pgpass',
  'credentials',
  'credentials.json',
  '.credentials',
  '.credentials.json',
  '.zsh_history',
  '.zshhistory',
  '.bash_history',
  '.bashhistory',
  '.sh_history',
  '.shhistory',
  '.python_history',
  '.pythonhistory',
  '.node_repl_history',
  '.psql_history',
  '.mysql_history',
  '.lesshst_history',
  '.lesshsthistory',
  '.ssh',
  '.ssh/**',
  '.aws',
  '.aws/**',
  '.gnupg',
  '.gnupg/**',
  '.kube',
  '.kube/**',
  '.docker',
  '.docker/**',
  '.azure',
  '.azure/**',
  '.gcloud',
  '.gcloud/**',
  '.config/gh',
  '.config/gh/**',
  '.config/hub',
  '.config/hub/**',
  '.config/gcloud',
  '.config/gcloud/**',
  '.config/op',
  '.config/op/**',
  '.config/1password',
  '.config/1password/**',
  '.config/doctl',
  '.config/doctl/**',
  'library/keychains',
  'library/keychains/**',
  '.claude/.credentials',
  '.claude/.credentials*',
];
/** Sample names those globs match, so a narrow search (only TypeScript files) is left as it is. */
const SEARCH_SECRET_SAMPLES = ['.env', '.env.local', 'credentials.json', 'id_ed25519', 'k.pem', 'k.key', '.npmrc', '.ssh'];

interface SearchHit {
  readonly rel: string;
  readonly kind: 'hard' | 'dotenv';
}

const secretKindAt = (p: string): SearchHit['kind'] | undefined => {
  if (!isSecretPath(p)) return undefined;
  return isDotenvPath(p) ? 'dotenv' : 'hard';
};

/** A file's own name, or where a link really points (a harmless name for a key is still the key). */
function hitKind(abs: string, link: boolean): SearchHit['kind'] | undefined {
  const named = secretKindAt(abs);
  if (named === 'hard' || !link) return named;
  const real = realOf(abs);
  if (real === abs) return named;
  const linked = secretKindAt(real);
  if (linked === 'hard') return 'hard';
  return linked ?? named;
}

interface SearchScan {
  readonly hits: readonly SearchHit[];
  /** Stopped at {@link MAX_SEARCH_SCAN}: there may be credential files it didn't get to. */
  readonly truncated: boolean;
}

const scans = new Map<string, { readonly at: number; readonly scan: SearchScan | undefined }>();
let scanLimit = MAX_SEARCH_SCAN;

/** Tests: a walk cut off after `n` entries (not 20,000 files on disk). Returns the undo. */
export function limitSearchScanForTest(n: number): () => void {
  const before = scanLimit;
  scanLimit = n;
  scans.clear();
  return () => {
    scanLimit = before;
    scans.clear();
  };
}

/**
 * {@link walkSearch}, kept for {@link SEARCH_SCAN_TTL_MS} per folder (the newest
 * {@link SEARCH_SCAN_KEEP} folders). `now` is passed in by tests.
 */
export function scanSearch(root: string, now: number = Date.now()): SearchScan | undefined {
  const kept = scans.get(root);
  if (kept && now >= kept.at && now - kept.at < SEARCH_SCAN_TTL_MS) return kept.scan;
  const scan = walkSearch(root);
  scans.delete(root);
  scans.set(root, { at: now, scan });
  for (const [key, entry] of scans) {
    if (scans.size <= SEARCH_SCAN_KEEP && now - entry.at < SEARCH_SCAN_TTL_MS) break;
    scans.delete(key);
  }
  return scan;
}

/**
 * Credential files under a directory a search would walk. Stops after {@link MAX_SEARCH_SCAN}
 * entries (a whole checkout still searches; named secrets are excluded either way). Symlink
 * directories are not descended: ripgrep doesn't follow them unless asked.
 */
function walkSearch(root: string): SearchScan | undefined {
  try {
    if (!statSync(root).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const stack = [root];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    const realDir = realOf(dir);
    if (seen.has(realDir)) continue;
    seen.add(realDir);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      if (++n > scanLimit) return { hits, truncated: true };
      const abs = path.join(dir, ent.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      const kind = hitKind(abs, ent.isSymbolicLink());
      if (kind) {
        hits.push({ rel, kind });
        continue;
      }
      if (!ent.isSymbolicLink() && ent.isDirectory()) stack.push(abs);
    }
  }
  return { hits, truncated: false };
}

/** Ripgrep brace expansion, one level deep, so one exclusion of several names is one glob per name. */
function braceExpand(pattern: string): string[] {
  const start = pattern.indexOf('{');
  const end = start < 0 ? -1 : pattern.indexOf('}', start);
  if (start < 0 || end < 0) return [pattern];
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  return pattern
    .slice(start + 1, end)
    .split(',')
    .flatMap((part) => braceExpand(prefix + part + suffix));
}

/** A character copied from a glob into a regex has to be literal. */
const REGEX_LITERAL = new Set(['.', '+', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']);

/** One ripgrep glob (no braces) against a relative path. No slash: the file's name. Two stars cross directories. */
function globMatches(glob: string, rel: string): boolean {
  const g = glob.split('\\').join('/');
  const target = g.includes('/') ? rel : (rel.split('/').pop() ?? rel);
  let re = '^';
  let i = 0;
  while (i < g.length) {
    if (g.startsWith('**' + '/', i)) {
      re += '(?:' + '.*' + '/)?';
      i += 3;
      continue;
    }
    if (g.startsWith('**', i)) {
      re += '.*';
      i += 2;
      continue;
    }
    const c = g[i]!;
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += REGEX_LITERAL.has(c) ? '\\' + c : c;
    i += 1;
  }
  return new RegExp(re + '$', 'i').test(target);
}

/** Whether this one glob (an exclusion when it starts with `!`) keeps `rel` in the search. */
function globSelects(spec: string, rel: string): boolean {
  const negated = spec.startsWith('!');
  const matched = braceExpand(negated ? spec.slice(1) : spec).some((alt) => globMatches(alt, rel));
  return negated ? !matched : matched;
}

/** The glob that chooses files: Grep's `glob`, Glob's `pattern`. LS has none. */
function searchSpec(toolName: string, input: Record<string, unknown>): string | undefined {
  const raw = toolName === 'Grep' ? input.glob : toolName === 'Glob' ? input.pattern : undefined;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

/** A directory search reads `rel` when it has no glob, or a glob that matches every file. */
function searchSelects(toolName: string, input: Record<string, unknown>, rel: string): boolean {
  if (toolName === 'LS') return true;
  const spec = searchSpec(toolName, input);
  if (!spec) return true;
  return globSelects(spec, rel);
}

/**
 * A glob that could pick a credential file somewhere in the tree: an exclusion that doesn't leave
 * them out, or a pattern whose file-name part fits one (`src/**` does, `src/**\/*.ts` doesn't).
 */
function specMaySelectSecret(spec: string): boolean {
  if (SEARCH_SECRET_SAMPLES.some((name) => globSelects(spec, name))) return true;
  if (spec.startsWith('!')) return false;
  return braceExpand(spec).some((alt) => {
    const name = alt.split(/[\\/]/).pop() || alt;
    return SEARCH_SECRET_SAMPLES.some((sample) => globMatches(name, sample));
  });
}

/** The search could open a credential file: no glob of its own, or one that could pick one. */
const searchIsBroad = (toolName: string, input: Record<string, unknown>): boolean => {
  const spec = searchSpec(toolName, input);
  return !spec || specMaySelectSecret(spec);
};

interface OpenedSecrets {
  readonly hard: boolean;
  readonly dotenv: boolean;
  /** The walk stopped before the end and the search's own glob could still pick a credential file. */
  readonly unsure: boolean;
}

/** Credential files this directory search would actually open. */
function openedSecrets(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): OpenedSecrets | undefined {
  if (!SEARCH_TOOLS.has(toolName)) return undefined;
  const field = READ_TOOLS[toolName];
  if (!field) return undefined;
  const scan = scanSearch(resolveTarget(ctx.cwd, input[field]));
  if (!scan) return undefined;
  let hard = false;
  let dotenv = false;
  for (const hit of scan.hits) {
    if (!searchSelects(toolName, input, hit.rel)) continue;
    if (hit.kind === 'hard') hard = true;
    else dotenv = true;
  }
  // No glob of its own: confineSearch narrows it (that glob leaves every named secret out).
  const unsure = scan.truncated && searchSpec(toolName, input) !== undefined && searchIsBroad(toolName, input);
  return hard || dotenv || unsure ? { hard, dotenv, unsure } : undefined;
}

/** Glob patterns that already list the whole tree, so the exclusion glob can stand in for them. */
const WHOLE_TREE_PATTERNS = new Set(['**', '**/*']);

/**
 * A relative path that cannot be put inside one `{a,b}` glob: glob syntax, or white space (a glob
 * may be split on it, so "my secret.pem" would become two names that leave nothing out).
 */
const UNSAFE_GLOB_CHAR = /[\s*?[\]{},!\\]/;
const unsafeGlob = (rel: string): boolean => UNSAFE_GLOB_CHAR.test(rel);

/**
 * One negated ripgrep glob that leaves every credential file out and still returns the rest.
 * Undefined when a discovered name won't fit in that glob.
 */
function exclusionGlob(extra: readonly string[]): string | undefined {
  if (extra.some(unsafeGlob)) return undefined;
  const alts = [...new Set([...SEARCH_SECRET_GLOBS, ...extra])];
  const glob = `!**/{${alts.join(',')}}`;
  return glob.length > 30_000 ? undefined : glob;
}

/**
 * The same Grep or Glob with credential files left out, so the search can run and not open them.
 * Undefined when the search already skips them, when it isn't a directory, or when it can't be
 * said safely (LS, a name that breaks the glob): decideTool then denies.
 */
export function confineSearch(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): Record<string, unknown> | undefined {
  if (toolName !== 'Grep' && toolName !== 'Glob') return undefined;
  const field = READ_TOOLS[toolName];
  if (!field) return undefined;
  const scan = scanSearch(resolveTarget(ctx.cwd, input[field]));
  if (!scan) return undefined;
  const opened = scan.hits.filter((hit) => searchSelects(toolName, input, hit.rel));
  if (!opened.length && !(scan.truncated && searchIsBroad(toolName, input))) return undefined;
  // The exclusion takes the place of Grep's glob or Glob's pattern: a caller's own one would be lost
  // and the search widened, so that search isn't narrowed (decideTool then turns it down, or asks
  // when the walk stopped before finding one).
  if (toolName === 'Grep' ? typeof input.glob === 'string' && input.glob.trim() !== '' : !WHOLE_TREE_PATTERNS.has(String(input.pattern ?? '').trim())) return undefined;
  const glob = exclusionGlob(opened.map((hit) => hit.rel));
  if (!glob) return undefined;
  if (toolName === 'Grep') return input.glob === glob ? undefined : { ...input, glob };
  return input.pattern === glob ? undefined : { ...input, pattern: glob };
}

/**
 * Decide whether a tool call can run without asking the machine owner.
 * This runs as a PreToolUse hook, so it applies even to tools Claude Code would
 * auto-approve on its own (e.g. "read-only" shell commands).
 *  - credential files (by path or in a shell command) are always denied
 *  - a directory search that would open one is too, including a link whose name hides it
 *  - except a .env file for your own Claude: that asks you ('secret'), and is never sent anywhere;
 *    so does your own Claude's shell command that names a credential store (not Beluga's own files),
 *    and its file tool on one credential file (credentialFileOf: Allow once only, every time)
 *  - read-only tools inside the shared folders are allowed; outside them the owner is asked
 *  - edits inside a :rw share are allowed
 *  - everything else (Bash, web, other edits, reads outside shares, ask_agent) asks the owner
 */
export function decideTool(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): Decision {
  const opened = openedSecrets(toolName, input, ctx);
  const decision = decideToolPlain(toolName, input, ctx, opened);
  if (decision === 'deny' || !ctx.dotenv || !touchesDotenv(toolName, input, ctx, opened)) return decision;
  return 'secret';
}

/**
 * A file tool on a .env file, a directory search that would open one and nothing harder, or a shell
 * command naming a secret other than Beluga's own files (file tools on a key stay refused).
 */
function touchesDotenv(toolName: string, input: Record<string, unknown>, ctx: PolicyContext, opened: OpenedSecrets | undefined): boolean {
  if (SHELL_TOOLS.has(toolName)) return typeof input.command === 'string' && mentionsAskableSecret(input.command);
  const field = READ_TOOLS[toolName] ?? WRITE_TOOLS[toolName];
  if (field !== undefined && isDotenvPath(resolveTarget(ctx.cwd, input[field]))) return true;
  if (READ_TOOLS[toolName] !== undefined && namesOf(toolName, input).some(isDotenvPath)) return true;
  return Boolean(opened?.dotenv && !opened.hard);
}

/**
 * The file names a search is limited to (Glob's pattern, Grep's glob), each alternative of a
 * `{a,b}` on its own and with its wildcards out, so `.env*` names .env and `*.pem` a key.
 * A glob that is only an exclusion (`!…`) names nothing to read: it leaves those files out.
 */
const namesOf = (toolName: string, input: Record<string, unknown>): string[] =>
  [toolName === 'Glob' && typeof input.pattern === 'string' && input.pattern.trim().startsWith('!') ? undefined : input.pattern, typeof input.glob === 'string' && input.glob.trim().startsWith('!') ? undefined : input.glob]
    .filter((v): v is string => typeof v === 'string')
    .flatMap((g) => [g, ...g.split(/[{},]/).map((part) => part.split(/[\\/]/).at(-1)?.replace(/[*?[\]!]/g, '') ?? '')])
    .filter(Boolean);

function decideToolPlain(toolName: string, input: Record<string, unknown>, ctx: PolicyContext, opened: OpenedSecrets | undefined): Decision {
  // Your own Claude's .env: judged as any file there, then it asks you (decideTool).
  const dotenv = ctx.dotenv === true && touchesDotenv(toolName, input, ctx, opened);
  if (ctx.plasticTask && SHELL_TOOLS.has(toolName) && typeof input.command === 'string' && (runsTaskCm(input.command, ctx.plasticTask === 'pending', ctx.cwd) || opensCmWindow(input.command))) return 'deny';
  if (ctx.askOnly && changesMain(toolName, input, ctx)) return 'deny';
  if (writesInProject(toolName, input, ctx)) return 'deny';
  // Claude Code's own plan, in its plan folder: no project's file, so it never needs anyone's yes (#607).
  if (planFileOf(toolName, input, ctx)) return 'allow';
  // Your own Claude on one credential file: you're asked, once (a main folder's run changes nothing, there too).
  if (credentialFileOf(toolName, input, ctx)) return ctx.askOnly && WRITE_TOOLS[toolName] ? 'deny' : 'secret';
  if (ctx.guest && toolName.startsWith('mcp__beluga__')) return 'deny';
  if (ctx.boardAsks && asksForBoard(toolName, ctx.boardAsks)) return 'ask';
  if (ALWAYS_OK.has(toolName)) return 'allow';
  // Sending a file reads it: same rules as Read (secrets never leave; outside shared folders asks).
  if (toolName === 'mcp__beluga__send_file') {
    const raw = typeof input.path === 'string' ? expandHome(input.path) : '';
    // Only full paths: the same file is checked here and read when it's sent.
    if (!path.isAbsolute(raw)) return 'deny';
    const target = path.resolve(raw);
    if (secretAt(target)) return 'deny';
    if (ctx.roots.some((r) => within(r, target))) return 'allow';
    return ctx.scope === 'full' ? 'allow' : 'ask';
  }
  // A direct message to a friend goes out in your name: your own run sends it, anyone else's asks you.
  if (toolName === 'mcp__beluga__message_person') return ctx.yourRun ? 'allow' : 'ask';
  // What your factories did (BLG-1541): your own runs read it; nobody else's run does.
  if (toolName === 'mcp__beluga__factory_queue' || toolName === 'mcp__beluga__factory_item_ending') return ctx.yourRun ? 'allow' : 'deny';
  // Setting up a factory you're an admin of (BLG-1557): your own runs only; a change asks you as your agent's changes do. The factory checks your role again.
  if (toolName === 'mcp__beluga__factory_setup_status') return ctx.yourRun ? 'allow' : 'deny';
  if (FACTORY_ADMIN_CHANGES.has(toolName)) return ctx.yourRun ? 'ask' : 'deny';
  // Moving this chat to another computer (BLG-1536): only your own run does it; nobody else's moves your work.
  if (toolName === 'mcp__beluga__continue_on') return ctx.yourRun ? 'allow' : 'deny';
  // run_there (BLG-1538): a copy of your worktree runs one command on your factory, as you; your own run only, never a secret.
  if (toolName === 'mcp__beluga__run_there') return !ctx.yourRun || (typeof input.command === 'string' && mentionsSecret(input.command)) ? 'deny' : 'allow';
  // Switching this chat's model or Runs With by saying so (BLG-1571): your own run, and the tools check the turn's owner again.
  if (toolName === 'mcp__beluga__run_options') return 'allow';
  if (toolName === 'mcp__beluga__set_model' || toolName === 'mcp__beluga__set_runs_with') return ctx.yourRun ? 'allow' : 'deny';
  // Commands on a friend's computer: their Beluga decides; secrets are refused on both ends.
  if (toolName === 'mcp__beluga__run_on_peer' || toolName === 'mcp__beluga__run_on') return typeof input.command === 'string' && mentionsSecret(input.command) ? 'deny' : 'ask';
  if (SHELL_TOOLS.has(toolName)) return typeof input.command === 'string' && mentionsSecret(input.command) && !dotenv ? 'deny' : 'ask';
  if (toolName === 'mcp__beluga_view__show') return decideShow(input, ctx);
  const readField = READ_TOOLS[toolName];
  if (readField) {
    const target = resolveTarget(ctx.cwd, input[readField]);
    // An image you attached, read by your own run: one file right in the attachments folder, where it really is.
    if (toolName === 'Read' && ctx.yourRun && isOwnImageFile(target)) return 'allow';
    // A task's proof screenshot, as Beluga keeps it (~/.beluga/proof): your own runs (a plan checking a task) read it.
    if (toolName === 'Read' && ctx.yourRun && isProofImageFile(target)) return 'allow';
    // A file sent in one of your chats (a friend's screenshot, a log): your own run reads it, unless its name is a key's.
    if (toolName === 'Read' && ctx.yourRun && isChatFile(target) && !isSecretPath(path.basename(realOf(target)))) return 'allow';
    // A long paste Beluga kept and named in a message of this run (BLG-1248): your own run reads it.
    if (toolName === 'Read' && ctx.yourRun && namedPaste(target, ctx)) return 'allow';
    // A secret a friend approved sending you (BLG-209) is your user's file now: your own Claude may read it, once you say so.
    if (ctx.dotenv && isReceivedTaskFile(target) && !namesOf(toolName, input).some(isSecretPath)) return 'ask';
    const real = realOf(target);
    if (!dotenv && (isSecretPath(target) || isSecretPath(real) || namesOf(toolName, input).some(isSecretPath))) return 'deny';
    if ([target, real, ...namesOf(toolName, input)].some((n) => isSecretPath(n) && !isDotenvPath(n))) return 'deny';
    // A directory Grep, Glob or LS opens credential files it finds, not only the path it was given.
    if (opened?.hard || (opened?.dotenv && !ctx.dotenv)) return 'deny';
    // A folder too big to walk to the end, searched with a glob that could still pick a key: someone decides.
    if (opened?.unsure) return 'ask';
    if (ctx.roots.some((r) => within(r, target))) return 'allow';
    // Outside the shared folders the owner decides (or it just runs, with full trust).
    return ctx.scope === 'full' ? 'allow' : 'ask';
  }
  const writeField = WRITE_TOOLS[toolName];
  if (writeField) {
    const target = resolveTarget(ctx.cwd, input[writeField]);
    if (secretAt(target) && !dotenv) return 'deny';
    const others = ctx.scope !== 'full';
    // Outside the shared folders: the owner decides when they let chats ask (not a guest's), else refused.
    if (others && !ctx.roots.some((r) => within(r, target))) return ctx.outsideAsks && !ctx.guest ? 'ask' : 'deny';
    // Someone else's request: a file that makes code run later (a git hook, npm scripts…) asks you.
    if (others && runsCode(target)) return 'ask';
    if (ctx.autoEdit && [ctx.cwd, ...(ctx.alsoEdit ?? [])].some((d) => within(d, target))) return 'allow';
    if (ctx.fixup && within(ctx.fixup, target)) return 'allow';
    return 'ask';
  }
  return 'ask';
}

/** A paste file named in this run's messages, where it really is (a link named there to elsewhere isn't it). */
const namedPaste = (target: string, ctx: PolicyContext): boolean => {
  if (!ctx.pastes?.size) return false;
  const real = realPaste(target);
  return real !== undefined && ctx.pastes.has(real);
};

/**
 * Showing a view runs its source once: a command asks like Bash; a file, folder or SQLite file is
 * read like Read; a web address runs (asking when it would send one of your variables along).
 */
function decideShow(input: Record<string, unknown>, ctx: PolicyContext): Decision {
  const view = input.view && typeof input.view === 'object' ? (input.view as Record<string, unknown>) : {};
  if (view.source === undefined) return 'allow';
  // A script Claude wrote for the view runs like a command it wrote.
  const script = scriptIn(view.source, ctx.cwd);
  if (script) return mentionsSecret(script.code) ? 'deny' : ctx.askOnly ? 'deny' : 'ask';
  const parsed = SourceSchema.safeParse(view.source);
  if (!parsed.success) return 'allow'; // the tool says what's wrong; nothing runs
  const source = parsed.data;
  if (source.kind === 'command') return mentionsSecret(source.command) ? 'deny' : ctx.askOnly && !isReadOnlyCommand(source.command) ? 'deny' : 'ask';
  if (source.kind === 'http') return Object.values(source.headers ?? {}).some((v) => /\$\{?[A-Za-z_]/.test(v)) ? 'ask' : 'allow';
  if (source.kind === 'postgres') return 'allow';
  const target = resolveTarget(ctx.cwd, expandHome(source.path));
  if (secretAt(target)) return 'deny';
  if (ctx.roots.some((r) => within(r, target))) return 'allow';
  return ctx.scope === 'full' ? 'allow' : 'ask';
}

const scriptIn = (source: unknown, cwd: string): ScriptPlan | undefined => {
  try {
    return planScript(source, cwd);
  } catch {
    return undefined; // the tool says what's wrong; nothing runs
  }
};

/** In a main folder (ask-only): would this tool change something there? */
function changesMain(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): boolean {
  const writeField = WRITE_TOOLS[toolName];
  if (writeField) {
    const target = resolveTarget(ctx.cwd, input[writeField]);
    // Claude Code's plan file is outside the project: planning from a main folder writes it (#607).
    if (planFileOf(toolName, input, ctx)) return false;
    return ctx.syncMain === undefined && !(ctx.fixup && inside(path.resolve(ctx.fixup), target));
  }
  // Syncing main is your own run: any command (push, reset --hard, clean included).
  if (SHELL_TOOLS.has(toolName)) return ctx.syncMain === undefined && !(typeof input.command === 'string' && isReadOnlyCommand(input.command));
  // A view whose command could change something (so the refusal says why, not "credential files").
  if (toolName === 'mcp__beluga_view__show') {
    const view = input.view && typeof input.view === 'object' ? (input.view as Record<string, unknown>) : {};
    if (scriptIn(view.source, ctx.cwd)) return true;
    const source = SourceSchema.safeParse(view.source);
    return source.success && source.data.kind === 'command' && !mentionsSecret(source.data.command) && !isReadOnlyCommand(source.data.command);
  }
  // A file fetched from a friend may not land in the main folder.
  // Where it really is (links followed), and on Windows whatever the letter case (BLG-628).
  if (toolName === 'mcp__beluga__get_peer_file') return typeof input.save_to === 'string' && within(ctx.cwd, resolveTarget(ctx.cwd, expandHome(input.save_to)));
  return false;
}

/** A chat with no project writing a file in one of your projects' main folders (see movesFor). */
function writesInProject(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): boolean {
  if (!ctx.movesFor?.length) return false;
  const field = WRITE_TOOLS[toolName];
  const raw = field ? input[field] : toolName === 'mcp__beluga__get_peer_file' && typeof input.save_to === 'string' ? expandHome(input.save_to) : undefined;
  if (raw === undefined) return false;
  const target = resolveTarget(ctx.cwd, raw);
  return ctx.movesFor.some((root) => within(root, target));
}

/** Why a chat with no project can't change a project, and what to do instead. */
export const MOVE_REASON =
  "Beluga blocked this: a project's main folder is never changed directly. " +
  'Call mcp__beluga__work_in_project with the task and `project` (its name) first: this chat gets a new worktree of that project, ' +
  'with the whole conversation, and you make the change there in your next turn. Use `new_project: true` when the work clearly fits no project; leave both out when you are not sure: Beluga asks the user.';

/** A file tool on a credential file: the file is the cause, never the folder it is in. */
export const DENY_REASON =
  'Beluga blocked this: it would open, change or send a credential file, and no request may do that. ' +
  'The folder is not the cause, so do not ask for access to a folder. Do not try another way to reach the file.';

/** A command refused for a secret's name in it (`secretNameIn`): the name, and that a search pattern can hold it by chance. */
export const secretCommandReason = (name: string): string =>
  `Beluga blocked this command because it names a credential file or store: "${name}". The folder is not the cause, so do not ask for access to a folder. ` +
  'If the command reads or changes that file, do not try another way. Tell the machine owner in chat what you need. ' +
  'Beluga checks only the words of a command, so a search pattern can also cause this. If the name is only in a search pattern, remove it from the pattern and run the command again.';

/** A guest's request for one of Beluga's own tools. */
export const GUEST_TOOL_REASON = "Beluga blocked this: a guest's request cannot use this tool.";

/** The owner said no to a .env file, or to a command that names a credential file: what Claude can do instead. */
export const SECRET_DECLINED =
  'The machine owner did not allow this. It names a .env file or a credential file. Do not try another way to read that file. If you need a value from a .env file, ask them in chat: ' +
  'they can add it in Settings › Environment (your commands and database views get it without you seeing it).';

/** Why a Plastic task's agent can't run that cm command. */
export const PLASTIC_PENDING_REASON =
  'Beluga blocked this: this task never checks in itself. Leave your changes as they are in this folder and end your turn: Beluga takes them ' +
  'from there (into the owner’s main folder as pending changes, or, for a task going straight to its branch, checked in on that branch). You may run cm status, diff, add, mv, rm, find, cat, log, history, ls, annotate, fileinfo and lock list. ' +
  'To take a change back, edit the file back.';

/** How a Plastic task's agent sees a file's difference as text (the prompt says the same). */
export const CM_TEXT_DIFF = '`cm cat <file> | diff - <file>` (what is checked in against the file now), `cm diff cs:<a> cs:<b>` (the files two changesets differ in) and `cm cat <file>#cs:<n>` (the file at a changeset)';

export const PLASTIC_DIFF_REASON = `Beluga blocked this: \`cm diff\` with a file or a revision opens Plastic’s diff window, and nobody is there to close it. As text: ${CM_TEXT_DIFF}.`;

export const PLASTIC_TASK_REASON =
  'Beluga blocked this: in a Plastic task, Beluga switches, updates, merges and makes branches, labels and shelves itself. Instead: ' +
  'stay on your branch, and see another branch or changeset with `cm diff cs:<a> cs:<b>`, `cm cat <file>#cs:<n>` or `cm log`; ' +
  'Beluga merges your branch when the task lands; to keep work, check it in on your branch; to name a changeset, say so in your last answer and the owner labels it. ' +
  'You may run cm status, diff, add, mv, rm, find, checkin, cat, log, history, ls, annotate, fileinfo, lock list, and undo for paths in this folder. If you need one of the others, stop and say why.';

/** Why an ask-only run can't do it, and what to do instead. */
export const ASK_ONLY_REASON =
  "Beluga blocked this: you're in the project's main folder, which is read-only (questions only; work happens in worktrees). " +
  "Don't try another way to change it here. " +
  // The runs differ in their tools, and a refusal must not name one as there when it is not: hence the conditions.
  'If you are a read-only thread, start nothing: say in your report what change is necessary, and end your turn. The chat that started you gets the report. If you are not: ' +
  'If you have mcp__beluga__work_in_project, call it with the task: this chat gets a new worktree and you make the change there. ' +
  'Start a thread (mcp__beluga_threads__thread_start) instead only for work that should run in parallel to this chat. ' +
  'If you have neither tool, tell the user what change is necessary and ask them to continue in a new worktree.';

/** A write outside the folders this request may change (not a credential file): say so, and what to do (BLG-348). */
export const OUTSIDE_REASON =
  'Beluga blocked this: that file is outside the shared folders this request may change, and the machine owner lets no request edit there. ' +
  "Don't try another way to write it. Tell the asker in one or two short lines, and give them these ways on: " +
  'the owner shares that folder with this chat, or the asker asks again from a chat open on that project. ' +
  'Write inside the working folder (or the scratch folder) if that is enough.';

/** The owner said no to an edit outside the shared folders (they were asked): what Claude can do instead. */
export const OUTSIDE_DECLINED =
  "The machine owner didn't allow this edit outside the shared folders. Don't try another way to write it. " +
  'Tell the asker in one or two short lines: the owner can share that folder with this chat, or they can ask again from a chat open on that project.';

/** A read of Beluga's own folder that holds no credential (Ratel B1): say where it is, not "credential files". */
export const BELUGA_FOLDER_REASON =
  "Beluga blocked this: that file is in Beluga's own folder (~/.beluga), outside the shared folders this request may read. " +
  "Don't try another way to read it. A task's proof images and files sent in chats there can be read by your own runs; for anything else, ask the machine owner in chat.";

/** A write to Beluga's own folder that holds no credential: say where it is, not "credential file". */
export const BELUGA_FOLDER_WRITE_REASON =
  "Beluga blocked this: that file is in Beluga's own folder (~/.beluga), where no request may write. " +
  "Don't try another way to write it. Write it in your working folder or its scratch folder (.beluga/scratch) instead. If it must go there, ask the machine owner in chat.";

/** Someone else's edit outside the shared folders (scope 'folder'): the file, where it is meant to go. */
export function outsideEditOf(toolName: string, input: Record<string, unknown>, ctx: Pick<PolicyContext, 'cwd' | 'roots' | 'scope'>): string | undefined {
  const field = WRITE_TOOLS[toolName];
  if (!field || ctx.scope === 'full') return undefined;
  const target = resolveTarget(ctx.cwd, input[field]);
  return ctx.roots.some((r) => within(r, target)) ? undefined : target;
}

/** What Claude hears when the owner said no to a step it asked about. */
export const OWNER_DECLINED = 'The machine owner declined this action.';
export const declinedReason = (toolName: string, input: Record<string, unknown>, ctx: PolicyContext): string => (outsideEditOf(toolName, input, ctx) ? OUTSIDE_DECLINED : OWNER_DECLINED);

/** The reason to give Claude for a denied tool call. */
export function denyReason(toolName: string, input: Record<string, unknown>, ctx: PolicyContext): string {
  if (ctx.plasticTask && SHELL_TOOLS.has(toolName) && typeof input.command === 'string' && !runsTaskCm(input.command, ctx.plasticTask === 'pending', ctx.cwd) && opensCmWindow(input.command)) return PLASTIC_DIFF_REASON;
  if (ctx.plasticTask === 'pending' && SHELL_TOOLS.has(toolName) && typeof input.command === 'string' && runsTaskCm(input.command, true, ctx.cwd)) return PLASTIC_PENDING_REASON;
  if (ctx.plasticTask && SHELL_TOOLS.has(toolName) && typeof input.command === 'string' && runsTaskCm(input.command, false, ctx.cwd)) return PLASTIC_TASK_REASON;
  if (ctx.askOnly && changesMain(toolName, input, ctx)) return ctx.syncMain ? (ctx.syncMain.native ? PLASTIC_MAIN_REASON : SYNC_MAIN_REASON) : ASK_ONLY_REASON;
  if (writesInProject(toolName, input, ctx)) return MOVE_REASON;
  if (ctx.guest && toolName.startsWith('mcp__beluga__')) return GUEST_TOOL_REASON;
  const named = secretNameIn(commandOf(toolName, input, ctx.cwd) ?? '');
  if (named) return secretCommandReason(named);
  const writeField = WRITE_TOOLS[toolName];
  if (writeField) {
    const target = resolveTarget(ctx.cwd, input[writeField]);
    if (!secretAt(target) && ctx.scope !== 'full' && !ctx.roots.some((r) => within(r, target))) return OUTSIDE_REASON;
    if (onlyBelugaPrivate([target, realOf(target)])) return BELUGA_FOLDER_WRITE_REASON;
  }
  const readField = READ_TOOLS[toolName];
  if (readField) {
    const target = resolveTarget(ctx.cwd, input[readField]);
    const real = realOf(target);
    const names = namesOf(toolName, input);
    if (!names.some(isSecretPath) && onlyBelugaPrivate([target, real])) return BELUGA_FOLDER_REASON;
  }
  return DENY_REASON;
}

/** A file refused only for being in Beluga's own folder: one of its forms is there, and none is a credential by itself. */
const onlyBelugaPrivate = (forms: readonly string[]): boolean => forms.some(isOnlyBelugaPrivate) && !forms.some((p) => isSecretPath(p) && !isOnlyBelugaPrivate(p));

/** The command or script a tool call runs, here, on a friend's computer or for a view. */
function commandOf(toolName: string, input: Record<string, unknown>, cwd: string): string | undefined {
  if (SHELL_TOOLS.has(toolName) || toolName === 'mcp__beluga__run_on' || toolName === 'mcp__beluga__run_on_peer') return typeof input.command === 'string' ? input.command : undefined;
  if (toolName !== 'mcp__beluga_view__show' || !input.view || typeof input.view !== 'object') return undefined;
  const { source } = input.view as Record<string, unknown>;
  const parsed = SourceSchema.safeParse(source);
  return scriptIn(source, cwd)?.code ?? (parsed.success && parsed.data.kind === 'command' ? parsed.data.command : undefined);
}
