import { assistantOf } from '../../core/assistant/registry.js';
import { ASSISTANT_TITLE } from '../../shared/assistant.js';
import { boardOf } from '../../core/board/registry.js';
import { startPrompt } from '../../core/board/work.js';
import { issueForWorkspace, openBlockers, worktreeDoing } from '../../core/board/model.js';
import { plansOf } from '../../core/plans/registry.js';
import type { Session } from '../../core/session.js';
import { companionOf } from '../../companion/registry.js';
import { familyReads } from './chat-family.js';
import type { WorkspacePort } from '../ports/workspace.js';
import { sessionPlastic } from './session-plastic.js';
import { isSecretPath } from '../../core/shares.js';
import { pendingFiles } from '../../workspaces/plastic-tasks.js';
import { ToolRefusal } from '../domain/decide.js';

/** The workspace port over a daemon's session. */
export function sessionWorkspace(session: Session): WorkspacePort {
  const board = () => boardOf(session) ?? missing('The task board');
  const controller = () => session.workspaces ?? missing('Worktrees');
  const find = (id: string) => session.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

  return {
    family: familyReads(() => session.store.getState()).family,
    worktree: (ref) => {
      const found = find(ref);
      return (found?.kind === 'worktree' || found?.kind === 'chat') && !found.pending ? { id: found.id, projectId: found.projectId, name: found.name, archived: Boolean(found.archived), kind: found.kind } : undefined;
    },
    task: (key) => {
      const issue = board().board.get(key);
      if (!issue || issue.private) return undefined;
      const workingIn = worktreeDoing(issue, (id) => { const w = session.workspaces?.manager.find(id); return !!w && !w.archived; });
      return { key: issue.key, projectId: issue.projectId, ...(issue.agent ? { runtime: issue.agent.runtime } : {}), ...(workingIn ? { workingIn } : {}), ...(issue.starting ? { starting: { state: issue.starting.state, ...(issue.starting.why ? { why: issue.starting.why } : {}) } } : {}) };
    },
    startTask: async (key, by, checkinPaths, localChanges, then) => {
      const work = board();
      const issue = work.board.need(key);
      if (then === 'pending' && !session.store.getState().projects.find((p) => p.id === issue.projectId)?.plastic?.native) throw new Error('Pending changes is for a Plastic project: a git task takes branch or land.');
      // As the new task form's Then: a pick decides the task's own mode, whatever the project's default is.
      const pending = then === undefined ? undefined : then === 'pending';
      // Held first, so a second start meanwhile is refused (B2-155); a refusal below lets it go again.
      work.board.startPreparing(key);
      const release = (err: unknown): never => {
        work.board.startSettled(key);
        throw err;
      };
      // A folder in checkinPaths takes what is pending under it: a secret file there is refused, as a named one is.
      const project = session.store.getState().projects.find((p) => p.id === issue.projectId);
      if (checkinPaths?.length && project?.plastic?.native) {
        const named = checkinPaths.map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').toLowerCase());
        const under = (file: string): boolean => named.some((rel) => file.toLowerCase() === rel || file.toLowerCase().startsWith(`${rel}/`));
        const secret = (await pendingFiles(controller().manager.cm, project.root).catch(release)).find((f) => isSecretPath(f.path) && (under(f.path) || (f.from !== undefined && under(f.from))));
        if (secret) release(new ToolRefusal('capability_denied', `${secret.path} holds secrets and is pending there: name the other files instead.`));
      }
      // Read first: a source it can't read, too much, or changes that don't apply refuse before anything is made or checked in.
      let carry = localChanges ? await controller().manager.prepareCarry(issue.projectId, localChanges.from, pending).catch(release) : undefined;
      const made = checkinPaths?.length ? await controller().mainSync.checkinMain(issue.projectId, checkinPaths, `Before ${issue.key}: ${checkinPaths.join(', ')}`.slice(0, 2000)).catch(async (err: unknown) => (await carry?.drop(), release(err))) : undefined;
      // Read again after the check-in: what went in is on the task's branch, not something that comes along.
      if (carry && made?.checkedIn.length) carry = await controller().manager.prepareCarry(issue.projectId, localChanges!.from, pending).catch(release);
      const ready = (async () => {
        const chatId = await work.start(key, { quiet: true, preparing: true, by: work.agentActor(by), ...(pending !== undefined ? { pending } : {}), ...(then === 'land' ? { land: true } : {}) }).catch(async (err: unknown) => {
          await carry?.drop();
          throw err;
        });
        const ctl = controller();
        ctl.manager.setStartedBy(chatId, by);
        try {
          if (carry) await carry.lay(chatId);
          await ctl.refresh();
        } catch (err) {
          throw Object.assign(err instanceof Error ? err : new Error(String(err)), { chatId });
        }
        return { chatId, message: startPrompt(work.board.need(key)) };
      })();
      const carried = carry ? { carried: { from: carry.from, count: carry.paths.length, paths: carry.paths.slice(0, 200), ...(carry.skipped.length ? { skipped: carry.skipped.slice(0, 50) } : {}) } } : {};
      return { ready, ...carried, ...(made ? { checkedIn: { paths: made.checkedIn, ...(made.changeset !== undefined ? { changeset: made.changeset } : {}) } } : {}) };
    },
    starts: () => (boardOf(session)?.board.state().issues ?? []).flatMap((i) => (i.starting && !i.private ? [{ key: i.key, projectId: i.projectId, state: i.starting.state, ...(i.starting.why ? { why: i.starting.why } : {}) }] : [])),
    startSettled: async (key, failed) => {
      // Nothing half-made stays: archiving keeps a branch only when work is on it, and removes it otherwise.
      if (failed?.chatId) await controller().archive(failed.chatId, false, { quiet: true }).catch(() => false);
      board().board.startSettled(key, failed?.why);
    },
    startPlan: async (projectId, goal, by, options) => {
      const plan = await (plansOf(session) ?? missing('Plans')).createForAgent(projectId, goal, by, options);
      await controller().refresh();
      return { id: plan.id, chatId: plan.home.slice('ws:'.length) };
    },
    archive: (id) => controller().archive(id, false, { quiet: true }),
    restore: async (id) => {
      // Why it couldn't goes to the agent as it goes to the toast (a starting changeset that is gone, B2-58).
      let why: string | undefined;
      await controller().restore(id, (w) => (why = w));
      if (why) throw new Error(why);
      return !find(id)?.archived;
    },
    merge: async (id, handleConflicts, force) => {
      // Why it couldn't be tried goes to the agent as it goes to the toast (B2-74): uncommitted work in the worktree, git's own refusal.
      let failed: string | undefined;
      const result = await controller().merge(id, { force, failed: (w) => (failed = w) });
      if (failed) throw new Error(failed);
      if (!result) return undefined;
      if (result.ok) {
        if (!result.mainFolder) return { merged: true };
        const { kind, message, clash } = result.mainFolder;
        // force (B2-76): a Plastic main folder that couldn't follow for your own changes there goes to an agent, which updates around them and keeps them.
        const project = force && clash ? controller().manager.find(id)?.projectId : undefined;
        const chat = project ? await controller().mainSync.askClaude(project, message) : undefined;
        return { merged: true, mainFolder: { kind, message }, ...(chat ? { resolving: true, note: `An agent updates the main folder in its own chat (${chat}), keeping your changes there. Use beluga_chat_wait on it for how it ends.` } : {}) };
      }
      const out = { merged: false as const, reason: result.reason, files: result.files };
      // force (B2-71): your uncommitted files the merge would overwrite go to the agent too, which sets them aside and back (git only: a Plastic task merges on the server).
      const dirty = force && result.reason === 'dirty' && !controller().manager.find(id)?.plasticTask;
      if (!(result.reason === 'conflict' && (handleConflicts || force)) && !dirty) return out;
      const why = await controller().askClaudeToMerge(id, dirty ? [] : result.files, dirty ? result.files : undefined);
      return why ? { ...out, resolving: false, note: why } : { ...out, resolving: true, note: dirty ? 'Its agent merges it into the main folder in its chat, keeping your uncommitted changes there. Use beluga_chat_wait on it for how it ends.' : 'Its agent resolves the conflicts in its chat, and the merge follows when it finishes. Use beluga_chat_wait on it for how it ends.' };
    },
    openBlockers: (id) => {
      const state = boardOf(session)?.board.state();
      const task = state && issueForWorkspace(state, id);
      return task ? openBlockers(state, task).filter((b) => !b.private).map((b) => b.key) : [];
    },
    plastic: sessionPlastic(session),
    mac: () => (assistantOf(session) ?? missing(ASSISTANT_TITLE)).tools(),
    phone: () => companionOf(session)?.control.toolsFor()?.tools,
    phoneOff: () => (companionOf(session)?.control.useLevel() ?? 'off') === 'off',
    phoneUse: () => companionOf(session)?.control.useLevel() ?? 'off',
  };
}

function missing(what: string): never {
  throw new Error(`${what} need the Beluga app (its daemon).`);
}
