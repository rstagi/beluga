import { describe, expect, it } from 'vitest';
import { approvalHere, approvalsHere } from '../packages/mac/src/chat/waiting-here.js';

/** What a chat shows above its box (packages/mac/src/chat/waiting-here.ts): only what it asked (BLG-966). */

const opens = (channel: string): boolean => channel !== 'ext:agent';
const approval = (id: string, channel?: string) => ({ id, ...(channel ? { channel } : {}) });

describe('a chat shows only its own approvals', () => {
  it("keeps another chat's approval out of this one", () => {
    const all = [approval('a', 'ws:auth'), approval('b', 'ws:hooks'), approval('c', 'ws:auth')];
    expect(approvalsHere(all, 'ws:auth', opens).map((a) => a.id)).toEqual(['a', 'c']);
    expect(approvalsHere(all, 'ws:hooks', opens).map((a) => a.id)).toEqual(['b']);
    expect(approvalsHere(all, 'room', opens)).toEqual([]);
  });

  it('shows everywhere what no chat can open: the room, a friend’s request, an external agent', () => {
    expect(approvalHere(approval('a'), 'ws:auth', opens)).toBe(true);
    expect(approvalHere(approval('b', 'ext:agent'), 'ws:auth', opens)).toBe(true);
  });
});

