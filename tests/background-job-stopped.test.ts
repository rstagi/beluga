import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost, stoppedShellsText } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { convTurns } from '../src/companion/views.js';
import { TurnView } from '../src/companion/protocol.js';
import { keptBashInput } from '../src/workspaces/test-procs.js';
import { buildKeepAppend } from '../src/agent/prompt.js';
import { SHELL_LIMIT_MS } from '../src/agent/runtime/types.js';
import { waitFor } from './helpers.js';

const ME = 'me';
const CHAT = 'ws:chat1';

describe('what the agent is told about a background command at turn end (B2-161)', () => {
  it('Claude: it goes on and its result wakes it, up to the run’s limit', () => {
    const said = buildKeepAppend();
    expect(said).toContain('run_in_background');
    expect(said).toContain(`${SHELL_LIMIT_MS / 60_000} minutes`);
    expect(said).toMatch(/result wakes you/);
  });

  it('the other runtimes: it is stopped, so they never end a turn to wait for one', () => {
    for (const runtime of ['codex', 'opencode', 'copilot', 'antigravity'] as const) {
      const said = buildKeepAppend({ runtime, label: runtime } as never);
      expect(said, runtime).toMatch(/never end your turn to wait/);
      expect(said, runtime).not.toContain('run_in_background');
    }
  });
});

describe('a test run marked to keep, in the background', () => {
  it('stays in Claude Code’s background, where its result comes back (B2-161)', () => {
    // Detached, a test run would be stopped at the run's end (never kept) and its result never come.
    for (const command of ['BELUGA_KEEP=1 npx vitest run', 'BELUGA_KEEP=1 npm test', 'BELUGA_KEEP=1 npm run test:e2e > out.log', 'BELUGA_KEEP=1 npx playwright test'])
      expect(keptBashInput('Bash', { command, run_in_background: true }, '/l.log'), command).toBeUndefined();
    // A server marked to keep is still detached.
    expect(keptBashInput('Bash', { command: 'BELUGA_KEEP=1 npm run dev', run_in_background: true }, '/l.log')).toMatchObject({ run_in_background: false });
  });
});

/** A run's time limit stopped a background command (B2-161): the chat sees it, and the agent hears it next turn. */
describe('a background command the run’s time limit stopped', () => {
  function setup() {
    const prompts: string[] = [];
    const agent: AgentBackend = {
      async run(input: AgentRunInput) {
        prompts.push(input.prompt);
        // The first run closes at its limit with the full check still running.
        if (prompts.length === 1) input.onShellsStopped?.(['Full board check']);
        return 'ok';
      },
    };
    const store = new Store({ ...initialState('room', 'auto'), selfId: ME });
    const h = new AgentHost({
      store,
      selfId: () => ME,
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: (channel: string) => (channel === CHAT ? { cwd: '/p/chat1', additionalDirectories: [], autoEdit: true, onSession: () => undefined } : undefined), ensureLoaded: () => undefined, inChannel: () => undefined, agentIn: () => undefined, refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
    });
    const ask = (requestId: string, prompt: string) => h.onAgentRequest(ME, { kind: 'agent_request', requestId, prompt, viaAgent: false, channel: CHAT, urgent: false, plan: false });
    return { h, store, prompts, ask };
  }

  it('writes a line in the chat that it was stopped and its result will not come', async () => {
    const t = setup();
    await t.ask('r1', 'run the full check');
    await t.h.idle(CHAT);
    const said = stoppedShellsText(['Full board check']);
    expect(said).toContain('"Full board check"');
    expect(t.store.getState().log.some((l) => l.type === 'system' && l.channel === CHAT && l.text === said)).toBe(true);
    // The phone shows it as a normal Beluga line in that chat.
    const { turns } = convTurns(t.store.getState(), { macName: 'Mac' } as never, CHAT);
    const turn = turns.find((x) => x.who === 'system' && x.prose.text.includes('Full board check'));
    expect(turn).toMatchObject({ name: 'Beluga' });
    expect(TurnView.safeParse(turn).success).toBe(true);
  });

  it('tells the agent in its next turn, once', async () => {
    const t = setup();
    await t.ask('r1', 'run the full check');
    await t.h.idle(CHAT);
    await t.ask('r2', 'huh');
    await t.ask('r3', 'and now?');
    await waitFor(() => t.prompts.length === 3);
    await t.h.idle(CHAT);
    expect(t.prompts[0]).not.toContain('Beluga stopped');
    expect(t.prompts[1]).toContain(stoppedShellsText(['Full board check']));
    expect(t.prompts[1]).toContain('huh');
    expect(t.prompts[2]).not.toContain('Beluga stopped');
  });
});
