import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { LocalEntry, LocalListing } from '@beluga/core/local-files.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Icon } from '../../components/Icon.js';
import { Empty, IconButton, cx } from '../../components/ui.js';
import { ActionsContext, ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';
import { copyText } from '../../lib/copy.js';
import { openWithDefaultApp, revealInFinder } from '../../lib/files.js';
import { pickFiles } from '../../lib/projects.js';
import { fileManager, revealLabel } from '../../lib/os-words.js';
import { type Where, behindFor, localCrumbs, namesText, shareAt, shortDate } from './files-page-model.js';
import { LinkCard, MyShareCard } from './SyncCards.js';
import { Crumbs } from './Crumbs.js';
import { useFolderDrop } from './use-folder-drop.js';
import s from './files-page.module.css';

const HIDDEN_KEY = 'beluga.files.hidden';
/** How often an open folder is read again (a cheap listing: changes from Finder and from sync show up). */
const REFRESH_MS = 3000;
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const sizeText = (n: number): string => (n < 1024 ? `${n} B` : formatBytes(n));

/** A folder of this Mac (BLG-1313): its files, the everyday changes, and its sharing or sync when it has one. */
export function LocalFolder({ path, home, homeName, narrow, onGo }: { path: string; home: string; homeName: string; narrow: boolean; onGo: (w: Where) => void }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const mine = useApp((st) => st.myShares);
  const links = useApp((st) => st.syncLinks);
  const [listing, setListing] = useState<LocalListing>();
  const [error, setError] = useState<string>();
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1');
  const [selected, setSelected] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const now = Date.now();

  const load = useCallback(() => {
    api.files.listLocal(path, { hidden }).then(
      (l) => {
        setListing(l);
        setError(undefined);
      },
      (err: unknown) => setError(errorText(err)),
    );
  }, [api, path, hidden]);

  useEffect(() => {
    setListing(undefined);
    setSelected(undefined);
    setRenaming(undefined);
  }, [path]);
  // Read again every few seconds while you look (and the moment you look back).
  const tick = useClock(true, REFRESH_MS);
  useEffect(load, [load, tick]);

  const share = shareAt(mine, path);
  // Who hasn't got each file and folder here yet (BLG-1375), on a folder you share to sync.
  const syncPeers = useApp((st) => (share?.sync ? st.syncPeers[share.name] : undefined));
  const roomPeers = useApp((st) => st.peers);
  const friends = useApp((st) => st.network.friends);
  const nameOf = (id: string): string => roomPeers.find((p) => p.peerId === id)?.name ?? friends.find((f) => f.peerId === id)?.name ?? 'Someone';
  const lacking = (e: LocalEntry): string[] => (share && syncPeers?.length ? behindFor(syncPeers, e.path.slice(share.root.replace(/[\\/]$/, '').length + 1).split(/[\\/]/).join('/'), nameOf) : []);
  const link = links.find((l) => path === l.localRoot || path.startsWith(`${l.localRoot}/`));
  const entries = listing?.path === path ? listing.entries : [];

  const run = (p: Promise<unknown>, done?: string): void =>
    void p.then(
      () => {
        if (done) toast(client, done, 'success');
        load();
      },
      (err: unknown) => toast(client, errorText(err), 'error'),
    );

  const open = async (e: LocalEntry): Promise<void> => {
    if (e.dir) return onGo({ kind: 'local', path: e.path });
    const at = await api.session.localLocation(e.path, false);
    await api.files.open(at, { broadcast: false });
  };
  const newFolder = (): void =>
    void api.files.newFolder(path).then((p) => {
      load();
      setSelected(p);
      setRenaming(p);
    }, (err: unknown) => toast(client, errorText(err), 'error'));
  const addFiles = async (): Promise<void> => {
    const picked = await pickFiles('Choose files to copy here');
    if (picked?.length) run(api.files.copyInto(picked, path), `Copied ${picked.length === 1 ? 'a file' : `${picked.length} files`} here`);
  };
  const trash = (e: LocalEntry): void => run(api.files.trashLocal(e.path), `Moved ${e.name} to the Trash`);
  const sharedRoot = (e: LocalEntry) => mine.find((m) => m.root === e.path);

  const rowItems = (e: LocalEntry): ActionItem[] => [
    { label: e.dir ? 'Open Folder' : 'Open', icon: e.dir ? 'folder' : 'file', onSelect: () => void open(e) },
    ...(e.dir ? [] : [{ label: 'Open With Default App', icon: 'external' as const, onSelect: () => void openWithDefaultApp(client, e.path) }]),
    { label: revealLabel(), icon: 'external', onSelect: () => void revealInFinder(client, e.path) },
    { label: 'Rename', icon: 'pencil', separate: true, onSelect: () => setRenaming(e.path) },
    { label: 'Copy Path', icon: 'copy', onSelect: () => void copyText(e.path).then(() => toast(client, 'Copied the path', 'success')) },
    ...(e.dir ? [{ label: sharedRoot(e) ? 'Manage Sharing…' : 'Share Folder…', icon: 'share' as const, separate: true, onSelect: () => ui.openMenu({ kind: 'share_who', dir: e.path }) }] : []),
    { label: 'Move to Trash', icon: 'trash', danger: true, separate: true, keys: '⌘⌫', onSelect: () => trash(e) },
  ];
  const folderItems: ActionItem[] = [
    { label: 'Show Hidden Files', icon: hidden ? 'eye' : 'eyeOff', checked: hidden, onSelect: () => (localStorage.setItem(HIDDEN_KEY, hidden ? '0' : '1'), setHidden(!hidden)) },
    { label: 'Open Here When Files Starts', icon: 'star', separate: true, onSelect: () => run(api.files.setStartFolder(path), 'Files opens here from now on') },
    { label: revealLabel(), icon: 'external', onSelect: () => void revealInFinder(client, path) },
    { label: 'Copy Path', icon: 'copy', onSelect: () => void copyText(path).then(() => toast(client, 'Copied the path', 'success')) },
  ];

  const over = useFolderDrop(list, (paths) => run(api.files.copyInto([...paths], path), `Copied ${paths.length === 1 ? 'a file' : `${paths.length} items`} here`));
  const index = entries.findIndex((e) => e.path === selected);
  const onKey = (ev: KeyboardEvent): void => {
    if (renaming) return;
    const at = entries[index];
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const next = entries[Math.max(0, Math.min(entries.length - 1, index + (ev.key === 'ArrowDown' ? 1 : -1)))];
      if (next) setSelected(next.path);
    } else if ((ev.key === 'Enter' || (ev.metaKey && ev.key === 'ArrowDown')) && at) {
      ev.preventDefault();
      void open(at);
    } else if ((ev.key === 'ArrowLeft' || (ev.metaKey && ev.key === 'ArrowUp')) && listing?.parent) {
      ev.preventDefault();
      onGo({ kind: 'local', path: listing.parent });
    } else if (ev.metaKey && ev.key === 'Backspace' && at) {
      ev.preventDefault();
      trash(at);
    }
  };
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <>
      <div className={s.head}>
        <Crumbs crumbs={localCrumbs(home, path, homeName)} onGo={(p) => onGo({ kind: 'local', path: p })} />
        <IconButton size="small" icon="plus" label="New Folder" onClick={newFolder} />
        <IconButton size="small" icon="download" label="Copy Files Here…" onClick={() => void addFiles()} />
        {!share ? <IconButton size="small" icon="share" label="Share This Folder…" onClick={() => ui.openMenu({ kind: 'share_who', dir: path })} /> : null}
        <ActionsDropdown items={folderItems}>
          <IconButton size="small" icon="more" label="More" />
        </ActionsDropdown>
      </div>
      {share ? <MyShareCard share={share} /> : null}
      {link ? <LinkCard link={link} /> : null}
      <div className={cx(s.contents, narrow && s.narrow)}>
        <div className={s.columns} aria-hidden>
          <span>Name</span>
          <span className={s.date}>Date Modified</span>
          <span className={s.size}>Size</span>
        </div>
        <div ref={list} className={s.list} role="listbox" tabIndex={0} aria-label={`Files in ${path}`} onKeyDown={onKey}>
          {over ? <div className={s.drop}>Copy here</div> : null}
          {error ? <div className={s.error}>{error}</div> : null}
          {entries.map((e) => (
            <ActionsContext key={e.path} items={() => rowItems(e)}>
              <div role="option" aria-selected={e.path === selected} className={cx(s.row, e.path === selected && s.rowOn)} onClick={() => setSelected(e.path)} onDoubleClick={() => void open(e)} title={e.name}>
                <span className={s.name}>
                  <Icon name={e.dir ? 'folder' : 'file'} size={14} className={e.dir ? s.dirIcon : s.fileIcon} />
                  {renaming === e.path ? (
                    <RenameInput name={e.name} onDone={(name) => (setRenaming(undefined), name && name !== e.name ? run(api.files.renameLocal(e.path, name).then((p) => setSelected(p))) : undefined)} />
                  ) : (
                    <span className={cx(s.nameText, e.hidden && s.hiddenName)}>{e.name}</span>
                  )}
                  {e.dir && sharedRoot(e) ? <Icon name={sharedRoot(e)?.sync ? 'sync' : 'share'} size={12} className={s.shareMark} aria-label="Shared" /> : null}
                  <BehindMark names={lacking(e)} dir={e.dir} />
                </span>
                <span className={s.date}>{shortDate(e.mtime, now)}</span>
                <span className={s.size}>{e.dir ? '—' : sizeText(e.size)}</span>
              </div>
            </ActionsContext>
          ))}
          {listing && listing.path === path && !entries.length && !error ? <Empty icon="folder" title="This folder is empty" detail={`Drop files here from ${fileManager()}, or use Copy Files Here.`} /> : null}
        </div>
      </div>
    </>
  );
}

/** A file or folder some friends' copies don't have yet (BLG-1375): a small clock, who in its tooltip. */
function BehindMark({ names, dir }: { names: readonly string[]; dir: boolean }) {
  if (!names.length) return null;
  const words = `${namesText(names)} ${names.length === 1 ? 'doesn’t' : 'don’t'} have ${dir ? 'everything in this folder' : 'this version'} yet`;
  return (
    <span className={s.behindTag} title={words} aria-label={words}>
      <Icon name="clock" size={11} />
    </span>
  );
}

function RenameInput({ name, onDone }: { name: string; onDone: (name: string | undefined) => void }) {
  const [value, setValue] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  // Return and the blur that follows it are one rename.
  const done = useRef(false);
  const finish = (v: string | undefined): void => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = name.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, [name]);
  return (
    <input
      ref={ref}
      className={s.renameInput}
      value={value}
      aria-label="New name"
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => finish(value.trim() || undefined)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(value.trim() || undefined);
        if (e.key === 'Escape') finish(undefined);
      }}
    />
  );
}
