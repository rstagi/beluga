import type { FactoryView, QueueItem, Runner, RunsWith } from '@beluga/shared/factory.js';

/**
 * What the factory's page shows (BLG-1528), worked out from a FactoryView. Pure and browser-safe:
 * the root's tests read it.
 */


/** Your peer id there: what the factory says, else the member whose id is this Beluga's on the network. */
export const youIn = (view: Pick<FactoryView, 'you' | 'members'>, self: string | undefined): string | undefined => view.you.peerId ?? view.members.find((m) => m.peerId === self)?.peerId;

/** The queue as the page groups it: running now, waiting (in their places), finished since yesterday. */
export function queueGroups(queue: readonly QueueItem[], now: number): { running: QueueItem[]; waiting: QueueItem[]; finished: QueueItem[] } {
  const since = now - 24 * 3_600_000;
  return {
    running: queue.filter((q) => q.state === 'running'),
    waiting: queue.filter((q) => q.state === 'queued').sort((a, b) => a.position - b.position),
    finished: queue.filter((q) => (q.state === 'done' || q.state === 'failed' || q.state === 'stuck' || q.state === 'waiting') && q.at >= since),
  };
}

/** May you move or cancel this queue item: its owner, or an admin. */
export const mayManage = (view: Pick<FactoryView, 'you'>, item: Pick<QueueItem, 'owner'>, you: string | undefined): boolean => view.you.role === 'admin' || item.owner === you;

const AGENT_WORDS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

/** What a piece of work runs with, in words: "Theo’s own Claude", "build-box’s Claude Max", "qwen3-coder:30b on build-box". `whose`: "Theo’s", or "Your". */
export function runsWithWords(runsWith: RunsWith, runners: readonly Runner[], whose: string, factoryName: string): string {
  switch (runsWith.kind) {
    case 'mine':
      return `${whose} own ${AGENT_WORDS[runsWith.agent]}`;
    case 'factory':
      return runners.find((r) => r.id === runsWith.id)?.label ?? `${factoryName}’s own`;
    case 'local':
      return `${runsWith.model} on ${factoryName}`;
  }
}

/** How long since: "just now", "12 min", "3 h", "2 d". */
export function howLong(from: number, now: number): string {
  const min = Math.max(0, Math.round((now - from) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

/** Queue limits as plain-word presets: how much runs at once in all, and per person. */
export const LIMIT_PRESETS = [
  { id: 'gentle', label: 'Gentle', detail: 'A small computer, or one used for other things too.', running: 2, perMember: 1 },
  { id: 'balanced', label: 'Balanced', detail: 'Most teams: everyone gets a turn soon.', running: 4, perMember: 2 },
  { id: 'busy', label: 'Busy', detail: 'A big server: many runs at once.', running: 8, perMember: 3 },
] as const;

/** The preset these limits are, or none (a slider moved them). */
export const presetOf = (limits: FactoryView['limits']): string | undefined => LIMIT_PRESETS.find((p) => p.running === limits.running && p.perMember === limits.perMember)?.id;

/** The invite a teammate gets in a DM: its link (the card) and its code. */
export const inviteMessage = (factoryName: string, link: string, code: string): string => `Join ${factoryName}, our factory: ${link} (or the code ${code})`;
