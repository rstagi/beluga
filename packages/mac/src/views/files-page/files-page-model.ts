import type { MyShare } from '@beluga/core/store.js';
import { type SyncEvent, type SyncLinkView, type SyncPeer, isBehind } from '@beluga/core/sync/sync-store.js';

/**
 * The Files page's words and shapes (BLG-1313), kept apart from the screen so they're tested:
 * where a folder is, how a synced folder is doing, and what moved.
 */

/** What the page shows: a folder of this Mac, or a friend's folder (over the network). */
export type Where =
  | { readonly kind: 'local'; readonly path: string }
  | { readonly kind: 'remote'; readonly owner: string; readonly share: string; readonly path: string; readonly label: string; readonly ownerName: string };

export interface Crumb {
  readonly label: string;
  readonly path: string;
}

const sep = (p: string): string => (p.includes('\\') && !p.includes('/') ? '\\' : '/');

/** "~/Desktop/Key and Board" for a path in your home, else the path. */
export function tilde(home: string, p: string): string {
  if (!home) return p;
  if (p === home) return '~';
  return p.startsWith(home + sep(p)) ? `~${p.slice(home.length)}` : p;
}

/** The folders above a path, each a click away: from your home's name when it's in there, else from the disk's top. */
export function localCrumbs(home: string, p: string, homeName: string): Crumb[] {
  const s = sep(p);
  const inHome = Boolean(home) && (p === home || p.startsWith(home + s));
  const start = inHome ? home : p.match(/^[A-Za-z]:\\/) ? p.slice(0, 3) : '/';
  const rest = p.slice(start.length).split(/[\\/]/).filter(Boolean);
  const first: Crumb = { label: inHome ? homeName : start === '/' ? 'Macintosh HD' : start, path: start };
  return rest.reduce<Crumb[]>((acc, name) => [...acc, { label: name, path: `${acc[acc.length - 1]!.path.replace(/[\\/]$/, '')}${s}${name}` }], [first]);
}

/** A friend's folder's crumbs: its name, then the folders in it. */
export function remoteCrumbs(label: string, p: string): Crumb[] {
  const parts = p.split('/').filter(Boolean);
  return [{ label, path: '' }, ...parts.map((name, i) => ({ label: name, path: parts.slice(0, i + 1).join('/') }))];
}

/** "just now", "4 min ago", "2 h ago", "yesterday", "Dec 3". */
export function ago(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  if (h < 48) return 'yesterday';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A file's date in a list: today's time, else its day. */
export function shortDate(ts: number, now: number): string {
  const d = new Date(ts);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}

export type Tone = 'ok' | 'info' | 'warn' | 'error' | 'muted';

export interface SyncWords {
  readonly title: string;
  readonly detail: string;
  readonly tone: Tone;
  /** Spins while files move. */
  readonly busy?: boolean;
}

const files = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`;

/** How a linked folder is doing, in words. */
export function syncWords(link: SyncLinkView, now: number): SyncWords {
  switch (link.phase) {
    case 'syncing':
      return { title: link.pending ? `Syncing ${files(link.pending)}…` : 'Checking for changes…', detail: `With ${link.ownerName}’s Mac`, tone: 'info', busy: true };
    case 'offline':
      return { title: `Waiting for ${link.ownerName}`, detail: link.detail ?? `${link.ownerName}’s computer is offline. Changes sync when you’re both online.`, tone: 'warn' };
    case 'paused':
      return { title: 'Paused', detail: 'Changes on either Mac wait until you resume.', tone: 'muted' };
    case 'error':
      return { title: 'Couldn’t sync', detail: link.detail ?? 'Something went wrong. Try Sync Now.', tone: 'error' };
    case 'synced': {
      const count = link.files !== undefined ? `${files(link.files)} · ` : '';
      const when = link.lastSynced ? `checked ${ago(link.lastSynced, now)}` : 'checked just now';
      return { title: 'Up to date', detail: `${count}${when}${link.truncated ? ' · only the first 10,000 files sync' : ''}`, tone: 'ok' };
    }
  }
}

const VERBS: Record<SyncEvent['what'], string> = { added: 'added', changed: 'changed', removed: 'removed', conflict: 'kept both copies of', folder: 'made the folder' };

/** "Theo added plan.md". */
export function eventWords(e: SyncEvent): string {
  const name = e.path.split('/').pop() ?? e.path;
  return `${e.who} ${VERBS[e.what]} ${name}`;
}

/** The shared folder of yours a folder of this Mac is in (the deepest one), if any. */
export function shareAt(mine: readonly MyShare[], p: string): MyShare | undefined {
  return mine
    .filter((m) => p === m.root || p.startsWith(`${m.root.replace(/[\\/]$/, '')}${sep(p)}`))
    .sort((a, b) => b.root.length - a.root.length)[0];
}

/** Who sees a folder you share: "Theo", "Theo and Mia", "everyone in the room". */
export function whoSees(share: MyShare, nameOf: (id: string) => string): string {
  if (!share.private) return 'everyone in the room';
  const names = (share.allowed ?? []).map(nameOf);
  if (!names.length) return 'nobody yet';
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Who keeps a copy of your synced folder, in words ("Theo keeps a copy · synced 2 min ago"). */
export function peerWords(peer: SyncPeer, name: string, now: number): string {
  const has = peer.has;
  if (!has) return `${name} keeps a copy · synced ${ago(peer.lastSeen, now)}`;
  if (has.upToDate) return `${name} has your latest · synced ${ago(has.syncedAt, now)}`;
  const n = has.behindCount ?? 0;
  const waiting = n ? ` · ${n === 1 ? '1 change' : `${n} changes`} not there yet` : '';
  return `${name} doesn’t have your latest yet${waiting} · last synced ${ago(has.syncedAt, now)}`;
}

/** How sure the up-to-date state of a friend's copy is (BLG-1375): theirs is yours, it's behind, or their Mac hasn't said. */
export function peerState(peer: SyncPeer | undefined): 'latest' | 'behind' | 'unknown' {
  if (!peer?.has) return 'unknown';
  return peer.has.upToDate ? 'latest' : 'behind';
}

/** The people whose copy lacks `rel` (a path in your synced folder, '' for all of it) yet (BLG-1375). */
export function behindFor(peers: readonly SyncPeer[], rel: string, nameOf: (id: string) => string): string[] {
  return peers.filter((p) => isBehind(p.has, rel)).map((p) => nameOf(p.peerId));
}

/** "Theo", "Theo and Mia", "Theo, Mia and 2 others". */
export function namesText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** Where a friend's folder goes on this Mac when you pick a parent folder: in it, under its own name (unless that's the one picked). */
export function linkTarget(picked: string, label: string): string {
  const s = sep(picked);
  const clean = label.replace(/[\\/:]/g, '-').trim() || 'Shared Folder';
  const base = picked.replace(/[\\/]+$/, '');
  return base.split(/[\\/]/).pop() === clean ? base : `${base}${s}${clean}`;
}
