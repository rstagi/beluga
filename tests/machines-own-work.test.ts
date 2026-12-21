import { describe, expect, it } from 'vitest';
import { CLAIM, FWD, OwnAsks } from '../src/core/gateway/own-asks.js';
import { askGoesTo, runsScheduled } from '../src/machines/own-work.js';

/** Work only one computer of yours does (BLG-1486): scheduled sentinels and friends' asks, over the duties' holder. */

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const sentinels = (...ids: string[]) => ({ sentinels: ids });

describe('a scheduled sentinel kept on more than one computer', () => {
  it('runs on the holder when it keeps it, else on the first of those that do, and anywhere it is alone', () => {
    // Only here: here, whoever holds the duty.
    expect(runsScheduled('s1', A, B, new Map([[B, sentinels('s2')]]))).toBe(true);
    // On A and B, B holds the duty: B runs it, A doesn't.
    expect(runsScheduled('s1', A, B, new Map([[B, sentinels('s1')]]))).toBe(false);
    expect(runsScheduled('s1', B, B, new Map([[A, sentinels('s1')]]))).toBe(true);
    // On B and C, A holds the duty but doesn't keep it: the first by address of B and C.
    expect(runsScheduled('s1', B, A, new Map([[C, sentinels('s1')]]))).toBe(true);
    expect(runsScheduled('s1', C, A, new Map([[B, sentinels('s1')]]))).toBe(false);
  });
});

describe("a friend's ask on your computers", () => {
  const siblings = new Map([
    [B, { dev: '1'.repeat(64), projects: ['api'] }],
    [C, { dev: '2'.repeat(64), projects: [] }],
  ]);
  const here = { dev: '3'.repeat(64), projects: ['web'] };

  it('goes to the computer with the project, else the one Run New Work On names, else the holder', () => {
    expect(askGoesTo({ self: A, here, siblings, holder: C, project: 'api' })).toBe(B);
    expect(askGoesTo({ self: A, here, siblings, holder: C, project: 'web' })).toBe(A);
    expect(askGoesTo({ self: A, here, siblings, holder: B, project: 'nope', runOn: '2'.repeat(16) })).toBe(C);
    expect(askGoesTo({ self: A, here, siblings, holder: B, runOn: 'here' })).toBe(B);
    expect(askGoesTo({ self: A, here, siblings: new Map(), holder: undefined })).toBe(A);
  });

  it('is passed to that computer once, and what follows for it goes there too', () => {
    const sent: Array<{ channel: string; payload: unknown; to?: string }> = [];
    const delivered: unknown[] = [];
    const own = new OwnAsks(
      { self: A, send: (channel, payload, to) => (sent.push({ channel, payload, ...(to ? { to } : {}) }), 1), target: (project) => (project === 'api' ? B : A), linkedVia: () => undefined },
      { deliver: (_from, raw) => void delivered.push(raw), sendOut: () => true },
    );
    const friend = 'friend-0001';
    const request = (id: string, project?: string) => ({ f: `frame-${id}`, m: { t: 'task_request', id, from: friend, to: 'me-000001', ask: 'run the tests', ts: 1, ...(project ? { project } : {}) } });
    const known = new Set<string>();
    const knows = (id: string) => known.has(id);

    // For the api project: passed to B, and every computer hears B has it.
    expect(own.pass(friend, request('t_aaaaaaaaaaaa', 'api'), knows)).toBe(true);
    expect(sent.map((x) => [x.channel, x.to])).toEqual([
      [FWD, B],
      [CLAIM, undefined],
    ]);
    // The same ask again (a resend, the mailbox): to B, never run here.
    expect(own.pass(friend, request('t_aaaaaaaaaaaa', 'api'), knows)).toBe(true);
    expect(sent.at(-1)).toMatchObject({ channel: FWD, to: B });
    // Its cancel goes to B as well.
    expect(own.pass(friend, { f: 'frame-cancel1', m: { t: 'task_cancel', id: 't_aaaaaaaaaaaa', ts: 2 } }, knows)).toBe(true);
    expect(sent.at(-1)).toMatchObject({ channel: FWD, to: B });

    // An ask with nothing pointing elsewhere runs here, and the others hear so; what this computer has stays here.
    expect(own.pass(friend, request('t_bbbbbbbbbbbb'), knows)).toBe(false);
    expect(sent.at(-1)).toMatchObject({ channel: CLAIM, payload: { id: 't_bbbbbbbbbbbb', at: A } });
    known.add('t_cccccccccccc');
    expect(own.pass(friend, { f: 'frame-cancel2', m: { t: 'task_cancel', id: 't_cccccccccccc', ts: 3 } }, knows)).toBe(false);

    // A claim from another computer counts here; a frame passed here is delivered to the gateway.
    own.heard(C, CLAIM, { id: 't_dddddddddddd', at: C });
    expect(own.claimOf('t_dddddddddddd')).toBe(C);
    own.heard(B, FWD, { from: friend, raw: { ack: 'frame-0001' } });
    expect(delivered).toEqual([{ ack: 'frame-0001' }]);
  });
});
