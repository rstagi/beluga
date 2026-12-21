import { createBoardTools, createLeanBoardTools } from './board-tools.js';
import { createCallNotesTools } from './call-notes-tools.js';
import { createChatTools } from './chat-tools.js';
import { createDashboardTools } from './dashboard-tools.js';
import { createMacTools } from './mac-tools.js';
import { createMcpTools } from './mcp-tools.js';
import { createPhoneTools } from './phone-tools.js';
import { createPlanTools } from './plan-tools.js';
import { createPreviewTools } from './preview-tools.js';
import { createSentinelTools } from './sentinel-tools.js';
import { createShareTools } from './share-tools.js';
import { createTaskTools } from './task-tools.js';
import { createThreadTools } from './thread-tools.js';
import type { ToolSuite } from './tool-kit.js';
import { createRoomTools } from './tools.js';
import { isYourRun } from './policy.js';
import { LEAN_ROOM_TOOLS } from './lean-run.js';
import type { AgentRunInput, RoomBridge } from './types.js';
import { type ViewShelf, createViewTools } from './view-tools.js';

/**
 * Beluga's tools for one run, by server name: the one registry both mounts serve (Claude's
 * in-process servers, the stdio server for any other runtime). Which suites a run gets is decided
 * here alone, from its input.
 */
export function runToolSuites(input: AgentRunInput, bridge: RoomBridge, shelf: ViewShelf, cwd: string): Record<string, ToolSuite> {
  // An Ask chat (agent/ask-run.ts): the chat read tools, nothing else.
  if (input.askChats) return input.chatTools ? { beluga_chats: createChatTools(input.chatTools, { readOnly: true }) } : {};
  const askOnly = input.place?.askOnly;
  // A friend's task brings the tools its owner allowed (the screen, device info) as a server of their own.
  const task = input.taskTools ? createTaskTools(input.taskTools) : undefined;
  // A lean run on a local endpoint (agent/lean-run.ts): the chat, reports, files and the compact board; leanRun already left the other groups out.
  if (input.lean) {
    const room = createRoomTools(bridge, askOnly || input.place?.movesFor ? input.continueInWorktree : undefined, undefined, input.dialogue, isYourRun(input));
    return {
      beluga: { ...room, tools: room.tools.filter((t) => LEAN_ROOM_TOOLS.has(t.name)) },
      ...(task ? { beluga_task: task } : {}),
      // The compact board (BLG-1628 follow-up): work on a factory is often a board task.
      ...(input.board ? { beluga_board: createLeanBoardTools(input.board, { checkOnly: Boolean(input.boardCheckOnly) }) } : {}),
    };
  }
  return {
    beluga: createRoomTools(bridge, askOnly || input.place?.movesFor ? input.continueInWorktree : undefined, askOnly ? undefined : input.setup, input.dialogue, isYourRun(input)),
    ...(task ? { beluga_task: task } : {}),
    // Your own runs get the task board (core/board): the task they're doing, and tools to keep it true.
    ...(input.board ? { beluga_board: createBoardTools(input.board, { checkOnly: Boolean(input.boardCheckOnly) }) } : {}),
    // Your own runs get sentinels (core/sentinel): list, set up, run, pause; inside a run, stop it.
    ...(input.sentinelTools ? { beluga_sentinel: createSentinelTools(input.sentinelTools) } : {}),
    // Your shared folders (core/share-tools.ts): another person's run asks you before each change.
    ...(input.shareTools ? { beluga_shares: createShareTools(input.shareTools) } : {}),
    ...(input.dashboardTools ? { beluga_dashboard: createDashboardTools(input.dashboardTools) } : {}),
    // A plan's home conversation gets the plan's tools (core/plans).
    ...(input.planTools ? { beluga_plan: createPlanTools(input.planTools) } : {}),
    // "Your Mac" gets its own tools (core/assistant).
    ...(input.macTools ? { beluga_mac: createMacTools(input.macTools) } : {}),
    // Your own runs can drive your phone (core/phone, BLG-150).
    ...(input.phoneTools ? { beluga_phone: createPhoneTools(input.phoneTools) } : {}),
    // Your own runs can look up what was said in calls you were in (core/calls, BLG-715).
    ...(input.callNotesTools ? { beluga_calls: createCallNotesTools(input.callNotesTools) } : {}),
    // Your own runs sign in to your MCP servers from the chat, never /mcp in a terminal (core/mcp-sign-in.ts).
    ...(input.mcpTools ? { beluga_mcp: createMcpTools(input.mcpTools) } : {}),
    // Your own runs can find and read other chats (core/chat-links).
    ...(input.chatTools ? { beluga_chats: createChatTools(input.chatTools) } : {}),
    // Your own runs, when you turned agent threads on (core/threads).
    ...(input.threadTools ? { beluga_threads: createThreadTools(input.threadTools) } : {}),
    beluga_view: createViewTools(shelf, cwd),
    // Live previews on (Settings › Experimental): a preview checked before it's shown.
    ...(input.previewTools ? { beluga_preview: createPreviewTools(input.previewTools) } : {}),
  };
}
