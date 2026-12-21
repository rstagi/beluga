import { z } from 'zod';
import { isSecretPath } from '../../../core/shares.js';
import { NEEDS_GITHUB } from '../../../shared/copy-choice.js';
import { MAIN_CHECKIN_MAX } from '../../../workspaces/plastic-tasks.js';
import { ToolRefusal } from '../../domain/decide.js';
import { reachesProject, type Grant } from '../../domain/grant.js';
import type { ExternalTool } from '../../domain/tools.js';
import type { AgentId } from '../../ports/chat-control.js';
import type { ChatRead } from '../../ports/chat-read.js';
import type { PlasticPort } from '../../ports/plastic.js';
import type { WorkspacePort } from '../../ports/workspace.js';
import type { ExternalToolDef, Resolved } from '../mcp-tools.js';
import { withoutSecrets } from './method-tool.js';
import { DATA_NOTICE, untrusted } from './read.js';

/**
 * A Plastic project's own tools (B2-56): what the git_* and pr_* tools do in a git project, in
 * Plastic's words and with cm only. A tool named for git is refused on a Plastic project with the
 * name of the tool to use here (GIT_ONLY), and these are refused on a git project the same way.
 */

const RESULT_MAX = 60_000;
const NAME_MAX = 200;

/** The tools named for git or GitHub, and what a Plastic project has in their place. */
const NO_GITHUB = `${NEEDS_GITHUB}: merge_worktree merges a task’s branch on the Plastic server, and plastic_status reads its state.`;
const UPDATE = 'Use plastic_update_main: it keeps your pending changes. When one of them is in the way, check it in with plastic_checkin first.';
export const GIT_ONLY: Partial<Readonly<Record<ExternalTool, string>>> = {
  worktree_commit: 'Use plastic_checkin.',
  git_fetch: 'Use plastic_status: it asks Plastic now.',
  git_fetch_if_stale: 'Use plastic_status: it asks Plastic now.',
  git_update_main: 'Use plastic_update_main.',
  git_stash_and_update: UPDATE,
  git_move_and_update: UPDATE,
  git_switch_to_default: UPDATE,
  git_ask_agent: UPDATE,
  git_push_main: 'What is checked in is on the Plastic server already. Use plastic_checkin for what is pending.',
  git_log: 'Use plastic_changesets.',
  git_commit_show: 'Use plastic_changeset.',
  git_merge_preview: 'Use plastic_merge_preview.',
  git_filters: 'Use project_branches for its branches.',
  git_worktree_at: 'Use plastic_task_at.',
  pr_create: 'It has no pull requests. Use merge_worktree.',
  pr_quick: 'It has no pull requests. Use plastic_land.',
  pr_merge_to_base: 'Use plastic_land.',
  pr_merge: 'It has no pull requests. Use merge_worktree.',
};

/** A task in pending changes mode has no branch: what a tool that merges one answers, with the tools to use. */
export const pendingModeRefusal = (task: string, tool: string): { readonly denial: 'invalid_request'; readonly message: string } => ({
  denial: 'invalid_request',
  message: `Task ${task} keeps its work as pending changes in the main folder and has no branch, so ${tool} has nothing to merge. Use plastic_status to see that work, and plastic_checkin with the task and no paths to check it in.`,
});
/** Why a merge does not go while the task's agent works: half of its work would land. A result, not a refusal. */
export const BUSY = { reason: 'busy', message: 'An agent still works in this worktree: a turn is queued or running, it waits on a card or a question, or a thread under it works. Nothing was merged. Wait with beluga_chat_wait until terminal is true and chatBusy is absent, then call again.' } as const;
/** Asked when the call comes in, and again when it runs: the agent may have gone on in between. */
export const busyAt = (reads: ChatRead, ref: unknown): boolean => reads.chats().find((c) => c.id === ref)?.status === 'running';
/** The most paths a check-in card lists: the line after says how many more. */
const CARD_PATHS = 200;

const gitOnly = (name: ExternalTool): string | undefined => GIT_ONLY[name] ?? (/^(git|pr|ci|issue)_/.test(name) ? NO_GITHUB : undefined);

/** The same tools, with those named for git refused on a Plastic project: the refusal names the tool to use. */
export function refusedOnPlastic(tools: readonly ExternalToolDef[], plastic: Pick<PlasticPort, 'projectOf'>): ExternalToolDef[] {
  return tools.map((def) => {
    const instead = gitOnly(def.name);
    if (!instead) return def;
    return {
      ...def,
      resolve: (args, grant) => {
        const resolved = def.resolve(args, grant);
        // Out of its scope: it learns nothing about the project, as before.
        if ('denial' in resolved || !resolved.inScope) return resolved;
        const at = /^(?:project|chat):(.+)$/.exec(resolved.target)?.[1];
        const project = at ? plastic.projectOf(at) : undefined;
        return project ? { denial: 'invalid_request', message: `${untrusted(project.name, NAME_MAX).text} is a Plastic project, and ${def.name} is for git. ${instead}` } : resolved;
      },
    };
  });
}

export function plasticTools(reads: ChatRead, port: WorkspacePort): ExternalToolDef[] {
  const plastic = (): PlasticPort => port.plastic;
  const agent = (grant: Grant): AgentId => ({ id: grant.id, name: grant.name });
  const projectOf = (ref: unknown) => reads.projects().find((p) => p.id === ref || p.name === ref);
  /** A project goes by its name or id here, and by its id to the port. */
  const idOf = (ref: unknown): string => projectOf(ref)?.id ?? String(ref);
  const data = (value: unknown) => ({ notice: DATA_NOTICE, result: untrusted(JSON.stringify(withoutSecrets(value)), RESULT_MAX) });

  /**
   * What a call acts on: a project (`wants` allows one) or a task of one. A git project's is refused
   * with the tool that does this there, once the grant is known to reach it.
   */
  const place = (ref: unknown, grant: Grant, wants: 'project' | 'task' | 'either', inGit: string): Resolved & { readonly project?: { readonly id: string; readonly name: string }; readonly name?: string } => {
    const project = wants === 'task' ? undefined : projectOf(ref);
    const found = project ? undefined : wants === 'project' ? undefined : port.worktree(String(ref));
    const projectId = project?.id ?? (found?.kind === 'worktree' ? found.projectId : undefined);
    if (!projectId) return { denial: 'not_found', message: wants === 'project' ? 'No such project. beluga_project_list lists the ones this agent reaches.' : wants === 'task' ? 'No such task.' : 'No such project or task.' };
    const target = project ? `project:${project.id}` : `chat:${found!.id}`;
    if (!reachesProject(grant, projectId)) return { target, inScope: false };
    const name = untrusted(reads.projects().find((p) => p.id === projectId)?.name ?? 'this project', NAME_MAX).text;
    if (!plastic().projectOf(projectId)) return { denial: 'invalid_request', message: `${name} is a git project, and this tool is for Plastic. Use ${inGit}.` };
    return { target, inScope: true, project: { id: projectId, name }, name: found ? untrusted(found.name, NAME_MAX).text : name };
  };

  /** A task tool that needs a branch: a task in pending changes mode is refused before any card. */
  const branchedTask = (ref: unknown, grant: Grant, tool: string, inGit: string): ReturnType<typeof place> => {
    const at = place(ref, grant, 'task', inGit);
    return 'denial' in at || !at.inScope || !plastic().pendingTask(String(ref)) ? at : pendingModeRefusal(at.name!, tool);
  };
  /** What a pending-mode check-in's card listed, by call: run checks in only while that is still what would go in. */
  const carded = new WeakMap<object, readonly string[]>();

  const where = z.string().max(300).describe('A project (its id or name), or a task (its id, from list_work).');
  const task = z.string().max(300).describe('The task: its id, from list_work.');
  const project = z.string().max(200).describe('The project: its id or name.');

  return [
    {
      name: 'plastic_status',
      description: 'A Plastic project’s main folder, or one of its tasks, asked of Plastic now. A project: the branch and changeset its main folder is on, whether newer changesets wait there (behind), the branch tasks start from, and the pending files. A task: its branch, the branch it merges into, its changesets ahead and behind, whether it is merged, and its pending files (not checked in). Files that came along from the main folder at its start and are still as they came are not its work: they are in cameAlong, not in pending, and they never stop a merge. A task in pending changes mode (pendingChanges: true, no branch): the branch it is on, its work that is pending in the main folder (inMainFolder), how many of its files are not there yet, and whether that work was checked in.',
      inputSchema: { where },
      resolve: (args, grant) => place(args.where, grant, 'either', 'worktree_info, or git_fetch for a project'),
      run: async (args) => data(await plastic().status(idOf(args.where))),
    },
    {
      name: 'plastic_changes',
      description: 'What a Plastic task changed: the changesets on its branch and its files, checked in and pending, with their state. With file: that file’s diff against the changeset the task began at. A secret file is refused.',
      inputSchema: { task, file: z.string().min(1).max(500).optional().describe('A path from the files list, for its diff.') },
      resolve: (args, grant) => (typeof args.file === 'string' && isSecretPath(args.file) ? { denial: 'capability_denied', message: 'That file holds secrets.' } : place(args.task, grant, 'task', 'worktree_changes')),
      run: async (args) => data(await plastic().changes(String(args.task), args.file as string | undefined)),
    },
    {
      name: 'plastic_changesets',
      description: 'A page of a Plastic project’s or task’s changesets, newest first: number, owner, date and comment. options.branch: a branch, "current" (the folder’s), "default" (the one tasks start from) or "all" (unset). options.before: the page before’s next.',
      inputSchema: { where, options: z.object({ branch: z.string().max(250).optional(), owner: z.string().max(200).optional(), before: z.string().max(20).optional(), limit: z.number().int().min(1).max(300).optional() }).strict().optional() },
      resolve: (args, grant) => place(args.where, grant, 'either', 'git_log'),
      run: async (args) => data(await plastic().changesets(idOf(args.where), (args.options ?? {}) as Parameters<PlasticPort['changesets']>[1])),
    },
    {
      name: 'plastic_changeset',
      description: 'One Plastic changeset: its owner, date and comment, and its files with their diffs. Binary files are named, not shown.',
      inputSchema: { where, changeset: z.number().int().min(0).max(9_999_999_999).describe('Its number, from plastic_changesets.') },
      resolve: (args, grant) => place(args.where, grant, 'either', 'git_commit_show'),
      run: async (args) => data(await plastic().changeset(idOf(args.where), args.changeset as number)),
    },
    {
      name: 'plastic_merge_preview',
      description: 'Before a merge of a Plastic task: the branch it merges into, its changesets and files, how many of its files are pending (they stay behind), and the files that would conflict. Nothing changes.',
      inputSchema: { task },
      resolve: (args, grant) => branchedTask(args.task, grant, 'plastic_merge_preview', 'git_merge_preview'),
      run: async (args) => data(await plastic().mergePreview(String(args.task))),
    },
    {
      name: 'plastic_checkin',
      description: 'Check in pending files of a Plastic project: only the paths you name (a folder: what is pending under it), from plastic_status. where: a task checks in on its own branch, a project in its main folder on the branch tasks start from. Other pending files stay as they are. A task in pending changes mode: leave paths out, and all of its work that is in the main folder is checked in from there, in one changeset, with nothing else that is pending there. A check-in reaches teammates, so a person is asked at every level, with the paths on the card. The result says what went in (checkedIn) and the changeset.',
      inputSchema: {
        where,
        paths: z.array(z.string().min(1).max(500)).min(1).max(MAIN_CHECKIN_MAX).optional().describe('Paths relative to the folder. Left out only for a task in pending changes mode.'),
        comment: z.string().max(2000).optional().describe('The changeset’s comment.'),
      },
      resolve: (args, grant) => {
        const named = args.paths as string[] | undefined;
        if (named?.some((p) => isSecretPath(p))) return { denial: 'capability_denied', message: 'That file holds secrets.' };
        const at = place(args.where, grant, 'either', 'worktree_commit');
        if ('denial' in at || !at.inScope) return at;
        const mode = at.target.startsWith('chat:') ? plastic().pendingTask(String(args.where)) : undefined;
        if (mode) {
          if (named) return { denial: 'invalid_request', message: `Task ${at.name} keeps its work as pending changes in the main folder, and all of it is checked in together. Call plastic_checkin with the task and no paths.` };
          if (!mode.paths.length) return { denial: 'invalid_request', message: `Nothing of task ${at.name} is in the main folder: its work goes there when its turn ends. plastic_status shows where it is.` };
          carded.set(args, mode.paths);
          const more = mode.paths.length - CARD_PATHS;
          return { ...at, askProject: true, wants: `check in the work of task ${at.name} (${mode.paths.length === 1 ? 'a file' : `${mode.paths.length} files`}) from ${at.project!.name}’s main folder, to the Plastic server`, detail: [...mode.paths.slice(0, CARD_PATHS).map((p) => untrusted(p, 500).text), ...(more > 0 ? [`and ${more} more`] : [])].join('\n') };
        }
        if (!named) return { denial: 'invalid_request', message: 'Name the paths to check in, from plastic_status.' };
        const paths = named;
        const folder = at.target.startsWith('project:') ? `${at.name}’s main folder` : `task ${at.name}`;
        return { ...at, askProject: true, wants: `check in ${paths.length === 1 ? 'a file' : `${paths.length} paths`} in ${folder}, to the Plastic server`, detail: paths.map((p) => untrusted(p, 500).text).join('\n') };
      },
      run: async (args) => {
        const done = await plastic().checkin(idOf(args.where), (args.paths as string[] | undefined) ?? carded.get(args) ?? [], args.comment as string | undefined);
        if (!done.checkedIn.length) throw new ToolRefusal('not_found', 'None of those paths is pending there, so nothing was checked in. plastic_status lists what is pending.');
        return done;
      },
    },
    {
      name: 'plastic_land',
      description: 'Land a Plastic task: check in everything pending in its folder, then merge its branch into the branch it began from, on the Plastic server. A task in pending changes mode has no branch: its work is put in the main folder as pending changes (Put in the Main Folder), with nothing checked in. A person is asked at every level. The result says landed with the number of changesets (pending: the number of files put in the main folder), or why not: conflict, with the files, or busy while the task\'s agent still works (nothing is checked in or merged, and no person is asked: wait, then call again). A conflict, or for a pending changes task the main folder\'s own edits in the same files, is solved by itself: Beluga merges the other side into the task, its agent solves what both changed, and the task lands when that turn ends; the result then says resolving.',
      inputSchema: { task },
      resolve: (args, grant) => {
        const at = place(args.task, grant, 'task', 'merge_worktree');
        if ('denial' in at || !at.inScope) return at;
        if (busyAt(reads, args.task)) return { ...at, settled: { landed: false, ...BUSY } };
        if (plastic().pendingTask(String(args.task))) return { ...at, askProject: true, wants: `put task ${at.name}'s work in the main folder of ${at.project!.name} as pending changes`, detail: `Task ${at.name} in ${at.project!.name}. Its work goes in the main folder as pending changes. Nothing is checked in.` };
        return { ...at, askProject: true, wants: `check in everything pending in task ${at.name} and merge it on the Plastic server`, detail: `Task ${at.name} in ${at.project!.name}. Everything pending in its folder is checked in, then its branch merges into the branch it began from.` };
      },
      run: async (args) => {
        if (busyAt(reads, args.task)) return { landed: false, ...BUSY };
        const { solving, ...done } = (await plastic().land(String(args.task))) as { readonly reason?: string; readonly solving?: boolean };
        // Pending changes mode: the main folder's own edits, or a folder behind its branch, went to the solve the same way (B2-148).
        if (done.reason !== 'conflict' && !solving) return done;
        // Beluga hands a first conflict to the task's agent itself (B2-131): another solve would only be refused for the files it marks.
        return solving
          ? { ...done, resolving: true, next: 'Nothing was merged yet. Beluga brought the other side into the task, with conflict markers in those files, and its agent solves them; the task lands when that turn ends. beluga_chat_wait on the task says how it ends.' }
          : { ...done, next: 'Nothing was merged. Its agent was already asked to solve a conflict here: send it what to do (beluga_chat_send), then plastic_land again.' };
      },
    },
    {
      name: 'plastic_update_main',
      description: 'Update a Plastic project’s main folder to the newest changeset of its branch, with your pending changes left in place. The result says updated, upToDate when there was nothing to bring, or why not: a file you changed also changed on the server (its name is in the message), so check it in or undo it first.',
      inputSchema: { project },
      resolve: (args, grant) => place(args.project, grant, 'project', 'git_update_main'),
      run: (args) => plastic().updateMain(idOf(args.project)),
    },
    {
      name: 'plastic_task_at',
      description: 'Make a task in a Plastic project at a changeset: a branch under that changeset’s branch, and a workspace of its own. No agent runs: send its first message with beluga_chat_send.',
      inputSchema: { project, changeset: z.number().int().min(0).max(9_999_999_999), name: z.string().min(1).max(60).optional() },
      resolve: (args, grant) => place(args.project, grant, 'project', 'git_worktree_at'),
      run: (args, grant) => plastic().taskAt(idOf(args.project), args.changeset as number, agent(grant), args.name as string | undefined),
      auditTarget: (result) => `chat:${(result as { id: string }).id}`,
    },
  ];
}
