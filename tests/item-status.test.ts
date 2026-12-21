import { describe, expect, it } from 'vitest';
import { statusOf } from '../packages/mac/src/chat/item-status.js';

type Item = Parameters<typeof statusOf>[0];
const item = (status: Item['status'], text = ''): Item => ({ type: 'agent', status, text }) as unknown as Item;

describe('the status a message card shows', () => {
  it('a turn cut short by Beluga stopping is not an error, and says how to go on (B2-99)', () => {
    const st = statusOf(item('interrupted'));
    expect(st.tone).toBe('muted');
    expect(st.label).toMatch(/Interrupted/);
    expect(st.label).toMatch(/send a message/i);
    // A real failure keeps its own tone: the two are never shown alike.
    expect(statusOf(item('error', 'boom')).tone).toBe('error');
    expect(statusOf(item('error', 'Stopped by you')).tone).toBe('muted');
  });
});
