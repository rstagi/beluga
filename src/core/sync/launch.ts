import type { BodyInput } from '../../protocol.js';
import { computerName } from '../computer-name.js';
import type { RoomFiles } from '../room-files.js';
import type { ShareService } from '../shares.js';
import { type Store, peerName } from '../store.js';
import { knownFolders } from './known.js';
import { LocalFiles } from '../local-files.js';
import { FolderSync } from './service.js';
import { THIS_COMPUTER, upFirst } from '../../shared/assistant.js';

export interface SyncSessionParts {
  readonly store: Store;
  readonly files: RoomFiles;
  readonly shares: ShareService;
  readonly selfId: () => string;
  readonly send: (body: BodyInput, opts?: { to?: string }) => boolean;
  /** Where synced folders' state is kept (~/.beluga/sync); left out in tests: nothing is saved. */
  readonly dir?: string;
  /** Watch folders for changes (off in tests unless one asks). */
  readonly watch?: boolean;
  readonly trash?: string;
  /** The demo's pretend home, for Files' places. */
  readonly home?: string;
}

/** Synced folders and this Mac's own files for a session (BLG-1313). */
export function createFolderSync(parts: SyncSessionParts): { sync: FolderSync; local: LocalFiles } {
  const { store } = parts;
  const sync = new FolderSync({
    ...(parts.dir ? { dir: parts.dir } : {}),
    dispatch: (action) => store.dispatch(action),
    request: (to, body) => parts.files.request(to, body),
    send: parts.send,
    shares: parts.shares,
    selfId: parts.selfId,
    selfName: () => store.getState().self?.name ?? upFirst(THIS_COMPUTER),
    nameOf: (id) => peerName(store.getState(), id),
    folders: () => knownFolders(store.getState(), parts.selfId()),
    computerName,
    ...(parts.trash ? { trash: parts.trash } : {}),
    watch: parts.watch ?? Boolean(parts.dir),
  });
  return { sync, local: new LocalFiles(parts.dir, parts.home) };
}
