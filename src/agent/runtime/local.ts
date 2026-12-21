import type { AgentBackend, AgentRunInput, FollowUp, Steer, TerminalSink } from '../types.js';
import { CLAUDE_CAPABILITIES, claudeRuntime } from './claude/index.js';
import { createClaudeBackend } from './claude/runner.js';
import { askBtw } from './claude/btw.js';
import { endpointClaudeHome, prepareEndpointHome, type EndpointHome } from './endpoint-home.js';
import { type EndpointFormat, type EndpointTools, tokensPerSecond } from '../../shared/local-endpoints.js';
import { type BridgeRoute, openaiBridge } from './openai-bridge.js';
import type { AgentRuntime } from './types.js';
import type { BtwRequest } from '../btw.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';
import { leanRun } from '../lean-run.js';

const GONE = `That local model isn't set up on ${THIS_COMPUTER} any more. Pick another in Settings › Local models.`;

/** The endpoint a picked model value names (core/local-endpoints.ts resolves it). */
export interface LocalTarget {
  readonly label: string;
  readonly baseUrl: string;
  readonly key?: string;
  readonly model: string;
  /** Unset: 'anthropic'. 'openai' runs through the translator (openai-bridge.ts). */
  readonly format?: EndpointFormat;
  /** Unset: 'lean', the tools that make sense on a local model (agent/lean-run.ts). 'full': all of them. */
  readonly tools?: EndpointTools;
}

/** Where Claude Code's requests actually go: the endpoint itself, or the translator in front of an OpenAI-format one. */
export type Wire = Pick<BridgeRoute, 'baseUrl'> & { readonly key?: string };

/** The wire for a target: an OpenAI-format endpoint gets a route on the translator, its key kept there. */
export async function wireFor(t: LocalTarget, route: (t: LocalTarget) => Promise<BridgeRoute> = (x) => openaiBridge().route(x)): Promise<Wire> {
  if (t.format !== 'openai') return { baseUrl: t.baseUrl, ...(t.key ? { key: t.key } : {}) };
  const r = await route(t);
  return { baseUrl: r.baseUrl, key: r.token };
}

/**
 * The variables that point Claude Code at an endpoint and keep it off Anthropic (BLG-449): every
 * request goes to `baseUrl`, every model alias (and sub-agents, and the small fast model) is the
 * endpoint's model, and Claude Code's own traffic (telemetry, error reports, updates) stays off.
 * The key is the endpoint's, never your Claude login: without one, a placeholder (Ollama takes any),
 * so your Anthropic sign-in never goes to someone else's server. Claude Code runs in a folder of
 * its own (`configDir`, see endpoint-home.ts): signed in to Claude, it would send that sign-in
 * over any of these variables.
 */
export function endpointEnv(t: LocalTarget, configDir: string = endpointClaudeHome(), wire: Wire = t): Record<string, string> {
  const m = t.model;
  return {
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_BASE_URL: wire.baseUrl,
    ANTHROPIC_AUTH_TOKEN: wire.key || 'ollama',
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CODE_USE_BEDROCK: '',
    CLAUDE_CODE_USE_VERTEX: '',
    ANTHROPIC_MODEL: m,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m,
    ANTHROPIC_DEFAULT_SONNET_MODEL: m,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    ANTHROPIC_SMALL_FAST_MODEL: m,
    CLAUDE_CODE_SUBAGENT_MODEL: m,
    // No `tool_reference`/`tool_definition` blocks: only Anthropic's API takes them. DeepSeek answered
    // 422 "unknown variant `tool_definition`". They come from inline tools: on Claude, MCP tools that
    // arrive mid-run go as a system message of `tool_addition` blocks, kept in the conversation, so a
    // run switched to an endpoint and resumed sends them again. Claude Code leaves inline tools on for
    // a model it doesn't know and falls back only on Anthropic's own wording of the refusal. Tool
    // search is already off on a non-Anthropic URL unless ENABLE_TOOL_SEARCH is set, and the daemon's
    // env may set it. On an endpoint, both are off: every tool goes up front, in `tools`.
    ENABLE_TOOL_SEARCH: 'false',
    CLAUDE_CODE_INLINE_TOOLS: 'false',
    // No attribution block at the start of the system prompt (BLG-1628): its fingerprint comes from the
    // conversation's first message, so it changed the prompt's first bytes from one conversation to the
    // next, and an endpoint's prefix cache never matched (on a factory: every message re-read ~63K
    // tokens, ~33 s). Only Anthropic's API reads the block. Claude Code's docs: env-vars, CLAUDE_CODE_ATTRIBUTION_HEADER.
    CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_BUG_COMMAND: '1',
  };
}

/**
 * A local or bring-your-own model: Claude Code, the same harness and tools, pointed at an
 * Anthropic-compatible endpoint (Ollama first) through the run's env. Not a new agent: config on
 * the Claude runtime. A run's model is "<endpoint id>/<model>"; `resolve` finds the endpoint.
 * Side calls (naming a worktree…) stay with your default agent (router.ts).
 */
export function localRuntime(resolve: (value: string | undefined) => LocalTarget | undefined): AgentRuntime {
  return {
    id: 'local',
    label: 'Local model',
    // Claude Code does the gating, so every guarantee holds; the endpoint lists its own models.
    capabilities: { ...CLAUDE_CAPABILITIES, hasModelList: false },
    create: ({ executablePath, ...opts }) => {
      // No plan limits on your own endpoint: nothing it says goes into Claude's quota (no fake quota bar).
      const bridge = Object.assign(Object.create(opts.bridge) as typeof opts.bridge, { reportUsage: () => undefined });
      const claudePath = executablePath ? { claudePath: executablePath } : {};
      // The model is told its own name, not Claude's (run-instructions.ts).
      const claude = createClaudeBackend({ ...opts, ...claudePath, bridge, model: undefined, agentOf: (input) => ({ runtime: 'local', label: input.model ?? 'Local model' }) });
      return Object.assign(Object.create(claude) as AgentBackend, {
        run: async (input: AgentRunInput) => {
          const value = input.model ?? input.place?.agent?.model;
          const target = input.localTarget ?? resolve(value);
          if (!target) throw new Error(GONE);
          return claude.run(onEndpoint(input, target, (v) => resolve(v), usageMeter(), prepareEndpointHome(), await wireFor(target)));
        },
        // Its terminal (BLG-534): Claude Code on the endpoint, as its runs are.
        terminal: async (input: AgentRunInput, sink: TerminalSink) => {
          const target = input.localTarget ?? resolve(input.model ?? input.place?.agent?.model);
          if (!target) throw new Error(GONE);
          return claude.terminal!(onEndpoint(input, target, (v) => resolve(v), usageMeter(), prepareEndpointHome(), await wireFor(target)), sink);
        },
        // A side question forks the conversation on its own endpoint: a local conversation never goes to Anthropic.
        btw: async (req: BtwRequest) => {
          const target = resolve(req.model);
          if (!target) throw new Error(GONE);
          return askBtw({ ...req, model: target.model }, { ...claudePath, env: { ...process.env, ...endpointEnv(target, endpointClaudeHome(), await wireFor(target)) } });
        },
      });
    },
    complete: (req) => claudeRuntime.complete(req),
  };
}

/**
 * A local run's usage (BLG-450): free (Claude Code prices it as if Anthropic served it, so the cost
 * goes), and how fast the endpoint wrote: the turn's new output tokens over the time since it began.
 * The SDK reports running totals per conversation, so the new part is what grew since the last one.
 */
export function usageMeter(now: () => number = Date.now): { begin: () => void; map: (json: string) => string } {
  let since = now();
  let last: { session?: string; output: number } | undefined;
  return {
    begin: () => {
      since = now();
    },
    map: (json) => {
      try {
        const u = JSON.parse(json) as { output?: number; session?: string };
        const output = typeof u.output === 'number' ? u.output : 0;
        const grew = last && last.session === u.session && output >= last.output ? output - last.output : output;
        const tps = tokensPerSecond(grew, now() - since);
        last = { ...(u.session ? { session: u.session } : {}), output };
        since = now();
        return JSON.stringify({ ...u, cost: 0, free: true, ...(tps ? { tps } : {}) });
      } catch {
        return json;
      }
    },
  };
}

/**
 * The run, on the endpoint: its env over yours, its model's own name, no effort (endpoints don't take it), free usage with its speed.
 * What of your Claude Code folder didn't come along (endpoint-home.ts) is said on the run, never left to guess.
 */
export function onEndpoint(input: AgentRunInput, target: LocalTarget, resolve: (value: string | undefined) => LocalTarget | undefined, meter = usageMeter(), home: EndpointHome = prepareEndpointHome(), wire: Wire = target): AgentRunInput {
  if (home.missed.length) input.onEvent('progress', missedWords(home.missed));
  const onEvent = (to: AgentRunInput['onEvent']): AgentRunInput['onEvent'] => (kind, text) => to(kind, kind === 'usage' ? meter.map(text) : text);
  // A model picked mid-run on the same endpoint switches; one elsewhere waits for the next run.
  const mapFollowUp = (f: FollowUp): FollowUp => {
    meter.begin();
    const withEvents = { ...f, onEvent: onEvent(f.onEvent) };
    if (f.model === undefined) return withEvents;
    const next = resolve(f.model);
    const { model: _m, ...rest } = withEvents;
    return next && next.baseUrl === target.baseUrl ? { ...rest, model: next.model } : rest;
  };
  // Lean unless the endpoint is set to Full tools (lean-run.ts).
  const { effort: _e, ...rest } = target.tools === 'full' ? input : leanRun(input);
  return {
    ...rest,
    model: target.model,
    onEvent: onEvent(input.onEvent),
    env: { ...input.env, ...endpointEnv(target, home.dir, wire) },
    // Its key is how Claude Code signs in to the endpoint: kept for Claude Code, not held for the shell (BLG-1027).
    signsInFromEnv: true,
    ...(input.onFollowUps ? { onFollowUps: (send) => input.onFollowUps!(send && ((f) => send(mapFollowUp(f)))) } : {}),
    ...(input.onSteer ? { onSteer: (steer) => input.onSteer!(steer && wrapSteer(steer, mapFollowUp)) } : {}),
  };
}

/** What the run says when part of your Claude Code folder couldn't come along to the endpoint. */
export function missedWords(missed: readonly string[]): string {
  return `This local model runs without some of your Claude Code setup (${missed.join(', ')}): it couldn't be brought along.`;
}

function wrapSteer(steer: Steer, map: (f: FollowUp) => FollowUp): Steer {
  return Object.assign((f: FollowUp) => steer(map(f)), {
    ...(steer.status ? { status: steer.status } : {}),
    ...(steer.interrupt ? { interrupt: (f: FollowUp, note: string) => steer.interrupt!(map(f), note) } : {}),
    ...(steer.force ? { force: (f: FollowUp, note: string) => steer.force!(map(f), note) } : {}),
  });
}
