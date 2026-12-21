import { AGENTS, type FactoryAgent, type FactoryView, type RunsWith } from '@beluga/shared/factory.js';

/**
 * The Runs With choices on a factory (BLG-1529): your own sign-ins there, the factory's own
 * subscriptions and keys, and each local model on it. One that can't run says why. Pure.
 */

export interface RunsWithChoice {
  readonly key: string;
  readonly label: string;
  /** Which of the four kinds: your sign-in, its subscription, its key, a local model. */
  readonly group: 'mine' | 'subscription' | 'key' | 'local';
  readonly runsWith: RunsWith;
  /** Why it can't run now (greyed with this). */
  readonly why?: string;
}

const AGENT_WORDS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

export const keyOf = (r: RunsWith): string => (r.kind === 'mine' ? `mine:${r.agent}` : r.kind === 'factory' ? `factory:${r.id}` : `local:${r.endpoint}:${r.model}`);

export function runsWithChoices(view: Pick<FactoryView, 'name' | 'you' | 'runners'>): RunsWithChoice[] {
  const mine = AGENTS.map((agent): RunsWithChoice => {
    const runsWith = { kind: 'mine', agent } as const;
    const signedIn = view.you.signIns.includes(agent);
    return { key: keyOf(runsWith), label: `My ${AGENT_WORDS[agent]}`, group: 'mine', runsWith, ...(signedIn ? {} : { why: 'Not signed in there' }) };
  });
  // The factory's GitHub sign-in is for clones, not an agent: never a Runs With.
  const own = view.runners.flatMap((r): RunsWithChoice[] => {
    if (r.kind === 'github') return [];
    if (r.kind === 'local') {
      const runsWith = { kind: 'local', endpoint: r.endpoint, model: r.model } as const;
      return [{ key: keyOf(runsWith), label: r.label, group: 'local', runsWith }];
    }
    const runsWith = { kind: 'factory', id: r.id } as const;
    return [{ key: keyOf(runsWith), label: r.label, group: r.kind, runsWith }];
  });
  return [...mine, ...own];
}

/** What new work runs with when nothing was chosen: your first sign-in there, else the factory's first own. */
export function defaultChoice(choices: readonly RunsWithChoice[]): RunsWithChoice | undefined {
  return choices.find((c) => c.group === 'mine' && !c.why) ?? choices.find((c) => c.group !== 'mine' && !c.why);
}

/** What new work on this factory runs with: the pick kept for it (one that can run), else the default. */
export function chosenChoice(choices: readonly RunsWithChoice[], stored: string | null): RunsWithChoice | undefined {
  return choices.find((c) => c.key === stored && !c.why) ?? defaultChoice(choices);
}
