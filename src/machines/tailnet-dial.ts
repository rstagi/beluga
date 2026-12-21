import { connect } from 'node:net';
import { type OpenLan, turnTailscaleOn } from '../companion/dial.js';
import { TailscaleReach } from '../daemon/reach/tailscale.js';

/** A TCP socket from this computer (the tailnet door's way, BLG-1582). */
export const nodeOpenLan: OpenLan = (host, port) => connect({ host, port });

/** Whether this computer is on a tailnet now (Tailscale running and logged in). */
export const onTailnetHere = (): Promise<boolean> =>
  new TailscaleReach()
    .self()
    .then(() => true)
    .catch(() => false);

export { turnTailscaleOn };

/** Why a locked factory's door didn't open, in plain words. */
export async function tailnetProblem(name: string, err: unknown, onTailnet: () => Promise<boolean> = onTailnetHere): Promise<string> {
  if (!(await onTailnet())) return turnTailscaleOn(name);
  const why = err instanceof Error ? err.message : String(err);
  return `${name} is locked to your company’s Tailscale and didn’t answer there (${why}). Check that you are logged in to Tailscale with your company account.`;
}
