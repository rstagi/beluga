import type { LogItem } from '../../../../src/core/store.js';
import { agentName } from '../../../../src/shared/agent-label.js';
import { decodeFailure } from '../../../../src/shared/run-failure.js';

type AgentItem = Extract<LogItem, { type: 'agent' }>;

/** The card's header status, when there's one to say (working is said by the working line at the bottom). */
export function statusOf(item: AgentItem): { label: string; tone: 'claude' | 'ok' | 'error' | 'warn' | 'muted' } {
  switch (item.status) {
    case 'awaiting_approval':
      return { label: `Waiting for ${item.ownerName} to approve`, tone: 'warn' };
    case 'queued':
      return { label: item.slotWait ? `Waiting for a free ${agentName(item.agent)}` : 'Queued', tone: 'muted' };
    case 'done':
      // The answer itself says it's done: no "Done in 3m" on every message.
      return { label: '', tone: 'ok' };
    case 'error':
      if (decodeFailure(item.text)?.kind === 'usage_limit') return { label: 'Paused', tone: 'warn' };
      // Stopping or taking a message back is something you did, not a problem.
      if (/^(Taken out of the queue|Cancelled before it started)/.test(item.text)) return { label: 'Not sent', tone: 'muted' };
      if (/^(Stopped by you|Interrupted by a newer message|Stopped by owner)/.test(item.text) || decodeFailure(item.text)?.kind === 'stopped') return { label: 'Stopped', tone: 'muted' };
      return { label: 'Stopped', tone: 'error' };
    case 'denied':
      return { label: 'Declined', tone: 'warn' };
    case 'interrupted':
      // Beluga stopped while it ran (quit, a crash): not a problem to flag, just where it was left.
      // It says how to go on too: after a restart under load, several tasks show it at once (B2-99).
      return { label: 'Interrupted when Beluga stopped: send a message to go on', tone: 'muted' };
    default:
      return { label: '', tone: 'claude' };
  }
}
