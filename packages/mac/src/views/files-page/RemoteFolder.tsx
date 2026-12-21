import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserRow, Location } from '@beluga/core/store.js';
import { knownFolders } from '@beluga/core/sync/known.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Icon } from '../../components/Icon.js';
import { Button, Empty, IconButton, cx } from '../../components/ui.js';
import { ActionsContext, type ActionItem } from '../../components/SpecMenu.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { saveFile } from '../../lib/files.js';
import { pickFiles } from '../../lib/projects.js';
import { fileManager, thisComputer } from '../../lib/os-words.js';
import { type Where, remoteCrumbs } from './files-page-model.js';
import { LinkCard, LinkOffer, ReadOnlyNote } from './SyncCards.js';
import { Crumbs } from './Crumbs.js';
import { useFolderDrop } from './use-folder-drop.js';
import s from './files-page.module.css';

type Remote = Extract<Where, { kind: 'remote' }>;
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const OFFLINE = /did not respond|not connected|offline/i;

/** A friend's folder, over the network (BLG-1313): its files, and its sync (adding, removing, a copy on this Mac). */
export function RemoteFolder({ at, narrow, onGo }: { at: Remote; narrow: boolean; onGo: (w: Where) => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const browser = useApp((st) => st.browser);
  const selfId = useApp((st) => st.selfId);
  const friendFolders = useApp((st) => st.friendFolders);
  const peers = useApp((st) => st.peers);
  const offers = useApp((st) => st.offers);
  const network = useApp((st) => st.network);
  const link = useApp((st) => st.syncLinks.find((l) => l.owner === at.owner && l.share === at.share));
  const known = useMemo(() => knownFolders({ friendFolders, peers, offers, network }, selfId).find((f) => f.owner === at.owner && f.share === at.share), [friendFolders, peers, offers, network, selfId, at.owner, at.share]);
  const sync = Boolean(known?.sync);
  const [selected, setSelected] = useState<number>();
  const list = useRef<HTMLDivElement>(null);
  const loc: Location = { owner: at.owner, share: at.share, path: at.path };

  useEffect(() => {
    setSelected(undefined);
    void api.files.browseTo(loc);
  }, [at.owner, at.share, at.path]);

  const here = browser.at && browser.at.owner === at.owner && browser.at.share === at.share && browser.at.path === at.path;
  const rows = here ? browser.rows.filter((r): r is BrowserRow & { target: Location } => r.target !== 'up') : [];
  const offline = Boolean(browser.error && OFFLINE.test(browser.error));
  const reload = (): void => void api.files.browseTo(loc);

  const run = (p: Promise<unknown>, done: string): void =>
    void p.then(
      () => {
        toast(client, done, 'success');
        reload();
      },
      (err: unknown) => toast(client, errorText(err), 'error'),
    );
  const open = (r: BrowserRow & { target: Location }): void => {
    if (r.dir) onGo({ ...at, path: r.target.path });
    else void api.files.open(r.target);
  };
  const put = (paths: readonly string[]): void => run(api.files.putInto(at.owner, at.share, at.path, [...paths]).then(String), `Sent ${paths.length === 1 ? 'it' : `${paths.length} items`} to ${at.ownerName}`);
  const addFiles = async (): Promise<void> => {
    const picked = await pickFiles(`Choose files to add to ${at.label}`);
    if (picked?.length) put(picked);
  };
  const newFolder = (): void => {
    const taken = new Set(rows.map((r) => r.label));
    const name = ['untitled folder', ...Array.from({ length: 50 }, (_, i) => `untitled folder ${i + 2}`)].find((n) => !taken.has(n)) ?? 'new folder';
    run(api.files.newRemoteFolder(at.owner, at.share, at.path ? `${at.path}/${name}` : name), `Made “${name}”`);
  };
  const remove = (r: BrowserRow & { target: Location }): void => run(api.files.removeRemote(at.owner, at.share, r.target.path), `Moved ${r.label} to ${at.ownerName}’s Trash`);
  const rowItems = (r: BrowserRow & { target: Location }): ActionItem[] => [
    { label: r.dir ? 'Open Folder' : 'Open', icon: r.dir ? 'folder' : 'file', onSelect: () => open(r) },
    ...(r.dir ? [] : [{ label: 'Save a Copy…', icon: 'download' as const, separate: true, onSelect: () => void saveFile(client, r.target) }]),
    ...(sync ? [{ label: 'Move to Trash', icon: 'trash' as const, danger: true, separate: true, hint: `On ${at.ownerName}’s Mac`, onSelect: () => remove(r) }] : []),
  ];
  const over = useFolderDrop(list, sync ? put : undefined);

  const onKey = (ev: KeyboardEvent): void => {
    const i = selected ?? -1;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      setSelected(Math.max(0, Math.min(rows.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1))));
    } else if (ev.key === 'Enter' && rows[i]) {
      ev.preventDefault();
      open(rows[i]!);
    } else if ((ev.key === 'ArrowLeft' || (ev.metaKey && ev.key === 'ArrowUp')) && at.path) {
      ev.preventDefault();
      onGo({ ...at, path: at.path.split('/').slice(0, -1).join('/') });
    }
  };

  return (
    <>
      <div className={s.head}>
        <Crumbs crumbs={remoteCrumbs(`${at.ownerName} · ${at.label}`, at.path)} onGo={(p) => onGo({ ...at, path: p })} />
        {sync ? <IconButton size="small" icon="plus" label="New Folder" onClick={newFolder} /> : null}
        {sync ? <IconButton size="small" icon="download" label={`Add Files to ${at.label}…`} onClick={() => void addFiles()} /> : null}
        <IconButton size="small" icon="refresh" label="Reload" onClick={reload} />
      </div>
      {link ? <LinkCard link={link} onOpenHere={() => onGo({ kind: 'local', path: link.localRoot })} /> : sync ? <LinkOffer owner={at.owner} share={at.share} label={at.label} ownerName={at.ownerName} /> : <ReadOnlyNote ownerName={at.ownerName} />}
      <div className={cx(s.contents, narrow && s.narrow)}>
        <div className={s.columns} aria-hidden>
          <span>Name</span>
          <span className={s.date} />
          <span className={s.size}>Size</span>
        </div>
        <div ref={list} className={s.list} role="listbox" tabIndex={0} aria-label={`Files in ${at.label}`} onKeyDown={onKey}>
          {over ? <div className={s.drop}>Add to {at.label}</div> : null}
          {offline ? (
            <Empty
              icon="clock"
              title={`${at.ownerName}’s Mac is offline`}
              detail={link ? `Your copy on ${thisComputer()} is still there. Changes sync when you’re both online.` : 'Their files show here when their computer is back online.'}
              action={link ? <Button size="small" onClick={() => onGo({ kind: 'local', path: link.localRoot })}>Open Your Copy</Button> : undefined}
            />
          ) : browser.error && here ? (
            <div className={s.error}>{browser.error}</div>
          ) : null}
          {rows.map((r, i) => (
            <ActionsContext key={`${r.label}:${i}`} items={() => rowItems(r)}>
              <div role="option" aria-selected={i === selected} className={cx(s.row, i === selected && s.rowOn)} onClick={() => setSelected(i)} onDoubleClick={() => open(r)} title={r.label}>
                <span className={s.name}>
                  <Icon name={r.dir ? 'folder' : 'file'} size={14} className={r.dir ? s.dirIcon : s.fileIcon} />
                  <span className={s.nameText}>{r.label}</span>
                </span>
                <span className={s.date} />
                <span className={s.size}>{r.dir ? '—' : r.size === undefined ? '' : r.size < 1024 ? `${r.size} B` : formatBytes(r.size)}</span>
              </div>
            </ActionsContext>
          ))}
          {here && !browser.loading && !rows.length && !browser.error ? <Empty icon="folder" title="This folder is empty" detail={sync ? `Drop files here from ${fileManager()} to add them.` : undefined} /> : null}
        </div>
      </div>
    </>
  );
}
