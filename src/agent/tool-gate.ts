import { OWNER_DECLINED, type PolicyContext, SECRET_DECLINED, declinedReason, decideTool, denyReason } from './policy.js';
import { signInStoreVeto } from './sign-in-stores.js';
import { lockWriteVeto } from '../factory/lock.js';
import type { AgentRunInput } from './types.js';

export { OWNER_DECLINED };

/**
 * Whether one tool call may run, the way every runtime asks it: the run's vetTool first (a
 * friend's limits), then Beluga's policy, then you (canUseSecret for a .env file, canUseTool for
 * the rest). Undefined: allowed; a string: denied, and why. Claude's canUseTool asks this, and so
 * does the stdio tool server (agent/tool-host.ts), so a call denied one way is denied the other.
 */
export async function gateTool(toolName: string, toolInput: Record<string, unknown>, input: Pick<AgentRunInput, 'vetTool' | 'canUseTool' | 'canUseSecret' | 'asksFirst'>, policy: PolicyContext): Promise<string | undefined> {
  // Sign-in stores (yours, a teammate's on a factory): refused first, whoever would approve (BLG-1541).
  const store = signInStoreVeto(toolName, toolInput, policy.cwd);
  if (store) return store;
  // The device lock's folder (BLG-1581): read it, never write it.
  const lock = lockWriteVeto(toolName, toolInput, policy.cwd);
  if (lock) return lock;
  const veto = input.vetTool?.(toolName, toolInput);
  if (veto) return veto;
  const decision = decideTool(toolName, toolInput, policy);
  if (decision === 'deny') return denyReason(toolName, toolInput, policy);
  if (decision === 'secret') return (await input.canUseSecret?.(toolName, toolInput)) ? undefined : SECRET_DECLINED;
  if ((decision === 'allow' && !input.asksFirst?.(toolName)) || (await input.canUseTool(toolName, toolInput))) return undefined;
  return declinedReason(toolName, toolInput, policy);
}
