import { describe, expect, it } from 'vitest';
import { toastStaysMs } from '../src/ui/notice-models.js';

describe('how long a toast stays (B2-107)', () => {
  const refusal = 'Couldn’t check in: The main folder needs the newer changesets of /main before this check-in. Update it from the project’s home, then check in again.';
  it('a long refusal stays until it is closed; a short note and a success go by themselves', () => {
    expect(toastStaysMs({ text: refusal, level: 'warn' })).toBe('until_closed');
    expect(toastStaysMs({ text: refusal, level: 'error' })).toBe('until_closed');
    expect(toastStaysMs({ text: 'Project added', level: 'success' })).toBe(3500);
    expect(toastStaysMs({ text: 'Write the message first', level: 'warn' })).toBe(3500);
  });
  it('a long note that is no refusal stays longer, never for good', () => {
    const ms = toastStaysMs({ text: refusal, level: 'success' });
    expect(ms).toBeGreaterThan(3500);
    expect(ms).toBeLessThanOrEqual(12_000);
  });
});
