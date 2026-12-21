import { useMemo } from 'react';
import type { Places } from '@beluga/core/local-files.js';
import { knownFolders } from '@beluga/core/sync/known.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Avatar, Button, cx } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { type Where, whoSees } from './files-page-model.js';
import { goFiles, useFilesWhere } from './files-where.js';
import s from './files-page.module.css';

const PLACE_ICONS: Record<Places['places'][number]['id'], IconName> = { desktop: 'desktop', documents: 'fileText', downloads: 'download', icloud: 'cloud', home: 'home', applications: 'grid' };
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * The sidebar in Files mode (BLG-1313): this Mac's places, the folders you share, and the ones shared
 * with you. A click shows the folder on the Files page.
 */
export function FilesSidebar() {
  const { ui } = useBeluga();
  const actions = useActions();
  const { places, where } = useFilesWhere();
  const onFiles = useApp((st) => st.view.kind === 'files');
  const onGo = (w: Where): void => {
    goFiles(w);
    if (!onFiles) actions.run({ type: 'view', view: { kind: 'files' } });
  };
  const home = useApp((st) => st.home);
  const mine = useApp((st) => st.myShares);
  const links = useApp((st) => st.syncLinks);
  const selfId = useApp((st) => st.selfId);
  const friendFolders = useApp((st) => st.friendFolders);
  const peers = useApp((st) => st.peers);
  const offers = useApp((st) => st.offers);
  const network = useApp((st) => st.network);
  const theirs = useMemo(() => knownFolders({ friendFolders, peers, offers, network }, selfId), [friendFolders, peers, offers, network, selfId]);
  // Packs made for one friend (a copy, a handoff) live in Beluga's own folder: not folders you share.
  const shared = mine.filter((m) => !/[\\/]\.beluga[\\/]/.test(m.root));
  const nameOf = (id: string): string => peers.find((p) => p.peerId === id)?.name ?? network.friends.find((f) => f.peerId === id)?.name ?? 'someone';
  const isLocal = (p: string): boolean => where?.kind === 'local' && where.path === p;

  return (
    <nav className={s.side} aria-label="Places and shared folders">
      <div className={s.sideScroll}>
        <div className={s.sideTitle}>Places</div>
        {(places?.places ?? []).map((p) => (
          <button key={p.id} type="button" className={cx(s.sideRow, onFiles && isLocal(p.path) && s.sideOn)} onClick={() => onGo({ kind: 'local', path: p.path })} title={p.path}>
            <Icon name={PLACE_ICONS[p.id]} size={15} className={s.sideIcon} />
            <span className={s.sideText}>
              <span className={s.sideName}>{p.label}</span>
            </span>
            {places?.start === p.path ? <Icon name="star" size={11} className={s.sideIcon} aria-label="Files opens here" /> : null}
          </button>
        ))}

        <div className={s.sideTitle}>Shared by You</div>
        {shared.length ? (
          shared.map((m) => (
            <button key={m.name} type="button" className={cx(s.sideRow, onFiles && isLocal(m.root) && s.sideOn)} onClick={() => onGo({ kind: 'local', path: m.root })} title={m.root}>
              <Icon name={m.sync ? 'sync' : 'folder'} size={15} className={s.sideIcon} />
              <span className={s.sideText}>
                <span className={s.sideName}>{baseName(m.root)}</span>
                <span className={s.sideSub}>
                  {m.sync ? 'Synced with ' : 'Read-only for '}
                  {whoSees(m, nameOf)}
                </span>
              </span>
            </button>
          ))
        ) : (
          <div className={s.sideEmpty}>Folders you share show here.</div>
        )}

        <div className={s.sideTitle}>Shared with You</div>
        {theirs.length ? (
          theirs.map((f) => {
            const link = links.find((l) => l.owner === f.owner && l.share === f.share);
            const on = onFiles && where?.kind === 'remote' && where.owner === f.owner && where.share === f.share;
            return (
              <button key={`${f.owner}/${f.share}`} type="button" className={cx(s.sideRow, on && s.sideOn)} onClick={() => onGo({ kind: 'remote', owner: f.owner, share: f.share, path: '', label: f.label, ownerName: f.ownerName })}>
                <Avatar name={f.ownerName} id={f.owner} size={18} />
                <span className={s.sideText}>
                  <span className={s.sideName}>{f.label}</span>
                  <span className={s.sideSub}>
                    {f.ownerName} · {link ? (link.phase === 'offline' ? 'waiting' : link.phase === 'error' ? 'needs a look' : link.phase === 'paused' ? 'paused' : 'synced here') : f.sync ? 'synced folder' : 'read-only'}
                  </span>
                </span>
                {link ? <Icon name={link.phase === 'error' ? 'alert' : 'sync'} size={12} className={s.sideIcon} /> : null}
              </button>
            );
          })
        ) : (
          <div className={s.sideEmpty}>When friends share folders with you, they show here.</div>
        )}
      </div>
      <div className={s.sideFoot}>
        <Button icon="share" onClick={() => ui.openMenu({ kind: 'share_folder', launchDir: home, mine })}>
          Share a Folder…
        </Button>
      </div>
    </nav>
  );
}
