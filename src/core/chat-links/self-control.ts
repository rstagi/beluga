import type { ChatTools } from '../../agent/types.js';
import { parseChatRef } from '../../shared/chat-ref.js';
import type { KeptMergeResult } from '../../workspaces/merge-keep.js';
import type { Workspace } from '../../workspaces/types.js';
import type { DomainState } from '../store.js';
import { resolveChat } from './resolve.js';
import { refOf } from './transcript.js';

/**
 * Beluga controls itself: what a person does in the app that your own agent does too, from its chat
 * tools (agent/chat-tools.ts). Merge a worktree into its main folder, and turn Full Autopilot on or
 * off. The host gives these only to runs you asked for: never a friend's, a guest's, an external
 * agent's or a sentinel run's (core/agent-host.ts).
 */

const WS = 'ws:';

export interface SelfControlDeps {
  readonly state: () => DomainState;
  readonly selfId: () => string;
  /** The workspace controller's merge: undefined when it couldn't be tried, and `failed` says why. */
  readonly merge: (id: string, opts: { readonly push?: boolean; readonly failed: (why: string) => void }) => Promise<KeptMergeResult | undefined>;
  readonly setAutopilot: (channel: string, on: boolean) => void;
}

export type SelfControl = Required<Pick<ChatTools, 'merge' | 'autopilot'>>;

/** The tools of one run in `here` (its own channel: the default target of each). */
export function selfControlFor(here: string, deps: SelfControlDeps): SelfControl {
  return {
    merge: (ref, opts) => mergeWorktree(deps, here, ref, opts),
    autopilot: (on, ref) => {
      const channel = chatChannel(deps, here, ref);
      deps.setAutopilot(channel, on);
      return on ? `Full Autopilot is on in ${channel === here ? 'this chat' : 'that chat'}: a stand-in agent answers what its agent asks.` : `Full Autopilot is off in ${channel === here ? 'this chat' : 'that chat'}: what its agent asks waits for the user again.`;
    },
  };
}

async function mergeWorktree(deps: SelfControlDeps, here: string, ref: string | undefined, opts: { readonly push?: boolean }): Promise<string> {
  const ws = ownWorktree(deps, here, ref);
  let why: string | undefined;
  const result = await deps.merge(ws.id, { ...(opts.push ? { push: true } : {}), failed: (w) => (why = w) });
  if (!result) throw new Error(`Not merged: ${why ?? 'Beluga could not try it.'}`);
  if (result.ok) return `Merged ${ws.branch ?? ws.name} into its main folder${opts.push ? ', and main is being pushed to its remote' : ''}.${result.mainFolder ? ` ${result.mainFolder.message}` : ''}`;
  const files = result.files.slice(0, 20).join(', ');
  if (result.reason === 'conflict') throw new Error(`Not merged: it conflicts with main in ${files}. Nothing changed. Bring main into the worktree and solve them there, then merge again.`);
  if (result.reason === 'wrong_branch') throw new Error(`Not merged: the main folder is on ${result.current}, not ${result.expected}.`);
  throw new Error(`Not merged: ${result.message ?? `the main folder's own changes are in the way (${files}).`}`);
}

/** A worktree of yours: the one `ref` names (a chat ref or link, an id, a unique name), else this run's. */
function ownWorktree(deps: SelfControlDeps, here: string, ref: string | undefined): Workspace {
  const state = deps.state();
  const all = state.projects.flatMap((p) => p.workspaces);
  const id = ref ? workspaceIdOf(deps, state, all, ref) : here.startsWith(WS) ? here.slice(WS.length) : undefined;
  const ws = id ? all.find((w) => w.id === id) : undefined;
  if (!ws) throw new Error(ref ? `There is no worktree of yours called "${ref}". list_chats finds them.` : 'This chat is not a worktree. Say which worktree to merge (ref).');
  // A chat that works in worktrees (work_in_project): its only open one, or say which.
  if (!ref && ws.kind === 'chat' && ws.worktrees?.length) {
    const open = ws.worktrees.map((id) => all.find((w) => w.id === id)).filter((w): w is Workspace => Boolean(w && w.kind === 'worktree' && !w.archived));
    if (open.length === 1) return open[0]!;
    if (open.length > 1) throw new Error(`This chat works in ${open.length} worktrees: ${open.map((w) => `"${w.name}"`).join(', ')}. Say which to merge (ref).`);
  }
  if (ws.kind !== 'worktree') throw new Error(`"${ws.name}" is not a worktree, so there is nothing to merge.`);
  if (ws.archived) throw new Error(`"${ws.name}" is archived. Restore it first.`);
  return ws;
}

function workspaceIdOf(deps: SelfControlDeps, state: DomainState, all: readonly Workspace[], ref: string): string | undefined {
  const parsed = parseChatRef(refOf(ref));
  if (parsed) {
    const chat = parsed.owner === deps.selfId() ? resolveChat(state, parsed) : undefined;
    return chat?.ownership === 'own' && chat.view?.kind === 'workspace' ? chat.view.id : undefined;
  }
  const bare = ref.trim().replace(/^(worktree:|ws:)/, '');
  const named = all.filter((w) => w.kind === 'worktree' && !w.archived && w.name.toLowerCase() === bare.toLowerCase());
  return all.find((w) => w.id === bare)?.id ?? (named.length === 1 ? named[0]!.id : undefined);
}

/** A chat of yours, by ref (none: this run's own), as the channel Full Autopilot is set on. */
function chatChannel(deps: SelfControlDeps, here: string, ref: string | undefined): string {
  if (!ref) return here;
  const parsed = parseChatRef(refOf(ref));
  const chat = parsed && parsed.owner === deps.selfId() ? resolveChat(deps.state(), parsed) : undefined;
  if (!parsed || chat?.ownership !== 'own' || chat.state === 'removed') throw new Error(`There is no chat of yours with the ref "${ref}". list_chats finds them.`);
  if (chat.view?.kind === 'project') throw new Error('That is a main folder, not a chat.');
  return chat.view?.kind === 'workspace' ? `${WS}${chat.view.id}` : parsed.channel;
}
