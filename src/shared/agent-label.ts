import type { AgentRef } from '../protocol.js';

/** An older Mac's agent (protocol.ts CLAUDE_AGENT; repeated so the phone imports this file alone, types only). */
const CLAUDE_AGENT: AgentRef = { runtime: 'claude', label: 'Claude' };

/**
 * The words screens and messages say for an agent (BLG-435): "your Claude", "Kayra's Codex",
 * "bob's Claude (Opus)". Nothing user-facing writes "Claude" itself: it says the agent's label,
 * so a Codex or a local model is named as what it is. Missing ref: Claude (an older Mac's).
 * Browser-safe, imports types only: the Mac app and the phone import it.
 */

export interface AgentLabelOptions {
  /** Add the model: "bob's Claude (Opus)". */
  readonly model?: boolean;
  /** Start of a sentence: "Your Claude". */
  readonly capital?: boolean;
}

/** Model families whose makers write them in their own way. */
const BRANDS: Readonly<Record<string, string>> = { deepseek: 'DeepSeek', glm: 'GLM', minimax: 'MiniMax' };

/** Model ids as people say them: "opus" → "Opus", "gpt-5" → "GPT-5", "claude-sonnet-4-5" → "Sonnet 4.5", OpenCode's "anthropic/claude-sonnet-4-5" the same (its provider isn't said). */
export function modelName(model: string): string {
  // Every provider before it goes (a router's too: openrouter/deepseek/deepseek-r1).
  const m = model.trim().replace(/^(?:[\w.@-]+\/)+/, '').replace(/^claude-/i, '');
  if (/^gpt/i.test(m)) return m.replace(/^gpt/i, 'GPT');
  // A dated id's date ("-20250929") isn't said.
  const [first = '', ...rest] = m.split('-').filter((p) => !/^\d{8}$/.test(p));
  const version = rest.filter((p) => /^\d+$/.test(p)).join('.');
  // A short model code ("k2", "r1") in capitals, as its makers write it.
  const words = rest.filter((p) => !/^\d+$/.test(p)).map((w) => (/^[a-z]\d/.test(w) ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  return [BRANDS[first.toLowerCase()] ?? first.charAt(0).toUpperCase() + first.slice(1), ...words, version].filter(Boolean).join(' ');
}

/** The runtime local endpoints run under, and the start of a Codex or OpenCode local model value (local-endpoints.ts; repeated: this file imports types only). */
const LOCAL = 'local';
const LOCAL_AGENT_PREFIX = 'local:';

/**
 * The model a run on a local endpoint uses, as its server knows it ("qwen3.8-flash-next"): Claude
 * Code on a local model (this Mac's endpoints, a factory's models used here, or a factory's local
 * runner), or Codex and OpenCode on one ("local:<endpoint>/<model>"). Undefined for a run on a
 * subscription or a provider. The endpoint id before it isn't said.
 */
export function localModelOf(ref: { readonly runtime: string; readonly model?: string | undefined } | undefined): string | undefined {
  const value = ref?.model?.trim();
  if (!ref || !value) return undefined;
  const local = ref.runtime === LOCAL ? value : value.startsWith(LOCAL_AGENT_PREFIX) ? value.slice(LOCAL_AGENT_PREFIX.length) : undefined;
  // The endpoint id (or any path) before it isn't said: "ollama/qwen3" and "hf.co/org/qwen3" are qwen3's.
  const model = local?.split('/').filter(Boolean).at(-1);
  return model || undefined;
}

/** A label nobody chose (the runtime's own name): a run on a local model says the model instead. */
export function isGenericLabel(ref: AgentRef): boolean {
  const label = ref.label.trim().toLowerCase();
  return label === LOCAL || label === 'claude' || Object.values(RUNTIME_NAMES).some((n) => n.toLowerCase() === label) || label === ref.model?.toLowerCase();
}

/** A local model's id as people read it: "qwen3.8-flash-next" → "Qwen3.8 Flash Next" (its version kept as it is). */
export function modelTitle(model: string): string {
  return model
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => BRANDS[w.toLowerCase()] ?? (/^gpt/i.test(w) ? `GPT${w.slice(3)}` : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Where a local model lives, from its endpoint's label: "lucebox’s models" → "Lucebox", "Lucebox · qwen3" → "Lucebox". */
export function placeName(label: string): string {
  const place = (label.split(' · ')[0] ?? '').replace(/\s*[’']s models$/i, '').trim();
  return place.charAt(0).toUpperCase() + place.slice(1);
}

/** A local model with where it lives, as screens say it: "Lucebox · Qwen3.8 Flash Next" (no place: just the model). Fits an agent's label. */
export function localSpeaker(place: string | undefined, model: string): string {
  const where = place ? placeName(place) : '';
  return (where ? `${where} · ${modelTitle(model)}` : modelTitle(model)).slice(0, 64);
}

/** The place a local run's agent names ("Lucebox" of "Lucebox · Qwen3.8 Flash Next"), for its mark. */
export function localPlaceOf(ref: AgentRef | undefined): string | undefined {
  if (!ref || !localModelOf(ref) || isGenericLabel(ref)) return undefined;
  const at = ref.label.indexOf(' · ');
  return at > 0 ? ref.label.slice(0, at) : undefined;
}

/**
 * Just the agent: "Claude", or "Codex (GPT-5)" with `model`. A run on a local model is named by where
 * it lives and its model ("Lucebox · Qwen3.8 Flash Next", the label the daemon gives it), never by the
 * harness it runs in; a label nobody chose says the model alone.
 */
export function agentName(ref: AgentRef | undefined, opts: Pick<AgentLabelOptions, 'model'> = {}): string {
  const r = ref ?? CLAUDE_AGENT;
  const local = localModelOf(r);
  if (local) return isGenericLabel(r) ? modelTitle(local) : r.label;
  return opts.model && r.model ? `${r.label} (${modelName(r.model)})` : r.label;
}

/**
 * Whose agent it is, as one phrase. `self`: it's yours ("your Codex"); else `owner`'s
 * ("mia's Codex"); no owner: just its name.
 */
export function agentLabel(ref: AgentRef | undefined, owner: string | undefined, self: boolean, opts: AgentLabelOptions = {}): string {
  const name = agentName(ref, opts);
  const phrase = self ? `your ${name}` : owner ? `${owner}'s ${name}` : name;
  return opts.capital ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;
}

/** What each runtime is called. */
export const RUNTIME_NAMES: Readonly<Record<string, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', copilot: 'Copilot', antigravity: 'Antigravity', local: 'Local model' };

/**
 * A message's small badge: what runs the agent, when its name doesn't already say it, and the
 * model ("Opus", "Codex · GPT-5" for an agent its owner named "Helper"). Nothing to add: undefined.
 */
export function agentBadge(ref: AgentRef | undefined): string | undefined {
  if (!ref) return undefined;
  const local = localModelOf(ref);
  // A local model's name is the speaker: the badge says what runs it ("via Claude Code").
  if (local) return `via ${harnessName(ref.runtime)}`;
  const runtime = RUNTIME_NAMES[ref.runtime] ?? ref.runtime;
  const parts = [runtime.toLowerCase() === ref.label.toLowerCase() ? '' : runtime, ref.model ? modelName(ref.model) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

/** The app a run goes through: Claude Code for Claude and a local model, else the runtime's name. */
export function harnessName(runtime: string | undefined): string {
  return runtime === undefined || runtime === 'claude' || runtime === LOCAL ? 'Claude Code' : (RUNTIME_NAMES[runtime] ?? runtime);
}
