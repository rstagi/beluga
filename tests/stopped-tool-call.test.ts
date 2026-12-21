import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import type { BodyOf } from '../src/protocol.js';
import { decodeFailure, failureText } from '../src/shared/run-failure.js';
import { threadEndOf } from '../src/core/threads/model.js';
import { buildCommitAppend } from '../src/agent/prompt.js';
import { waitFor } from './helpers.js';

const ME = 'me';

/**
 * A pretend Claude. "long" starts a Bash step and runs until stopped; "cut" ends with no answer after
 * a Bash step that came back interrupted (Claude Code cut it, not Beluga); anything else answers.
 */
function backend() {
  const prompts: string[] = [];
  const agent: AgentBackend = {
    async run(input: AgentRunInput) {
      prompts.push(input.prompt);
      const step = { id: 't1', kind: 'tool', tool: 'Bash', title: 'git stash && npm run check && git stash pop', startedAt: Date.now() } as const;
      if (input.prompt === 'long') {
        input.onStep?.({ ...step, status: 'running' } as never);
        // As every runtime does (StepRecorder.finish): the open step is closed before the run rejects.
        return new Promise<string>((_, reject) =>
          input.signal.addEventListener('abort', () => {
            input.onStep?.({ ...step, status: 'error', isError: true, output: 'Stopped before it finished', endedAt: Date.now() } as never);
            reject(new Error('aborted'));
          }),
        );
      }
      if (input.prompt === 'cut') {
        input.onStep?.({ ...step, status: 'running' } as never);
        input.onStep?.({ ...step, status: 'error', isError: true, output: 'Tool execution interrupted', endedAt: Date.now() } as never);
        return '';
      }
      return `did ${input.prompt.slice(-20)}`;
    },
  };
  return { agent, prompts };
}

function host(agent: AgentBackend) {
  const store = new Store(initialState('room', 'auto'));
  const send = (body: { kind: string } & Record<string, unknown>): boolean => {
    if (body.kind !== 'agent_event') return true;
    const e = body as unknown as BodyOf<'agent_event'>;
    store.dispatch({ type: 'agent_event', owner: ME, requestId: e.requestId, requester: e.requester, event: e.event, text: e.text, ts: Date.now(), channel: e.channel });
    return true;
  };
  const h = new AgentHost({
    store,
    selfId: () => ME,
    send: send as never,
    agent: () => agent,
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
  });
  const ask = (requestId: string, prompt: string): Promise<void> => h.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt, viaAgent: false, channel: 'room', urgent: false, plan: false });
  const card = (requestId: string) => store.getState().log.find((l) => l.type === 'agent' && l.requestId === requestId) as Extract<ReturnType<Store['getState']>['log'][number], { type: 'agent' }> | undefined;
  return { h, store, ask, card };
}

describe('a tool call that is stopped says why', () => {
  it('your Stop mid tool call: one line in the chat with the reason, and the next turn tells the agent', async () => {
    const b = backend();
    const t = host(b.agent);
    await t.ask('r1', 'long');
    await waitFor(() => b.prompts.length === 1);
    t.h.stopRun('room');
    await t.h.idle('room');
    const card = t.card('r1')!;
    expect(card.status).toBe('error');
    expect(decodeFailure(card.text)).toMatchObject({ kind: 'stopped', midStep: 'Stopped by you' });
    const line = failureText(card.text);
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toMatch(/middle.*stopped by you.*continue/i);
    // Read back as stopped, not failed.
    expect(threadEndOf('error', card.text)?.state).toBe('stopped');
    await t.ask('r2', 'continue');
    await t.h.idle('room');
    expect(b.prompts[1]).toMatch(/tool call was stopped.*Why: Stopped by you/);
    // Told once.
    await t.ask('r3', 'next');
    await t.h.idle('room');
    expect(b.prompts[2]).toBe('next');
  });

  it('a time limit (a sentinel run that took too long) carries its reason to the agent', async () => {
    const b = backend();
    const t = host(b.agent);
    await t.ask('r1', 'long');
    await waitFor(() => b.prompts.length === 1);
    expect(t.h.cancelRun('r1', 'Stopped by Beluga: Claude took too long')).toBe(true);
    await t.h.idle('room');
    expect(decodeFailure(t.card('r1')!.text)?.midStep).toBe('Stopped by Beluga: Claude took too long');
    await t.ask('r2', 'continue');
    await t.h.idle('room');
    expect(b.prompts[1]).toContain('Why: Stopped by Beluga: Claude took too long');
  });

  it('a turn with no answer after a tool call Beluga didn’t stop: stopped in the middle, reason unknown', async () => {
    const b = backend();
    const t = host(b.agent);
    await t.ask('r1', 'cut');
    await t.h.idle('room');
    const card = t.card('r1')!;
    expect(card.status).toBe('error');
    expect(decodeFailure(card.text)?.midStep).toMatch(/^Unknown/);
    expect(failureText(card.text)).toMatch(/middle.*unknown.*continue/i);
    await t.ask('r2', 'continue');
    await t.h.idle('room');
    expect(b.prompts[1]).toMatch(/Why: Unknown/);
  });

  it('a run stopped with no tool call running keeps its plain words', async () => {
    const b = backend();
    const agent: AgentBackend = { run: (input) => new Promise((_, reject) => input.signal.addEventListener('abort', () => reject(new Error('aborted')))) };
    const t = host(agent);
    await t.ask('r1', 'think');
    t.h.stopRun('room');
    await t.h.idle('room');
    expect(t.card('r1')!.text).toBe('Stopped by you');
    expect(b.prompts).toEqual([]);
  });

  it('a worktree agent is told never to wrap a long command in git stash and its pop', () => {
    for (const lines of [buildCommitAppend(), buildCommitAppend(undefined, 'main'), buildCommitAppend({ number: 1, push: true } as never)]) expect(lines).toMatch(/git stash and its pop around a long command/);
  });

  it('Beluga restarted under the last run: the next run is told so', async () => {
    const b = backend();
    const t = host(b.agent);
    await t.ask('r1', 'long');
    await waitFor(() => b.prompts.length === 1);
    t.store.dispatch({ type: 'runs_interrupted', owner: ME });
    expect(t.card('r1')!.status).toBe('interrupted');
    // A fresh host, as after the restart, on the same log.
    const again = host(b.agent);
    for (const l of t.store.getState().log) if (l.type === 'agent') again.store.dispatch({ type: 'agent_event', owner: ME, requestId: l.requestId, requester: ME, event: 'started', text: '', ts: l.ts, channel: 'room' });
    again.store.dispatch({ type: 'runs_interrupted', owner: ME });
    await again.ask('r2', 'continue');
    await again.h.idle('room');
    expect(b.prompts[1]).toContain('Why: Beluga restarted while it ran');
    t.h.stopRun('room');
    await t.h.idle('room');
  });
});
