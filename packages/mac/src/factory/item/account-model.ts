import { AGENTS, type FactoryAgent, type FactoryView, type RunsWith } from '../../../../../src/shared/factory.js';
import { keyOf } from './runs-with-model.js';

/**
 * Whose account a model runs on, on a factory (BLG-1589), as the model selector lists it: each
 * agent's models under Mine (your own sign-in there) and under the factory's own subscription or key,
 * and the factory's local models in a group of their own. A group that can't run stays listed, greyed,
 * with why. Only your own sign-in and the factory's own accounts are offered: never another member's.
 * A selector row maps to a RunsWith and back (pure; tests/factory-model-account.test.ts).
 */

export interface AccountGroup {
  /** The pick's key as kept per factory (runs-with-pick.ts): `mine:claude`, `factory:<id>`, `local:<endpoint>:<model>`. */
  readonly key: string;
  readonly account: 'mine' | 'factory' | 'local';
  /** The selector's group header: "Mine", "build-box’s Claude Max", "On build-box". */
  readonly label: string;
  readonly runsWith: RunsWith;
  /** Why it can't run (greyed with this). */
  readonly why?: string;
  /** What fixes it: your sign-in there. */
  readonly signIn?: boolean;
}

export const AGENT_OF: Readonly<Record<string, FactoryAgent>> = Object.fromEntries(AGENTS.map((a) => [a, a]));

const AGENT_WORDS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** An agent's account groups on a factory: Mine, then each of the factory's own (or why it has none). */
export function accountGroups(view: Pick<FactoryView, 'name' | 'you' | 'runners'>, agent: FactoryAgent): AccountGroup[] {
  const mine: RunsWith = { kind: 'mine', agent };
  const signedIn = view.you.signIns.includes(agent);
  const own = view.runners.flatMap((r): AccountGroup[] => {
    if ((r.kind !== 'subscription' && r.kind !== 'key') || r.agent !== agent) return [];
    const runsWith: RunsWith = { kind: 'factory', id: r.id };
    return [{ key: keyOf(runsWith), account: 'factory', label: r.label, runsWith }];
  });
  return [
    { key: keyOf(mine), account: 'mine', label: 'Mine', runsWith: mine, ...(signedIn ? {} : { why: `Not signed in on ${view.name}`, signIn: true }) },
    ...(own.length ? own : [{ key: `factory:none:${agent}`, account: 'factory' as const, label: `${view.name}’s`, runsWith: { kind: 'factory' as const, id: 'none' }, why: `${view.name} has no ${AGENT_WORDS[agent]} of its own` }]),
  ];
}

/** The factory's local models, each its own row in one group "On build-box". */
export function localRows(view: Pick<FactoryView, 'name' | 'runners'>): AccountGroup[] {
  return view.runners.flatMap((r): AccountGroup[] => {
    if (r.kind !== 'local') return [];
    const runsWith: RunsWith = { kind: 'local', endpoint: r.endpoint, model: r.model };
    return [{ key: keyOf(runsWith), account: 'local', label: r.model, runsWith }];
  });
}

/** What a selector row runs with: its group's account. A greyed group runs with nothing. */
export const runsWithOfRow = (group: AccountGroup): RunsWith | undefined => (group.why ? undefined : group.runsWith);

/** Where a RunsWith sits in the selector: its agent (none for a local model) and its group's key. Unknown: undefined. */
export function rowOfRunsWith(view: Pick<FactoryView, 'name' | 'you' | 'runners'>, runsWith: RunsWith): { readonly agent?: FactoryAgent; readonly key: string } | undefined {
  if (runsWith.kind === 'local') {
    const row = localRows(view).find((g) => g.key === keyOf(runsWith));
    return row ? { key: row.key } : undefined;
  }
  if (runsWith.kind === 'mine') return { agent: runsWith.agent, key: keyOf(runsWith) };
  const runner = view.runners.find((r) => r.id === runsWith.id);
  return runner && (runner.kind === 'subscription' || runner.kind === 'key') ? { agent: runner.agent, key: keyOf(runsWith) } : undefined;
}

/** The chip's account mark: yours (your avatar) or the factory's (its mark), and its words for the tooltip. */
export function accountWords(view: Pick<FactoryView, 'name' | 'runners'>, runsWith: RunsWith | undefined): { readonly mine: boolean; readonly words: string } | undefined {
  if (!runsWith) return undefined;
  if (runsWith.kind === 'mine') return { mine: true, words: `Your own ${AGENT_WORDS[runsWith.agent]} on ${view.name}` };
  if (runsWith.kind === 'local') return { mine: false, words: `${runsWith.model} on ${view.name}` };
  return { mine: false, words: view.runners.find((r) => r.id === runsWith.id)?.label ?? `${view.name}’s own` };
}
