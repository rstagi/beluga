import os from 'node:os';
import type { AgentRef } from '../protocol.js';
import { buildGraphAppend } from './graph-prompt.js';
import { type ShellSetup, buildAskOnlyAppend, buildChatSendAppend, buildChatVarsAppend, buildCommitAppend, buildKeepAppend, buildLeanSystemAppend, buildScratchAppend, buildShellAppend, buildShippedAppend, buildSystemAppend, buildThreadsAppend, loginShellSetup } from './prompt.js';
import { buildForkedAppend } from './fork-prompt.js';
import { buildLeanAppend, buildTurnAppend } from './lean-prompt.js';
import { buildSharesAppend } from './share-tools.js';
import { buildSyncMainAppend } from './sync-main.js';
import { buildTerminalAppend } from './terminal-prompt.js';
import type { AgentRunInput } from './types.js';
import { prTitleRuleText } from '../shared/naming.js';
import { buildChatLinkAppend, buildViewAppend } from './view-prompt.js';
import { customPrompt } from '../workspaces/prompts.js';

const ownInstructions = (): string | undefined => customPrompt('own-instructions');

/** Your login shell as the system has it (Codex runs commands in that one, not $SHELL); $SHELL when it can't say. */
function loginShell(): string | undefined {
  try {
    return os.userInfo().shell ?? process.env.SHELL;
  } catch {
    return process.env.SHELL;
  }
}

/**
 * What Beluga adds to an agent's own instructions for one run: who it is in the room, graphs and
 * views, the task's brief, the scratch folder, a worktree's keep/commit rules, a main folder's
 * ask-only rules. Plain text: Claude appends it to its system prompt, Codex takes it as developer
 * instructions. `agent` words what differs to be true for its runtime (.env files, kept processes).
 * `shell`: the shell its commands run in, by default your login shell (Codex's, OpenCode's, Copilot's);
 * Claude's runs pass Claude Code's own, and whether zsh-compat.sh is in (runtime/claude/zsh-compat.ts).
 */
export function runInstructions(input: AgentRunInput, ownerName: string, agent?: AgentRef, shell: ShellSetup = loginShellSetup(loginShell())): string {
  const place = input.place;
  const askOnly = place?.askOnly;
  const syncMain = askOnly ? place?.syncMain : undefined;
  const worktree = Boolean(input.env?.KLAUD_WORKTREE);
  // A lean run on a local endpoint (lean-run.ts): no graphs or views, no threads, the short room brief.
  const lean = Boolean(input.lean);
  return (
    (lean ? buildLeanSystemAppend(ownerName, agent, Boolean(input.board)) : buildSystemAppend(ownerName, agent)) +
    (lean ? '' : buildGraphAppend(Boolean(input.terminal))) +
    (lean ? '' : buildViewAppend(Boolean(input.terminal))) +
    (input.writingBrief ?? '') +
    (input.chatLink ? buildChatLinkAppend(input.chatLink) : '') +
    (input.chatTools && !lean && !input.askChats && !input.chatTools.readsOnly ? buildChatSendAppend({ selfControl: Boolean(input.chatTools.merge) }) : '') +
    (input.taskBrief ?? '') +
    (input.planBrief ?? '') +
    (input.macBrief ?? '') +
    (input.threadTools && !input.planBrief && !lean ? buildThreadsAppend({ worktree: worktree && !askOnly, readOnly: Boolean(askOnly?.stays), moves: Boolean(input.continueInWorktree) }) : '') +
    (input.orchestrateBrief ?? '') +
    (input.sharedBrief ?? '') +
    (input.phoneBrief ?? '') +
    (input.terminal ? '' : (input.previewBrief ?? '')) +
    (input.sentinelBrief ?? '') +
    (input.shareTools ? buildSharesAppend() : '') +
    (input.dialogue?.brief ?? '') +
    (input.setup && !askOnly ? input.setup.brief : '') +
    (input.scratchDir ? buildScratchAppend(input.scratchDir) : '') +
    (input.chatVars?.length ? buildChatVarsAppend(input.chatVars) : '') +
    // On zsh, how to write commands for it: the Claude runner says whether zsh-compat.sh is in (runtime/claude/zsh-compat.ts).
    buildShellAppend(shell) +
    (worktree ? buildKeepAppend(agent) : '') +
    (worktree && !input.planBrief && !askOnly ? buildCommitAppend(place?.openPr, place?.landsOn, place?.shipped ? undefined : (place?.mergedPr ?? place?.mergedHere), place?.plastic, place?.plasticTask, place?.carried) : '') +
    (worktree && !askOnly && place?.prTitleRule ? `\n${prTitleRuleText(place.prTitleRule)}` : '') +
    (place?.shipped && !askOnly ? buildShippedAppend(place.shipped) : '') +
    (place?.forked && !askOnly ? buildForkedAppend(place.forked) : '') +
    (place?.lean && !place.plasticTask && !askOnly ? buildLeanAppend(place.lean) : '') +
    (place?.turn && !askOnly ? buildTurnAppend(place.turn) : '') +
    (askOnly ? (syncMain ? buildSyncMainAppend(askOnly.project, syncMain.branch, syncMain.upstream, syncMain.native) : buildAskOnlyAppend(askOnly.project, Boolean(input.continueInWorktree), Boolean(input.board), Boolean(input.threadTools))) : '') +
    (input.terminal ? buildTerminalAppend() : '') +
    (input.env?.BELUGA_REMOTE_CLIENT ? buildRemoteClientAppend() : '') +
    buildOwnInstructionsAppend(ownInstructions())
  );
}

/** Your own instructions (Settings › Agent › Prompts, BLG-1509): last, after Beluga's. Empty: nothing. */
export function buildOwnInstructionsAppend(text: string | undefined): string {
  return text?.trim() ? `\n\nYour owner's own instructions for every run (they wrote these in Settings › Agent › Prompts):\n${text.trim()}` : '';
}

/**
 * A run your app started from another computer (BLG-803): the person isn't at this one. Their app
 * forwards this computer's servers to theirs at the same port, so localhost is the address to give.
 */
export function buildRemoteClientAppend(): string {
  return (
    '\n\nThe person you work for is on another computer (their laptop or phone), driving this one through Beluga; ' +
    "they can't see this computer's screen. Servers you start here are forwarded to them at the same port, so give " +
    'addresses as http://localhost:<port> (never this computer’s host name or IP). Do not open browsers, apps or windows ' +
    'on this computer (no `open`, `xdg-open` or browser launches): they would show here, where nobody is. A screenshot of ' +
    'this screen shows this computer, not theirs.'
  );
}
