/**
 * Local and bring-your-own models (BLG-449): named Anthropic-compatible endpoints (Ollama first,
 * then LiteLLM, a company proxy…) that Claude Code runs against instead of Anthropic. The endpoint
 * is config, not its own agent: a run on one is Claude Code with ANTHROPIC_BASE_URL pointed there.
 * In the picker they're the 'local' runtime's models, one per endpoint and model, valued
 * "<endpoint id>/<model>". Browser-safe: the daemon, the Mac app and the phone import it.
 */
import type { RuntimeModel } from './agent-runtimes.js';
import { THIS_COMPUTER } from './assistant.js';
import type { AgentRef } from '../protocol.js';
import { isGenericLabel, localSpeaker } from './agent-label.js';

/** The runtime id local endpoints run under (see agent-runtimes.ts KNOWN_RUNTIMES). */
export const LOCAL_RUNTIME = 'local';

/** Ollama's Anthropic-compatible endpoint on this Mac: the blessed local stack (BLG-451). */
export const OLLAMA_URL = 'http://localhost:11434';
export const OLLAMA_ID = 'ollama';

/**
 * How an endpoint is spoken to. 'anthropic' (the default): Claude Code calls its /v1/messages
 * itself. 'openai': it only has /v1/chat/completions (a gateway, vLLM, a provider's OpenAI API),
 * so Beluga runs a translator on this computer between them (agent/runtime/openai-bridge.ts).
 */
export type EndpointFormat = 'anthropic' | 'openai';
export const ENDPOINT_FORMATS: readonly EndpointFormat[] = ['anthropic', 'openai'];

/**
 * Which tools a run on an endpoint gets (agent/lean-run.ts). 'lean' (the default): Claude Code's core
 * tools and Beluga's chat and reports, with short instructions, so a local model reads a fraction of
 * the prompt. 'full': everything a run on Claude gets.
 */
export type EndpointTools = 'lean' | 'full';
export const ENDPOINT_TOOLS: readonly EndpointTools[] = ['lean', 'full'];

/**
 * An OpenAI-format address for `path` ("chat/completions", "models"): an address that already ends
 * in a version (…/v1, BigModel's …/api/paas/v4) takes it as it is, a bare one gets /v1.
 */
export function openaiUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return /\/v\d+[a-z]*$/i.test(base) ? `${base}/${path}` : `${base}/v1/${path}`;
}

/** An endpoint id: short, no slash (it starts a model value). */
export const ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,19}$/;

/** An endpoint as Settings shows it: never its key, only whether it has one. */
export interface EndpointView {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  /** Unset: 'anthropic'. */
  readonly format?: EndpointFormat;
  /** Unset: 'lean'. */
  readonly tools?: EndpointTools;
  readonly hasKey: boolean;
  /** The models you listed (none: the ones it says it has). */
  readonly models: readonly string[];
  /** The models it says it has, when it answered. */
  readonly found?: readonly string[];
  /** It answered the last time Beluga looked. Unset: not looked yet. */
  readonly reachable?: boolean;
  /** Ollama on this Mac, found without being added. */
  readonly builtIn?: boolean;
  /** It speaks OpenAI's format too (set to OpenAI, or its /v1/models answers in OpenAI's shape: Ollama): Codex and OpenCode can use it (BLG-1533). */
  readonly openai?: boolean;
}

/** What a picker needs of an endpoint (no URL, no key). */
export type EndpointChoice = Pick<EndpointView, 'id' | 'label' | 'models' | 'found' | 'reachable' | 'builtIn' | 'openai'>;

/** "<endpoint id>/<model>" for the picker and a workspace's model. */
export const localModelValue = (id: string, model: string): string => `${id}/${model}`;

/** The endpoint and its model a value names (the model may have slashes of its own: hf.co/…). */
export function parseLocalModel(value: string | undefined): { readonly id: string; readonly model: string } | undefined {
  if (!value) return undefined;
  const at = value.indexOf('/');
  if (at <= 0 || at === value.length - 1) return undefined;
  const id = value.slice(0, at);
  return ENDPOINT_ID.test(id) ? { id, model: value.slice(at + 1) } : undefined;
}

/** An endpoint id from its label ("Work proxy" → "work-proxy"), not one of `taken`. */
export function endpointIdFor(label: string, taken: readonly string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'endpoint';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

const isOllama = (e: Pick<EndpointChoice, 'id' | 'label'>): boolean => e.id === OLLAMA_ID || /ollama/i.test(e.label);

/** What an endpoint's models are: the ones you listed, else the ones it says it has. */
export const modelsOfEndpoint = (e: Pick<EndpointChoice, 'models' | 'found'>): readonly string[] => (e.models.length ? e.models : (e.found ?? []));

/** Why an endpoint can't be picked now, in plain words (no URL: the picker is seen in chat). */
export function endpointWhy(e: EndpointChoice): string | undefined {
  if (e.reachable === false) return isOllama(e) ? "Ollama isn't answering. Start it (OLLAMA_CONTEXT_LENGTH=32768 ollama serve)." : `${e.label} isn't answering.`;
  if (!modelsOfEndpoint(e).length) return isOllama(e) ? 'No models yet. Pull one in Ollama (ollama pull qwen3-coder).' : `List ${e.label}'s models in Settings › Local models.`;
  return undefined;
}

/**
 * The 'local' runtime's picker rows: Ollama first, each endpoint's models as "<endpoint> · <model>",
 * an endpoint that isn't answering greyed with why. Answers depend on the model: the rows say so.
 */
export function localModels(endpoints: readonly EndpointChoice[]): RuntimeModel[] {
  const ordered = [...endpoints].sort((a, b) => Number(isOllama(b)) - Number(isOllama(a)));
  return ordered.flatMap((e): RuntimeModel[] => {
    const why = endpointWhy(e);
    const models = modelsOfEndpoint(e);
    if (!models.length) return [{ value: localModelValue(e.id, '-'), label: e.label, description: why ?? '', why: why ?? 'No models' }];
    return models.map((m) => ({
      value: localModelValue(e.id, m),
      label: localSpeaker(e.label, m),
      description: why ?? 'Runs on your endpoint; answers depend on the model',
      efforts: [],
      ...(why ? { why } : {}),
    }));
  });
}

/** Why the Local group can't be used at all (nothing set up), or undefined when some endpoint is there. */
export function localWhy(endpoints: readonly EndpointChoice[]): string | undefined {
  if (!endpoints.length) return `Start Ollama on ${THIS_COMPUTER}, or add an endpoint in Settings › Local models`;
  return undefined;
}

/** Tokens per second, one decimal under 10 ("4.2"), whole above ("42"); undefined when too short to say. */
export function tokensPerSecond(tokens: number, ms: number): number | undefined {
  if (!(tokens > 0) || !(ms >= 250)) return undefined;
  const tps = tokens / (ms / 1000);
  return tps < 10 ? Math.round(tps * 10) / 10 : Math.round(tps);
}

/** "free · 42 tok/s": what a local model shows where Claude shows plan limits. */
export const speedWords = (tps: number | undefined): string => (tps ? `free · ${tps} tok/s` : 'free');

/** Codex and OpenCode on a local endpoint (BLG-1533): their model values start with this. */
export const LOCAL_AGENT_PREFIX = 'local:';

/** The runtimes that can run on an endpoint that speaks OpenAI's format, besides Claude Code. */
export const LOCAL_AGENTS: readonly string[] = ['codex', 'opencode'];

/** "local:<endpoint id>/<model>": a local model picked under Codex or OpenCode. */
export const localAgentValue = (id: string, model: string): string => `${LOCAL_AGENT_PREFIX}${localModelValue(id, model)}`;

/** The endpoint and model a Codex or OpenCode model value names, when it's a local one. */
export const parseLocalAgentModel = (value: string | undefined): ReturnType<typeof parseLocalModel> => (value?.startsWith(LOCAL_AGENT_PREFIX) ? parseLocalModel(value.slice(LOCAL_AGENT_PREFIX.length)) : undefined);

/** The group Codex's and OpenCode's local rows sit under in the picker. */
export const LOCAL_AGENT_GROUP = 'Local models';

/** Why an endpoint can't run Codex or OpenCode: it only speaks Anthropic's format. */
export const CLAUDE_CODE_ONLY = 'Works with Claude Code only (Local model): it speaks Anthropic’s format, and Codex and OpenCode need OpenAI’s';

/**
 * The Local models rows under Codex and OpenCode: the same endpoints and models Local model lists,
 * valued "local:<endpoint>/<model>". One that only speaks Anthropic's format is greyed with why.
 */
export function localAgentModels(endpoints: readonly EndpointChoice[]): RuntimeModel[] {
  return localModels(endpoints)
    .filter((r) => !r.value.endsWith('/-'))
    .flatMap((r): RuntimeModel[] => {
      const parsed = parseLocalModel(r.value);
      const e = parsed && endpoints.find((x) => x.id === parsed.id);
      if (!parsed || !e) return [];
      const value = localAgentValue(parsed.id, parsed.model);
      if (value.length > 64) return [];
      const why = r.why ?? (e.openai ? undefined : CLAUDE_CODE_ONLY);
      return [{ value, label: r.label, description: LOCAL_AGENT_GROUP, efforts: [], ...(why ? { why } : {}) }];
    });
}

/**
 * An agent on a local endpoint of this computer, named by where its model lives and the model
 * ("Lucebox · Qwen3.8 Flash Next"), so a chat never says "Claude" or "Local model" for it. A name
 * its owner chose stays; any other agent is returned as it is.
 */
export function namedLocal(ref: AgentRef, endpoints: readonly Pick<EndpointChoice, 'id' | 'label'>[]): AgentRef {
  if (!isGenericLabel(ref)) return ref;
  const parsed = ref.runtime === LOCAL_RUNTIME ? parseLocalModel(ref.model) : LOCAL_AGENTS.includes(ref.runtime) ? parseLocalAgentModel(ref.model) : undefined;
  if (!parsed) return ref;
  const endpoint = endpoints.find((e) => e.id === parsed.id);
  return { ...ref, label: localSpeaker(endpoint?.label ?? parsed.id, parsed.model) };
}
