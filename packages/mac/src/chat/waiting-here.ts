import type { Approval } from '../../../../src/core/store.js';

/**
 * What a conversation shows above its box of what waits for you: only what was asked in it. An
 * approval or question from another chat is answered there (never Allow / Deny for a chat you
 * aren't looking at). Pure, so it's tested on its own
 * (tests/mac-waiting-here.test.ts); chat/Attention.tsx draws it.
 */

/**
 * Whether an approval is answered in this conversation: asked here, or asked nowhere a chat could
 * open (the room, a friend's request, an external agent), which every chat shows, as before.
 */
export const approvalHere = (a: Pick<Approval, 'channel'>, here: string, opens: (channel: string) => boolean): boolean => !a.channel || a.channel === here || !opens(a.channel);

/** The approvals this conversation shows in full. */
export const approvalsHere = <A extends Pick<Approval, 'channel'>>(approvals: readonly A[], here: string, opens: (channel: string) => boolean): A[] =>
  approvals.filter((a) => approvalHere(a, here, opens));

