import type { RunSettingsBridge } from '../agent/run-settings-tools.js';
import { factoryExtensionOf } from '../factory/host.js';
import { turnByOf } from '../factory/turns.js';
import { AGENTS, type Runner, type RunsWith } from '../shared/factory.js';
import type { Session } from './session.js';

/**
 * The run-settings tools' side in the daemon (BLG-1571): the same changes the composer's pickers
 * make. The model through the workbench (this conversation, from its next message); on a factory,
 * Runs With through the factory's own record (factory/runs-here.ts), never another member's sign-in.
 */

const WS = 'ws:';

/** A Runs With choice as the tools name it: its key, and what it is. */
export interface RunsWithOption {
  readonly key: string;
  readonly label: string;
  readonly runsWith: RunsWith;
}

const AGENT_WORDS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

/** The Runs With choices on a factory: the owner's own sign-ins, and the factory's own runners (never its GitHub, never a member's). */
export function runsWithOptions(runners: readonly Runner[]): RunsWithOption[] {
  const mine = AGENTS.map((agent): RunsWithOption => ({ key: `mine:${agent}`, label: `Your own ${AGENT_WORDS[agent]} sign-in there`, runsWith: { kind: 'mine', agent } }));
  const own = runners.flatMap((r): RunsWithOption[] => {
    if (r.kind === 'github') return [];
    if (r.kind === 'local') return [{ key: `local:${r.endpoint}:${r.model}`, label: r.label, runsWith: { kind: 'local', endpoint: r.endpoint, model: r.model } }];
    return [{ key: `factory:${r.id}`, label: r.label, runsWith: { kind: 'factory', id: r.id } }];
  });
  return [...mine, ...own];
}

/** A choice's key → what it runs with; one that isn't a choice here (another member's sign-in, a typo) is refused. */
export function pickRunsWith(key: string, runners: readonly Runner[]): RunsWithOption {
  const found = runsWithOptions(runners).find((o) => o.key === key);
  if (!found) throw new Error('That isn’t one of the choices here: only your own sign-in, the factory’s own subscriptions and keys, and its local models. Another member’s sign-in runs only their work. Read run_options for the choices.');
  return found;
}

export function runSettingsBridge(session: Session, channel?: string): RunSettingsBridge {
  const at = (): string => channel ?? session.host.currentChannel;
  const say = (text: string): void => session.store.dispatch({ type: 'system', channel: at(), text, level: 'info' });
  const factory = (): { readonly owner: string; readonly runners: readonly Runner[]; readonly set: (ws: string, r: RunsWith) => void } | undefined => {
    const ext = factoryExtensionOf(session);
    const owner = ext?.ownerOf?.(at());
    if (!ext || owner === undefined || !ext.runnerList || !ext.setRunsWith) return undefined;
    return { owner, runners: ext.runnerList(), set: ext.setRunsWith };
  };
  return {
    options: () => {
      const state = session.store.getState();
      const f = factory();
      const machines = (state as { machines?: ReadonlyArray<{ name: string }> }).machines ?? [];
      return {
        models: state.models.map((m) => ({ value: m.value, label: m.label })),
        ...(f ? { runsWith: runsWithOptions(f.runners).map((o) => ({ key: o.key, label: o.label })) } : {}),
        places: machines.map((m) => m.name),
      };
    },
    setModel: (model) => {
      const state = session.store.getState();
      const found = state.models.find((m) => m.value === model || m.label.toLowerCase() === model.toLowerCase());
      if (!found) throw new Error(`No model called ${model} here. Read run_options for the models.`);
      if (!at().startsWith(WS) || !session.workbench) throw new Error('Only a chat in a project or a worktree keeps its own model.');
      session.workbench.setModel(at(), found.value);
      say(`Switched to ${found.label} from the next message.`);
      return `Switched to ${found.label} from the next message. Say so in one line, then go on with what was asked.`;
    },
    setRunsWith: (choice) => {
      const f = factory();
      if (!f) throw new Error('What a chat runs with is picked only on a factory.');
      const picked = pickRunsWith(choice, f.runners);
      f.set(at().slice(WS.length), picked.runsWith);
      say(`Runs with ${picked.label} from the next message.`);
      return `Switched: it runs with ${picked.label} from the next message. Say so in one line, then go on with what was asked.`;
    },
  };
}

/** On a factory: this chat's owner, and the member whose message started this turn. */
export function factoryTurnOf(session: Session, channel?: string): { readonly owner: string; readonly turnBy: string | undefined } | undefined {
  const at = channel ?? session.host.currentChannel;
  const owner = factoryExtensionOf(session)?.ownerOf?.(at);
  return owner === undefined ? undefined : { owner, turnBy: turnByOf(session, at) };
}
