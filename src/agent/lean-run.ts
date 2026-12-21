import type { AgentRunInput } from './types.js';

/**
 * A run on a local endpoint, lean (BLG-1628). Measured on a factory (llama.cpp-style server, R9700):
 * a full run sent 116 tools and ~63K prompt tokens, about 33 s of prefill before the model wrote a
 * word. A local model reads every token of the prompt on its own hardware, so a run on an endpoint
 * gets the tools that make sense there, and the instructions for those only:
 *  - Claude Code's core tools (Bash, Read, Edit, Write, Agent, WebFetch, Skill, the to-do list…), not
 *    its agent-team, scheduling and worktree tools, nor WebSearch (Anthropic's server runs it).
 *  - Of Beluga's: the chat (send_chat, list_peers), reports, files, and the few a run needs to finish
 *    (work_in_project in a main folder's chat, end_dialogue in a dialogue).
 *  - A compact task board (board-tools.ts LEAN_BOARD): read, claim, note, settle criteria, prove, open a
 *    task, with short descriptions. Members pick up and work board tasks on a factory; same on your Mac.
 *  - Not: your phone, your Mac, Claude in Chrome, your own MCP servers and connectors (Slack, Figma…),
 *    sentinels and dashboards, the board's admin tools and long task brief, threads, other chats, call notes, shares, previews, views,
 *    and the briefs about them (graphs, views, orchestrating, the project's setup).
 * An endpoint set to Full tools (Settings › Local models) gets everything a run on Claude gets.
 */

/** Claude Code's built-in tools a lean run leaves out (as `disallowedTools` spells them). */
export const LEAN_LEFT_OUT_BUILTINS: readonly string[] = [
  'SendMessage',
  'ListAgents',
  'Workflow',
  'ScheduleWakeup',
  'CronCreate',
  'CronDelete',
  'CronList',
  'EnterWorktree',
  'ExitWorktree',
  'ReportFindings',
  'NotebookEdit',
  'TaskStop',
  'WebSearch',
  'RemoteTrigger',
  'PushNotification',
  'Monitor',
];

/** Of Beluga's room tools (server `beluga`), the ones a lean run keeps. */
export const LEAN_ROOM_TOOLS: ReadonlySet<string> = new Set(['send_chat', 'list_peers', 'write_report', 'send_file', 'work_in_project', 'end_dialogue']);

/** The same run, lean: the tool groups and their briefs that don't belong on a local endpoint left out. */
export function leanRun(input: AgentRunInput): AgentRunInput {
  const {
    phoneTools: _phone,
    phoneBrief: _phoneBrief,
    macTools: _mac,
    macBrief: _macBrief,
    sentinelTools: _sentinel,
    sentinelBrief: _sentinelBrief,
    sentinelRun: _sentinelRun,
    dashboardTools: _dashboard,
    callNotesTools: _calls,
    mcpTools: _mcp,
    previewTools: _preview,
    previewBrief: _previewBrief,
    shareTools: _shares,
    threadTools: _threads,
    chatTools: _chats,
    askChats: _askChats,
    taskBrief: _taskBrief,
    planTask: _planTask,
    setup: _setup,
    orchestrateBrief: _orchestrate,
    chrome: _chrome,
    ...rest
  } = input;
  // ownerMcp stays (it also says the run is yours: your env, settings and skills); with `lean`, your MCP servers aren't mounted (runner.ts).
  return { ...rest, lean: true, leaveOutTools: [...new Set([...(input.leaveOutTools ?? []), ...LEAN_LEFT_OUT_BUILTINS])] };
}
