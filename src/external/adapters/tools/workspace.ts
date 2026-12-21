import { z } from 'zod';
import { createMacToolDefs } from '../../../agent/mac-tools.js';
import { createPhoneToolDefs } from '../../../agent/phone-tools.js';
import type { MacTools, PhoneTools } from '../../../agent/types.js';
import { isSecretPath } from '../../../core/shares.js';
import { withFamily } from '../chat-family.js';
import { ToolRefusal } from '../../domain/decide.js';
import { STANDALONE_CHATS, reachesProject, type Grant } from '../../domain/grant.js';
import type { AgentId, ChatControl } from '../../ports/chat-control.js';
import type { ChatRead } from '../../ports/chat-read.js';
import type { TaskThen, WorkspacePort } from '../../ports/workspace.js';
import type { ExternalToolDef, Resolved } from '../mcp-tools.js';
import { type Run, adapt, call } from './adapt.js';
import { PICK_SHAPE, pickOf } from './control.js';
import { DATA_NOTICE, chatInScope, untrusted } from './read.js';
import { BUSY, busyAt, pendingModeRefusal, plasticTools } from './plastic.js';
import { THIS_COMPUTER } from '../../../shared/assistant.js';
import { MAIN_CHECKIN_MAX } from '../../../workspaces/plastic-tasks.js';
import { AUTONOMIES, TESTS_AT } from '../../../core/plans/model.js';
import type { AgentPlanOptions } from '../../../core/plans/work.js';
import { AgentRef } from '../../../protocol.js';

/**
 * An agent runs the worktree life cycle, and looks at this Mac and the phone. Starting work runs as
 * the agent: its worktree, its task's first message, and its plan's draft are its own.
 */

const MESSAGE_MAX = 16_000;
const NAME_MAX = 200;
const PHONE_ACTS = ['phone_tap', 'phone_swipe', 'phone_type', 'phone_key', 'phone_scroll', 'phone_open', 'phone_install', 'phone_setup_link', 'phone_shell', 'phone_logcat', 'phone_push', 'phone_pull', 'phone_macro_save', 'phone_macro_list', 'phone_macro_run', 'phone_macro_delete'] as const;

/** merge_worktree's answer, with the task's open blockers named when it has some (B2-156): a person may merge anyway. */
export function noteBlockers<T>(port: Pick<WorkspacePort, 'openBlockers'>, id: string, out: T): T | (T & { readonly openBlockers: readonly string[]; readonly blockersNote: string }) {
  const open = port.openBlockers?.(id) ?? [];
  if (!open.length || !out || typeof out !== 'object') return out;
  return { ...out, openBlockers: open, blockersNote: `Its task still waits on ${open.join(', ')}: ${open.length === 1 ? 'it is' : 'they are'} not Done. A merge you ask for is never held for them.` };
}

export function workspaceTools(reads: ChatRead, port: WorkspacePort, control: ChatControl): ExternalToolDef[] {
  const agent = (grant: Grant): AgentId => ({ id: grant.id, name: grant.name });
  const has = (grant: Grant, projectId: string): boolean => reachesProject(grant, projectId);
  const nothing: Resolved = { target: '', inScope: true };

  const projectOf = (name: unknown) => reads.projects().find((p) => p.id === name || p.name === name);
  const projectTarget = (name: unknown, grant: Grant): Resolved => {
    const project = projectOf(name);
    return project ? { target: `project:${project.id}`, inScope: has(grant, project.id) } : { denial: 'not_found', message: 'No such project. beluga_project_list lists the ones this agent reaches.' };
  };
  const worktreeTarget = (ref: unknown, grant: Grant, wants: 'open' | 'archived', merging = false): Resolved => {
    const found = port.worktree(String(ref));
    if (!found) return { denial: 'not_found', message: 'No such worktree.' };
    if (merging && found.kind !== 'worktree') return { denial: 'invalid_request', message: 'A chat has no branch to merge.' };
    if (found.archived !== (wants === 'archived')) return { denial: 'invalid_request', message: wants === 'archived' ? 'This worktree is not archived.' : 'This worktree is archived.' };
    const busy = reads.chats().find((c) => c.id === found.id)?.status === 'running';
    const projectName = reads.projects().find((p) => p.id === found.projectId)?.name ?? 'this project';
    // Standalone chats share one project id: an Always there would cover every one of them, so they ask once.
    const project = found.projectId === STANDALONE_CHATS ? {} : { project: { id: found.projectId, name: untrusted(projectName, NAME_MAX).text } };
    // The owner asked for an Always on a merge and an archive at every level (a remote agent still asks each time, as decide has it).
    const always = wants === 'open' && grant.route === 'local' ? { askProject: true } : {};
    const own: Resolved = { target: `chat:${found.id}`, inScope: has(grant, found.projectId), ...project, ...always, detail: `${found.kind === 'chat' ? 'Chat' : 'Worktree'} ${untrusted(found.name, NAME_MAX).text}${busy && !merging ? ': an agent works there now, and this stops it.' : '.'}` };
    if (merging) return own;
    const all = withFamily(own, port.family([found.id], wants === 'archived' ? 'restore' : 'archive'), grant);
    if (wants !== 'open' || 'denial' in all) return all;
    // The owner asked for an Always on an archive where an agent works too (B2-75). The card still says what it stops.
    const { mustAsk: _each, ...archive } = all;
    return archive;
  };

  /** A card can wait for minutes, and a chat can start a thread in another project meanwhile. */
  const stillIn = (now: Resolved): void => {
    if ('denial' in now) throw new ToolRefusal(now.denial, now.message);
    if (!now.inScope) throw new ToolRefusal('project_denied', 'This grant does not reach that project.');
  };

  const macDefs = createMacToolDefs({} as MacTools); // Only names and schemas: each call makes its own.
  const phoneDefs = createPhoneToolDefs({} as PhoneTools);
  const runMac: Run = (def, args) => call(createMacToolDefs(port.mac()), def.name, args);
  const runPhone: Run = (def, args) => {
    const phone = port.phone();
    if (!phone) throw new ToolRefusal('not_found', 'No phone is set up.');
    return call(createPhoneToolDefs(phone), def.name, args);
  };
  /** Acting follows the phone's own setting, as your own run does (agent-host.ts authorizeTool). A file of yours that goes to the phone is checked as any send. */
  const phoneAct = (args: Record<string, unknown>): Resolved => {
    const opened = phoneOn();
    if ('denial' in opened) return opened;
    if (typeof args.path === 'string' && isSecretPath(args.path)) return { denial: 'capability_denied', message: 'That file holds secrets.' };
    return { ...nothing, ...(port.phoneUse() === 'ask' ? { mustAsk: true, detail: 'Your phone is set to ask before each action.' } : {}) };
  };
  /** Off is your choice for agents: looking stops too. */
  const phoneOn = (): Resolved => (port.phoneOff() ? { denial: 'needs_person', message: 'The phone is off for agents. A person turns it on.' } : nothing);

  const PENDING_INPUT = z.boolean().optional().describe('Plastic projects only. true: pending changes mode, a task with no branch whose folder starts with what is pending in the main folder, and whose work goes in the main folder as pending changes when a turn ends, with nothing checked in. false: a branch of its own. Left out: the project\'s setting.');
  /** pendingChanges on a git project is refused, once the grant is known to reach it. */
  const plasticOnly = (at: Resolved, asked: unknown, projectId: string | undefined): Resolved =>
    asked === undefined || 'denial' in at || !at.inScope || (projectId && port.plastic.projectOf(projectId)) ? at : { denial: 'invalid_request', message: 'pendingChanges is for a Plastic project, and this is a git project. Leave it out.' };
  /** A started task that is in pending changes mode (asked for, or the project's setting) says so. */
  const saysPending = <T extends { readonly chatId: string }>(started: T): T & { readonly pendingChanges?: unknown } => {
    const mode = port.plastic.pendingTask(started.chatId);
    return mode ? { ...started, pendingChanges: { onBranch: mode.onBranch, checkedIn: false, note: 'This task has no branch. Its folder starts with what is pending in the main folder. Its work goes in the main folder as pending changes when a turn ends, and nothing is checked in. plastic_status with this chatId shows that work, and plastic_checkin with it and no paths checks it in.' } } : started;
  };

  return [
    {
      name: 'list_work',
      description: 'The projects this agent reaches, with their worktrees and chats: id, title, branch, status (idle, running or archived). scm says plastic for a Plastic project: its tasks are Plastic workspaces, and its tools start with plastic_. starting lists tasks start_task is still preparing (making the worktree, its agent not started yet) and tasks whose start failed, with why.',
      inputSchema: {},
      resolve: () => nothing,
      run: (_args, grant) => {
        const starts = port.starts();
        return {
          notice: DATA_NOTICE,
          projects: reads.projects().filter((p) => has(grant, p.id)).map((p) => {
            const starting = starts.filter((s) => s.projectId === p.id).map(({ projectId: _, ...s }) => s);
            return {
              id: p.id,
              name: p.name,
              ...(port.plastic.projectOf(p.id) ? { scm: 'plastic' } : {}),
              work: reads.chats().filter((c) => c.projectId === p.id && chatInScope(c, grant)).map((c) => ({ id: c.id, title: untrusted(c.title, NAME_MAX), status: c.status, ...(c.branch ? { branch: c.branch } : {}) })),
              ...(starting.length ? { starting } : {}),
            };
          }),
        };
      },
    },
    {
      name: 'start_worktree',
      description: 'Start a new worktree in a project, a branch and folder of its own, with an agent working on your message as this agent. In a Plastic project it is a task: its own Plastic branch and workspace, checked in each turn, and baseRef is a Plastic branch. With pendingChanges it has no branch: its work is put in the main folder as pending changes, the result says so (pendingChanges), and plastic_checkin checks it in. The result acknowledges the start: use beluga_chat_wait for how it ends.',
      inputSchema: {
        project: z.string().max(200),
        message: z.string().min(1).max(MESSAGE_MAX).describe('The first message: the task, complete and self-contained.'),
        name: z.string().min(1).max(60).optional().describe('A short branch-style name. Left out, the message names it.'),
        baseRef: z.string().max(200).optional(),
        pendingChanges: PENDING_INPUT,
        ...PICK_SHAPE,
      },
      resolve: (args, grant) => plasticOnly(projectTarget(args.project, grant), args.pendingChanges, projectOf(args.project)?.id),
      run: async (args, grant) =>
        saysPending(await control.launch({
          ...pickOf(args),
          by: agent(grant),
          projectId: projectOf(args.project)!.id,
          message: args.message as string,
          strategy: 'worktree',
          ...(args.name ? { name: args.name as string } : {}),
          ...(args.baseRef ? { baseRef: args.baseRef as string } : {}),
          ...(typeof args.pendingChanges === 'boolean' ? { pending: args.pendingChanges } : {}),
        })),
    },
    {
      name: 'start_task',
      description: 'Start a task from the board: a worktree of its own (in a Plastic project: its own Plastic branch and workspace, or with then: pending no branch and its work pending in the main folder), with an agent carrying it through as this agent. The result acknowledges the start (chatId, runId): use beluga_chat_wait for how it ends. While Beluga makes the worktree, task_get and list_work show the task preparing, and a second start_task for it is refused. A start that fails shows on the task with why, and nothing half-made is left. With wait: false (beluga_capabilities lists startAsync) it answers as soon as the start is accepted, with state preparing and no chatId: task_get shows its chat once its agent starts.',
      inputSchema: {
        key: z.string().min(2).max(40).describe('The task\'s key, like BOB-12.'),
        checkinPaths: z.array(z.string().min(1).max(500)).max(MAIN_CHECKIN_MAX).optional().describe('Plastic projects only: paths in the main folder (relative to it, like a board\'s card files) to check in first, only those, so the task\'s branch starts from them and the update after its merge doesn\'t stop on them. Other changes there stay as they are.'),
        localChanges: z.boolean().optional().describe('The task\'s folder starts with a workspace\'s local changes: what is not committed there (git), or what is pending there (Plastic). They arrive as local changes, never as a commit or a check-in, and the workspace they come from is not touched. The task commits or checks in only the ones its own work needs. The result lists them in carried.'),
        from: z.string().max(300).optional().describe('With localChanges: the workspace they come from, by its id from list_work. Left out: the project\'s main folder. In a Plastic project, another task\'s pending changes come along only while their files are the same where the new task starts (else: fork that task).'),
        then: z.enum(['branch', 'land', 'pending']).optional().describe('Where the task\'s work goes, as the new task form\'s Then. branch: a branch of its own, merged when its owner likes. land: Straight to main, its work lands on the branch it began from each time its agent finishes (a person is asked). pending: Plastic projects only, its folder starts with what is pending in the main folder (so never with localChanges), its work goes in the main folder as pending changes and nothing is checked in until its owner checks in. Left out: as the project is set.'),
        wait: z.boolean().optional().describe('false: answer as soon as the start is accepted, with state preparing, while Beluga makes the worktree (startAsync). Left out or true: answer once the worktree is made and its first message went in, with chatId and runId.'),
        ...PICK_SHAPE,
      },
      resolve: (args, grant) => {
        const task = port.task(String(args.key));
        if (!task) return { denial: 'not_found', message: 'No such task.' };
        // Said before any card: one worktree per task at a time.
        if (task.workingIn) return { denial: 'invalid_request', message: `${task.key} is already being worked on in chat ${task.workingIn}. Send there with beluga_chat_send, or archive_worktree it to start the task again.` };
        if (task.starting?.state === 'preparing') return { denial: 'invalid_request', message: `${task.key} is being started already: Beluga is making its worktree. task_get ${task.key} shows its chat once its agent starts.` };
        if (args.then === 'pending' && !port.plastic.projectOf(task.projectId)) return { denial: 'invalid_request', message: 'then: pending is for a Plastic project in pending changes mode. Leave it out on this project.' };
        if (args.then === 'pending' && args.localChanges) return { denial: 'invalid_request', message: 'A task that keeps its work as pending changes in the main folder starts with the main folder\'s pending changes already. Leave localChanges out.' };
        if (args.from !== undefined && !args.localChanges) return { denial: 'invalid_request', message: 'from names where local changes come from: set localChanges to true with it.' };
        if (args.from !== undefined && port.worktree(String(args.from))?.projectId !== task.projectId) return { denial: 'not_found', message: 'No such workspace in the task\'s project.' };
        const resolved = { target: `task:${task.key}`, inScope: has(grant, task.projectId) };
        const paths = (args.checkinPaths as string[] | undefined) ?? [];
        if (paths.length && !port.plastic.projectOf(task.projectId)) return { denial: 'invalid_request', message: 'checkinPaths is for a Plastic project, and this is a git project. Leave it out: commit those files in the main folder first, or carry them uncommitted with localChanges.' };
        // As plastic_checkin: a secret file never goes to the server, even after an Always.
        if (paths.some((p) => isSecretPath(p))) return { denial: 'capability_denied', message: 'That file holds secrets.' };
        // Straight to main merges without a merge_worktree call: a person is asked here, as a merge asks.
        if (args.then === 'land' && !paths.length) {
          const name = untrusted(reads.projects().find((p) => p.id === task.projectId)?.name ?? 'this project', NAME_MAX).text;
          return { ...resolved, askProject: true, project: { id: task.projectId, name }, wants: `start ${task.key} straight to main in ${name}: its work lands on the branch it began from each time its agent finishes`, detail: 'No pull request and no merge step: each turn that changes files lands them.' };
        }
        if (!paths.length) return resolved;
        // Checking in main-folder files reaches teammates, as pushing main does: a card, with an Always for the project.
        const projectName = untrusted(reads.projects().find((p) => p.id === task.projectId)?.name ?? 'this project', NAME_MAX).text;
        return { ...resolved, askProject: true, alwaysAs: 'checkin', project: { id: task.projectId, name: projectName }, wants: `check in ${paths.length === 1 ? 'a file' : `${paths.length} files`} in ${projectName}’s main folder, then start ${task.key}${args.then === 'land' ? ' straight to main' : ''}`, detail: paths.map((p) => untrusted(p, 500).text).join('\n') };
      },
      run: async (args, grant) => {
        const by = agent(grant);
        const pick = pickOf(args);
        // Before the worktree is made, on the agent the task names: a wrong model leaves nothing behind.
        const task = port.task(String(args.key));
        if (Object.keys(pick).length) await control.checkPick(pick, task?.runtime, { project: task?.projectId });
        const key = task?.key ?? String(args.key);
        // The task shows preparing while the worktree is made and its first message goes (B2-155). With
        // wait: false it answers once the start is accepted, and the rest goes on in the background; left
        // out, it answers after, as before. Past the agent's cap of runs at once, no worktree is made: its
        // place is held until the run is in.
        const waits = args.wait !== false;
        return new Promise((answer, refuse) => {
          let answered = false;
          const reply = (value: unknown): void => {
            answered = true;
            answer(value);
          };
          const start = async (): Promise<void> => {
            const { ready, checkedIn, carried } = await port.startTask(String(args.key), by, args.checkinPaths as string[] | undefined, args.localChanges ? { ...(args.from !== undefined ? { from: String(args.from) } : {}) } : undefined, args.then as TaskThen | undefined);
            const said = { ...(checkedIn ? { checkedIn } : {}), ...(carried ? { carried } : {}) };
            if (!waits) reply({ key, state: 'preparing', ...said, note: `task_get ${key} or list_work shows it preparing, then its chat (Worktree) once its agent starts, or why it failed.` });
            let chatId: string | undefined;
            try {
              const made = await ready;
              chatId = made.chatId;
              const sent = await control.send({ ...pick, by, chatId, message: made.message, mode: 'auto', ...(control.withRoom ? { held: true } : {}) });
              await port.startSettled(key);
              if (waits) reply(saysPending({ chatId, ...said, ...sent }));
            } catch (err) {
              chatId ??= (err as { chatId?: string }).chatId;
              await port.startSettled(key, { why: err instanceof Error ? err.message : String(err), ...(chatId ? { chatId } : {}) });
              if (waits) throw err;
            }
          };
          (control.withRoom ? control.withRoom(by, start) : start()).catch((err: unknown) => (answered ? undefined : refuse(err)));
        });
      },
    },
    {
      name: 'start_plan',
      description: 'Start a plan in a project: a draft and a conversation of its own, with the New Plan sheet\'s picks. Without plan: true no agent runs, and you write its milestones and tasks with plan_write. With plan: true the goal goes to its conversation as your message, and the planner cuts it (follow it with beluga_chat_wait on chatId). Approve it with plans_approve: a person is asked. Full Autopilot stays a person\'s.',
      inputSchema: {
        project: z.string().max(200),
        goal: z.string().min(1).max(8000),
        autonomy: z.enum(AUTONOMIES).optional().describe('How far it runs on its own: step, gated or autopilot. Left out: the default.'),
        testsAt: z.enum(TESTS_AT).optional().describe('When the long test suites run: at each milestone, or only at the end.'),
        agent: AgentRef.optional().describe('Who builds it (runtime and label, from beluga_capabilities). Left out: the default agent.'),
        planner: AgentRef.optional().describe('Who plans it, when not the builder.'),
        checker: AgentRef.optional().describe('Who checks its milestones, when not the builder.'),
        plan: z.boolean().optional().describe('true: the planner cuts the plan from the goal now.'),
      },
      resolve: (args, grant) => projectTarget(args.project, grant),
      run: async (args, grant) => {
        const by = agent(grant);
        // Before the plan is made: an agent that cannot run here leaves no plan behind.
        for (const pick of [args.agent, args.planner, args.checker] as Array<{ runtime?: string } | undefined>) if (pick?.runtime) await control.checkReady?.(pick.runtime);
        // createForAgent takes only the sheet's picks from these.
        const made = await port.startPlan(projectOf(args.project)!.id, args.goal as string, by, args as AgentPlanOptions);
        if (!args.plan) return { plan: made.id };
        return { plan: made.id, chatId: made.chatId, ...(await control.send({ by, chatId: made.chatId, message: args.goal as string, mode: 'auto' })) };
      },
    },
    {
      name: 'archive_worktree',
      description: 'Archive a worktree or a chat: its conversation, its work not yet committed (in a git project) and a branch with work on it are kept, and restore_worktree brings it back. A branch with nothing on it (no commit or changeset of its own, nothing uncommitted, no pull request) is removed, in git and on the Plastic server, and restore_worktree makes it again where it started. A main folder is never archived. A person is asked, once per project if they choose Always (an agent on this computer, at every level). The threads that it started are archived and restored with it, and one at work stops. An agent working there stops.',
      inputSchema: { worktree: z.string().max(300).describe('Its id, from list_work.') },
      resolve: (args, grant) => worktreeTarget(args.worktree, grant, 'open'),
      run: async (args, grant) => {
        stillIn(worktreeTarget(args.worktree, grant, 'open'));
        if (!(await port.archive(String(args.worktree)))) throw new Error('Beluga could not archive it. It stays as it was.');
        return { archived: true };
      },
    },
    {
      name: 'restore_worktree',
      description: 'Bring back an archived worktree or chat, with its branch and conversation, and the threads that were archived with it. A branch the archive removed because nothing was on it is made again where it started, under its name, or with -2 at the end when the name was taken.',
      inputSchema: { worktree: z.string().max(300).describe('Its id, from list_work.') },
      resolve: (args, grant) => worktreeTarget(args.worktree, grant, 'archived'),
      run: async (args, grant) => {
        stillIn(worktreeTarget(args.worktree, grant, 'archived'));
        if (!(await port.restore(String(args.worktree)))) throw new Error('Beluga could not restore it.');
        return { restored: true };
      },
    },
    {
      name: 'merge_worktree',
      description: 'Merge a worktree\'s branch into its project\'s main folder. Never while its agent works: with a turn queued or running there, a card or a question waiting, or a thread under it at work, the result is merged: false with reason busy, nothing is merged and no person is asked. That is not a failure: wait (beluga_chat_wait) and call again. A Plastic task merges on the Plastic server, into the branch it began from. With pending files it is refused, unless handleConflicts or force is set: then they are checked in first, as plastic_land does. A task in pending changes mode has no branch: it is refused, unless handleConflicts or force is set, and then its work goes in the main folder as pending changes (as plastic_land), the main folder\'s own edits in the same files merged in and solved by its agent; the result then says pending. A person is asked, once per project if they choose Always (an agent on this computer, at every level). The result says merged, or why not: busy, dirty, conflict or wrong_branch. With handleConflicts, a conflict goes to the worktree\'s agent: it resolves it in its chat, asking the other task\'s agent where it can, and the merge follows; the result then says resolving, and beluga_chat_wait says how it ends. With force (off unless set), it always ends up in the main folder: a conflict of any size, and a git main folder with uncommitted changes (dirty), go to that agent the same way, and it keeps those changes. On Plastic, mainFolder says what the main folder did after the merge: updated, up_to_date, skipped or failed, with a message. It follows only when it was on that branch\'s newest changeset before the merge; on an older one it stays there. When files changed there also changed in the merge it stays too, and with force an agent updates it around those changes in a chat of its own: the result then says resolving, with that chat in note. When its task still waits on open blockers, the result names them (openBlockers, blockersNote); they never stop a merge you ask for. A task that lands on its own (Straight to main) waits for them by itself.',
      inputSchema: {
        worktree: z.string().max(300).describe('Its id, from list_work.'),
        handleConflicts: z.boolean().optional().describe('On a conflict, ask the worktree\'s agent to resolve it and finish the merge, instead of only reporting it.'),
        force: z.boolean().optional().describe('Merge now, without asking again: also while its agent works, with its uncommitted changes committed first, with uncommitted changes in the main folder (git still stops if the merge would overwrite one), and with handleConflicts on. A main folder on another branch still stops it. A Plastic task\'s pending files are checked in first. On Plastic, a main folder that cannot follow the merge for its own changed files is updated by an agent, which keeps them.'),
      },
      resolve: (args, grant) => {
        const at = worktreeTarget(args.worktree, grant, 'open', true);
        if ('denial' in at || !at.inScope) return at;
        // No branch to merge: said before the card. Asked to handle conflicts (or forced), it is Put in the Main Folder instead, as plastic_land (B2-148).
        if (port.plastic.pendingTask(String(args.worktree))) {
          if (!args.handleConflicts && !args.force) return pendingModeRefusal(untrusted(port.worktree(String(args.worktree))?.name ?? '', NAME_MAX).text, 'merge_worktree');
          if (busyAt(reads, args.worktree) && !args.force) return { ...at, settled: { merged: false, ...BUSY } };
          return { ...at, detail: `${at.detail} It has no branch: its work goes in the main folder as pending changes, nothing checked in. Your own edits there in the same files are merged in, and its agent solves what both changed.` };
        }
        // A Plastic task's pending files are checked in first with either (B2-147): the card says so.
        const checksIn = (args.handleConflicts || args.force) && port.plastic.projectOf(String(args.worktree)) ? ' What is pending in it is checked in on its branch first.' : '';
        if (args.force) return { ...at, detail: `${at.detail} Forced: it merges even while its agent works, commits what is left uncommitted first, and on a conflict its agent resolves it and the merge follows.${checksIn}` };
        // Said before the card: a caller that tries again each minute shows you none.
        if (busyAt(reads, args.worktree)) return { ...at, settled: { merged: false, ...BUSY } };
        return { ...at, ...(args.handleConflicts ? { detail: `${at.detail} On a conflict, its agent resolves it and the merge follows.${checksIn}` } : {}) };
      },
      // A person's merge is never held (B2-156): its answer only notes the task's open blockers.
      run: async (args) => noteBlockers(port, String(args.worktree), await (async () => {
        const force = args.force === true;
        // Again, now: a card can wait for minutes, and the agent may have gone on since the caller looked.
        if (!force && busyAt(reads, args.worktree)) return { merged: false, ...BUSY };
        // A Plastic task with pending files: said here, with the tools that check them in (the app says it in a toast).
        type Landed = { readonly landed: boolean; readonly reason?: string; readonly files?: readonly string[] | number; readonly solving?: boolean };
        // A pending changes task (resolve let it through only with handleConflicts or force): Put in the Main Folder (B2-148).
        if (port.plastic.pendingTask(String(args.worktree))) {
          const done = (await port.plastic.land(String(args.worktree))) as Landed;
          if (done.landed) return { merged: true, pending: true, files: done.files };
          return { merged: false, pending: true, reason: done.reason, files: done.files ?? [], ...(done.solving ? { resolving: true, note: 'Beluga merged the other side into the task. Its agent solves what both changed in its chat, and its work goes in the main folder when it finishes. Use beluga_chat_wait on it for how it ends.' } : {}) };
        }
        if (port.plastic.projectOf(String(args.worktree))) {
          const { pendingCount } = (await port.plastic.status(String(args.worktree))) as { pendingCount: number };
          // Asked to handle conflicts (or forced): its pending files are checked in, it merges, and a conflict goes to its agent, as plastic_land does (B2-147).
          if (pendingCount && (force || args.handleConflicts === true)) {
            const done = (await port.plastic.land(String(args.worktree))) as Landed;
            if (done.landed) return { merged: true };
            return { merged: false, reason: done.reason, files: done.files ?? [], ...(done.solving ? { resolving: true, note: 'Its pending files are checked in. Its agent resolves the conflicts in its chat, and the merge follows when it finishes. Use beluga_chat_wait on it for how it ends.' } : {}) };
          }
          if (pendingCount) throw new ToolRefusal('invalid_request', `This task has ${pendingCount === 1 ? 'a pending file' : `${pendingCount} pending files`}, not checked in. Use plastic_checkin for them, or plastic_land to check in everything and merge.`);
        }
        const result = await port.merge(String(args.worktree), force || args.handleConflicts === true, force).catch((err: unknown) => {
          // The app's words say what is wrong; an agent also needs the tool that fixes it (B2-131).
          const why = err instanceof Error ? err.message : String(err);
          throw /uncommitted changes/.test(why) ? new ToolRefusal('invalid_request', `${why} worktree_commit commits them, or merge_worktree with force: true commits them and merges.`) : err;
        });
        if (!result) throw new Error('Beluga could not merge it.');
        return result;
      })()),
    },
    ...plasticTools(reads, port),
    ...adapt(macDefs, runMac, [
      { name: 'screenshot', resolve: () => ({ ...nothing, detail: `It can show other apps on ${THIS_COMPUTER}.` }) },
      { name: 'device_info', resolve: () => nothing },
    ]),
    ...adapt(phoneDefs, runPhone, [
      { name: 'phone_status', resolve: () => nothing },
      { name: 'phone_screenshot', resolve: phoneOn },
      { name: 'phone_screen', resolve: phoneOn },
      { name: 'phone_apps', resolve: phoneOn },
      { name: 'phone_info', resolve: phoneOn },
      { name: 'phone_notifications', resolve: phoneOn },
      ...PHONE_ACTS.map((name) => ({ name, resolve: phoneAct })),
    ]),
  ];
}
