import { useSyncExternalStore } from 'react';
import { channelOf } from '@beluga/core/store.js';
import { localPlaceOf, localSpeaker, placeName } from '@beluga/shared/agent-label.js';
import type { AgentRef } from '@beluga/protocol.js';
import { type FactoryItem, type FactoryView, type RunsWith, mayWork } from '@beluga/shared/factory.js';
import { useApp, useMachine } from '../../lib/beluga.js';
import { useFactories } from '../join/factories.js';
import { youIn } from '../page/page-model.js';
import { localModelIn, readPick, runsWithFor, subscribePick } from './runs-with-pick.js';
import { type OwnerAction, ownerActionWhy } from './owner-actions.js';

/**
 * The factory item on this page (BLG-1529): a chat, worktree, plan or sentinel on a factory you're in,
 * opened on that computer's pane (its id starts the factory's). Undefined anywhere else, so nothing
 * of a factory shows on your own work.
 */
export interface FactoryItemHere {
  readonly factory: FactoryView;
  readonly item: FactoryItem;
  readonly you: string | undefined;
  readonly mine: boolean;
  /** You may type and act in it (open, yours, or you were let in). */
  readonly mayWork: boolean;
}

export function useFactoryItem(): FactoryItemHere | undefined {
  const machine = useMachine();
  const channel = useApp((st) => channelOf(st.view));
  const self = useApp((st) => st.network.self?.peerId);
  const factories = useFactories();
  if (!machine || !channel.startsWith('ws:')) return undefined;
  const id = channel.slice(3);
  const factory = factories.find((f) => f.id.startsWith(machine));
  const item = factory?.items.find((it) => it.item.id === id);
  if (!factory || !item) return undefined;
  const you = youIn(factory, self);
  return { factory, item, you, mine: item.owned.owner === you, mayWork: you ? mayWork(item.owned, you) : item.owned.access === 'open' };
}

/** The factory this page is on (any page of its computer), for the Runs With chip. */
export function useFactoryHere(): FactoryView | undefined {
  const machine = useMachine();
  const factories = useFactories();
  return machine ? factories.find((f) => f.id.startsWith(machine)) : undefined;
}

/** The factory new work goes to when Runs on picked one (a computer's id is the start of the factory's key). */
export function useFactoryPicked(machine: string | undefined): FactoryView | undefined {
  const factories = useFactories();
  return machine ? factories.find((f) => f.id.startsWith(machine)) : undefined;
}

/** On a factory's page, or for new work Runs on sends to one (`picked`): what it runs with, read when it's sent (`{}` anywhere else). */
export function useRunsWithHere(picked?: FactoryView): () => { readonly runsWith?: RunsWith } {
  const factory = useFactoryHere() ?? picked;
  return () => {
    const runsWith = factory ? runsWithFor(factory) : undefined;
    return runsWith ? { runsWith } : {};
  };
}

/**
 * On a factory item: whether you may do `action` (Stop, Archive, Merge, Move, typing in the terminal),
 * and why not (its tooltip). Anywhere else: not on a factory, nothing to say.
 */
export function useOwnerWhy(action: OwnerAction): { readonly onFactory: boolean; readonly why?: string } {
  const here = useFactoryItem();
  if (!here) return { onFactory: false };
  const why = ownerActionWhy({ factory: here.factory, item: here.item, you: here.you }, action);
  return why ? { onFactory: true, why } : { onFactory: true };
}

/** On a factory's page whose Runs With is a local model: the agent the composer names ("Lucebox · Qwen3.8 Flash Next"). */
export function useFactoryLocalModel(): string | undefined {
  const factory = useFactoryHere();
  // Read again when the pick changes.
  useSyncExternalStore(subscribePick, () => (factory ? readPick(factory.id) : null));
  const model = factory ? localModelIn(runsWithFor(factory), factory.runners) : undefined;
  return factory && model ? localSpeaker(factory.name, model) : undefined;
}

/** A reply from a factory's local model (its place is a factory you're in): the factory's mark, not the llama's. */
export function useFactoryModelMark(agent: AgentRef | undefined): 'factory' | undefined {
  const factories = useFactories();
  const place = localPlaceOf(agent);
  return place && factories.some((f) => placeName(f.name) === place) ? 'factory' : undefined;
}
