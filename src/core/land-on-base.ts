import { shortBranch } from '../shared/branch-label.js';
import type { LandState } from './board/model.js';
import type { LandResult } from '../workspaces/land.js';
import type { Workspace } from '../workspaces/types.js';
import { titleOfBranch } from '../workspaces/pr.js';
import { PUT_IN_MAIN } from './branch-state.js';
import { type LogItem, type Store, isRunning, mergedText } from './store.js';

/**
 * Straight to main (WorkspaceRecord.landOnBase): when your agent's turn ends in such a worktree, its
 * work lands on its base in the main folder (workspaces/land.ts). It's the small-change path: a
 * worktree still keeps the agent off your main folder while it works, and you never handle a branch.
 */

const WS = 'ws:';
/** Only the newest cards are looked at: a turn that just ended is always among them. */
const RECENT = 200;

type AgentCard = Extract<LogItem, { type: 'agent' }>;

/**
 * Worktree conversations where a run of yours just finished well and nothing else runs or waits
 * there: its turn is over. A run that failed or was stopped lands nothing.
 */
export function turnsEnded(prev: readonly LogItem[], next: readonly LogItem[], selfId: string): string[] {
  if (prev === next || !selfId) return [];
  const before = new Map<string, AgentCard>();
  for (const l of prev.slice(-RECENT)) if (l.type === 'agent') before.set(l.id, l);
  const ended = new Set<string>();
  const busy = new Set<string>();
  for (const l of next.slice(-RECENT)) {
    if (l.type !== 'agent' || !l.channel?.startsWith(WS)) continue;
    if (isRunning(l.status)) busy.add(l.channel);
    const old = before.get(l.id);
    if (l.owner === selfId && l.status === 'done' && old && isRunning(old.status)) ended.add(l.channel);
  }
  return [...ended].filter((c) => !busy.has(c));
}

/** What landing says (a toast, and a line in the chat when it couldn't). */
export function landingWords(result: LandResult, into: string, pendingMode = false, plastic = false): { readonly text: string; readonly level: 'success' | 'warn' } | undefined {
  const some = (files: readonly string[]): string => files.slice(0, 3).join(', ') + (files.length > 3 ? '…' : '');
  // A Plastic task in pending changes mode (workspaces/plastic-pending.ts): nothing is committed or checked in.
  if (pendingMode || (result.ok && result.pending)) {
    const again = `then ${PUT_IN_MAIN} again.`;
    if (result.ok) return result.landed ? { text: `${result.landed} pending change${result.landed === 1 ? '' : 's'} in the main folder on ${shortBranch(into)} · not checked in`, level: 'success' } : undefined;
    if (result.reason === 'wrong_branch') return { text: `Not put in the main folder: it is on ${result.current}, and this task works on ${into}. Switch the main folder to ${into} in Plastic, ${again}`, level: 'warn' };
    if (result.reason === 'moved' && result.newer === 'task') return { text: `Not put in the main folder: it is behind ${into} in ${some(result.files)}. Update the main folder from Plastic, ${again}`, level: 'warn' };
    if (result.reason === 'moved') return { text: `Not put in the main folder: ${some(result.files)} changed on ${into} since this task’s folder was updated, and this task changed ${result.files.length === 1 ? 'it' : 'them'} too. Update the task’s folder in the Plastic client (it merges them), ${again}`, level: 'warn' };
    return { text: `Not put in the main folder: it has other changes in ${some(result.files)}. Check them in or undo them in Plastic, ${again}`, level: 'warn' };
  }
  // A Plastic task lands on the server: nothing is committed in the main folder, and nothing waits to be pushed.
  if (result.ok && plastic) return result.landed ? { text: `Checked in and merged into ${shortBranch(into)} on Plastic`, level: 'success' } : undefined;
  if (result.ok) return result.landed ? { text: `Committed to ${into} in the main folder · not pushed yet`, level: 'success' } : undefined;
  if (result.reason === 'moved') return undefined;
  if (result.reason === 'unsolved') return { text: `Not on ${into} yet: ${some(result.files)} still ${result.files.length === 1 ? 'has' : 'have'} conflict markers. It lands when they are solved and checked in.`, level: 'warn' };
  if (result.reason === 'turn') return { text: `Didn’t land on ${into}: ${result.holder} has the main folder now (turns). Land on ${into} again once it’s given back.`, level: 'warn' };
  if (result.reason === 'wrong_branch') return { text: `Didn’t land on ${into}: the main folder is on ${result.current}. Switch it to ${into}, then Land on ${into} again.`, level: 'warn' };
  if (result.reason === 'dirty') return { text: `Didn’t land on ${into}: you have your own changes in the main folder in ${some(result.files)}. Commit or stash them, then Land on ${into} again.`, level: 'warn' };
  return { text: `Didn’t land on ${into}: it changed since, in the same lines (${some(result.files)}).`, level: 'warn' };
}

/** What the agent is asked when its work conflicts with what landed on its base meanwhile (once in a row). */
export const rebasePrompt = (into: string, files: readonly string[]): string =>
  `Your work couldn't land on ${into}: ${into} changed since, in the same places (${files.join(', ')}). ` +
  `Rebase your work onto ${into} (\`git rebase ${into}\`), resolve each conflict keeping both changes' intent, finish the rebase, ` +
  `and end your turn: Beluga lands it on ${into} again then.`;

export interface LanderDeps {
  readonly store: Store;
  readonly find: (id: string) => Workspace | undefined;
  /** Commit what's left (as `message`) and land (WorkspaceManager.land). */
  readonly land: (id: string, message: string) => Promise<LandResult>;
  /** The branch it lands on (WorkspaceManager.mergeTarget; undefined: whatever main is on). */
  readonly target: (ws: Workspace) => string | undefined;
  /** It has an open pull request: then the PR is how it ships, and nothing lands by itself. */
  readonly hasPr: (id: string) => boolean;
  readonly toast: (text: string, level?: 'info' | 'success' | 'warn' | 'error') => void;
  readonly askClaude: (prompt: string, channel: string) => void;
  /** Its chat is loaded (so a line said there is kept with its history). */
  readonly ensureLoaded: (id: string) => void;
  /** It landed: the screens refresh (and listeners hear of it, like a merge). */
  readonly landed: (id: string) => void;
  /** A Plastic task's conflict: bring the branch it lands on into its folder and ask its agent to solve it (it lands again when that turn ends). */
  readonly solvePlastic?: (id: string) => Promise<unknown>;
  /** A turn of yours ended well in this worktree (whether or not anything lands). */
  readonly turnEnded?: (id: string) => void;
  /**
   * Its task still waits on a blocker or an open criterion (B2-156): why, and its turn's end lands
   * nothing (the board records it). Undefined: it lands. Only a turn's end asks: a person's land never does.
   */
  readonly held?: (id: string) => string | undefined;
  /** Commit what's left in its worktree (as `message`), as a land would, without landing it: held work stays committed. */
  readonly keep?: (id: string, message: string) => Promise<unknown>;
  /**
   * A git main folder has the owner's own changes in files it changes: its agent merges it in and
   * keeps them (WorkspaceController.askClaudeToMerge, as merge_worktree with force). → why it couldn't be asked.
   */
  readonly solveDirty?: (id: string, files: readonly string[]) => Promise<string | undefined>;
  /** How a land went, kept on its task (B2-160). */
  readonly went?: (id: string, land: LandState) => void;
}

export class Lander {
  private lastLog: readonly LogItem[];
  private readonly landing = new Set<string>();
  /** Worktrees whose conflict Beluga is handing to their agent: no turn is queued yet. */
  private readonly solving = new Set<string>();
  /** Worktrees whose agent was asked to rebase after a conflict: a second conflict in a row stops there. */
  private readonly askedToRebase = new Set<string>();
  /** Worktrees whose agent was asked to merge into a main folder with the owner's own changes: a second such refusal in a row stops there. */
  private readonly askedToMerge = new Set<string>();
  /** How many times in a row its agent was asked to solve a land (said in its task's land state; the limit is 1). */
  private readonly tries = new Map<string, number>();
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: LanderDeps) {
    this.lastLog = deps.store.getState().log;
    this.unsubscribe = deps.store.subscribe(() => this.onChange());
  }

  stop(): void {
    this.unsubscribe();
  }

  private onChange(): void {
    const state = this.deps.store.getState();
    const prev = this.lastLog;
    this.lastLog = state.log;
    // A chat's turn is a turn in each worktree it works in.
    const ended = turnsEnded(prev, state.log, state.selfId).flatMap((channel) => {
      const ws = this.deps.find(channel.slice(WS.length));
      return ws?.kind === 'chat' && ws.worktrees?.length ? ws.worktrees.map((id) => this.deps.find(id)).filter((w): w is Workspace => w?.chat === ws.id) : ws ? [ws] : [];
    });
    for (const ws of ended) {
      this.deps.turnEnded?.(ws.id);
      if (!(ws?.landOnBase || ws?.plasticTask?.pendingMode) || ws.kind !== 'worktree' || ws.archived || this.deps.hasPr(ws.id)) continue;
      const why = this.deps.held?.(ws.id);
      if (why) this.sayHeld(ws, why);
      else void this.land(ws.id);
    }
  }

  /** Its work stays committed in its worktree: a plain line in its chat says why, so the phone shows it too. */
  private sayHeld(ws: Workspace, why: string): void {
    const into = this.deps.target(ws) ?? 'main';
    // Pending changes mode has no branch to commit to: its work stays in its folder as it is.
    // A git worktree with no branch (B2-164) commits on its detached HEAD: the folder (and an archive's snapshot) keeps it.
    // A Plastic task with no branch (B2-171) is on the branch it lands on: a check-in would land it, so its work stays pending.
    if ((ws.branch || (ws.landOnBase && !ws.plasticTask)) && !ws.plasticTask?.pendingMode) void this.deps.keep?.(ws.id, titleOfBranch(ws.branch ?? ws.name)).catch(() => undefined);
    this.deps.ensureLoaded(ws.id);
    this.deps.store.dispatch({ type: 'system', channel: `${WS}${ws.id}`, text: `Not landed on ${into} yet: ${why}. Its work stays in this worktree and lands at the end of a turn once nothing is open.` });
  }

  /** Its work is going to the main folder now (from its turn's end; a pending changes task's copy), or its conflict is going to its agent: the chat isn't over yet (B2-129). */
  busy(id: string): boolean {
    return this.landing.has(id) || this.solving.has(id);
  }

  /**
   * Land it now (its turn just ended, or you asked). A conflict asks its agent to rebase, once in a row.
   * → how it went; undefined when it couldn't be tried (a toast says why).
   */
  async land(id: string): Promise<LandResult | undefined> {
    const ws = this.deps.find(id);
    if (!ws || (!ws.branch && !ws.landOnBase && !ws.plasticTask?.pendingMode) || this.landing.has(id)) return undefined;
    const into = this.deps.target(ws) ?? 'main';
    this.landing.add(id);
    try {
      const result = await this.deps.land(id, titleOfBranch(ws.branch ?? ws.name));
      // Said to the caller too: an agent that landed it must not start the same solve again (B2-131).
      return this.say(ws, result, into) && !result.ok && (result.reason === 'conflict' || result.reason === 'dirty' || result.reason === 'moved') ? { ...result, solving: true } : result;
    } catch (err) {
      const why = `Couldn’t land on ${into}: ${err instanceof Error ? err.message : String(err)}`;
      this.deps.toast(why, 'error');
      this.deps.went?.(id, { state: 'stopped', reason: 'error', why });
      return undefined;
    } finally {
      this.landing.delete(id);
    }
  }

  /** → whether a conflict went to the task's agent. */
  private say(ws: Workspace, result: LandResult, into: string): boolean {
    const channel = `${WS}${ws.id}`;
    const words = landingWords(result, into, Boolean(ws.plasticTask?.pendingMode), Boolean(ws.plasticTask));
    const tries = (): number => this.tries.get(ws.id) ?? 0;
    const ask = (): number => (this.tries.set(ws.id, tries() + 1), tries());
    const went = (land: LandState): void => this.deps.went?.(ws.id, { ...land, ...((land.state === 'solving' || land.state === 'stopped') && tries() ? { tries: tries() } : {}) });
    const files = result.ok ? [] : result.files;
    // Pending changes mode: in the main folder, not checked in, so nothing merged and the task isn't done.
    if (result.ok && result.pending) return (this.askedToRebase.delete(ws.id), this.tries.delete(ws.id), words && (this.deps.toast(words.text, words.level), went({ state: 'landed', why: words.text })), false);
    // Pending changes mode, its folder behind the branch in a file it changed: Beluga updates the folder and merges the file (its agent solves what both changed), then puts the work in the main folder. Once per landing, so a second refusal is said.
    // The main folder has the owner's own edits in a file it changed: Beluga merges them into the task's file the same way (B2-148).
    const solvable = !result.ok && ((result.reason === 'moved' && result.newer !== 'task') || result.reason === 'dirty');
    if (solvable && ws.plasticTask?.pendingMode && this.deps.solvePlastic && !this.askedToRebase.has(ws.id)) {
      this.askedToRebase.add(ws.id);
      this.solving.add(ws.id);
      ask();
      went({ state: 'solving', reason: result.reason, files });
      void this.deps.solvePlastic(ws.id).finally(() => this.solving.delete(ws.id));
      return true;
    }
    // A git main folder with the owner's own changes in its files: its agent merges it in there and keeps them, as merge_worktree with force does. Once in a row.
    if (!result.ok && result.reason === 'dirty' && !ws.plasticTask && this.deps.solveDirty && !this.askedToMerge.has(ws.id)) {
      this.askedToMerge.add(ws.id);
      this.solving.add(ws.id);
      ask();
      went({ state: 'solving', reason: 'dirty', files });
      void this.deps
        .solveDirty(ws.id, files)
        .then((why) => why && went({ state: 'stopped', reason: 'dirty', why, files }))
        .finally(() => this.solving.delete(ws.id));
      return true;
    }
    if (result.ok) {
      // Its agent merged it into the main folder itself (above): nothing is left to land, and that was its landing.
      const merged = result.landed > 0 || this.askedToMerge.has(ws.id);
      this.askedToRebase.delete(ws.id);
      this.askedToMerge.delete(ws.id);
      this.tries.delete(ws.id);
      if (!merged) return false;
      this.deps.ensureLoaded(ws.id);
      const mark = { into };
      this.deps.store.dispatch({ type: 'system', channel, text: mergedText(mark), merged: mark });
      this.deps.landed(ws.id);
      went({ state: 'landed', ...(words ? { why: words.text } : {}), ...(result.mainFolder ? { mainFolder: result.mainFolder } : {}) });
    }
    if (words) this.deps.toast(words.text, words.level);
    if (result.ok) return false;
    // Its agent is still solving the conflict (it asked you something): said, and nothing more to do until that turn ends.
    if (result.reason === 'unsolved') return (went({ state: 'solving', reason: 'unsolved', ...(words ? { why: words.text } : {}), files }), false);
    // A conflict is the agent's to solve, in its own worktree: it lands again when that turn ends.
    if (result.reason === 'conflict' && !this.askedToRebase.has(ws.id)) {
      this.askedToRebase.add(ws.id);
      ask();
      went({ state: 'solving', reason: 'conflict', files });
      // A Plastic task has no git to rebase with: Beluga brings the branch in, with conflict markers, and its agent solves them.
      if (ws.plasticTask && this.deps.solvePlastic) void this.deps.solvePlastic(ws.id);
      else this.deps.askClaude(rebasePrompt(into, result.files), channel);
      return true;
    }
    const text = words?.text ?? `Didn’t land on ${into}`;
    this.deps.ensureLoaded(ws.id);
    this.deps.store.dispatch({ type: 'system', channel, text, level: 'warn' });
    went({ state: 'stopped', reason: result.reason, why: text, files });
    return false;
  }
}
