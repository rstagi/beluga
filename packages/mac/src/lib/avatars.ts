import { useEffect, useSyncExternalStore } from 'react';
import type { AppState } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { type AvatarCache, createAvatarCache } from './avatar-cache.js';
import { useMaybeApp, useMaybeBeluga } from './beluga.js';

/**
 * Profile pictures (net/mesh/avatars.ts): the network says each person's by checksum, the bytes
 * come once through `network.avatar.get` and are kept in one cache (lib/avatar-cache.ts) for every
 * avatar that shows them (a picture never changes under its checksum, so nothing there goes stale).
 */

type Network = AppState['network'];

const byNetwork = new WeakMap<object, ReadonlyMap<string, string>>();

/** Who has which picture: you, your friends, the people in your groups. */
function avatarsOf(network: Network): ReadonlyMap<string, string> {
  const known = byNetwork.get(network);
  if (known) return known;
  const map = new Map<string, string>();
  for (const g of network.groups) for (const m of g.members) if (m.avatar) map.set(m.peerId, m.avatar);
  for (const f of network.friends) if (f.avatar) map.set(f.peerId, f.avatar);
  if (network.self?.avatar) map.set(network.self.peerId, network.self.avatar);
  byNetwork.set(network, map);
  return map;
}

const caches = new WeakMap<SocketClient, AvatarCache>();

/** This window's pictures (one cache per daemon link, so every avatar shares it). */
function cacheOf(client: SocketClient): AvatarCache {
  let cache = caches.get(client);
  if (!cache) {
    cache = createAvatarCache((sha) => client.api.network['avatar.get'](sha));
    caches.set(client, cache);
  }
  return cache;
}

/**
 * Someone's picture outside React (the sharer's overlay, call/overlay.ts): what's here already,
 * or undefined while it comes (`ready` is called once it has).
 */
export function avatarNow(client: SocketClient, peerId: string, ready: () => void): string | undefined {
  const sha = avatarsOf(client.store.getState().network).get(peerId);
  if (!sha) return undefined;
  const cache = cacheOf(client);
  const have = cache.get(sha);
  if (!have) void cache.load(sha).then((data) => data && ready());
  return have;
}

const noSubscribe = (): (() => void) => () => undefined;
const nothing = (): undefined => undefined;

/**
 * Someone's profile picture as a URL to draw, once it's here (undefined: show their initial).
 * Every avatar of the same person reads the same cache, so they all change together (BLG-1469).
 */
export function useAvatarUrl(peerId: string, skip = false): string | undefined {
  const beluga = useMaybeBeluga();
  const sha = useMaybeApp((s) => (skip ? undefined : avatarsOf(s.network).get(peerId)), undefined);
  const cache = beluga ? cacheOf(beluga.client) : undefined;
  const url = useSyncExternalStore(cache ? cache.subscribe : noSubscribe, cache && sha ? () => cache.get(sha) : nothing);
  useEffect(() => {
    if (cache && sha && !cache.get(sha)) void cache.load(sha);
  }, [cache, sha]);
  return url;
}
