/**
 * Synced folders in the shared state (BLG-1313): the friends' folders you linked to a folder of
 * yours and how each is doing, who keeps your synced folders on their Mac, and what moved lately.
 * Browser-safe: types and a reducer only.
 */

/** What a linked folder is doing now. */
export type SyncPhase = 'synced' | 'syncing' | 'offline' | 'paused' | 'error';

/** A friend's folder kept in step with a folder on this Mac. */
export interface SyncLinkView {
  readonly owner: string;
  readonly ownerName: string;
  readonly share: string;
  /** What it's called (its folder's name on their Mac). */
  readonly label: string;
  /** The folder on this Mac it's kept in step with. */
  readonly localRoot: string;
  readonly phase: SyncPhase;
  /** In words, for the error and offline phases ("Theo's Mac is offline"). */
  readonly detail?: string;
  /** When both sides were last the same (epoch ms). */
  readonly lastSynced?: number;
  /** Files still to move in the run going now. */
  readonly pending?: number;
  /** Files in step, after the last run. */
  readonly files?: number;
  /** The folder holds more files than one sync carries: only the first ones are kept in step. */
  readonly truncated?: boolean;
}

/** One thing that moved in a synced folder. */
export interface SyncEvent {
  readonly id: string;
  /** Whose folder (your own id for folders you share). */
  readonly owner: string;
  readonly share: string;
  readonly ts: number;
  /** Who did it, in words ("Theo", "You"). */
  readonly who: string;
  readonly what: 'added' | 'changed' | 'removed' | 'conflict' | 'folder';
  readonly path: string;
  /** Which way it went, seen from this Mac: in (to this Mac), out (from it). */
  readonly dir: 'in' | 'out';
}

/** A file or folder a friend's copy doesn't have as you have it yet (BLG-1375). */
export interface BehindPath {
  readonly path: string;
  /** New here, changed here, or removed here (their copy still has it). */
  readonly what: 'new' | 'changed' | 'removed';
}

/** Whether a friend's copy of your synced folder is your latest (BLG-1375). */
export interface SyncPeerHas {
  readonly upToDate: boolean;
  /** When their Mac last caught up (epoch ms). */
  readonly syncedAt: number;
  /** What they don't have yet, when it can be told (the first ones), and how many in all. */
  readonly behind?: readonly BehindPath[];
  readonly behindCount?: number;
}

/** Someone keeping one of your synced folders on their Mac. */
export interface SyncPeer {
  readonly peerId: string;
  readonly lastSeen: number;
  /** Unset: their Mac hasn't said (an older Beluga, or not caught up since you started). */
  readonly has?: SyncPeerHas;
}

export interface SyncSlice {
  readonly syncLinks: readonly SyncLinkView[];
  readonly syncActivity: readonly SyncEvent[];
  /** Your synced folders (by share name): who keeps them in step, and when they last did. */
  readonly syncPeers: Readonly<Record<string, readonly SyncPeer[]>>;
}

export const initialSync: SyncSlice = { syncLinks: [], syncActivity: [], syncPeers: {} };

export type SyncAction =
  | { type: 'sync_links'; links: readonly SyncLinkView[] }
  | { type: 'sync_events'; events: readonly SyncEvent[] }
  | { type: 'sync_peer_seen'; share: string; peerId: string; at: number }
  | { type: 'sync_peer_has'; share: string; peerId: string; has: SyncPeerHas };

/** Most events kept (the oldest go first). */
export const SYNC_EVENTS_KEPT = 200;

export function reduceSync(state: SyncSlice, action: SyncAction): SyncSlice {
  switch (action.type) {
    case 'sync_links':
      return { ...state, syncLinks: action.links };
    case 'sync_events':
      return action.events.length ? { ...state, syncActivity: [...state.syncActivity, ...action.events].slice(-SYNC_EVENTS_KEPT) } : state;
    case 'sync_peer_seen':
    case 'sync_peer_has': {
      const peers = state.syncPeers[action.share] ?? [];
      const was = peers.find((p) => p.peerId === action.peerId);
      const now: SyncPeer = action.type === 'sync_peer_seen' ? { ...was, peerId: action.peerId, lastSeen: action.at } : { lastSeen: action.has.syncedAt, ...was, peerId: action.peerId, has: action.has };
      return { ...state, syncPeers: { ...state.syncPeers, [action.share]: [...peers.filter((p) => p.peerId !== action.peerId), now] } };
    }
  }
}

/** The key one folder's link and events go by. */
export const syncKey = (owner: string, share: string): string => `${owner}/${share}`;

/** A folder's events, newest first. */
export function eventsOf(state: SyncSlice, owner: string, share: string, max = 30): readonly SyncEvent[] {
  return state.syncActivity.filter((e) => e.owner === owner && e.share === share).slice(-max).reverse();
}

/**
 * Whether a path of your synced folder is behind on a friend's copy (BLG-1375): it, or something in it
 * (a folder), is one of what they don't have yet.
 */
export function isBehind(has: SyncPeerHas | undefined, rel: string): boolean {
  if (!has || has.upToDate || !has.behind) return false;
  const clean = rel.replace(/^\/+|\/+$/g, '');
  return has.behind.some((b) => !clean || b.path === clean || b.path.startsWith(`${clean}/`));
}
