import { LOCAL_AGENTS, parseLocalAgentModel } from '../../shared/local-endpoints.js';
import { THIS_COMPUTER } from '../../shared/assistant.js';
import type { AgentBackend, AgentRunInput } from '../types.js';
import type { LocalTarget } from './local.js';
import { type BridgeRoute, openaiBridge } from './openai-bridge.js';
import { configContent } from './opencode/config.js';
import type { AgentRuntime } from './types.js';
import { leanRun } from '../lean-run.js';

/**
 * Codex and OpenCode on a local endpoint (BLG-1533), not only Claude Code. A model picked under
 * them as "local:<endpoint>/<model>" runs that tool on the endpoint, for that run only:
 * - Codex: a model provider of Beluga's given with `-c` (model_providers.beluga-local, Responses
 *   wire API, its key read from BELUGA_LOCAL_MODEL_KEY) and `-c model_provider=beluga-local`.
 * - OpenCode: an OpenAI-compatible provider of Beluga's in OPENCODE_CONFIG_CONTENT, merged over
 *   yours as every OpenCode run's config is.
 * Neither writes your own Codex or OpenCode config. Both reach the endpoint through the daemon's
 * translator (openai-bridge.ts), passed through as OpenAI's format: the tool gets only the bridge's
 * own token, and the endpoint's key stays in the daemon. An endpoint that only speaks Anthropic's
 * format isn't offered (the picker says Claude Code only).
 */

export const LOCAL_PROVIDER = 'beluga-local';
export const LOCAL_KEY_VAR = 'BELUGA_LOCAL_MODEL_KEY';

const GONE = `That local model isn't set up on ${THIS_COMPUTER} any more. Pick another in Settings › Local models.`;

/** Where the tool sends OpenAI-format requests, and the token it sends. */
export interface AgentWire {
  readonly baseUrl: string;
  readonly token: string;
}

/** The translator's pass-through route for an endpoint (…/o/v1, as OpenAI's SDKs take a base URL). */
export async function agentWire(t: LocalTarget, route: (t: LocalTarget) => Promise<BridgeRoute> = (x) => openaiBridge().route(x)): Promise<AgentWire> {
  const r = await route(t);
  return { baseUrl: `${r.baseUrl}/o/v1`, token: r.token };
}

/** A TOML string. */
const toml = (s: string): string => JSON.stringify(s);

/** Codex's flags and variables for one run on an endpoint. */
export function codexLocal(wire: AgentWire, model: string, label: string): { readonly args: string[]; readonly env: Record<string, string> } {
  const provider = `{ name = ${toml(label)}, base_url = ${toml(wire.baseUrl)}, env_key = ${toml(LOCAL_KEY_VAR)}, wire_api = "responses" }`;
  return {
    args: ['-c', `model_providers.${LOCAL_PROVIDER}=${provider}`, '-c', `model_provider=${toml(LOCAL_PROVIDER)}`, '-c', `model=${toml(model)}`],
    env: { [LOCAL_KEY_VAR]: wire.token },
  };
}

/** OpenCode's provider for one run on an endpoint (its 1.x form, which OpenCode 2 still takes), and the model to pick. */
export function openCodeLocal(wire: AgentWire, model: string, label: string): { readonly config: Record<string, unknown>; readonly model: string } {
  return {
    config: {
      provider: {
        [LOCAL_PROVIDER]: {
          npm: '@ai-sdk/openai-compatible',
          name: label,
          options: { baseURL: wire.baseUrl, apiKey: wire.token },
          models: { [model]: { name: model, tool_call: true } },
        },
      },
    },
    model: `${LOCAL_PROVIDER}/${model}`,
  };
}

/** A run of Codex or OpenCode as it goes on a local endpoint; any other run as it is. */
export async function onLocalAgent(runtime: string, input: AgentRunInput, resolve: (value: string | undefined) => LocalTarget | undefined, wireOf: (t: LocalTarget) => Promise<AgentWire> = (t) => agentWire(t)): Promise<AgentRunInput> {
  const value = input.model ?? input.place?.model;
  if (!LOCAL_AGENTS.includes(runtime) || (!input.localTarget && !parseLocalAgentModel(value))) return input;
  const target = input.localTarget ?? resolve(value);
  if (!target) throw new Error(GONE);
  const wire = await wireOf(target);
  // The endpoint's model takes no effort setting. Lean unless the endpoint is set to Full tools (lean-run.ts).
  const { effort: _e, ...rest } = target.tools === 'full' ? input : leanRun(input);
  if (runtime === 'codex') {
    const c = codexLocal(wire, target.model, target.label);
    return { ...rest, model: target.model, env: { ...input.env, ...c.env }, launchArgs: { ...input.launchArgs, codex: [...(input.launchArgs?.codex ?? []), ...c.args] } };
  }
  const o = openCodeLocal(wire, target.model, target.label);
  const yours = input.env?.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT;
  return { ...rest, model: o.model, env: { ...input.env, OPENCODE_CONFIG_CONTENT: configContent(o.config, yours) } };
}

/** Codex or OpenCode, able to run on a local endpoint; any other runtime as it is. */
export function withLocalModels(rt: AgentRuntime, resolve: (value: string | undefined) => LocalTarget | undefined): AgentRuntime {
  if (!LOCAL_AGENTS.includes(rt.id)) return rt;
  return {
    ...rt,
    create: (opts) => {
      const backend = rt.create(opts);
      return Object.assign(Object.create(backend) as AgentBackend, {
        run: async (input: AgentRunInput) => backend.run(await onLocalAgent(rt.id, input, resolve)),
      });
    },
  };
}
