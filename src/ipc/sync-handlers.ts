import type { Session } from '../core/session.js';
import type { Args } from './api.js';

/** What each method in sync-api.ts does: this Mac's own files, and synced folders (BLG-1313). */

type SyncMethod =
  | 'files.places'
  | 'files.listLocal'
  | 'files.setStartFolder'
  | 'files.newFolder'
  | 'files.renameLocal'
  | 'files.trashLocal'
  | 'files.copyInto'
  | 'files.putInto'
  | 'files.newRemoteFolder'
  | 'files.removeRemote'
  | 'sync.link'
  | 'sync.unlink'
  | 'sync.pause'
  | 'sync.now'
  | 'sync.shares'
  | 'sync.keepHere'
  | 'sync.leaveHere';
type SyncHandlers = { readonly [M in SyncMethod]: (s: Session, ...args: Args<M>) => unknown };

export const SYNC_HANDLERS = {
  'files.places': (s) => s.localFiles.places(),
  'files.listLocal': (s, dir, opts) => s.localFiles.list(dir, opts ?? {}),
  'files.setStartFolder': (s, dir) => s.localFiles.setStart(dir),
  'files.newFolder': (s, parent, name) => s.localFiles.newFolder(parent, name),
  'files.renameLocal': (s, at, name) => s.localFiles.rename(at, name),
  'files.trashLocal': (s, at) => s.localFiles.trash(at),
  'files.copyInto': (s, sources, dest) => s.localFiles.copyInto(sources, dest),
  'files.putInto': (s, owner, share, dir, sources) => s.sync.putInto(owner, share, dir, sources),
  'files.newRemoteFolder': (s, owner, share, at) => s.sync.newRemoteFolder(owner, share, at),
  'files.removeRemote': (s, owner, share, at) => s.sync.removeRemote(owner, share, at),
  'sync.link': (s, owner, share, dir) => s.sync.link(owner, share, dir),
  'sync.unlink': (s, owner, share) => s.sync.unlink(owner, share),
  'sync.pause': (s, owner, share, paused) => s.sync.pause(owner, share, paused),
  'sync.now': (s, owner, share) => s.sync.syncNow(owner, share),
  'sync.shares': (s) => s.sync.accountShares(),
  'sync.keepHere': (s, share, dir) => s.sync.keepHere(share, dir),
  'sync.leaveHere': (s, share) => s.sync.leaveHere(share),
} satisfies SyncHandlers;
