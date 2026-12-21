import { z } from 'zod';
import { tool } from './tool-kit.js';

/**
 * continue_on (BLG-1536): the chat's agent moves its worktree to another computer of your user's, or
 * a factory, when asked ("move this to build-box and keep working there"), as the Continue On chip
 * does. It moves once this turn ends.
 */

export interface PlacesBridge {
  /** Start the move (it waits for this turn to end) → what the agent tells the user. */
  continueOn(computer: string, opts: { readonly private?: boolean }): string;
  /** run_there (BLG-1538): a copy of this worktree runs `command` on a factory → its output, as words. */
  runThere?(computer: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number }): Promise<string>;
}

export const CONTINUE_ON_TOOL = 'mcp__beluga__continue_on';

/** run_there (BLG-1538): the heavy part (the tests, a build) on a factory; the output comes back here. */
export function runThereToolDef(places: PlacesBridge) {
  return tool(
    'run_there',
    'Run one command (the project’s tests, a build) on a factory your user is in, on a copy of this worktree as it is now (its branch and changes not committed; nothing here is committed or moved). The factory gets the project ready, runs it in a short-lived worktree, returns the output and exit code, and deletes that worktree unless keep is true. Use it for heavy work while you keep working here.',
    {
      computer: z.string().min(1).max(80).describe('The factory’s name (who_can lists it)'),
      command: z.string().min(1).max(4000).describe('The command, run in the worktree’s folder there'),
      keep: z.boolean().optional().describe('Keep its worktree on the factory afterwards'),
      timeout_sec: z.number().int().min(1).max(3600).optional().describe('Stop it after this long (default 120)'),
    },
    async (a) => {
      try {
        return { content: [{ type: 'text' as const, text: await places.runThere!(a.computer, a.command, { ...(a.keep ? { keep: true } : {}), ...(a.timeout_sec ? { timeoutSec: a.timeout_sec } : {}) }) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}

export function continueOnToolDef(places: PlacesBridge) {
  return tool(
    'continue_on',
    "Move this worktree's chat to another computer of your user's, or a factory (who_can lists them), when your user asks you to (\"move this to build-box and keep working there\"). Its branch, changes not committed, scratch folder and this conversation go along; it moves once this turn ends and the conversation goes on there. On a factory it is your user's and Open to the team, unless private: true.",
    {
      computer: z.string().min(1).max(80).describe('The computer’s name, as who_can or the app shows it'),
      private: z.boolean().optional().describe('On a factory: only your user, and whom they let in, see it'),
    },
    async (a) => {
      try {
        return { content: [{ type: 'text' as const, text: places.continueOn(a.computer, a.private ? { private: true } : {}) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}
