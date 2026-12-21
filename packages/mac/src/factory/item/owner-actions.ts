import { mayActOn } from '@beluga/factory/owner-rule.js';
import type { FactoryItem, FactoryView } from '@beluga/shared/factory.js';

/**
 * Stop, Archive, Merge, Move and typing in the terminal on a factory item (BLG-1572): only its owner,
 * whom they let in, or an admin. The buttons stay, disabled, with why in their tooltip. They ask the
 * same rule the daemon enforces (factory/owner-rule.ts), so the screen and the factory agree.
 */

export const OWNER_ACTIONS = ['stop', 'archive', 'merge', 'move', 'type'] as const;
export type OwnerAction = (typeof OWNER_ACTIONS)[number];

/** The daemon method each action is checked as. */
const METHOD: Readonly<Record<OwnerAction, string>> = {
  stop: 'session.stopAgent',
  archive: 'workspaces.archive',
  merge: 'workspaces.merge',
  move: 'workspaces.movePack',
  type: 'terminals.shell',
};

const VERB: Readonly<Record<OwnerAction, string>> = { stop: 'stop', archive: 'archive', merge: 'merge', move: 'move', type: 'type in' };

export interface ItemSide {
  readonly factory: Pick<FactoryView, 'you' | 'members'>;
  readonly item: Pick<FactoryItem, 'owned'>;
  /** Your peer id there. */
  readonly you: string | undefined;
}

/** Why you may not do `action` on this item (its tooltip), or undefined: you may. */
export function ownerActionWhy(side: ItemSide, action: OwnerAction): string | undefined {
  const admin = side.factory.you.role === 'admin';
  if (mayActOn(METHOD[action], side.item.owned, side.you, admin)) return undefined;
  const owner = side.item.owned.owner ? (side.factory.members.find((m) => m.peerId === side.item.owned.owner)?.name ?? 'its owner') : 'the factory';
  return `Only ${owner} or an admin can ${VERB[action]} this`;
}

/** Each action's why-not on this item (an empty object: all allowed). */
export function ownerActionsWhy(side: ItemSide): Partial<Record<OwnerAction, string>> {
  return Object.fromEntries(OWNER_ACTIONS.flatMap((a) => {
    const why = ownerActionWhy(side, a);
    return why ? [[a, why]] : [];
  }));
}

const ordinal = (n: number): string => {
  const tens = n % 100;
  const end = tens >= 11 && tens <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${end}`;
};

/** A waiting item's place in the factory's queue ("Next in line", "3rd in line"), or undefined: not waiting. */
export function queuePlaceWords(queue: FactoryView['queue'] | undefined, wsId: string): string | undefined {
  const at = queue?.find((q) => q.state === 'queued' && (q.id === `ws:${wsId}` || q.id === wsId));
  if (!at) return undefined;
  return at.position <= 1 ? 'Next in line' : `${ordinal(at.position)} in line`;
}

/**
 * What a board task on a factory offers you: `free` Claim; `yours` Start Here and Release;
 * `release` someone else's, which you as an admin may release; `held` someone else's.
 */
export function taskClaimState(task: { readonly claimedBy?: string | undefined }, you: string | undefined, admin: boolean): 'free' | 'yours' | 'release' | 'held' {
  if (!task.claimedBy) return 'free';
  if (task.claimedBy === you) return 'yours';
  return admin ? 'release' : 'held';
}
