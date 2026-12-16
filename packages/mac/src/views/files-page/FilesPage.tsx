import { Empty } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { Viewer } from '../FilesView.js';
import { goFiles as go, useFilesWhere } from './files-where.js';
import { LocalFolder } from './LocalFolder.js';
import { RemoteFolder } from './RemoteFolder.js';
import s from './files-page.module.css';

/**
 * The Files page (BLG-1313): a file browser for this Mac that also holds your shared folders and
 * the ones friends share with you, synced or read-only. A file opens beside the list. Its places
 * and shares are the sidebar's Files mode (FilesSidebar).
 */
export function FilesPage() {
  const viewer = useApp((st) => st.viewer);
  const { places, where } = useFilesWhere();
  // A file of the folder left behind closes with it; the open file stays while you look around.
  const narrow = Boolean(viewer);
  const homeName = places?.places.find((p) => p.id === 'home')?.label ?? 'Home';

  return (
    <div className={s.page}>
      <section className={`${s.main} ${narrow ? s.withViewer : ''}`} aria-label="Folder">
        {where?.kind === 'local' ? (
          <LocalFolder key={where.path} path={where.path} home={places?.home ?? ''} homeName={homeName} narrow={narrow} onGo={go} />
        ) : where?.kind === 'remote' ? (
          <RemoteFolder at={where} narrow={narrow} onGo={go} />
        ) : null}
      </section>
      {viewer ? (
        <div className={s.viewerPane}>
          <Viewer viewer={viewer} />
        </div>
      ) : where ? null : (
        <div className={s.viewerPane}>
          <Empty icon="folder" title="Opening Files…" />
        </div>
      )}
    </div>
  );
}
